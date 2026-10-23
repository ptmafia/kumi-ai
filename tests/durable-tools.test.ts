/**
 * pi-durable 迁移基础批 B4：Kumi 工具包装与扩展（server/engine/durable/{tools,extensions}.ts）。
 * 不碰 Storage 实现（MemoryStorage）；真实 compileTools 用到的种子数据走测试库（sqlite / pg 都可）。
 *   - replay：markIdempotent / markReadOnly → safe / unsafe；崩溃后 safe 重跑、unsafe 得到 interrupted。
 *   - 审批：beforeTool 返回 block / 抛错都拦下；动作号用 memo；修改后执行带改动说明。
 *   - 按需加载：中途 configure({ tools }) 后，下一次请求的上下文以上一次为前缀（首条 system 在最前，缓存键不变）。
 *   - 注入顺序：资产提示 → 参考聊天记录 → 本体意图提示 → 出处 → 界面状态；出处进 kumi.sources。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("durable-tools");
after(async () => {
  await teardownTestDb();
});

const { now, addResource, resources } = await import("../server/store");
const { compileTools, toolNeedsApproval } = await import("../server/engine/tools");
const { deferMcpTools } = await import("../server/engine/deferred-tools");
const { toDurableTool, replayFor } = await import("../server/engine/durable/tools");
const X = await import("../server/engine/durable/extensions");
const piAi = await import("@earendil-works/pi-ai");
const durable = await import("@earendil-works/pi-durable");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
import type { Storage, Conversation, EntryRecord, Extension } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import type { KumiToolLike } from "../server/engine/durable/tools";
import type { ToolContext } from "../server/engine/tools";
import type { AgentConfig } from "../shared/types";

const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, createModels, Type } = piAi;
const { Harness, MemoryStorage, createRegistry, ToolResultEntry } = durable;
const cc = BACKGROUND_CONTEXT;

// ---------- 小工具 ----------
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
function aborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}
/** 关掉 Harness 不丢数据的内存存储（模拟持久存储与进程重启） */
function persistentMemory(): Storage {
  const memory = new MemoryStorage();
  return new Proxy(memory, {
    get(target, prop) {
      if (prop === "close") return async () => undefined;
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as unknown as Storage;
}
async function allEntries(conversation: Conversation): Promise<EntryRecord[]> {
  return [...(await conversation.entries({}, 1000, undefined, cc)).items].reverse();
}
type Result = { isError: boolean; content: { type: string; text?: string }[]; details?: unknown };
const results = (entries: EntryRecord[]) => entries.filter((e) => ToolResultEntry.is(e)).map((e) => e.model![0] as unknown as Result);
const textOf = (r: { content: { type: string; text?: string }[] } | undefined) => (r?.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("|");
const msgText = (m: Message) => (typeof m.content === "string" ? m.content : (m.content as { type: string; text?: string }[]).map((b) => (b.type === "text" ? b.text : "")).join(""));

const approveAll: import("../server/engine/durable/extensions").ApprovalPort = { needsApproval: () => false, decide: async () => ({ approved: true }) };

async function openHarness(storage: Storage, extensions: Extension[], o: { tools?: import("@earendil-works/pi-durable").ToolRegistration[] } = {}) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  for (const e of extensions) registry.install(e);
  const reports: unknown[] = [];
  const harness = await Harness.open(storage, { models, registry, settings: {}, onReport: (e: unknown) => reports.push(e) }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: "faux", modelId: "faux-1" }, ...(o.tools ? { tools: o.tools } : {}) } });
  harness.resume();
  return { faux, harness, root, reports };
}

// 只用到工具形状的手搓工具上下文
type MiniTc = { idempotent?: Map<string, boolean>; readOnly?: Map<string, "local" | "remote"> };
function kumiTool(name: string, run: (params: any, context: any) => Promise<string>, executionMode?: "sequential"): KumiToolLike<MiniTc> {
  return {
    name,
    description: name,
    parameters: Type.Object({ v: Type.Optional(Type.String()) }),
    ...(executionMode ? { executionMode } : {}),
    async execute(_id, params, _u, _tc, _inv, context) {
      return { content: [{ type: "text", text: await run(params, context) }], details: {} };
    },
  };
}

// ---------- replay 判定 ----------
test("replayFor：幂等或只读 = safe；非幂等、未登记 = unsafe", () => {
  const tc: MiniTc = { idempotent: new Map([["a", true], ["b", false], ["c", false]]), readOnly: new Map([["c", "remote"]]) };
  assert.equal(replayFor(tc, "a"), "safe");
  assert.equal(replayFor(tc, "b"), "unsafe");
  assert.equal(replayFor(tc, "c"), "safe", "只读即可重跑");
  assert.equal(replayFor(tc, "zzz"), "unsafe");
  assert.equal(replayFor(undefined, "a"), "unsafe");
  const t = toDurableTool(kumiTool("b", async () => ""), tc);
  assert.equal(t.replay, "unsafe");
  assert.equal(toDurableTool(kumiTool("b", async () => ""), tc, { replay: "safe" }).replay, "safe", "显式覆盖");
});

// ---------- 崩溃后的 replay 行为 ----------
for (const replay of ["safe", "unsafe"] as const) {
  test(`execute 中关闭 → 重开：${replay} 工具${replay === "safe" ? "重跑" : "不重跑、得到 interrupted"}`, async () => {
    const tc: MiniTc = { idempotent: new Map([["probe", replay === "safe"]]) };
    let runs = 0;
    let block = true;
    const started = deferred();
    const tool = kumiTool("probe", async (_p, context) => {
      runs++;
      if (block) {
        started.resolve();
        await aborted(context.abortSignal);
      }
      return `第 ${runs} 次`;
    });
    const storage = persistentMemory();
    const exts = () => [X.kumiToolsExtension([tool], tc), X.kumiApprovalExtension(approveAll), X.kumiSourcesExtension()];
    let h = await openHarness(storage, exts());
    h.faux.setResponses([fauxAssistantMessage([fauxToolCall("probe", {}, { id: "c1" })], { stopReason: "toolUse" })]);
    const sid = (await h.root.submit({ type: "input", content: "跑一下" }, cc)).id;
    await started.promise;
    await h.harness.close(cc);
    assert.equal(runs, 1);

    block = false;
    h = await openHarness(storage, exts());
    h.faux.setResponses([fauxAssistantMessage([fauxText("好了")])]);
    const settled = await (await h.harness.submission(sid, cc))!.wait(cc);
    assert.equal(settled.status, "done");
    const [r] = results(await allEntries(h.root));
    if (replay === "safe") {
      assert.equal(runs, 2, "safe 工具恢复时重跑");
      assert.equal(r.isError, false);
      assert.match(textOf(r), /第 2 次/);
    } else {
      assert.equal(runs, 1, "unsafe 工具不重跑");
      assert.equal(r.isError, true);
      assert.match(textOf(r), /interrupted and may have partially run/);
    }
    await h.harness.close(cc);
  });
}

// ---------- 审批 ----------
test("审批：拒绝 = block、port 抛错 = 拦下、免审批不问；动作号走 memo；修改后执行带改动说明", async () => {
  const seen: { name: string; args: unknown }[] = [];
  const tools = ["deny_me", "boom", "free", "edit_me"].map((n) => kumiTool(n, async (p) => (seen.push({ name: n, args: p }), `${n} 执行了 ${p.v ?? ""}`)));
  const asked: import("../server/engine/durable/extensions").ApprovalRequest[] = [];
  const port: import("../server/engine/durable/extensions").ApprovalPort = {
    needsApproval: (name) => name !== "free",
    async decide(req) {
      asked.push(req);
      if (req.call.name === "deny_me") return { approved: false, reason: "用户拒绝了这次操作" };
      if (req.call.name === "boom") throw new Error("审批记录写不进去");
      return { approved: true, arguments: { v: "改后" }, editNote: "用户在确认前修改了参数：v「原」→「改后」。后续以修改后的为准。" };
    },
  };
  const h = await openHarness(persistentMemory(), [X.kumiToolsExtension(tools, {}), X.kumiApprovalExtension(port), X.kumiSourcesExtension()]);
  h.faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall("deny_me", {}, { id: "d1" }), fauxToolCall("boom", {}, { id: "b1" }), fauxToolCall("free", {}, { id: "f1" }), fauxToolCall("edit_me", { v: "原" }, { id: "e1" })],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage([fauxText("完成")]),
  ]);
  assert.equal((await (await h.root.submit({ type: "input", content: "做四件事" }, cc)).wait(cc)).status, "done");
  const rs = results(await allEntries(h.root));
  assert.deepEqual(seen.map((s) => s.name).sort(), ["edit_me", "free"], "被拒、抛错的都没执行");
  assert.deepEqual(asked.map((a) => a.call.name).sort(), ["boom", "deny_me", "edit_me"], "免审批的不问");
  for (const a of asked) assert.match(a.actionId, /^act_[0-9a-f]{40}$/);
  const byText = (s: string) => rs.find((r) => textOf(r).includes(s))!;
  assert.equal(byText("用户拒绝了这次操作").isError, true);
  assert.equal(byText("审批记录写不进去").isError, true, "beforeTool 抛错等于拦截");
  assert.deepEqual(seen.find((s) => s.name === "edit_me")!.args, { v: "改后" }, "按修改后的参数执行");
  const edited = byText("edit_me 执行了");
  assert.deepEqual(
    edited.content.slice(0, 3).map((c) => c.text),
    ["[step:e1]", "用户在确认前修改了参数：v「原」→「改后」。后续以修改后的为准。", "edit_me 执行了 改后"],
    "结果开头：[step] → 改动说明 → 原内容",
  );
  assert.equal(byText("free 执行了").content[0].text, "[step:f1]");
  await h.harness.close(cc);
});

test("工具结果真实到达模型：Kumi 工具经 afterTool 改写后、原生 bash 非 0 退出，下一次请求里都看得到原文（pi-durable 1.2 content → output）", async () => {
  const { NodeExecutionEnv } = await import("@earendil-works/pi-durable/env/node");
  const { createBashTool } = await import("@earendil-works/pi-durable/tools");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const env = new NodeExecutionEnv({ cwd: mkdtempSync(join(tmpdir(), "kumi-tool-result-")) });
  const bash = createBashTool();
  const native: KumiToolLike<MiniTc> = {
    name: "bash",
    description: bash.description,
    parameters: bash.parameters as never,
    durable: { registration: bash, env: async () => env },
    execute: async () => ({ content: [] }),
  };
  const tools = [kumiTool("fetch_data", async () => "访问 12345 次"), native];
  const h = await openHarness(persistentMemory(), [X.kumiToolsExtension(tools, {}), X.kumiApprovalExtension(approveAll), X.kumiSourcesExtension()]);
  const requests: Message[][] = [];
  h.faux.setResponses([
    (context: { messages: Message[] }) => (
      requests.push(context.messages),
      fauxAssistantMessage([fauxToolCall("fetch_data", {}, { id: "t1" }), fauxToolCall("bash", { command: "echo 部分输出; exit 3" }, { id: "t2" })], { stopReason: "toolUse" })
    ),
    (context: { messages: Message[] }) => (requests.push(context.messages), fauxAssistantMessage([fauxText("好")])),
  ]);
  assert.equal((await (await h.root.submit({ type: "input", content: "取数并跑命令" }, cc)).wait(cc)).status, "done");
  const seen = requests[1].filter((m) => m.role === "toolResult") as unknown as (Result & { toolCallId: string })[];
  const data = seen.find((m) => m.toolCallId === "t1")!;
  assert.equal(data.isError, false);
  assert.deepEqual(data.content.map((c) => c.text), ["[step:t1]", "访问 12345 次"], "afterTool 加的标记与工具原文都到了模型");
  const sh = seen.find((m) => m.toolCallId === "t2")!;
  assert.equal(sh.isError, true, "非 0 退出是错误结果");
  assert.match(textOf(sh), /部分输出[\s\S]*code 3/, "命令输出与退出码都到了模型：" + textOf(sh));
  assert.deepEqual(h.reports, []);
  await h.harness.close(cc);
});

test("审批：等决定时关闭 → 重开，动作号不变、工具只执行一次", async () => {
  const storage = persistentMemory();
  const decisions = new Map<string, boolean>();
  const reached = deferred<string>();
  const ids: string[] = [];
  let runs = 0;
  const tool = kumiTool("write_it", async () => (runs++, "写好了"));
  const port: import("../server/engine/durable/extensions").ApprovalPort = {
    needsApproval: () => true,
    async decide(req, context) {
      ids.push(req.actionId);
      if (decisions.get(req.actionId)) return { approved: true };
      reached.resolve(req.actionId);
      return aborted(context.abortSignal);
    },
  };
  const exts = () => [X.kumiToolsExtension([tool], {}), X.kumiApprovalExtension(port)];
  let h = await openHarness(storage, exts());
  h.faux.setResponses([fauxAssistantMessage([fauxToolCall("write_it", {}, { id: "w1" })], { stopReason: "toolUse" })]);
  const sid = (await h.root.submit({ type: "input", content: "写" }, cc)).id;
  const actionId = await reached.promise;
  await h.harness.close(cc);
  decisions.set(actionId, true);
  h = await openHarness(storage, exts());
  h.faux.setResponses([fauxAssistantMessage([fauxText("好")])]);
  assert.equal((await (await h.harness.submission(sid, cc))!.wait(cc)).status, "done");
  assert.equal(runs, 1);
  assert.deepEqual(ids, [actionId, actionId]);
  await h.harness.close(cc);
});

// ---------- 按需加载：中途换工具，前缀不变 ----------
test("按需加载：load_mcp_tools 经 configure({ tools }) 生效，下一次请求以上一次为前缀，首条 system 在最前", async () => {
  const tc = { labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), readOnly: new Map() } as unknown as ToolContext;
  const ping = kumiTool("ping", async () => "pong") as never;
  let mcpRuns = 0;
  const mcpTool = kumiTool("mcp_srv00001_tool0001", async () => (mcpRuns++, "远端结果")) as never;
  const compiled = deferMcpTools(tc, [ping, mcpTool], [{ serverId: "srv00001", serverName: "Srv", serverDescription: "测试服务", tool: { name: "mcp_srv00001_tool0001", title: "lookup", description: "查" } }], async () => undefined, { force: true });
  assert.deepEqual(compiled.map((t) => t.name), ["ping", "mcp_srv00001_tool0001", "load_mcp_tools"]);
  const ext = X.kumiToolsExtension(compiled as never, tc);
  const initial = X.initialToolSelection(ext, tc);
  assert.deepEqual(initial.map((t) => t.name), ["ping", "load_mcp_tools"]);
  assert.equal(ext.tools!.find((t) => t.name === "load_mcp_tools")!.replay, "safe", "元工具登记了幂等");

  const h = await openHarness(persistentMemory(), [ext, X.kumiApprovalExtension(approveAll), X.kumiSourcesExtension()], { tools: initial });
  const requests: Message[][] = [];
  const capture = (reply: () => ReturnType<typeof fauxAssistantMessage>) => (context: { messages: Message[] }) => {
    requests.push(JSON.parse(JSON.stringify(context.messages)));
    return reply();
  };
  h.faux.setResponses([
    capture(() => fauxAssistantMessage([fauxToolCall("load_mcp_tools", { server: "Srv" }, { id: "l1" })], { stopReason: "toolUse" })),
    capture(() => fauxAssistantMessage([fauxToolCall("mcp_srv00001_tool0001", {}, { id: "m1" })], { stopReason: "toolUse" })),
    capture(() => fauxAssistantMessage([fauxText("查到了")])),
  ]);
  assert.equal((await (await h.root.submit({ type: "input", content: "用 Srv 查一下" }, cc)).wait(cc)).status, "done");
  assert.equal(requests.length, 3);
  assert.equal(mcpRuns, 1, "加载后的工具能调");
  const toolNames = (ms: Message[]) => ms.filter((m) => m.role === "system").flatMap((m) => ((m as { toolsAdded?: { name: string }[] }).toolsAdded ?? []).map((t) => t.name));
  assert.equal(requests[0][0].role, "system", "首条是 system");
  assert.deepEqual(toolNames(requests[0]).sort(), ["load_mcp_tools", "ping"], "首轮不提供按需加载的工具");
  for (const i of [1, 2]) {
    assert.deepEqual(requests[i].slice(0, requests[i - 1].length), requests[i - 1], `第 ${i + 1} 次请求以第 ${i} 次为前缀（缓存键稳定）`);
    assert.equal(requests[i][0].role, "system");
  }
  const added = requests[1].slice(requests[0].length);
  assert.ok(added.some((m) => m.role === "system" && toolNames([m]).includes("mcp_srv00001_tool0001")), "新工具以位置 system 条目追加在后面");
  const [loadResult] = results(await allEntries(h.root));
  assert.match(textOf(loadResult), /"ok": true/);
  assert.deepEqual((await h.root.agent(cc)).tools.map((t) => t.name), ["ping", "load_mcp_tools", "mcp_srv00001_tool0001"]);
  await h.harness.close(cc);
});

// ---------- 隐藏提示与出处的注入顺序 ----------
test("submitKumiTurn：资产提示 → 参考聊天记录 → 本体意图提示 → 出处 → 界面状态；出处与读取进 kumi.sources；about-you section 与界面状态尾巴", async () => {
  const order: string[] = [];
  const readRef = kumiTool("read_reference", async () => JSON.stringify({ id: "as_read", name: "季度报表", kind: "page", content: "..." }));
  const h = await openHarness(persistentMemory(), [
    X.kumiToolsExtension([readRef], { idempotent: new Map([["read_reference", true]]) }),
    X.kumiApprovalExtension(approveAll),
    X.kumiSourcesExtension(),
    X.kumiPromptExtension({ aboutYou: async () => "\n## 关于用户（个人记忆）\n- 偏好：简洁\n", uiTail: async () => "<ui>表格第 3 行</ui>" }),
  ]);
  const requests: Message[][] = [];
  h.faux.setResponses([
    (context: { messages: Message[] }) => (requests.push(context.messages), fauxAssistantMessage([fauxToolCall("read_reference", { id: "as_read" }, { id: "r1" })], { stopReason: "toolUse" })),
    (context: { messages: Message[] }) => (requests.push(context.messages), fauxAssistantMessage([fauxText("看完了")])),
  ]);
  const content = '看看这个\n\n<references>\n<ref id="as_ref" kind="file" name="合同"/>\n</references>';
  const step = (name: string, text: string | null) => async () => (order.push(name), text);
  const sub = await X.submitKumiTurn(
    h.root,
    { content },
    {
      assetHints: step("asset", "<asset_hints>A</asset_hints>"),
      chatHistory: step("chat", "<chat_history>C</chat_history>"),
      ontologyHint: async () => {
        order.push("ontology");
        throw new Error("目录读不到");
      },
      sources: async (text) => (order.push("sources"), [...X.mentionedAssetSources(text), { kind: "memory", id: "um_1", name: "偏好简洁", detail: ["profile"] }]),
      uiContext: step("ui", "<ui_context>U</ui_context>"),
    },
    cc,
  );
  assert.equal((await sub.wait(cc)).status, "done");
  assert.deepEqual(order, ["asset", "chat", "ontology", "sources", "ui"]);

  const entries = await allEntries(h.root);
  const kinds = entries.filter((e) => e.kind !== "pi.system").map((e) => (X.KumiHiddenEntry.is(e) ? `hidden:${e.data.type}` : e.kind));
  assert.deepEqual(kinds, ["hidden:kumi.asset_hints", "hidden:kumi.chat_history", "hidden:kumi.ui_context", "pi.user", "pi.assistant", "pi.tool-result", "pi.assistant"], "本体意图提示失败只跳过它");

  // 请求里：system 在最前，隐藏提示（user 消息）在用户原话前面，界面状态尾巴在最后
  const first = requests[0];
  assert.equal(first[0].role, "system");
  const sections = first.filter((m) => m.role === "system").map((m) => JSON.stringify((m as { sections?: unknown }).sections ?? {})).join("");
  assert.match(sections, /关于用户（个人记忆）/);
  const users = first.filter((m) => m.role === "user").map(msgText);
  assert.deepEqual(users.slice(0, 4), ["<asset_hints>A</asset_hints>", "<chat_history>C</chat_history>", "<ui_context>U</ui_context>", content]);
  assert.equal(msgText(first.at(-1)!), "<ui>表格第 3 行</ui>");
  assert.equal(msgText(requests[1].at(-1)!), "<ui>表格第 3 行</ui>", "尾巴每次请求都加");
  assert.ok(!entries.some((e) => JSON.stringify(e.model ?? []).includes("表格第 3 行")), "尾巴不入记录");

  // 出处：@ 的资产、注入的记忆、读过的资产
  const doc = await h.harness.snapshot(X.KumiSourcesDoc, h.root.id, cc);
  assert.deepEqual(
    doc!.items.map((s) => `${s.kind}:${s.id}:${(s.detail ?? []).join(",")}`),
    ["asset:as_ref:mention", "memory:um_1:profile", "asset:as_read:read"],
  );
  // 下一条消息开始时出处清零
  h.faux.setResponses([fauxAssistantMessage([fauxText("嗯")])]);
  await (await X.submitKumiTurn(h.root, { content: "再说一句" }, {}, cc)).wait(cc);
  assert.deepEqual((await h.harness.snapshot(X.KumiSourcesDoc, h.root.id, cc))!.items, []);
  assert.deepEqual(h.reports, []);
  await h.harness.close(cc);
});

test("mergeSources：同一项明细取并集、版本取新、总数有上限", () => {
  const items: import("../shared/sources.ts").SourceRef[] = [];
  assert.equal(X.mergeSources(items, [{ kind: "ontology", id: "o1", name: "销售", version: 1, detail: ["describe"] }]), true);
  assert.equal(X.mergeSources(items, [{ kind: "ontology", id: "o1", name: "销售", version: 2, detail: ["metric:GMV"] }]), true);
  assert.equal(X.mergeSources(items, [{ kind: "ontology", id: "o1", name: "销售", version: 2, detail: ["metric:GMV"] }]), false, "没变化");
  assert.deepEqual(items, [{ kind: "ontology", id: "o1", name: "销售", version: 2, detail: ["describe", "metric:GMV"] }]);
  X.mergeSources(items, Array.from({ length: 40 }, (_, i) => ({ kind: "asset" as const, id: `a${i}`, name: `A${i}` })));
  assert.equal(items.length, 30);
});

// ---------- 真实 compileTools ----------
test("真实 compileTools 转出的扩展：只读工具 safe、写工具 unsafe，faux 各调一次都成功", async () => {
  const workspaceId = "ws_durable_tools";
  const { ctx } = await seedWorkspace({ workspaceId, userId: "u_durable_tools" });
  const cfg: AgentConfig = {
    description: "", prompt: "测试", color: "blue", providerId: "p", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
    memoryEnabled: true, memoryWrite: true, artifactEnabled: true, sandboxTools: false, maxTurns: 12, maxTokens: 4096, timeoutSeconds: 180,
    approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off", temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
  };
  const agent = await addResource(ctx, "agent", "Durable agent", cfg);
  const sessionId = "ses_durable_tools";
  const runId = "run_durable_tools";
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = { ctx, agentId: agent.id, runId, sessionId, skills: [], activated: new Map(), labels: new Map(), depth: 0, chain: [agent.id], mcpServers: [], approvalPolicy: new Map() };
  const tools = await compileTools(tc);
  const ext = X.kumiToolsExtension(tools as never, tc);
  const replayOf = (n: string) => ext.tools!.find((t) => t.name === n)?.replay;
  assert.equal(replayOf("search_memory"), "safe", "只读");
  assert.equal(replayOf("remember"), "safe", "按标题覆盖写，幂等");
  assert.equal(replayOf("create_artifact"), "unsafe", "非幂等写");
  for (const t of tools) assert.equal(replayOf(t.name), replayFor(tc, t.name));

  const approval: import("../server/engine/durable/extensions").ApprovalPort = { needsApproval: (n, a) => toolNeedsApproval(tc, n, a), decide: async () => ({ approved: true }) };
  const h = await openHarness(persistentMemory(), X.kumiExtensions({ tools: tools as never, toolContext: tc, approval }));
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("search_memory", { query: "偏好" }, { id: "s1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("create_artifact", { title: "漏斗速览", content: "<html><body>1</body></html>" }, { id: "a1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("做好了")]),
  ]);
  const before = (await resources(ctx, "artifact")).length;
  assert.equal((await (await h.root.submit({ type: "input", content: "查记忆再做个页面" }, cc)).wait(cc)).status, "done");
  const rs = results(await allEntries(h.root));
  assert.equal(rs.length, 2);
  for (const r of rs) assert.equal(r.isError, false, textOf(r));
  assert.equal(rs[0].content[0].text, "[step:s1]");
  assert.match(textOf(rs[1]), /"created": true/);
  assert.equal((await resources(ctx, "artifact")).length, before + 1);
  assert.deepEqual(h.reports, []);
  await h.harness.close(cc);
});
