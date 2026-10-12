// 走查 12 N5：自动规则试跑失败时原因里露出「{period}」「{presets}」占位符（ExprError 的参数丢了）；
// 期间写法支持 last_N_days（last_3_days）；卡上的句子写「最近 3 天」，不露 last_3_days。三库都跑（DB 部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { isPeriodName, lastNDays, resolvePeriod } from "../shared/ontology/time.ts";
import { lintExpr } from "../shared/ontology/expr.ts";
import { metricCondition, msgSay } from "../shared/ontology/readable.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

const NOW = Date.UTC(2026, 9, 12, 4); // 2026-10-12 12:00 上海

test("resolvePeriod：last_N_days 不含今天；N 超出范围或写错时报错且参数齐全", () => {
  assert.deepEqual(resolvePeriod("last_3_days", "Asia/Shanghai", NOW), { from: "2026-10-09", to: "2026-10-11" });
  assert.deepEqual(resolvePeriod("last_7_days", "Asia/Shanghai", NOW), { from: "2026-10-05", to: "2026-10-11" });
  assert.equal(lastNDays("last_0_days"), null);
  assert.equal(lastNDays("last_401_days"), null);
  assert.equal(isPeriodName("last_45_days"), true);
  assert.equal(isPeriodName("连续3天"), false);
  try {
    resolvePeriod("last_three_days" as never, "Asia/Shanghai", NOW);
    assert.fail("应该报错");
  } catch (e) {
    const err = e as { message: string; params: Record<string, string> };
    assert.equal(err.params.period, "last_three_days");
    assert.match(err.params.presets, /last_N_days/);
  }
});

test("表达式检查认 last_N_days；句子写成「最近 3 天」", () => {
  const issues = lintExpr("metric('cost', 'last_3_days') > 50", { metrics: ["cost"] } as never);
  assert.deepEqual(issues, []);
  assert.equal(metricCondition({ metric: "单客成本", period: "last_3_days", op: ">", value: 50 }, "zh"), "最近 3 天单客成本高于 50");
  assert.equal(metricCondition({ metric: "CPV", period: "last_3_days", op: ">", value: 50 }, "en").includes("last 3 days"), true);
});

// ── DB：试跑 ──

await setupTestDb("ontology-r12-rule-period");
after(teardownTestDb);
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const R = await import("../server/ontology/rules.ts");
const { rulePreview } = await import("../server/ontology/rule-preview.ts");
const { ctx, userId } = await seedWorkspace({ workspaceId: "ws_r12_rule_period", userId: "u_r12_rp", name: "S" });

const def = (): OntologyDef =>
  ({
    types: [
      {
        name: "store", title: "门店", description: "一家线下门店", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
        properties: [
          { name: "code", title: "门店编号", type: "identifier", description: "门店编号" },
          { name: "name", title: "门店名", type: "text", description: "门店名" },
        ],
      },
      {
        name: "store_event", title: "门店活动", description: "门店办的一场活动", kind: "event", origin: "native", storage: "stored", primaryKey: ["event_id"], titleProperty: "event_id", timeProperty: "event_date",
        properties: [
          { name: "event_id", title: "活动编号", type: "identifier", description: "活动编号" },
          { name: "store_code", title: "门店编号", type: "text", description: "哪家门店" },
          { name: "event_date", title: "活动日期", type: "date", description: "哪天办的" },
          { name: "cost", title: "活动费用", type: "currency", currency: "CNY", description: "花了多少钱" },
        ],
      },
    ],
    links: [{ name: "event_store", title: "办活动的门店", inverseTitle: "办的活动", description: "活动是哪家门店办的", from: "store_event", to: "store", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["store_code"], to: ["code"] } }],
    constraints: [],
    guidance: [],
    measures: [{ name: "event_cost", title: "活动费用", description: "活动费用加起来", on: "store_event", agg: "sum", property: "cost", time: "event_date" }],
    metrics: [{ name: "event_spend", title: "活动费用合计", description: "活动一共花了多少钱", type: "simple", measure: "event_cost", dimensions: ["store"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" }],
    actions: [],
  }) as unknown as OntologyDef;

const core0 = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def(), expectedDraftHash: core0.data.draftHash });
await publish(ctx, "core");
const coreId = (await getOntology(ctx, "core")).id;

test("last_3_days 的规则能试跑；句子写「最近 3 天」", async () => {
  const draft = { title: "门店近 3 天活动费用高于 50", when: { type: "store", where: "metric('event_spend', 'last_3_days') > 50" }, then: [{ notify: ["creator"] }] } as never;
  const c = await R.checkRuleDraft(ctx, coreId, draft);
  const view: any = await rulePreview(ctx, { op: "create", ontologyId: coreId, ontologyName: "公共本体", draft, createdBy: userId, level: c.level, tz: c.tz, rt: c.rt, locale: "zh", agentName: () => undefined, sessionId: "s_r12_rp" });
  const d = view.data;
  assert.ok(!d.backtest?.failed, JSON.stringify(d.backtest));
  const sentence = msgSay(d.sentence, "zh");
  assert.match(sentence, /最近 3 天/);
  assert.doesNotMatch(sentence, /last_3_days/);
});

test("期间写错：试跑失败的原因带参数（不露占位符），并交给模型先改", async () => {
  const ok = { title: "x", when: { type: "store", where: "metric('event_spend', 'last_3_days') > 50" }, then: [{ notify: ["creator"] }] } as never;
  const c = await R.checkRuleDraft(ctx, coreId, ok);
  // 绕过建规则的检查，直接让试跑碰到认不出的期间
  const draft = { title: "x", when: { type: "store", where: "metric('event_spend', 'last_three_days') > 50" }, then: [{ notify: ["creator"] }] } as never;
  const base = { op: "create" as const, ontologyId: coreId, ontologyName: "公共本体", draft, createdBy: userId, level: c.level, tz: c.tz, rt: c.rt, locale: "zh" as const, agentName: () => undefined, sessionId: "s_r12_rp2" };
  const view: any = await rulePreview(ctx, base);
  const text = msgSay(view.data.backtest.failed, "zh");
  assert.doesNotMatch(text, /\{period\}|\{presets\}/, text);
  assert.match(text, /last_three_days/);
  assert.match(text, /last_N_days/);
  let handed = "";
  await assert.rejects(
    rulePreview(ctx, { ...base, onFixable: (_e, readable) => ((handed = readable), (() => { throw new Error("refused"); })()) }),
    /refused/,
  );
  assert.match(handed, /last_three_days/);
});
