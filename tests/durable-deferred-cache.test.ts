/**
 * pi-durable 迁移运行批 R7：按需加载工具（load_mcp_tools → configure({ tools })）保住提示缓存。
 *   - faux provider 的缓存估算（按 provider sessionId 比较前缀）：加载后的那次请求缓存读 tokens > 0，前缀不变；
 *   - Anthropic 协议（inline-tools 能力的模型）：加载后的请求里出现 tool_addition 块，请求级 tools 列表与第一次相同（缓存前缀不动）；
 *   - 运行结束复位到初始工具集。
 * 真实模型走查（缓存读 tokens > 0）放到收尾批的统一验收。
 */
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("durable-deferred-cache");
const scripted = await startScriptedModel();
after(async () => {
  await scripted.close();
  await teardownTestDb();
});

const { id } = await import("../server/store");
const H = await import("../server/engine/durable/host");
const own = await import("../server/engine/durable/ownership");
const X = await import("../server/engine/durable/extensions");
const { deferMcpTools } = await import("../server/engine/deferred-tools");
const piAi = await import("@earendil-works/pi-ai");
const { streamSimple: anthropicStreamSimple, stream: anthropicStream } = await import("@earendil-works/pi-ai/api/anthropic-messages");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");
import type { Message, Model, Api } from "@earendil-works/pi-ai";
import type { KumiToolLike } from "../server/engine/durable/tools";
import type { ToolContext } from "../server/engine/tools";

const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, createModels, createProvider, Type } = piAi;
const workspaceId = "ws_durable_cache";
await seedWorkspace({ workspaceId, userId: "u_durable_cache", name: "Durable Cache" });
beforeEach(() => own._resetHeldLeasesForTests());

type MiniTc = { idempotent?: Map<string, boolean>; readOnly?: Map<string, "local" | "remote"> };
const kumiTool = (name: string, text: string): KumiToolLike<MiniTc> => ({
  name,
  description: `${name} 工具`,
  parameters: Type.Object({ v: Type.Optional(Type.String()), server: Type.Optional(Type.String()) }),
  async execute() {
    return { content: [{ type: "text", text }], details: {} };
  },
});

/** 一个宿主：ping + 一个按需加载的 MCP 工具（force 走按需加载） */
function makeHost(models: ReturnType<typeof createModels>, model: { provider: string; modelId: string }) {
  const tc = { labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), readOnly: new Map() } as unknown as ToolContext;
  const compiled = deferMcpTools(
    tc,
    [kumiTool("ping", "pong"), kumiTool("mcp_srv00001_tool0001", "远端结果")] as never,
    [{ serverId: "srv00001", serverName: "Srv", serverDescription: "测试服务", tool: { name: "mcp_srv00001_tool0001", title: "lookup", description: "查" } }],
    async () => undefined,
    { force: true },
  );
  const toolsExt = X.kumiToolsExtension(compiled as never, tc);
  const initialTools = X.initialToolSelection(toolsExt, tc);
  const approveAll = { needsApproval: () => false, decide: async () => ({ approved: true as const }) };
  const host = new H.DurableHost({
    setup: () => ({ models, extensions: [toolsExt, X.kumiApprovalExtension(approveAll), X.kumiSourcesExtension()], initialTools, agent: { model, instructions: "你是测试助手。".repeat(40) } }),
    lease: (onLost) => ({ instance: "inst-cache", leaseMs: 60_000, onLost }),
  });
  return { host, initialTools };
}
const names = (ts: readonly { name: string }[]) => ts.map((x) => x.name);

test("R7 faux：加载工具后的请求缓存读 tokens > 0（前缀不变，工具变化以位置 system 条目追加）；运行结束复位", async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const t = makeHost(models, { provider: "faux", modelId: "faux-1" });
  const s = await t.host.open({ workspaceId, sessionId: id("dc") });
  const seen: Message[][] = [];
  const record = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: { messages: Message[] }) => (seen.push([...context.messages]), reply);
  faux.setResponses([
    record(fauxAssistantMessage([fauxToolCall("load_mcp_tools", { server: "Srv" }, { id: "l1" })], { stopReason: "toolUse" })),
    record(fauxAssistantMessage([fauxToolCall("mcp_srv00001_tool0001", {}, { id: "m1" })], { stopReason: "toolUse" })),
    record(fauxAssistantMessage([fauxText("查到了")])),
  ]);
  assert.equal((await (await s.submit({ content: "用 Srv 查一下", runId: "run_c1" })).wait()).status, "done");
  assert.equal(seen.length, 3);
  // 第一次请求的消息原样是之后每次请求的前缀（system 首条不变，工具加在后面的位置 system 消息里）
  const json = (ms: Message[]) => ms.map((m) => JSON.stringify(m));
  assert.deepEqual(json(seen[1]).slice(0, seen[0].length), json(seen[0]), "加载工具后的第 2 次请求以第 1 次为前缀");
  assert.deepEqual(json(seen[2]).slice(0, seen[1].length), json(seen[1]), "第 3 次请求以第 2 次为前缀");
  const toolChange = seen[1].slice(1).find((m) => m.role === "system" && (m as { toolsAdded?: { name: string }[] }).toolsAdded?.some((x) => x.name === "mcp_srv00001_tool0001")) as { toolsAdded?: { name: string }[] } | undefined;
  assert.ok(!seen[0].slice(1).some((m) => m.role === "system" && JSON.stringify(m).includes("mcp_srv00001_tool0001")), "加载前没有");
  assert.ok(toolChange?.toolsAdded?.some((x) => x.name === "mcp_srv00001_tool0001"), "工具变化是一条位置 system 消息（tool_addition 的来源）");
  // 缓存估算：加载工具之后的请求缓存读 tokens > 0（不归零）
  const answers = [...(await s.root.entries({}, 100, undefined, cc)).items].reverse().filter((e) => e.kind === "pi.assistant").map((e) => e.model![0] as { usage: { cacheRead: number } });
  assert.equal(answers.length, 3);
  assert.ok(answers.every((a, i) => i === 0 || a.usage.cacheRead > 0), JSON.stringify(answers.map((a) => a.usage)));
  assert.deepEqual(names((await s.root.agent(cc)).tools), names(t.initialTools), "运行结束复位");
  await t.host.closeAll();
});

test("R7 Anthropic：inline-tools 能力的模型加载工具后，请求里出现 tool_addition，请求级 tools 列表不变", async () => {
  const modelId = "claude-cache-test";
  scripted.setScript(modelId, (i) =>
    i.toolResults.length === 0
      ? { calls: [{ id: "l1", name: "load_mcp_tools", args: { server: "Srv" } }] }
      : i.toolResults.length === 1
        ? { calls: [{ id: "m1", name: "mcp_srv00001_tool0001", args: {} }] }
        : { text: "查到了" },
  );
  const model: Model<Api> = {
    id: modelId,
    name: modelId,
    api: "anthropic-messages",
    provider: "anth",
    baseUrl: scripted.anthropicBase,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100000,
    maxTokens: 1024,
    compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true },
  } as Model<Api>;
  const models = createModels();
  models.setProvider(
    createProvider({
      id: "anth",
      name: "anth",
      auth: { apiKey: { name: "k", async resolve() { return { auth: { apiKey: "k" }, source: "resource-secret" }; } } },
      models: [model],
      api: { "anthropic-messages": { stream: anthropicStream as never, streamSimple: anthropicStreamSimple as never } },
    }),
  );
  const t = makeHost(models, { provider: "anth", modelId });
  const s = await t.host.open({ workspaceId, sessionId: id("dc") });
  const before = scripted.anthropicBodies.length;
  const done = await (await s.submit({ content: "用 Srv 查一下", runId: "run_c2" })).wait();
  assert.equal(done.status, "done", JSON.stringify(done));
  const bodies = scripted.anthropicBodies.slice(before);
  assert.equal(bodies.length, 3);
  const toolNames = (b: any) => (b.tools ?? []).map((x: any) => x.name);
  assert.deepEqual(toolNames(bodies[2]), toolNames(bodies[0]), "请求级 tools 列表不变（缓存前缀不动）");
  const blocks = (b: any) => (b.messages as any[]).flatMap((m) => (Array.isArray(m.content) ? m.content : []));
  const addition = blocks(bodies[2]).find((x: any) => x.type === "tool_addition");
  assert.ok(addition, "加载后的请求里有 tool_addition 块");
  assert.equal(addition.tool?.definition?.name ?? addition.tool?.name, "mcp_srv00001_tool0001");
  assert.ok(!blocks(bodies[0]).some((x: any) => x.type === "tool_addition"), "第一次请求没有");
  await t.host.closeAll();
});
