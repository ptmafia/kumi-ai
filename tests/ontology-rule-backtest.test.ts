// 自动规则的试跑（本体 P1 计划 N7，设计 §4.2）：最近 30 天按天回放与真实检查（N5 的 checkDueRules，测试时钟逐天推进）
// 对同一份假数据的触发次数、触发日、触发对象一致——临时条件（daysInRow）、已有分群、离开分群三种；按天的指标一次取够、不逐天查平台。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, metaCampaignId, type MetaInsight } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-rule-backtest");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { OntoRuleRuns, OntoRules } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const { backtestRule } = await import("../server/ontology/rule-preview.ts");

const ws = "ws_rule_bt";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_bt", name: "Backtest" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx, (d) => {
  d.segments = [{ name: "roas_slump", title: "ROAS 连续走低", on: "campaign", where: "daysInRow('platform_roas', '<', 1.5) >= 2" }];
});

// 五个广告活动，09-01 起 70 天；低的日子按一个固定的模式（每个活动错开），有进有出
const DAY = 86_400_000;
const day = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const IDS = ["m1", "m2", "m3", "m4", "m5"];
const calls = { n: 0 };
fake.meta.campaigns.splice(0, Infinity, ...IDS.map((id) => ({ id: metaCampaignId(id), name: `活动 ${id}`, status: "ACTIVE" })));
const rows: MetaInsight[] = [];
for (let i = 0; i < 70; i++)
  IDS.forEach((id, k) => {
    const isLow = (i * (k + 2) + k) % 7 < 3;
    rows.push({ campaign_id: metaCampaignId(id), campaign_name: `活动 ${id}`, date_start: day("2026-09-01", i), spend: "100", account_currency: "CNY", action_values: [{ action_type: "purchase", value: isLow ? "100" : "300" }] });
  });
fake.meta.insights.splice(0, Infinity, ...rows);
fake.google.campaigns.splice(0, Infinity);
fake.google.rows.splice(0, Infinity);

const tz = "Asia/Shanghai";
const H = 3_600_000;
// 「现在」：11-05 08:00 上海（今天的 9:00 还没到）；回放 10-06..11-04 共 30 次检查，10-05 是基线
const NOW = Date.parse("2026-11-05T00:00:00Z");
const sys = { workspaceId: ws, userId: "system", role: "owner" as const, system: true };

async function realChecks(when: Parameters<typeof R.createRule>[2]["when"]): Promise<{ day: string; oids: string[] }[]> {
  for (const r of await repo(OntoRules).find({ where: { workspaceId: ws } })) await R.deleteRule(ctx, r.id);
  let clock = Date.parse("2026-10-04T02:00:00Z");
  sched._setSchedulerClock(() => clock);
  const rule = await R.createRule(ctx, coreId, { when, then: [{ notify: ["creator"] }] }, { mode: "api", now: clock });
  const out: { day: string; oids: string[] }[] = [];
  for (let i = 0; i < 31; i++) {
    clock = Date.parse(`${day("2026-10-05", i)}T01:00:00Z`); // 9:00 上海；第一次只记基线
    await repo(OntoRules).update({ id: rule.id }, { nextCheckAt: clock });
    await R.checkDueRules(sys, coreId, clock);
    const run = await repo(OntoRuleRuns).findOne({ where: { workspaceId: ws, ruleId: rule.id }, order: { at: "DESC" } });
    const d = JSON.parse(run!.fired);
    // 回放的窗口是 10-06 起（10-05 是回放的起点）：按状态提醒的规则第一次检查也提醒（本体实测 2026-10-27 卡点 6），那一次不在窗口里
    if (d.count && i > 0) out.push({ day: day("2026-10-05", i), oids: d.objects.map((o: { oid: string }) => o.oid).sort() });
  }
  return out;
}

for (const [name, when] of [
  ["临时条件（连续 2 天 ROAS 低于 1.5）", { type: "campaign", where: "daysInRow('platform_roas', '<', 1.5) >= 2" }],
  ["临时条件，只在刚变成符合时提醒", { type: "campaign", where: "daysInRow('platform_roas', '<', 1.5) >= 2", crossing: true }],
  ["进入已有分群", { segment: "roas_slump", on: "enter" }],
  ["离开已有分群", { segment: "roas_slump", on: "leave" }],
] as const) {
  test(`试跑与真实检查一致：${name}`, async () => {
    const rt = await loadRuntime(ctx, { ids: [coreId] });
    const before = fake.calls.length;
    const bt = await backtestRule(ctx, rt, { when: when as never, ontologyId: coreId, createdBy: ctx.userId, then: [{ notify: ["creator"] }] }, tz, NOW);
    const replayCalls = fake.calls.length - before;
    assert.equal(bt.days, 30, "最近 30 次检查，再往前一次是基线");
    const replay = bt.fires.map((f) => ({ day: f.day, oids: [...f.oids].sort() }));
    const real = await realChecks(when as never);
    assert.ok(real.length > 2, `数据里要有几次提醒：${real.length}`);
    assert.deepEqual(replay, real);
    // 按天的指标一次取够：30 天的回放 ≈ 一次指标计算的平台调用（逐天查会是 30 倍）。
    // 一次指标计算会把日期切成约 2 × 并发数（默认 4）块并行取：Meta、Google 各 8 块左右
    assert.ok(replayCalls <= 20, `回放的平台调用 ${replayCalls} 次`);
  });
}
void calls;
void H;
