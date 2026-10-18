/**
 * 起草不该动辄失败（fix/agent-draft-timeout，WP12 稳定性对照：ML-draft 一大半以「起草失败」结束——120 秒超时返回 499、或撞上模型网关的并发上限 502）。
 * 模型是脚本化的 OpenAI 兼容服务，模拟上游慢 / 503 / 429：
 *   - 上游暂时不可用（503、429 网关并发上限）：指数退避后重发，不算一次「不合格重试」，有总时限；一直不可用才 502（标明可重试）；
 *   - 上一稿结构对、只是措辞 / 一致性规则不过：下一次只改指令（revise_agent_instructions，输出从整份草稿缩到一段指令），其余字段沿用上一稿；
 *   - 到了总时限：手里有能交的稿就交它（200），一稿都没有才 504 draft_timeout——不再报成「已取消」（499 只留给用户自己取消）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.AGENT_DRAFT_RETRY_BASE_MS = "5";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput, type ScriptedReply } from "./helpers/scripted-model.ts";

await setupTestDb("agent-draft-resilience");
const model = await startScriptedModel();
const app = await startApp();
const D = await import("../server/engine/agent-draft.ts");
after(async () => {
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
await created("tool", "指标计算器", { description: "算转化率、变化率", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
await created("provider", "慢网关", { protocol: "openai", baseUrl: model.base, model: "draft-gw", contextWindow: 64000, maxRetries: 0 }, "sk-test");

const GOOD = "你负责帮市场团队策划营销活动。\n先问清活动目标、目标人群、预算和时间；信息不全时用表单一次问完。\n方案要包含：活动主题、时间线、渠道组合、预算拆分、预期指标。\n需要时调用指标计算器；拿到结果后直接给出结论。\n数据和假设分开写；拿不到的数据直说，不编。";
/** 绝对说法：严格校验退回（「所有数字都必须…」），最后一次照收 */
const ABSOLUTE = "你负责帮市场团队策划营销活动。\n所有数字都必须用指标计算器核算。\n方案要包含：活动主题、时间线、渠道组合、预算拆分、预期指标。\n数据和假设分开写；拿不到的数据直说，不编。";
const zhDraft = (instructions = GOOD) => ({
  name: "活动策划助手",
  description: "根据目标和预算产出活动方案与预算表",
  instructions,
  emoji: "📣",
  color: "violet",
  capabilities: [{ handle: "T1", reason: "算预算和转化率" }],
  starters: ["帮我策划双 11 大促", "预算 20 万，怎么分配渠道"],
  interactiveCards: true,
  suggestions: [],
  evalCases: [{ input: "策划双 11", expected: "时间线、预算" }],
});
const call = (name: string, args: unknown): ScriptedReply => ({ calls: [{ id: `call_${Math.random().toString(36).slice(2, 8)}`, name, args }] });
const UNAVAILABLE = { error: { message: "Service temporarily unavailable", type: "api_error" }, type: "error" };
const CONCURRENCY = { error: { code: "gateway_concurrency_limit", message: "Concurrency limit exceeded for user, please retry later", type: "rate_limit_error" } };

let replies: ((i: ScriptInput) => ScriptedReply)[] = [];
const seen: ScriptInput[] = [];
model.setScript("draft-gw", (i) => {
  seen.push(i);
  const next = replies.shift();
  return next ? next(i) : call(D.DRAFT_TOOL, zhDraft());
});
const draft = () => app.request("/agents/draft", "POST", { description: "帮我策划营销活动：问清目标和预算，给出时间线、渠道组合和预算拆分。" });
const lastAudit = async () => ((await app.request("/audit?action=agent.draft")).body.entries ?? [])[0]?.detail ?? {};
const reset = (o: { budget?: number } = {}) => {
  D.resetDraftLimits();
  seen.length = 0;
  replies = [];
  if (o.budget) process.env.AGENT_DRAFT_BUDGET_MS = String(o.budget);
  else delete process.env.AGENT_DRAFT_BUDGET_MS;
};

test("上游 503（暂时不可用）两次后恢复：退避重发，拿到草稿；不算「不合格重试」", async () => {
  reset();
  replies = [() => ({ httpError: 503, httpErrorBody: UNAVAILABLE, text: "" }), () => ({ httpError: 503, httpErrorBody: UNAVAILABLE, text: "" })];
  const r = await draft();
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.draft.name, "活动策划助手");
  assert.equal(seen.length, 3, "两次 503 + 一次成功");
  const a = await lastAudit();
  assert.equal(a.outcome, "ok");
  assert.equal(a.upstreamRetries, 2);
  assert.equal(a.attempts, 1, "上游重试不占起草的 3 次尝试");
});

test("429 网关并发上限（gateway_concurrency_limit）：退避后重发成功", async () => {
  reset();
  replies = [() => ({ httpError: 429, httpErrorBody: CONCURRENCY, text: "" })];
  const r = await draft();
  assert.equal(r.status, 200, r.text);
  assert.equal(seen.length, 2);
  assert.equal((await lastAudit()).upstreamRetries, 1);
});

test("上游一直不可用：重试次数有上限，502 draft_failed 并标明可重试", async () => {
  reset();
  replies = Array.from({ length: 20 }, () => () => ({ httpError: 503, httpErrorBody: UNAVAILABLE, text: "" }));
  const r = await draft();
  assert.equal(r.status, 502, r.text);
  assert.equal(r.body.code, "draft_failed");
  assert.equal(r.body.details?.retryable, true);
  assert.equal(seen.length, 1 + D.UPSTREAM_RETRIES_MAX, "首发 + 有上限的重试");
});

test("请求不合法（400）不是暂时的：不重试", async () => {
  reset();
  replies = [() => ({ httpError: 400, text: "" })];
  const r = await draft();
  assert.equal(r.status, 502, r.text);
  assert.equal(seen.length, 1);
  assert.notEqual(r.body.details?.retryable, true);
});

test("上一稿只是措辞不合规则：下一次只改指令（改稿工具），其余字段沿用上一稿", async () => {
  reset();
  replies = [() => call(D.DRAFT_TOOL, zhDraft(ABSOLUTE)), (i) => (i.tools.includes(D.REVISE_TOOL) ? call(D.REVISE_TOOL, { instructions: GOOD }) : call(D.DRAFT_TOOL, zhDraft("错：重写了整份")))];
  const r = await draft();
  assert.equal(r.status, 200, r.text);
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1].tools, [D.REVISE_TOOL], "第二次只给改稿工具");
  assert.match(seen[1].lastUser, /所有数字都必须用指标计算器核算/, "改稿请求带上上一稿的指令");
  assert.match(seen[1].lastUser, /absolute rule/, "也带上被退回的原因");
  assert.equal(r.body.draft.prompt, GOOD);
  assert.deepEqual(r.body.draft.starters, ["帮我策划双 11 大促", "预算 20 万，怎么分配渠道"], "开场问题沿用上一稿");
  assert.equal(r.body.draft.name, "活动策划助手");
  const a = await lastAudit();
  assert.equal(a.revisions, 1);
  assert.deepEqual(a.rejections, ["absolute"]);
});

test("改过一次仍因同一原因被退回（模型改不掉）：不再发第三次，直接交这一稿", async () => {
  reset();
  replies = [() => call(D.DRAFT_TOOL, zhDraft(ABSOLUTE)), () => call(D.REVISE_TOOL, { instructions: ABSOLUTE }), () => call(D.REVISE_TOOL, { instructions: GOOD })];
  const r = await draft();
  assert.equal(r.status, 200, r.text);
  assert.equal(seen.length, 2, "同一个原因第二次出现就交稿");
  assert.equal(r.body.draft.prompt, ABSOLUTE.trim());
  const a = await lastAudit();
  assert.equal(a.lenient, "repeat");
  assert.deepEqual(a.rejections, ["absolute", "absolute"]);
});

test("改过一次、换了别的原因被退回：还会再改（原因不同说明模型在改）", async () => {
  reset();
  const OTHER = GOOD.replace("先问清活动目标", "开始前先确认以下三件事：活动目标");
  replies = [() => call(D.DRAFT_TOOL, zhDraft(ABSOLUTE)), () => call(D.REVISE_TOOL, { instructions: OTHER }), () => call(D.REVISE_TOOL, { instructions: GOOD })];
  const r = await draft();
  assert.equal(r.status, 200, r.text);
  assert.equal(seen.length, 3);
  assert.equal(r.body.draft.prompt, GOOD);
});

test("上游慢、到了总时限：手里有能交的稿就交它（200），不白白失败", async () => {
  reset({ budget: 1500 });
  replies = [() => call(D.DRAFT_TOOL, zhDraft(ABSOLUTE)), () => ({ ...call(D.REVISE_TOOL, { instructions: GOOD }), delayMs: 5000 })];
  const t0 = Date.now();
  const r = await draft();
  const ms = Date.now() - t0;
  assert.equal(r.status, 200, r.text);
  assert.ok(ms < 3000, `到点就交稿，用了 ${ms}ms`);
  assert.equal(r.body.draft.name, "活动策划助手");
  assert.equal(r.body.draft.prompt, ABSOLUTE.trim(), "交的是上一稿（卡片上可以改）");
  assert.equal((await lastAudit()).lenient, "timeout");
});

test("上游慢、一稿都没有：504 draft_timeout（不是「已取消」499），在总时限内返回", async () => {
  reset({ budget: 1500 });
  replies = [() => ({ ...call(D.DRAFT_TOOL, zhDraft()), delayMs: 5000 })];
  const t0 = Date.now();
  const r = await draft();
  const ms = Date.now() - t0;
  assert.equal(r.status, 504, r.text);
  assert.equal(r.body.code, "draft_timeout");
  assert.ok(ms < 3000, `用了 ${ms}ms`);
});

test("上游每次都慢：退避不会把总时限用超", async () => {
  reset({ budget: 1500 });
  replies = Array.from({ length: 20 }, () => () => ({ httpError: 503, httpErrorBody: UNAVAILABLE, text: "", delayMs: 300 }));
  const t0 = Date.now();
  const r = await draft();
  const ms = Date.now() - t0;
  assert.ok([502, 504].includes(r.status), r.text);
  assert.ok(ms < 2500, `用了 ${ms}ms`);
});

test("哪些上游报错算暂时的：按状态码、错误体的 type / code、连接错误认", () => {
  for (const m of [
    '503 {"error":{"message":"Service temporarily unavailable","type":"api_error"},"type":"error"}',
    '{"error":{"code":"gateway_concurrency_limit","message":"Concurrency limit exceeded for user, please retry later","type":"rate_limit_error"}}',
    "429 Too Many Requests",
    '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    "fetch failed",
    "terminated",
  ])
    assert.equal(D.transientUpstreamError(m), true, m);
  for (const m of ['400 {"error":{"message":"bad","type":"invalid_request_error"}}', '401 {"error":{"type":"authentication_error"}}', "Request was aborted", ""]) assert.equal(D.transientUpstreamError(m), false, m);
});

test("起草用 Kumi 助手的模型连接（与对话一致），费用与审计记在它上面；没配时退回工作空间默认模型", async () => {
  reset();
  const kumiSeen: ScriptInput[] = [];
  model.setScript("kumi-gw", (i) => {
    kumiSeen.push(i);
    return call(D.DRAFT_TOOL, zhDraft());
  });
  const kumiConn = await created("provider", "Kumi 连接", { protocol: "openai", baseUrl: model.base, model: "kumi-gw", contextWindow: 64000, maxRetries: 0 }, "sk-test");
  const put = await app.request("/settings/assistant", "PUT", { providerId: kumiConn.id });
  assert.equal(put.status, 200, put.text);
  const r = await draft();
  assert.equal(r.status, 200, r.text);
  assert.equal(kumiSeen.length, 1, "请求发到 Kumi 助手的连接");
  assert.equal(seen.length, 0, "工作空间默认模型没被调用");
  assert.equal(r.body.provider.id, kumiConn.id);
  const entry = ((await app.request("/audit?action=agent.draft")).body.entries ?? [])[0];
  assert.equal(entry.target, kumiConn.id);
  assert.equal(entry.detail.providerSource, "assistant");
  assert.equal(entry.detail.providerName, "Kumi 连接");

  assert.equal((await app.request("/settings/assistant", "PUT", { providerId: null })).status, 200);
  reset();
  const back = await draft();
  assert.equal(back.status, 200, back.text);
  assert.equal(seen.length, 1, "没配 Kumi 助手连接：退回工作空间默认模型");
  assert.equal((await lastAudit()).providerSource, "workspace_default");
});
