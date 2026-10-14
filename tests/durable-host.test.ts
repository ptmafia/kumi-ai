/**
 * pi-durable 迁移基础批 B2：Harness 宿主（server/engine/durable/{host,settings}.ts）。
 * faux provider + session_commits 上的 DurableDbStorage，TEST_DB 选 sqlite / pg。一个进程里用不同的 instance id 模拟多个实例。
 *   - 同一会话复用一个 Harness；并发 open 合成一次；关了重开状态一致。
 *   - 两个宿主抢同一会话只有一个拿到；被接管（续租发现丢失 / 提交被 fencing 拒绝）后旧宿主自动关闭。
 *   - 事件序列：映射器产出的事件带运行号；出处 sources_used；排队插话带正文、followUp 归到它自己的运行号。
 *   - 按需加载的工具在运行结束后复位到初始工具集。
 *   - LRU / 空闲回收；关掉后重开 resume 接着跑没跑完的运行。
 */
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("durable-host");
after(async () => {
  await teardownTestDb();
});

const { id } = await import("../server/store");
const H = await import("../server/engine/durable/host");
const { SessionSettings, kumiHarnessSettings, KUMI_CONTEXT_RETENTION_MS } = await import("../server/engine/durable/settings");
const { SessionFencedError } = await import("../server/engine/durable/storage");
const own = await import("../server/engine/durable/ownership");
const { peekSessionState } = await import("../server/engine/durable/replay-cache");
const X = await import("../server/engine/durable/extensions");
const { deferMcpTools } = await import("../server/engine/deferred-tools");
const piAi = await import("@earendil-works/pi-ai");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");
const { ToolResultEntry } = await import("@earendil-works/pi-durable");
import type { EntryRecord } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import type { KumiToolLike } from "../server/engine/durable/tools";
import type { ToolContext } from "../server/engine/tools";
import type { HostRunEvents, HostRunBoundary, HostCloseReason, HostedSession } from "../server/engine/durable/host";

const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, createModels, Type } = piAi;

const workspaceId = "ws_durable_host";
await seedWorkspace({ workspaceId, userId: "u_durable_host", name: "Durable Host" });
beforeEach(() => own._resetHeldLeasesForTests());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`等待超时：${what}`);
    await sleep(10);
  }
}
const newAddress = () => ({ workspaceId, sessionId: id("hst") });
async function allEntries(s: HostedSession): Promise<EntryRecord[]> {
  return [...(await s.root.entries({}, 1000, undefined, cc)).items].reverse();
}
const visibleKinds = (es: EntryRecord[]) => es.map((e) => e.kind).filter((k) => k !== "pi.system");

// ---------- 一个宿主（= 一个实例） ----------
type MiniTc = { idempotent?: Map<string, boolean>; readOnly?: Map<string, "local" | "remote"> };
function kumiTool(name: string, run: (params: any, signal?: AbortSignal) => Promise<string>): KumiToolLike<MiniTc> {
  return {
    name,
    description: name,
    parameters: Type.Object({ v: Type.Optional(Type.String()), id: Type.Optional(Type.String()), server: Type.Optional(Type.String()) }),
    async execute(_id, params, _u, _tc, _inv, context) {
      return { content: [{ type: "text", text: await run(params, context?.abortSignal) }], details: {} };
    },
  };
}

function makeHost(instance: string, o: { leaseMs?: number; maxOpen?: number; idleMs?: number; now?: () => number } = {}) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const counters = { mcpRuns: 0, slowRuns: 0 };
  const gate = { open: true, reached: deferred() };
  const tc = { labels: new Map(), approvalPolicy: new Map(), idempotent: new Map([["read_reference", true], ["slow", true]]), readOnly: new Map() } as unknown as ToolContext;
  const ping = kumiTool("ping", async () => "pong");
  const readRef = kumiTool("read_reference", async (p) => JSON.stringify({ id: p.id ?? "as_1", name: "季度报表", kind: "page", content: "..." }));
  const slow = kumiTool("slow", async (_p, signal) => {
    counters.slowRuns++;
    gate.reached.resolve();
    await until(() => {
      if (signal?.aborted) throw signal.reason;
      return gate.open;
    }, "slow 放行", 20_000);
    return "慢工具完成";
  });
  const mcp = kumiTool("mcp_srv00001_tool0001", async () => (counters.mcpRuns++, "远端结果"));
  const compiled = deferMcpTools(
    tc,
    [ping, readRef, slow, mcp] as never,
    [{ serverId: "srv00001", serverName: "Srv", serverDescription: "测试服务", tool: { name: "mcp_srv00001_tool0001", title: "lookup", description: "查" } }],
    async () => undefined,
    { force: true },
  );
  const toolsExt = X.kumiToolsExtension(compiled as never, tc);
  const initialTools = X.initialToolSelection(toolsExt, tc);
  const approveAll = { needsApproval: () => false, decide: async () => ({ approved: true as const }) };

  const events: HostRunEvents[] = [];
  const boundaries: HostRunBoundary[] = [];
  const closed: [string, HostCloseReason][] = [];
  const reports: unknown[] = [];
  let setups = 0;
  const host = new H.DurableHost({
    setup: () => {
      setups++;
      return {
        models,
        extensions: [toolsExt, X.kumiApprovalExtension(approveAll), X.kumiSourcesExtension()],
        initialTools,
        agent: { model: { provider: "faux", modelId: "faux-1" } },
      };
    },
    lease: (onLost) => ({ instance, leaseMs: o.leaseMs ?? 60_000, onLost }),
    maxOpen: o.maxOpen,
    idleMs: o.idleMs,
    now: o.now,
    onEvents: (b) => void events.push(b),
    onRunBoundary: (b) => void boundaries.push(b),
    onClosed: (sid, reason) => void closed.push([sid, reason]),
    onReport: (_sid, e) => void reports.push(e),
    resolveRunId: (_sid, submissionId) => `resolved:${submissionId}`,
  });
  return { host, faux, counters, gate, events, boundaries, closed, reports, initialTools, toolsExt, tc, setups: () => setups };
}
type TestHost = ReturnType<typeof makeHost>;

/** 事件规范化：连续 text_delta 合并，reasoning_* 略过 */
function normalize(batches: HostRunEvents[], runId?: string): string[] {
  const out: string[] = [];
  let text: string | null = null;
  const flush = () => {
    if (text !== null) out.push(`text_delta:${text}`);
    text = null;
  };
  for (const b of batches) {
    if (runId && b.runId !== runId) continue;
    for (const e of b.events) {
      const d = e.data as any;
      if (e.type.startsWith("reasoning_")) continue;
      if (e.type === "text_delta") {
        text = (text ?? "") + d.delta;
        continue;
      }
      flush();
      if (e.type === "message_saved") out.push(`message_saved:${d.role}`);
      else if (e.type === "tool_started" || e.type === "tool_finished") out.push(`${e.type}:${d.name}`);
      else if (e.type === "sources_used") out.push(`sources_used:${d.items.map((s: { id: string }) => s.id).join(",")}`);
      else if (e.type === "queue_updated") out.push(`queue_updated:${d.items.map((q: { kind: string; text: string }) => `${q.kind}=${q.text}`).join(",")}`);
      else out.push(e.type);
    }
  }
  flush();
  return out;
}

const DONE = (text = "好的") => fauxAssistantMessage([fauxText(text)]);

// ---------- 设置 ----------
test("settings：Kumi 缺省（流式文字第一段立即提交、节拍在 pacedModels；工具输出 250ms；上下文保留 2 分钟）与 getter 现读", () => {
  const s = new SessionSettings({ compaction: { reserveTokens: 1000 } });
  assert.deepEqual(s.settings.progress, { partialIntervalMs: 0, outputIntervalMs: 250 });
  assert.equal(s.settings.contextRetentionMs, KUMI_CONTEXT_RETENTION_MS);
  assert.equal(KUMI_CONTEXT_RETENTION_MS, 120_000);
  assert.deepEqual(s.settings.compaction, { reserveTokens: 1000 });
  s.set({ compaction: { enabled: false }, retry: { maxRetries: 1 } });
  assert.deepEqual(s.settings.compaction, { enabled: false }, "同一个 settings 对象，改动立即可见");
  assert.deepEqual(s.settings.retry, { maxRetries: 1 });
  s.set({ retry: undefined, progress: { partialIntervalMs: 500 } });
  assert.equal(s.settings.retry, undefined);
  assert.deepEqual(s.settings.progress, { partialIntervalMs: 500, outputIntervalMs: 250 });
  assert.equal(kumiHarnessSettings().stream, undefined);
});

// ---------- 复用 ----------
test("同一会话复用一个 Harness：再次 open / 并发 open 返回同一个；关了重开状态一致、所有权换一代", async () => {
  const t = makeHost("inst-a");
  const address = newAddress();
  const [a, b] = await Promise.all([t.host.open(address), t.host.open(address)]);
  assert.equal(a, b, "并发 open 合成一次");
  assert.equal(await t.host.open(address), a, "已开着就复用");
  assert.equal(t.host.size, 1);
  assert.equal(t.setups(), 1);
  assert.equal(a.lease.epoch, 1);

  t.faux.setResponses([DONE("第一轮")]);
  const sub = await a.submit({ content: "你好", runId: "run_1" });
  assert.equal((await sub.wait()).status, "done");
  const before = visibleKinds(await allEntries(a));
  assert.deepEqual(before, ["pi.user", "pi.assistant"]);

  await t.host.close(address.sessionId);
  assert.equal(a.closed, "closed");
  assert.equal(t.host.size, 0);
  await assert.rejects(a.submit({ content: "还在吗", runId: "run_x" }), (e: unknown) => e instanceof H.SessionClosedError);
  assert.equal((await own.sessionOwner(address.sessionId))!.leaseUntil, 0, "关闭时释放所有权");

  const c = await t.host.open(address);
  assert.notEqual(c, a);
  assert.equal(c.lease.epoch, 2);
  assert.deepEqual(visibleKinds(await allEntries(c)), before, "重开回放出同样的记录");
  t.faux.setResponses([DONE("第二轮")]);
  assert.equal((await (await c.submit({ content: "接着聊", runId: "run_2" })).wait()).status, "done");
  assert.deepEqual(visibleKinds(await allEntries(c)), [...before, "pi.user", "pi.assistant"]);
  await t.host.closeAll();
  assert.deepEqual(t.reports, []);
});

// ---------- 两个实例抢同一会话 ----------
test("两个宿主抢同一会话：只有一个拿到并能运行，另一个得到 SessionBusyError", async () => {
  const A = makeHost("inst-a");
  const B = makeHost("inst-b");
  const address = newAddress();
  const results = await Promise.allSettled([A.host.open(address), B.host.open(address)]);
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  assert.equal(won.length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(lost.length, 1);
  assert.ok(lost[0].reason instanceof H.SessionBusyError, String(lost[0].reason));
  assert.equal((lost[0].reason as InstanceType<typeof H.SessionBusyError>).code, "session_busy");

  const winner = results[0].status === "fulfilled" ? A : B;
  const loser = winner === A ? B : A;
  const s = (won[0] as PromiseFulfilledResult<HostedSession>).value;
  winner.faux.setResponses([DONE()]);
  assert.equal((await (await s.submit({ content: "你好", runId: "run_1" })).wait()).status, "done");
  assert.equal(loser.host.size, 0);
  await assert.rejects(loser.host.open(address), (e: unknown) => e instanceof H.SessionBusyError, "租约有效期间一直拿不到");

  // 释放后另一个立即可以拿到，看到同样的记录
  await winner.host.close(address.sessionId);
  const s2 = await loser.host.open(address);
  assert.deepEqual(visibleKinds(await allEntries(s2)), ["pi.user", "pi.assistant"]);
  await loser.host.closeAll();
});

test("答完就交出：closeIfIdle 只关空闲的会话（运行中不关），关掉后另一个实例立即拿到", async () => {
  const A = makeHost("inst-idle-a");
  const B = makeHost("inst-idle-b");
  const address = newAddress();
  const s = await A.host.open(address);
  A.faux.setResponses([DONE()]);
  const sub = await s.submit({ content: "你好", runId: "run_idle" });
  assert.equal(await A.host.closeIfIdle(address.sessionId), false, "运行中不关");
  assert.equal((await sub.wait()).status, "done");
  assert.equal(await A.host.closeIfIdle(address.sessionId), true, "答完空闲就关");
  assert.equal(A.host.size, 0);
  const s2 = await B.host.open(address);
  assert.deepEqual(visibleKinds(await allEntries(s2)), ["pi.user", "pi.assistant"]);
  await B.host.closeAll();
});

// ---------- 被接管 ----------
test("被接管：续租发现所有权丢失（onLost）→ 旧宿主自动关闭该会话", async () => {
  const A = makeHost("inst-a", { leaseMs: 150 });
  const B = makeHost("inst-b");
  const address = newAddress();
  const a = await A.host.open(address);
  await sleep(200); // A 的租约过期（心跳没续）
  const b = await B.host.open(address);
  assert.equal(b.lease.epoch, 2);
  const r = await own.renewHeldLeases("inst-a");
  assert.equal(r.lost.length, 1);
  await until(() => A.closed.length > 0, "A 关闭");
  assert.equal(a.closed, "lost");
  assert.deepEqual(A.closed, [[address.sessionId, "lost"]]);
  assert.equal(A.host.get(address.sessionId), undefined);
  await assert.rejects(a.submit({ content: "x", runId: "r" }), (e: unknown) => e instanceof H.SessionClosedError && /接管/.test(e.message));
  assert.equal((await own.sessionOwner(address.sessionId))!.ownerInstance, "inst-b", "旧宿主关闭时没有去动新所有者的租约");

  B.faux.setResponses([DONE()]);
  assert.equal((await (await b.submit({ content: "你好", runId: "run_b" })).wait()).status, "done");
  await B.host.closeAll();
  await A.host.closeAll();
});

test("被接管：旧宿主的下一次提交被 fencing 拒绝 → 自动关闭，记录里没有它的写入", async () => {
  const A = makeHost("inst-a", { leaseMs: 150 });
  const B = makeHost("inst-b");
  const address = newAddress();
  const a = await A.host.open(address);
  A.faux.setResponses([DONE("A 的回答")]);
  assert.equal((await (await a.submit({ content: "第一句", runId: "run_a1" })).wait()).status, "done");
  await sleep(200);
  const b = await B.host.open(address);

  await assert.rejects(a.submit({ content: "A 又来一句", runId: "run_a2" }), (e: unknown) => e instanceof SessionFencedError);
  await until(() => a.closed !== null, "A 关闭");
  assert.equal(a.closed, "lost");
  assert.equal(A.host.size, 0);

  B.faux.setResponses([DONE("B 的回答")]);
  assert.equal((await (await b.submit({ content: "B 接着", runId: "run_b1" })).wait()).status, "done");
  const texts = (await allEntries(b)).filter((e) => e.kind === "pi.user").map((e) => JSON.stringify(e.model));
  assert.equal(texts.length, 2);
  assert.ok(!texts.some((t) => t.includes("A 又来一句")), "被拒的提交没落库");
  await B.host.closeAll();
  await A.host.closeAll();
});

// ---------- 事件 ----------
test("事件序列：带运行号的映射事件、运行起止、出处 sources_used；排队的 followUp 带正文、归到它自己的运行号", async () => {
  const t = makeHost("inst-a");
  const s = await t.host.open(newAddress());
  t.faux.setResponses([
    fauxAssistantMessage([fauxText("我查一下。"), fauxToolCall("read_reference", { id: "as_1" }, { id: "c1" })], { stopReason: "toolUse" }),
    DONE("查到了。"),
  ]);
  const sub = await s.submit({ content: "看看报表", runId: "run_1" });
  assert.equal(sub.runId, "run_1");
  assert.equal((await sub.wait()).status, "done");
  await until(() => t.boundaries.some((b) => b.type === "run_end"), "run_end");
  await until(() => normalize(t.events).some((x) => x.startsWith("sources_used")), "sources_used");

  assert.deepEqual(
    normalize(t.events).filter((x) => !x.startsWith("sources_used")),
    [
      "message_saved:user", "turn_started", "assistant_started", "text_delta:我查一下。", "message_saved:assistant",
      "tool_started:read_reference", "tool_finished:read_reference", "message_saved:toolResult",
      "turn_started", "assistant_started", "text_delta:查到了。", "message_saved:assistant",
    ],
  );
  assert.ok(normalize(t.events).includes("sources_used:as_1"));
  assert.ok(t.events.every((b) => b.runId === "run_1" && b.sessionId === s.sessionId), "都归到 run_1：" + JSON.stringify(t.events.map((b) => [b.runId, b.events.map((e) => e.type)])));
  assert.deepEqual(t.boundaries.map((b) => `${b.type}:${b.runId}`), ["run_start:run_1", "run_end:run_1"]);
  const saved = t.events.flatMap((b) => b.events).filter((e) => e.type === "message_saved");
  assert.ok(saved.every((e) => e.data.runId === "run_1"), "message_saved.runId 是运行号");

  // 运行中排一条 followUp：queue_updated 带正文；followUp 自己的运行用它的运行号
  t.events.length = 0;
  t.boundaries.length = 0;
  t.gate.open = false;
  t.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("slow", {}, { id: "s1" })], { stopReason: "toolUse" }),
    DONE("慢的好了"),
    DONE("第二条也好了"),
  ]);
  const first = await s.submit({ content: "跑个慢的", runId: "run_2" });
  await t.gate.reached.promise;
  const second = await s.submit({ content: "顺便再问一句", runId: "run_3", whenBusy: "followUp" });
  await until(() => normalize(t.events).some((x) => x === "queue_updated:followUp=顺便再问一句"), "queue_updated 带正文");
  t.gate.open = true;
  assert.equal((await first.wait()).status, "done");
  assert.equal((await second.wait()).status, "done");
  await until(() => t.boundaries.filter((b) => b.type === "run_end").length >= 2, "两次 run_end");
  assert.deepEqual(t.boundaries.map((b) => `${b.type}:${b.runId}`), ["run_start:run_2", "run_end:run_2", "run_start:run_3", "run_end:run_3"]);
  assert.deepEqual(normalize(t.events, "run_3"), ["message_saved:user", "turn_started", "assistant_started", "text_delta:第二条也好了", "message_saved:assistant"]);
  assert.ok(normalize(t.events, "run_2").includes("tool_finished:slow"));
  await t.host.closeAll();
  assert.deepEqual(t.reports, []);
});

// ---------- 按需工具复位 ----------
test("按需加载的工具只在本次运行有效：load_mcp_tools 加载后能调，运行结束复位到初始工具集，下一次运行首个请求不带它", async () => {
  const t = makeHost("inst-a");
  const s = await t.host.open(newAddress());
  const names = (ts: readonly { name: string }[]) => ts.map((x) => x.name);
  assert.deepEqual(names((await s.root.agent(cc)).tools), names(t.initialTools));
  assert.ok(!names(t.initialTools).includes("mcp_srv00001_tool0001"));

  const offered: string[][] = [];
  /** 按序重放 system 消息得到这次请求提供的工具（pi-ai SystemMessage 的 toolsAdded / toolsRemoved） */
  const offeredTools = (messages: Message[]) => {
    const set = new Set<string>();
    for (const m of messages as { role: string; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] }[]) {
      if (m.role !== "system") continue;
      for (const x of m.toolsAdded ?? []) set.add(x.name);
      for (const x of m.toolsRemoved ?? []) set.delete(x.name);
    }
    return [...set];
  };
  t.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("load_mcp_tools", { server: "Srv" }, { id: "l1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("mcp_srv00001_tool0001", {}, { id: "m1" })], { stopReason: "toolUse" }),
    DONE("查到了"),
  ]);
  assert.equal((await (await s.submit({ content: "用 Srv 查一下", runId: "run_1" })).wait()).status, "done");
  assert.equal(t.counters.mcpRuns, 1, "运行内加载后能调");
  const results = (await allEntries(s)).filter((e) => ToolResultEntry.is(e)).map((e) => e.model![0] as { isError: boolean });
  assert.deepEqual(results.map((r) => r.isError), [false, false]);
  assert.deepEqual(names((await s.root.agent(cc)).tools), names(t.initialTools), "运行结束复位");

  // 下一次运行：模型请求里提供的工具是初始集
  t.faux.setResponses([
    (context: { messages: Message[] }) => (offered.push(offeredTools(context.messages)), DONE("好")),
  ]);
  assert.equal((await (await s.submit({ content: "再来", runId: "run_2" })).wait()).status, "done");
  assert.equal(offered.length, 1);
  assert.ok(!offered[0].includes("mcp_srv00001_tool0001"), JSON.stringify(offered[0]));
  assert.deepEqual([...offered[0]].sort(), names(t.initialTools).sort());

  // 没调 wait 也会在 run_end 时复位
  t.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("load_mcp_tools", { server: "Srv" }, { id: "l2" })], { stopReason: "toolUse" }),
    DONE("加载好了"),
  ]);
  t.boundaries.length = 0;
  await s.submit({ content: "只加载", runId: "run_3" });
  await until(() => t.boundaries.some((b) => b.type === "run_end"), "run_end");
  await until(async () => names((await s.root.agent(cc)).tools).join() === names(t.initialTools).join(), "run_end 后复位");
  await t.host.closeAll();
  assert.deepEqual(t.reports, []);
});

test("运行之间留着已加载的按需工具（keepLoaded）：运行结束不撤、下次运行不重新加载；这次运行不可用或超上限时撤掉", async () => {
  const t = makeHost("inst-a");
  const s = await t.host.open(newAddress());
  const names = (ts: readonly { name: string }[]) => ts.map((x) => x.name);
  const { keepLoadedTools } = await import("../server/engine/durable/kumi-run");
  const keep = keepLoadedTools(t.toolsExt, t.tc)!;
  assert.deepEqual([...keep.tools.keys()], ["mcp_srv00001_tool0001"], "只留按需加载分组里的工具");
  s.setInitialTools(t.initialTools, keep);
  const removals = (messages: Message[]) => (messages as { role: string; toolsRemoved?: unknown[] }[]).filter((m) => m.role === "system" && m.toolsRemoved?.length).length;
  const offered = (messages: Message[]) => {
    const set = new Set<string>();
    for (const m of messages as { role: string; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] }[]) {
      if (m.role !== "system") continue;
      for (const x of m.toolsAdded ?? []) set.add(x.name);
      for (const x of m.toolsRemoved ?? []) set.delete(x.name);
    }
    return [...set];
  };
  t.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("load_mcp_tools", { server: "Srv" }, { id: "l1" })], { stopReason: "toolUse" }),
    DONE("加载好了"),
  ]);
  assert.equal((await (await s.submit({ content: "加载 Srv", runId: "run_k1" })).wait()).status, "done");
  assert.deepEqual(names((await s.root.agent(cc)).tools), [...names(t.initialTools), "mcp_srv00001_tool0001"], "运行结束不撤");

  // 下一次运行：直接能调，请求里没有撤工具的系统消息
  const seen: Message[][] = [];
  t.faux.setResponses([
    (context: { messages: Message[] }) => (seen.push(context.messages), fauxAssistantMessage([fauxToolCall("mcp_srv00001_tool0001", {}, { id: "m1" })], { stopReason: "toolUse" })),
    DONE("查到了"),
  ]);
  assert.equal((await (await s.submit({ content: "查一下", runId: "run_k2" })).wait()).status, "done");
  assert.equal(t.counters.mcpRuns, 1);
  assert.ok(offered(seen[0]).includes("mcp_srv00001_tool0001"));
  assert.equal(removals(seen[0]), 0, "没有 tool_removal");

  // 这次运行发起人不能用它（不在可留名单里）：开始时撤掉
  s.setInitialTools(t.initialTools, { tools: new Map(), limit: 128 });
  const seen2: Message[][] = [];
  t.faux.setResponses([(context: { messages: Message[] }) => (seen2.push(context.messages), DONE("好"))]);
  assert.equal((await (await s.submit({ content: "再来", runId: "run_k3" })).wait()).status, "done");
  assert.ok(!offered(seen2[0]).includes("mcp_srv00001_tool0001"));
  assert.deepEqual(names((await s.root.agent(cc)).tools), names(t.initialTools));

  // 超上限：不留
  s.setInitialTools(t.initialTools, keep);
  t.faux.setResponses([fauxAssistantMessage([fauxToolCall("load_mcp_tools", { server: "Srv" }, { id: "l2" })], { stopReason: "toolUse" }), DONE("加载好了")]);
  assert.equal((await (await s.submit({ content: "加载 Srv", runId: "run_k4" })).wait()).status, "done");
  assert.ok(names((await s.root.agent(cc)).tools).includes("mcp_srv00001_tool0001"));
  s.setInitialTools(t.initialTools, { tools: keep.tools, limit: t.initialTools.length });
  await s.resetTools();
  assert.deepEqual(names((await s.root.agent(cc)).tools), names(t.initialTools));
  await t.host.closeAll();
  assert.deepEqual(t.reports, []);
});

// ---------- LRU / 空闲 / 重开 resume ----------
test("LRU：超过上限关最久没用的空闲会话并释放所有权；空闲回收；关掉后重开 resume 接着跑没跑完的运行", async () => {
  let clock = 1_000_000;
  const t = makeHost("inst-a", { maxOpen: 2, idleMs: 60_000, now: () => clock });
  const [a1, a2, a3] = [newAddress(), newAddress(), newAddress()];
  const s1 = await t.host.open(a1);
  t.faux.setResponses([DONE("一")]);
  await (await s1.submit({ content: "一", runId: "r1" })).wait();
  clock += 10;
  await t.host.open(a2);
  clock += 10;
  await t.host.open(a1); // 用一次：a2 变成最久没用
  clock += 10;
  await t.host.open(a3);
  assert.equal(t.host.size, 2);
  assert.equal(t.host.get(a2.sessionId), undefined, "a2 被驱逐");
  assert.ok(t.host.get(a1.sessionId));
  assert.deepEqual(t.closed, [[a2.sessionId, "evicted"]]);
  const other = makeHost("inst-b");
  await (await other.host.open(a2)).root.agent(cc); // 驱逐时释放了所有权，别的实例立即能拿
  await other.host.closeAll();

  // 空闲回收：还在跑的不关
  t.gate.open = false;
  t.faux.setResponses([fauxAssistantMessage([fauxToolCall("slow", {}, { id: "s1" })], { stopReason: "toolUse" }), DONE("慢的好了")]);
  const s3 = t.host.get(a3.sessionId)!;
  const subId = (await s3.submit({ content: "跑个慢的", runId: "r_slow" })).id;
  await t.gate.reached.promise;
  clock += 120_000;
  assert.equal(await t.host.closeIdle(), 1, "只关空闲的 a1");
  assert.equal(t.host.get(a1.sessionId), undefined);
  assert.ok(t.host.get(a3.sessionId), "运行中的 a3 不关");

  // 运行中关掉（模拟进程退出）→ 重开 resume：safe 工具重跑后运行完成
  await t.host.close(a3.sessionId);
  assert.equal(t.counters.slowRuns, 1);
  t.gate.open = true;
  t.faux.setResponses([DONE("慢的好了")]);
  t.events.length = 0;
  t.boundaries.length = 0;
  const reopened = await t.host.open(a3);
  const sub = await reopened.submission(subId);
  assert.ok(sub);
  assert.equal((await sub!.wait()).status, "done");
  await until(() => t.boundaries.some((b) => b.type === "run_end"), "恢复的运行结束");
  assert.deepEqual(t.boundaries.map((b) => `${b.type}:${b.runId}`), [`run_end:resolved:${subId}`], "恢复的运行号由 resolveRunId 给出");
  assert.ok(t.events.length > 0 && t.events.every((b) => b.runId === `resolved:${subId}`), JSON.stringify(t.events.map((b) => b.runId)));
  assert.ok(normalize(t.events).includes("tool_finished:slow"));
  assert.equal(t.counters.slowRuns, 2, "safe 工具恢复后重跑");
  const kinds = visibleKinds(await allEntries(reopened));
  assert.deepEqual(kinds, ["pi.user", "pi.assistant", "pi.tool-result", "pi.assistant"]);
  await t.host.closeAll();
});

// ---------- 运行时审查（fix/runtime-review）：回收与重新打开的竞态、使用计数、重开等旧会话关完 ----------

test("竞态：closeIfIdle 判空闲（await busy）期间会话被 open 复用 → 不关，复用方照常提交（审查第 1 条）", async () => {
  const t = makeHost("inst-race-reuse");
  const address = newAddress();
  await t.host.open(address);
  const closing = t.host.closeIfIdle(address.sessionId);
  const s = await t.host.open(address);
  assert.equal(await closing, false, "判空闲期间被重新拿去用：不关");
  assert.equal(s.closed, null);
  t.faux.setResponses([DONE()]);
  assert.equal((await (await s.submit({ content: "在吗", runId: "run_race" })).wait()).status, "done");
  await t.host.closeAll();
});

test("使用计数：use() 持有到 release，期间 closeIfIdle / closeIdle / 驱逐都跳过；新打开的会话不被自己这次 open 的驱逐关掉（审查第 1 条）", async () => {
  let clock = 2_000_000;
  const t = makeHost("inst-hold", { maxOpen: 1, idleMs: 1000, now: () => clock });
  const a = newAddress();
  const b = newAddress();
  const u = await t.host.use(a);
  assert.equal(u.created, true);
  assert.equal(await t.host.closeIfIdle(a.sessionId), false, "持有中不关");
  clock += 5000;
  assert.equal(await t.host.closeIdle(), 0, "持有中不做空闲回收");
  const sb = await t.host.open(b);
  assert.ok(t.host.get(a.sessionId), "持有中不驱逐");
  assert.equal(sb.closed, null, "刚打开的会话不被同一次 open 的驱逐关掉");
  u.release();
  u.release(); // 重复 release 无害
  assert.equal(await t.host.closeIfIdle(a.sessionId), true, "release 后空闲就关");
  await t.host.closeAll();
});

test("created：并发 use 只有发起打开的那一个 created；已开着的复用 created = false（审查第 6 条）", async () => {
  const t = makeHost("inst-created");
  const a = newAddress();
  const [x, y] = await Promise.all([t.host.use(a), t.host.use(a)]);
  assert.equal(x.session, y.session);
  assert.deepEqual([x.created, y.created].sort(), [false, true]);
  const z = await t.host.use(a);
  assert.equal(z.created, false);
  for (const u of [x, y, z]) u.release();
  await t.host.closeAll();
});

test("正在关闭的会话被重开：等旧会话关完才建新写者，新写者借到共享回放状态（审查第 8 条）", async () => {
  const t = makeHost("inst-reopen-closing");
  const a = newAddress();
  const s1 = await t.host.open(a);
  t.faux.setResponses([DONE("一")]);
  await (await s1.submit({ content: "一", runId: "run_c1" })).wait();
  // 旧会话关得慢（在途提交 / 任务收尾）：Harness.close 推迟 200ms
  const origClose = s1.harness.close.bind(s1.harness);
  (s1.harness as { close: typeof origClose }).close = async (c) => {
    await sleep(200);
    return origClose(c);
  };
  const closing = t.host.close(a.sessionId);
  const s2 = await t.host.open(a);
  await closing;
  assert.notEqual(s2, s1);
  assert.equal(s1.closed, "closed");
  assert.equal(peekSessionState(a)?.writer, s2.storage, "旧写者先还回共享状态，新写者再借走");
  t.faux.setResponses([DONE("二")]);
  assert.equal((await (await s2.submit({ content: "二", runId: "run_c2" })).wait()).status, "done");
  assert.equal(s2.storage.fencedError, null);
  await t.host.closeAll();
});

test("存储标失效（插入失败、追平重试后仍失败）→ 宿主关掉会话，重开从库重放后照常（审查第 7 条）", async () => {
  const { DurableDbStorage } = await import("../server/engine/durable/storage");
  const t = makeHost("inst-failed-storage");
  const address = newAddress();
  const s = await t.host.open(address);
  t.faux.setResponses([DONE("一")]);
  await (await s.submit({ content: "一", runId: "run_f1" })).wait();
  DurableDbStorage._setInsertFaultForTests(async () => {
    throw new Error("数据库不可用");
  });
  try {
    await assert.rejects(s.root.commit(async (tx) => void (await tx.doc(X.KumiSourcesDoc, s.root.id)).items.push({ id: "x" } as never), cc));
    await until(() => s.closed !== null, "失效的会话被关掉");
  } finally {
    DurableDbStorage._setInsertFaultForTests(null);
  }
  assert.equal(t.host.get(address.sessionId), undefined);
  const s2 = await t.host.open(address);
  assert.deepEqual(visibleKinds(await allEntries(s2)), ["pi.user", "pi.assistant"]);
  t.faux.setResponses([DONE("二")]);
  assert.equal((await (await s2.submit({ content: "二", runId: "run_f2" })).wait()).status, "done");
  await t.host.closeAll();
});
