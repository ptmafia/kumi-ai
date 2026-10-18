// 指标口径一致（计划 M1-8，设计 §4.5、§4.6）：脚本化模型端到端，Agent 绑定 DTC 公共本体。
// - 卡片引用 compute_metric 的结果：出处带结构化口径（来源标签写口径版本与范围），核对里 metricConsistency 全部一致；
// - 卡片手写指标数字、回答里写错数字：不一致，工具结果提醒模型改用 $ref；标了自有口径指标名却引用别的步骤：出处标平台口径；
// - 评估运行记录（metric_consistency）：一致 1、不一致 0、没有指标数字不适用；质量页按天汇总比例。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, META_PROMO, GOOGLE_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-metric-consistency");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
const evals = await import("../server/evals/service");
const { fakeCompleter } = await import("../server/evals/deepeval");
evals._setCompleterForTests(async () => fakeCompleter);
const stop = evals.startEvalRunner();
after(async () => {
  stop();
  evals._setCompleterForTests(undefined);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { link } = await import("../server/ontology/links.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11" });
const campaignOid = (platform: string, id: string) => objectId(ws, "campaign", `${platform}|${id}`);
for (const m of META_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("meta", metaCampaignId(m)));
for (const g of GOOGLE_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("google_ads", googleCampaignId(g)));
const NOV = { from: "2026-11-01", to: "2026-11-11" };

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "mc-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "复盘助手", { prompt: "你是投放分析助手", providerId: provider.id, model: "mc-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("mc-model", (i) => script(i));
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");

/** 解析「双 11」（不限定类型）→ 算各渠道平台口径 ROAS → 出卡片 → 回答 */
const flow = (card: (i: ScriptInput) => Record<string, unknown>, answer: string) => (i: ScriptInput) => {
  const n = i.toolResults.length;
  if (n === 0) return { calls: [{ id: "c_r", name: "resolve_entity", args: { text: "双 11" } }] };
  if (n === 1) {
    const r = jsonOf(i.toolResults[0].content);
    return { calls: [{ id: "c_m", name: "compute_metric", args: { metric: "platform_roas", groupBy: ["platform"], filters: { marketing_initiative: r.candidates[0]._oid }, periodKind: "calendar", period: NOV } }] };
  }
  if (n === 2) return { calls: [{ id: "c_c", name: "show_card", args: card(i) }] };
  return { text: answer };
};

async function ask(input: string) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  return { runId: r.body.runId as string, messages: (await app.request(`/sessions/${s.body.id}`, "GET")).body.messages as any[] };
}

const runs: Record<string, string> = {};

test("卡片引用 compute_metric：出处带结构化口径，指标口径全部一致；回答里的数字也对得上", async () => {
  script = flow(
    () => ({ type: "kpi", title: "双 11 各渠道 ROAS（平台口径）", data: { items: [{ label: "Google Ads ROAS（平台口径）", value: { $ref: "c_m#/rows/0/value" } }, { label: "Meta ROAS（平台口径）", value: { $ref: "c_m#/rows/1/value" } }] } }),
    "选的是营销活动「双 11」。ROAS（平台口径 v1）：Meta 3，Google Ads 2。",
  );
  const { runId, messages } = await ask("双 11 各渠道 ROAS（平台口径）");
  runs.good = runId;
  const resolved = jsonOf(textOf(resultOf(messages, "c_r")));
  assert.equal(resolved.confident, true, "不限定类型也能唯一确定，不追问");
  assert.ok(!messages.some((m) => m.role === "toolResult" && m.data.toolName === "ask_user"));
  const card = resultOf(messages, "c_c");
  assert.equal(card.details.verification.status, "verified");
  assert.deepEqual(card.details.verification.metricConsistency, { labeled: 2, consistent: 2 });
  const src = card.details.card.sources[0];
  assert.equal(src.label, "ROAS（平台口径） · 实时 · 含 Meta、Google Ads");
  assert.equal(src.metric.name, "platform_roas");
  assert.equal(src.metric.perspective, "platform");
  assert.equal(src.metric.version, 1);
  assert.equal(src.metric.mode, "live");
  assert.deepEqual(src.metric.platforms, ["Meta", "Google Ads"]);
  assert.match(src.metric.summary, /平台自报的转化价值/);
  assert.doesNotMatch(textOf(card), /指标口径/, "全部一致时不提醒");
});

test("手写指标数字、回答写错、引用平台自报字段：不一致，提醒改用 $ref；出处按来源标平台口径", async () => {
  // 第四步查每日广告花费：卡片上「ROAS」引用的是平台自报的转化价值（被平台口径指标用到的属性）——按出处标平台口径
  script = (i) => {
    const n = i.toolResults.length;
    if (n < 3 && n !== 2) return flow(() => ({}), "")(i);
    if (n === 2) return { calls: [{ id: "c_q", name: "query_objects", args: { type: "ad_spend_daily", period: NOV, limit: 5 } }] };
    if (n === 3) return { calls: [{ id: "c_c", name: "show_card", args: { type: "kpi", title: "双 11 ROAS", data: { items: [{ label: "Meta ROAS（平台口径）", value: 3 }, { label: "ROAS", value: { $ref: "c_q#/rows/0/conversion_value" } }] } } }] };
    return { text: "ROAS（平台口径）是 4.5。" };
  };
  const { runId, messages } = await ask("双 11 ROAS 多少");
  runs.bad = runId;
  const card = resultOf(messages, "c_c");
  assert.deepEqual(card.details.verification.metricConsistency, { labeled: 2, consistent: 0 });
  assert.match(textOf(card), /指标口径：2 个标了指标名的数字里有 2 个不是 compute_metric 算出来的/);
  const platform = card.details.card.sources.find((s: any) => s.stepId === "c_q");
  assert.equal(platform.platformReported, true, "数字来自平台自报的转化价值，按出处标平台口径");
  assert.equal(card.details.card.sources.find((s: any) => s.stepId === "c_m"), undefined);
});

test("名字里带指标名的列（累计订单数）只要数字不是平台自报的，就不标平台口径", async () => {
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "c_q2", name: "query_objects", args: { type: "customer", period: NOV, select: ["customer_id", "orders_count"], limit: 5 } }] };
    if (n === 1)
      return {
        calls: [
          {
            id: "c_c2",
            name: "show_card",
            args: { type: "table", title: "新客", data: { columns: [{ key: "id", label: "客户编号", type: "text" }, { key: "n", label: "累计订单数", type: "number" }], rows: { $ref: "c_q2#/rows", map: { id: "/customer_id", n: "/orders_count" } } } },
          },
        ],
      };
    return { text: "好的。" };
  };
  const { messages } = await ask("双 11 的新客");
  const card = resultOf(messages, "c_c2");
  const src = card.details.card.sources.find((s: any) => s.stepId === "c_q2");
  assert.ok(src, JSON.stringify(card.details.card.sources));
  assert.equal(src.platformReported, undefined, "累计订单数不是平台口径指标用到的数");
});

test("没有指标数字的运行", async () => {
  script = () => ({ text: "好的，我在。" });
  runs.none = (await ask("你好")).runId;
});

test("评估运行记录：一致 1、不一致 0、没有指标数字不适用；质量页按天汇总", async () => {
  const run = await app.request("/evals/runs", "POST", { kind: "records", agentId: agent.id, runIds: [runs.good, runs.bad, runs.none], metrics: [{ id: "metric_consistency", key: "metric_consistency", threshold: 0.9 }] });
  assert.equal(run.status, 201, run.text);
  await evals._drainEvals(60_000);
  const detail = (await app.request(`/evals/runs/${run.body.id}`)).body;
  const byRun = (id: string) => detail.results.find((r: any) => r.sourceRunId === id);
  const score = (r: any) => r.scores.find((m: any) => m.key === "metric_consistency");
  assert.equal(score(byRun(runs.good)).score, 1);
  assert.deepEqual(score(byRun(runs.good)).facts, { consistent: 4, labeled: 4 });
  assert.equal(score(byRun(runs.bad)).score, 0);
  assert.deepEqual(score(byRun(runs.bad)).facts, { consistent: 0, labeled: 3 });
  assert.deepEqual(score(byRun(runs.none)).skipped, ["metricNumbers"]);
  const q = (await app.request(`/evals/agents/${agent.id}/quality?days=30`)).body;
  assert.equal(q.metricConsistency.consistent, 4);
  assert.equal(q.metricConsistency.labeled, 7);
  assert.equal(q.metricConsistency.daily.length, 1);
  assert.equal(q.metricConsistency.daily[0].rate, 4 / 7);
  const ov = (await app.request("/evals/overview?days=7")).body.agents.find((a: any) => a.agentId === agent.id);
  assert.equal(ov.metricConsistency.labeled, 7);
});
