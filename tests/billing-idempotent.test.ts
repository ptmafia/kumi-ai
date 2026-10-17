/**
 * 计费不会重复扣（发布门槛表 L 类；计划 2026-10-13-reliability-coherence-share-trust G2）：
 *   L01 一次模型响应：usage_events 一行、credit_ledger 扣减合计等于这一行的积分；
 *   L02 运行中 kill -9 后续跑：已完成的响应不再记第二行，重发的那一次只记一次；运行行的积分 / tokens 含被杀前已记的部分；
 *   L03 计费幂等：同一个幂等键（<runId>:<会话轨道>:g|cmp:<记录里已定上下文的哈希>，generation-params.ts meterKeyFor）写两次——
 *       先后、同时——只记一行、只扣一次；provider 层重放同一轮（同一上下文）只记一次，下一轮照常记；同一运行两次压缩、
 *       压缩后条数回落到早先值的请求都照常记（计费审查 I-1）；
 *   L04 上游第一次 503（服务繁忙）、自动重试第二次成功：只记返回了用量的那一次。
 * 上游是本地假服务，不调真实模型、不读 .env。sqlite 与 pg（TEST_DB=pg）都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { findRow, findRows, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";
import { startScriptedChat, startCountingTool, seedCrashScenario } from "./helpers/durable-crash.ts";
import { WAIT_CAP_MS, waitUntil } from "./helpers/load.ts";

await setupTestDb("billing-idempotent");

// ---- 假上游（Kumi 模型的 DeepSeek）：OpenAI 兼容流式；busy > 0 时先回 503 ----
let busy = 0;
let requests = 0;
const usage = { prompt_tokens: 3000, completion_tokens: 200 };
const sse = (body: any) => {
  const chunk = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
  const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: body.model };
  return (
    chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "好的" }, finish_reason: null }] }) +
    chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
    chunk({ ...base, choices: [], usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }) +
    "data: [DONE]\n\n"
  );
};
const upstream: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  requests++;
  if (busy > 0) {
    busy--;
    res.writeHead(503, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: { message: "server_busy: overloaded, please retry" } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(sse(body));
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
process.env.KUMI_MODEL_KEY_DEEPSEEK = "sk-test-platform-deepseek-idem";
const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
_setUpstreamBaseUrlForTests("deepseek", `${origin}/v1`);

const children: ChildProcess[] = [];
after(async () => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  _setUpstreamBaseUrlForTests("deepseek", undefined);
  delete process.env.KUMI_MODEL_KEY_DEEPSEEK;
  await new Promise<void>((r) => {
    upstream.closeAllConnections();
    upstream.close(() => r());
  });
  await teardownTestDb();
});

const { workspaceModels } = await import("../server/engine/models.ts");
const { ensureKumiConnection } = await import("../server/billing/kumi-provider.ts");
const C = await import("../server/billing/credits.ts");
const meter = await import("../server/billing/meter.ts");
const { MANAGED_MODELS } = await import("../shared/billing/models.ts");
import type { Context } from "../server/store.ts";

await meter.syncModelPrices();
const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_idem", userId: "u_idem" });
const owner: Context = { ...ctx, trusted: true };
const S = await import("../server/billing/subscriptions.ts");
await S.insertInitialRows({ id: workspaceId, createdAt: Date.now() }, "zh", "free");
await C.ensurePeriod(workspaceId);
const now = Date.now();
await updateRows("credit_balances", { workspaceId }, { periodStart: now - 86_400_000, periodEnd: now + 20 * 86_400_000, included: 1_000_000_000, purchased: 0, overdraftLimit: 0, usedThisPeriod: 0, notified: "{}", pausedAt: null, pausedReason: null });
const kumi = (await ensureKumiConnection(owner))!;
const FLASH = MANAGED_MODELS.find((m) => m.id === "deepseek-flash")!;
const wm = await workspaceModels(workspaceId);
const meterOf = (runId: string) => ({ workspaceId, userId: "u_idem", source: "conversation" as const, runId, agentId: "agt_idem" });
/** 记录里的上下文：用户 / 助手交替（n 条）；ts 不同模拟重放时逐次加的时间戳 */
const ctxOf = (n: number, ts = 1) => ({
  systemPrompt: "你是助手",
  messages: Array.from({ length: n }, (_, i) =>
    i % 2 === 0
      ? { role: "user" as const, content: `第 ${i + 1} 条`, timestamp: ts }
      : { role: "assistant" as const, content: [{ type: "text" as const, text: `第 ${i + 1} 条` }], api: "openai-completions", provider: "kumi", model: "m", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" as const, timestamp: ts },
  ),
});
const SUMMARIZE_SYSTEM = "You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.";
const compactionCtx = (transcript: string) => ({ messages: [{ role: "system", content: SUMMARIZE_SYSTEM, timestamp: Date.now() }, { role: "user" as const, content: [{ type: "text" as const, text: `<conversation>\n${transcript}\n</conversation>` }], timestamp: Date.now() }] });
const used = async () => Number((await findRow<any>("credit_balances", { workspaceId })).usedThisPeriod);
const ledgerOf = async (eventId: string) => findRows<any>("credit_ledger", { usageEventId: eventId });
const call = (sid: string, n: number | object, extra: Record<string, unknown> = {}) => {
  const model = wm.models.getModel(kumi.id, FLASH.id)!;
  return wm.models.streamSimple(model, (typeof n === "number" ? ctxOf(n) : n) as never, { sessionId: sid, maxRetries: 0, ...extra } as never).result();
};

test("L01：一次模型响应只扣一次——usage_events 一行，credit_ledger 扣减合计等于这一行的积分", async () => {
  wm.params.set("sid-l01", { meter: meterOf("run_l01") });
  const before = await used();
  const r = await call("sid-l01", 1);
  assert.equal(r.stopReason, "stop", r.errorMessage);
  await wm.params.idle();
  const rows = await findRows<any>("usage_events", { runId: "run_l01" });
  assert.equal(rows.length, 1);
  const credits = Number(rows[0].credits);
  assert.ok(credits > 0, "Kumi 模型记了积分");
  const ledger = await ledgerOf(rows[0].id);
  assert.ok(ledger.length >= 1);
  assert.equal(ledger.reduce((a, l) => a + Number(l.delta), 0), -credits, "流水扣减合计 = 这一行的积分");
  assert.equal((await used()) - before, credits);
  assert.match(rows[0].meterKey, /^run_l01:sid-l01:g:[0-9a-f]+$/);
});

test("L03：同一个幂等键先后写两次、同时写两次，都只记一行、只扣一次；去重命中计数（计费审查 M-5）", async () => {
  const { counterValue } = await import("../server/metrics.ts");
  const dup0 = counterValue("billing_meter_duplicates_total");
  const input = { workspaceId, userId: "u_idem", source: "conversation" as const, runId: "run_l03", providerId: kumi.id, model: FLASH.id, managed: true, usage: { input: 5000, output: 300, cacheRead: 0, cacheWrite: 0 } };
  const before = await used();
  const a = await meter.meterModelUsage({ ...input, meterKey: "run_l03:sid:3" });
  const b = await meter.meterModelUsage({ ...input, meterKey: "run_l03:sid:3" });
  assert.equal(b.duplicate, true);
  assert.equal(b.eventId, a.eventId);
  assert.equal(b.credits, 0);
  const [c, d] = await Promise.all([meter.meterModelUsage({ ...input, meterKey: "run_l03:sid:4" }), meter.meterModelUsage({ ...input, meterKey: "run_l03:sid:4" })]);
  assert.equal([c, d].filter((x) => x.duplicate).length, 1, "同时写：一个记上、一个被唯一键挡下");
  assert.equal(counterValue("billing_meter_duplicates_total") - dup0, 2, "两次去重命中各计一次（kumi_billing_meter_duplicates_total）");
  const rows = await findRows<any>("usage_events", { runId: "run_l03" });
  assert.equal(rows.length, 2);
  assert.equal((await used()) - before, a.credits + (c.duplicate ? d.credits : c.credits), "只扣了两次（两个不同的键）");
  for (const r of rows) assert.equal((await ledgerOf(r.id)).length >= 1, true);
  // 不带键（运行外的调用）照旧每次都记
  await meter.meterModelUsage({ ...input, runId: "run_l03_nokey" });
  await meter.meterModelUsage({ ...input, runId: "run_l03_nokey" });
  assert.equal((await findRows<any>("usage_events", { runId: "run_l03_nokey" })).length, 2);
});

test("L03：provider 层重放同一轮（同一运行、同一会话轨道、同一上下文）只记一次；下一轮照常记", async () => {
  wm.params.set("sid-replay", { meter: meterOf("run_replay") });
  await call("sid-replay", 2);
  await call("sid-replay", ctxOf(2, 999)); // 崩溃恢复后重发的同一轮（时间戳不同）
  await call("sid-replay", 4); // 下一轮（带着上一轮的回答与工具结果）
  await wm.params.idle();
  const rows = await findRows<any>("usage_events", { runId: "run_replay" });
  assert.equal(rows.length, 2, JSON.stringify(rows.map((r) => r.meterKey)));
  assert.equal(new Set(rows.map((r) => r.meterKey)).size, 2);
  for (const r of rows) assert.match(r.meterKey, /^run_replay:sid-replay:g:[0-9a-f]+$/);
  // 子 Agent 轨道是另一个会话 id：同样的上下文长度不算重复
  wm.params.set("sid-replay/lane-child", { meter: meterOf("run_replay") });
  await call("sid-replay/lane-child", 2);
  await wm.params.idle();
  assert.equal((await findRows<any>("usage_events", { runId: "run_replay" })).length, 3);
});

test("L03（计费审查 I-1）：同一运行两次压缩都记；压缩后条数回落到早先值的请求照常记；重放的压缩只记一次", async () => {
  wm.params.set("sid-cmp", { meter: meterOf("run_cmp") });
  const before = await used();
  await call("sid-cmp", 4);
  await call("sid-cmp", compactionCtx("[User]: 第一段"));
  await call("sid-cmp", compactionCtx("[User]: 第一段")); // 崩溃后重发的同一次压缩
  await call("sid-cmp", compactionCtx("[User]: 第一段\n[Assistant]: 第二段")); // 第二次压缩
  // 压缩后：条数回到 4，但内容是摘要 + 新的回答
  const after = ctxOf(4);
  after.messages[0] = { ...(after.messages[0] as any), content: "The conversation history before this point was compacted into the following summary:\n\n<summary>\n前情\n</summary>" };
  after.messages[3] = { ...(after.messages[3] as any), content: [{ type: "text", text: "压缩后的新回答" }] };
  await call("sid-cmp", after);
  await wm.params.idle();
  const rows = await findRows<any>("usage_events", { runId: "run_cmp" });
  const keys = rows.map((r) => r.meterKey);
  assert.equal(rows.length, 4, JSON.stringify(keys));
  assert.equal(keys.filter((k) => /:cmp:/.test(k)).length, 2, "两次压缩各一行");
  assert.equal((await used()) - before, rows.reduce((a, r) => a + Number(r.credits), 0), "每一行都扣了");
});

test("M-4：续跑基线 = runs 行已有值与按 runId 汇总的 usage_events（模型行）的较大值，积分、成本、tokens 都在内", async () => {
  const { resumeUsageBaseline } = await import("../server/engine/durable/kumi-run.ts");
  const input = { workspaceId, userId: "u_idem", source: "conversation" as const, runId: "run_base", providerId: kumi.id, model: FLASH.id, managed: true, usage: { input: 4000, output: 100, cacheRead: 50, cacheWrite: 0 } };
  const a = await meter.meterModelUsage({ ...input, meterKey: "run_base:sid:g:1" });
  const b = await meter.meterModelUsage({ ...input, meterKey: "run_base:sid:g:2" });
  await meter.meterSandboxMinutes({ workspaceId, userId: "u_idem", runId: "run_base", sessionId: "s_base", minutes: 3 }); // 沙箱分钟不进运行行积分
  const base = await resumeUsageBaseline("run_base");
  assert.ok(a.credits > 0);
  assert.equal(base.credits, a.credits + b.credits);
  assert.equal(base.costMicros, a.costMicros + b.costMicros);
  assert.equal(base.input, 8000);
  assert.equal(base.output, 200);
  assert.equal(base.cacheRead, 100);
});

test("L04：上游第一次 503（服务繁忙）、自动重试第二次成功——只记返回了用量的那一次", async () => {
  wm.params.set("sid-busy", { meter: meterOf("run_busy") });
  busy = 1;
  const n0 = requests;
  const r = await call("sid-busy", 1, { maxRetries: 2 });
  assert.equal(r.stopReason, "stop", r.errorMessage);
  assert.equal(requests - n0, 2, "重试了一次");
  await wm.params.idle();
  const rows = await findRows<any>("usage_events", { runId: "run_busy" });
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].inputTokens), usage.prompt_tokens);
});

// ---- L02：真的 kill -9（子进程连同一个库跑引擎，参考 tests/durable-kill9.test.ts） ----
const CHILD = fileURLToPath(new URL("./fixtures/durable-crash-child.ts", import.meta.url));
function startChild(mode: "start" | "restart", cfg: Record<string, unknown>) {
  const env: NodeJS.ProcessEnv = { ...process.env, CRASH_CHILD: JSON.stringify(cfg), INSTANCE_ID: "idem-instance" };
  delete env.NODE_TEST_CONTEXT;
  const proc = spawn(process.execPath, ["--import", "tsx", CHILD, mode], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(proc);
  let err = "";
  proc.stderr!.on("data", (d) => (err += String(d)));
  const lines: any[] = [];
  createInterface({ input: proc.stdout! }).on("line", (l) => {
    try {
      lines.push(JSON.parse(l));
    } catch {
      /* 不是 JSON */
    }
  });
  const exited = new Promise<number | null>((r) => proc.on("exit", (code) => r(code)));
  return {
    proc,
    exited,
    stderr: () => err,
    async next(pred: (m: any) => boolean, timeoutMs = WAIT_CAP_MS) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = lines.find(pred);
        if (hit) return hit;
        if (proc.exitCode !== null || proc.signalCode !== null) throw new Error(`子进程（${mode}）已退出：${proc.exitCode}\n${err.slice(-3000)}`);
        if (Date.now() > deadline) throw new Error(`等子进程（${mode}）输出超时\n${err.slice(-3000)}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
  };
}

test("L02：运行中 kill -9、重启续跑——已完成的响应不记第二行，续跑重发的那一次只记一次", async () => {
  // 第 1 次请求：调工具（完成、已持久化）；第 2 次：挂住（被杀）；重启后第 3 次：回答
  let hang = false;
  const chat = await startScriptedChat((r) => (r.n === 1 ? { type: "tool" } : hang ? { type: "hang" } : { type: "text", text: "续跑完成" }));
  const tool = await startCountingTool();
  try {
    const seeded = await seedCrashScenario(ctx, { chatBase: chat.base, toolUrl: tool.url, approval: false, label: "idem-l02" });
    const cfg = { workspaceId, userId: ctx.userId, agentId: seeded.agentId, sessionId: seeded.sessionId };
    hang = true;
    const a = startChild("start", cfg);
    const { started: runId } = await a.next((m) => m.started);
    // 等条件不等时长（上限 WAIT_CAP_MS 只是兜底）：满载时子进程现编译、第 2 次请求到达都可能远超以前的 60 秒 / 5 秒
    await chat.waitFor(2);
    // 第 1 次的计量是异步写的：等它落库再杀
    await waitUntil(async () => ((await findRows<any>("usage_events", { runId })).length >= 1 ? true : undefined), "第 1 次响应的计量落库");
    a.proc.kill("SIGKILL");
    await a.exited;
    hang = false;
    const before = await findRows<any>("usage_events", { runId });
    assert.equal(before.length, 1, "被杀前：第 1 次响应记了一行");
    const b = startChild("restart", { ...cfg, runId });
    await b.next((m) => "resumed" in m);
    await b.next((m) => m.settled === runId);
    assert.equal(await b.exited, 0, b.stderr().slice(-2000));
    assert.equal((await findRow<any>("runs", { id: runId })).status, "completed");
    const rows = await findRows<any>("usage_events", { runId });
    const keys = rows.map((r) => r.meterKey);
    assert.equal(new Set(keys).size, keys.length, "没有重复的幂等键");
    // 第 1 次（工具调用）+ 续跑重发的那一次（回答）；挂住被杀的那次没返回用量，不记
    assert.equal(rows.length, 2, JSON.stringify(keys));
    assert.ok(rows.some((r) => r.id === before[0].id), "被杀前那一行原样保留");
    // 计费审查 M-4：运行行的积分 / tokens 以被杀前已记的为基线，不只算恢复后部分
    const run = await findRow<any>("runs", { id: runId });
    const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k]), 0);
    assert.equal(Number(run.credits), sum("credits"), "runs.credits = 按 runId 汇总的 usage_events");
    assert.equal(Number(run.inputTokens), sum("inputTokens"), "runs.inputTokens 含被杀前那次请求");
    assert.equal(Number(run.outputTokens), sum("outputTokens"));
  } finally {
    await chat.close();
    await tool.close();
  }
});
