/**
 * 计费 B3「积分池」接到运行上（计划 B3；设计 3.4、3.5）：Kumi 模型（上游是本地脚本化的假模型，不调真实模型）——
 *   - 透支到线：第 3 轮的扣减透支用光 → 第 4 轮是不带工具的收尾轮，运行正常结束、run_notice 是「积分已用完……」，收尾轮也记账；
 *   - 余额为 0：会话发送、API Key 都 402 credits_exhausted；自带 Key 的 Agent 照常；
 *   - 不经 harness 的三处：标题静默保留临时名、起草 402、评判 402；评估任务记「积分已用完」并跳过剩下的用例；
 *     评估运行透支用光时不进收尾轮，直接停（CREDITS_STOP_REASON）；
 *   - 自动规则「请 Agent 分析」：积分用完时跳过（规则照常检查与通知）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { countRows, eventsOfRun, findRow, findRows, setupTestDb, stopInflightRuns, teardownTestDb, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("billing-credits-run");
const model = await startScriptedModel();
const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
_setUpstreamBaseUrlForTests("deepseek", model.base);
// 建工作空间的那一刻平台配着 DeepSeek：工作空间有「Kumi 模型」连接
process.env.KUMI_MODEL_KEY_DEEPSEEK = "sk-test-platform-deepseek-b3";
const app = await startApp();
const evals = await import("../server/evals/service");
const stopEvals = evals.startEvalRunner();
after(async () => {
  stopEvals();
  await stopInflightRuns();
  await app.close();
  await model.close();
  _setUpstreamBaseUrlForTests("deepseek", undefined);
  delete process.env.KUMI_MODEL_KEY_DEEPSEEK;
  await teardownTestDb();
});

const meter = await import("../server/billing/meter.ts");
const C = await import("../server/billing/credits.ts");
const S = await import("../server/billing/subscriptions.ts");
const { MANAGED_MODELS } = await import("../shared/billing/models.ts");
const { creditsMilliFromCost } = await import("../shared/billing/credits.ts");
const { NOTICE_FINAL_CREDITS, CREDITS_STOP_REASON } = await import("../shared/run-guard.ts");
const { authorize, resource } = await import("../server/store.ts");
await meter.syncModelPrices();

const FLASH = MANAGED_MODELS.find((m) => m.id === "deepseek-flash")!;
const UP = FLASH.upstreamModel;
const owner = (await app.request("/bootstrap")).body.user as { id: string };
const ctx = await authorize(owner.id, app.workspace);
const kumi = ((await app.request("/bootstrap")).body.resources as any[]).find((r) => r.kind === "provider" && r.data?.protocol === "kumi");
assert.ok(kumi, "工作空间有 Kumi 模型连接");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const calc = await created("tool", "计算器", {
  description: "计算器：两数运算",
  type: "builtin",
  builtin: "calculator",
  url: "",
  method: "POST",
  schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" }, operation: { type: "string" } }, required: ["a", "b", "operation"] },
  headers: {},
  approval: false,
  enabled: true,
});
const agent = await created("agent", "分析师", { prompt: "你是助手", providerId: kumi.id, model: FLASH.id, toolIds: [calc.id], memoryEnabled: false, status: "draft" });
const byokProvider = await created("provider", "自带 Key", { protocol: "openai", baseUrl: model.base, model: UP, contextWindow: 32000, maxRetries: 0 }, "k");
const byokAgent = await created("agent", "自带 Key 的", { prompt: "你是助手", providerId: byokProvider.id, model: UP, toolIds: [], memoryEnabled: false, status: "draft" });

/** 每一轮工具调用报的输入 tokens（不到上下文窗口，不触发压缩），折成毫积分 ROUND；透支额度直接写成 OVER，按 ROUND 排用例 */
const USAGE = 20_000;
const OVER = 1000;
const ROUND = creditsMilliFromCost(meter.costMicros(FLASH.id, { input: USAGE, output: 3, cacheRead: 0, cacheWrite: 0 }, Date.now()));
const toolNamed = (i: ScriptInput, word: string) => i.toolDefs.find((d: any) => String(d.function?.description ?? "").includes(word))?.function?.name as string;
const finalTurn = (i: ScriptInput) => i.toolChoice === "none" || (i.toolChoice as { type?: string } | undefined)?.type === "none";
let seq = 0;
model.setScript(UP, (i) => {
  if (i.lastUser.includes("标题") || i.system.includes("标题") || i.system.includes("titles")) return { text: "季度复盘", usage: 1, outputTokens: 1 };
  if (finalTurn(i)) return { text: "总结：已经算了三次，结果都是 3。", usage: 20 };
  if (i.lastUser.includes("简单")) return { text: "好的", usage: 20 };
  // 每轮参数不同：不触发运行保护的重复检测
  return { calls: [{ id: `c${++seq}`, name: toolNamed(i, "计算器"), args: { a: seq, b: 2, operation: "add" } }], usage: USAGE };
});

async function setPlan(plan: string) {
  await updateRows("billing_subscriptions", { workspaceId: app.workspace }, { plan, planVersion: "2026-10", status: "active", pastDueSince: null });
  S.invalidateEntitlements(app.workspace);
}
async function setBalance(included: number, overdraftLimit = 200_000) {
  const now = Date.now();
  await updateRows("credit_balances", { workspaceId: app.workspace }, { periodStart: now - 86_400_000, periodEnd: now + 20 * 86_400_000, monthly: 500_000, included, purchased: 0, overdraftLimit, usedThisPeriod: 0, notified: "{}", pausedAt: null, pausedReason: null });
}
const newSession = async (agentId: string) => {
  const s = await app.request("/sessions", "POST", { agentId });
  assert.equal(s.status, 201, s.text);
  return s.body.id as string;
};

test("透支到线：第 3 轮扣到透支用光 → 第 4 轮是不带工具的收尾轮，运行正常结束、提示「积分已用完」，收尾轮也记账", async () => {
  assert.ok(ROUND > OVER, `一轮的积分要比透支额度大才排得出用例：${ROUND}`);
  await setPlan("free");
  // 第 2 轮后离透支用光还差半轮，第 3 轮越过 −OVER
  await setBalance(Math.floor(2.5 * ROUND) - OVER, OVER);
  const sessionId = await newSession(agent.id);
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "帮我算三次 1 + 2" });
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId);
  assert.equal(run.status, "completed", JSON.stringify(run));
  const row = await findRow<any>("runs", { id: r.body.runId });
  const guard = JSON.parse(row.guard || "{}");
  assert.equal(guard.wrapUp, "credits");
  assert.equal(guard.summarized, true);
  const notices = (await eventsOfRun(r.body.runId, "run_notice")).map((e: any) => JSON.parse(e.data).text);
  assert.ok(notices.includes(NOTICE_FINAL_CREDITS), JSON.stringify(notices));
  // 第 4 轮请求不带工具（tool_choice none），模型照常回答
  const finals = model.bodies.filter((b) => b.tool_choice === "none" || b.tool_choice?.type === "none");
  assert.equal(finals.length, 1);
  // 四次请求都记账（收尾轮也扣）
  const events = await findRows<any>("usage_events", { runId: r.body.runId });
  assert.equal(events.length, 4, JSON.stringify(events.map((e) => [e.inputTokens, e.outputTokens, e.credits])));
  const usage = (await findRows<any>("credit_ledger", { workspaceId: app.workspace, reason: "usage" })).filter((l) => events.some((e) => e.id === l.usageEventId));
  assert.equal(usage.reduce((s, l) => s + Number(l.delta), 0), -events.reduce((s, e) => s + Number(e.credits), 0));
  assert.equal(Number(row.credits), events.reduce((s, e) => s + Number(e.credits), 0));
});

test("余额为 0：会话发送 402 credits_exhausted（不建运行）；API Key 也是 402；自带 Key 的 Agent 照常；状态接口的 available ≤ 0", async () => {
  await setPlan("pro");
  await setBalance(0, 4_000_000);
  const sessionId = await newSession(agent.id);
  const runsBefore = await countRows("runs", {});
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "简单问一句" });
  assert.equal(r.status, 402, r.text);
  assert.equal(r.body.code, "credits_exhausted");
  assert.equal(r.body.details.current, "pro");
  assert.equal(await countRows("runs", {}), runsBefore, "不建运行");
  const en = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "简单问一句" }, { headers: { "x-locale": "en" } });
  assert.match(en.body.error, /used all credits for this month/);
  // 会话不被占住：发送失败后 activeRun 还是空的
  assert.equal((await findRow<any>("sessions", { id: sessionId })).activeRun, null);
  const key = await app.request("/api-keys", "POST", { name: "自动化", agentIds: [] });
  assert.equal(key.status, 201, key.text);
  const res = await fetch(`${app.base}/api/agents/${agent.id}/runs`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.body.key}` }, body: JSON.stringify({ input: "外部调用" }) });
  assert.equal(res.status, 402);
  assert.equal((await res.json()).code, "credits_exhausted");
  // 自带 Key 不受积分影响
  const own = await newSession(byokAgent.id);
  const ok = await app.request(`/sessions/${own}/runs`, "POST", { input: "简单问一句" });
  assert.equal(ok.status, 201, ok.text);
  await app.waitRun(ok.body.runId);
  const st = await app.request("/billing/status");
  assert.equal(st.status, 200, st.text);
  assert.ok(st.body.available <= 0);
});

test("不经 harness 的三处：标题静默保留临时名；起草 402；评判 402", async () => {
  await setPlan("pro");
  await setBalance(0, 4_000_000);
  const sessionId = await newSession(agent.id);
  const provisional = (await findRow<any>("sessions", { id: sessionId })).name;
  const { maybeGenerateTitle } = await import("../server/engine/session-title.ts");
  const warned: unknown[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void warned.push(a);
  try {
    await maybeGenerateTitle(ctx, sessionId, agent.id, "帮我做季度复盘", provisional);
  } finally {
    console.warn = warn;
  }
  await meter.meterIdle();
  assert.equal((await findRow<any>("sessions", { id: sessionId })).name, provisional);
  assert.equal(await countRows("usage_events", { source: "title", sourceRef: sessionId }), 0);
  assert.deepEqual(warned, [], "静默：不记失败");
  const { draftAgent } = await import("../server/engine/agent-draft.ts");
  const prov = await resource(ctx, kumi.id, "provider");
  await assert.rejects(draftAgent(ctx, { description: "帮我写周报" } as any, "zh", { provider: async () => prov }), (e: any) => e.status === 402 && e.code === "credits_exhausted");
  const { providerCompleter } = await import("../server/evals/deepeval.ts");
  await assert.rejects(providerCompleter(ctx, kumi.id, FLASH.id), (e: any) => e.status === 402 && e.code === "credits_exhausted");
  // 自带 Key 的评判照常
  await providerCompleter(ctx, byokProvider.id, UP);
});

test("评估：积分用完时这一条记「积分已用完」、剩下的用例跳过；评估运行透支用光时不进收尾轮，直接停", async () => {
  await setPlan("pro");
  const settings = await app.request("/evals/settings", "PUT", { providerId: byokProvider.id, model: UP });
  assert.equal(settings.status, 200, settings.text);
  const { fakeCompleter } = await import("../server/evals/deepeval");
  evals._setCompleterForTests(async () => fakeCompleter);
  try {
    // 1. 运行中透支用光：评估运行不进收尾轮，按 CREDITS_STOP_REASON 停，这一条记「积分已用完」
    await setBalance(Math.floor(1.5 * ROUND) - OVER, OVER);
    const one = await app.request("/evals/sets", "POST", { name: "透支", cases: [{ input: "帮我算三次 1 + 2" }] });
    assert.equal(one.status, 201, one.text);
    const r1 = await app.request("/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId: one.body.id, metrics: [{ id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 }] });
    assert.equal(r1.status, 201, r1.text);
    await evals._drainEvals(60_000);
    const v1 = (await app.request(`/evals/runs/${r1.body.id}`)).body;
    assert.equal(v1.results[0].status, "error");
    assert.equal(v1.results[0].error, "积分已用完");
    const stopped = (await findRows<any>("runs", { agentId: agent.id })).filter((r) => r.error === CREDITS_STOP_REASON);
    assert.equal(stopped.length, 1);
    assert.equal(stopped[0].status, "cancelled");
    assert.ok(!JSON.parse(stopped[0].guard || "{}").wrapUp, "评估运行不进收尾轮");
    // 2. 一开始就没有积分：全部记「积分已用完」（第一条）或「剩下的用例没有评估」
    await setBalance(0, 4_000_000);
    const set = await app.request("/evals/sets", "POST", { name: "没积分", cases: [1, 2, 3, 4, 5].map((n) => ({ input: `简单问题 ${n}` })) });
    const r2 = await app.request("/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId: set.body.id, metrics: [{ id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 }] });
    assert.equal(r2.status, 201, r2.text);
    await evals._drainEvals(60_000);
    const v2 = (await app.request(`/evals/runs/${r2.body.id}`)).body;
    assert.equal(v2.results.length, 5);
    assert.ok(v2.results.every((x: any) => x.status === "error" && ["积分已用完", "积分已用完，剩下的用例没有评估"].includes(x.error)), JSON.stringify(v2.results.map((x: any) => [x.status, x.error])));
    assert.ok(v2.results.some((x: any) => x.error === "积分已用完，剩下的用例没有评估"));
  } finally {
    evals._setCompleterForTests(undefined);
  }
});

test("自动规则「请 Agent 分析」：Agent 用 Kumi 模型且积分用完时跳过（不建会话、不占额度）；自带 Key 的照常", async () => {
  const { creditsExhaustedFor } = await import("../server/ontology/rule-respond.ts");
  await setPlan("pro");
  await setBalance(0, 4_000_000);
  assert.equal(await creditsExhaustedFor(ctx, agent.id), true);
  assert.equal(await creditsExhaustedFor(ctx, byokAgent.id), false);
  await setBalance(1_000_000, 4_000_000);
  assert.equal(await creditsExhaustedFor(ctx, agent.id), false);
});

test("内部套餐：余额再负也照常运行", async () => {
  await setPlan("internal");
  await setBalance(-10_000_000_000, C.UNLIMITED_MILLI);
  const sessionId = await newSession(agent.id);
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "简单问一句" });
  assert.equal(r.status, 201, r.text);
  await app.waitRun(r.body.runId);
});
