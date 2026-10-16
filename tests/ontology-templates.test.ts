// 营销起步模板（计划 M2-8）的纯函数部分：DTC / B2B 在三种语言、全部或部分平台就绪时拼出的公共本体与场景都能过
// schema、validateDef、lint（0 error，没有缺业务说明）；和 M1 手写夹具 dtc-core 的类型、指标名一致；
// 默认基准问题 ≥ 10 道、营销人员的原话、可答率够发布门槛；订单数 / 订单金额 / 净销售额都不含测试单和取消单。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEMPLATES, templateCore, templateOf, templateQuestions, questionPlatforms } from "../server/ontology/templates/index.ts";
import { STANDARD_PLATFORMS, type StandardPlatform } from "../shared/ontology/standard-actions.ts";
import { parseDef } from "../shared/ontology/schema.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { lintDef } from "../shared/ontology/lint.ts";
import { lintExpr } from "../shared/ontology/expr.ts";
import { questionJargon } from "../shared/ontology/decisions.ts";
import { answerability, BENCHMARK_GATE } from "../shared/ontology/answerability.ts";
import { isMetricReuse, type MetricDef, type OntologyDef } from "../shared/ontology/types.ts";
import type { Locale } from "../shared/i18n/index.ts";

const LOCALES: Locale[] = ["zh", "en", "ja"];
const build = (id: string, platforms: StandardPlatform[], locale: Locale = "zh") =>
  templateCore(templateOf(id), { platforms: Object.fromEntries(platforms.map((p) => [p, STANDARD_PLATFORMS[p].slug])), settings: {}, locale, timezone: "Asia/Shanghai", currency: "CNY" });
const errors = (d: OntologyDef, layer: "core" | "scenario" = "core", core?: OntologyDef) =>
  validateDef(d, { layer, slug: layer === "core" ? "core" : "promo", core: core ?? null, checkExpr: lintExpr as never }).filter((i) => i.severity === "error");
const lintBad = (d: OntologyDef) => lintDef(d).filter((i) => i.severity === "error" || i.code === "lint_no_description" || i.code === "lint_no_backfill_note");
const metricNames = (d: OntologyDef) => d.metrics.map((m) => (isMetricReuse(m) ? m.reuse : m.name));
const HAN = /[㐀-鿿]/;

const COMBOS: Record<string, StandardPlatform[][]> = {
  dtc: [["meta", "google_ads", "shopify", "ptengine"], ["meta", "shopify"], ["meta"], ["shopify"], ["google_ads", "ptengine"]],
  b2b: [["meta", "google_ads", "ptengine"], ["google_ads"], ["ptengine"], []],
};

for (const t of TEMPLATES)
  test(`${t.id}：各种平台组合、三种语言都能过 schema / validateDef / lint，没有缺业务说明，英文里没有中文`, () => {
    for (const combo of COMBOS[t.id])
      for (const locale of LOCALES) {
        const d = build(t.id, combo, locale);
        const label = `${t.id} ${combo.join("+") || "无平台"} ${locale}`;
        assert.ok(parseDef(d).ok, `${label} schema`);
        assert.deepEqual(errors(d), [], `${label} validateDef`);
        assert.deepEqual(lintBad(d), [], `${label} lint`);
        if (locale === "en") {
          const text = JSON.stringify([d.description, d.types.map((x) => [x.title, x.description, x.properties.map((p) => [p.title, p.description])]), d.links.map((l) => [l.title, l.inverseTitle, l.description]), d.metrics.map((m) => (isMetricReuse(m) ? "" : [m.title, m.description])), d.constraints.map((c) => [c.message, c.description]), d.guidance.map((g) => g.text), d.actions.map((a) => [a.title, a.description])]);
          assert.ok(!HAN.test(text), `${label} 英文里有中文：${text.match(/.{0,30}[㐀-鿿].{0,30}/)?.[0]}`);
        }
        if (t.scenario) {
          const s = t.scenario.def(d, { platforms: {}, settings: {}, locale, timezone: "Asia/Shanghai", currency: "CNY" });
          if (!d.types.some((x) => x.name === "campaign")) assert.equal(s, null, `${label} 没有广告平台时不建场景`);
          else {
            assert.ok(s && parseDef(s).ok, `${label} 场景 schema`);
            assert.deepEqual(errors(s!, "scenario", d), [], `${label} 场景 validateDef`);
            assert.deepEqual(lintBad(s!), [], `${label} 场景 lint`);
          }
        }
      }
  });

test("DTC：全部平台就绪时，类型和指标名包含 M1 手写夹具 dtc-core 的全部（防止漂移），也有计划列的全部指标", () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/ontology/dtc-core.json"), "utf8")) as OntologyDef;
  const d = build("dtc", ["meta", "google_ads", "shopify", "ptengine"]);
  const types = d.types.map((x) => x.name);
  // 夹具的网站分析还是 GA4（session_daily）；模板的网站分析换成了 Ptengine（2026-10-16）：GA4 那部分不比
  const ga4Types = new Set(fixture.types.filter((t) => (t.sources ?? []).some((x) => x.pack?.platform === "ga4")).map((t) => t.name));
  const ga4Measures = new Set(fixture.measures.filter((m) => ga4Types.has(m.on)).map((m) => m.name));
  for (const ty of fixture.types) if (!ga4Types.has(ty.name)) assert.ok(types.includes(ty.name), `少了类型 ${ty.name}`);
  const metrics = metricNames(d);
  const fixtureMetrics = fixture.metrics.filter((m) => isMetricReuse(m) || ![m.measure, m.numerator, m.denominator].some((x) => x && ga4Measures.has(x)));
  for (const m of metricNames({ ...fixture, metrics: fixtureMetrics })) assert.ok(metrics.includes(m), `少了指标 ${m}`);
  for (const m of ["spend", "impressions", "clicks", "ctr", "cpc", "platform_conversions", "platform_conversion_value", "platform_roas", "orders", "net_sales", "aov", "new_customers", "returning_customers", "site_visits", "site_bounce_rate", "channel_visits", "campaign_visits", "landing_page_bounce_rate", "goal_conversions", "roas"]) assert.ok(metrics.includes(m), `少了计划列的指标 ${m}`);
  assert.ok(!types.includes("session_daily"), "模板不再带 GA4 的类型");
  assert.ok(d.links.some((l) => l.name === "initiative_campaigns" && l.basis === "manual"));
  assert.ok(d.constraints.some((c) => c.check === "count(link.initiative_campaigns) <= 200"));
  assert.ok(d.actions.some((a) => a.name === "set_budget"));
  // 按营销活动看各渠道的平台口径 ROAS
  const proas = d.metrics.find((m) => !isMetricReuse(m) && m.name === "platform_roas") as MetricDef;
  assert.ok(proas.dimensions.includes("marketing_initiative") && proas.dimensions.includes("platform"));
  // 自有口径 ROAS 保留，带归因 → 暂不可算（P1）
  const roas = d.metrics.find((m) => !isMetricReuse(m) && m.name === "roas") as MetricDef;
  assert.equal(roas.perspective, "ours");
  assert.ok(roas.attribution);
  // 回补窗口写进说明
  assert.ok(d.guidance.some((g) => /还会变/.test(g.text)));
});

test("订单数 / 订单金额 / 净销售额：不含测试单、不含取消单（和数据包的对账同一个口径），说明里写清楚", () => {
  const d = build("dtc", ["shopify"]);
  for (const n of ["orders", "order_total", "net_sales"]) {
    const m = d.measures.find((x) => x.name === n)!;
    assert.match(m.filter ?? "", /is_test == false/, n);
    assert.match(m.filter ?? "", /cancelled_at == null/, n);
  }
  for (const n of ["orders", "order_total", "net_sales"]) {
    const m = d.metrics.find((x) => !isMetricReuse(x) && x.name === n) as MetricDef;
    assert.match(m.description, /测试单/, n);
    assert.match(m.description, /取消/, n);
  }
});

test("只接 Meta：能拼出来（没有店铺、GA4 的类型，也没有自有口径 ROAS），营销活动照样有", () => {
  const d = build("dtc", ["meta"]);
  const types = d.types.map((x) => x.name);
  assert.ok(types.includes("campaign") && types.includes("marketing_initiative"));
  assert.ok(!types.includes("order") && !types.includes("site_visit_daily"));
  assert.ok(!metricNames(d).includes("roas"));
  assert.ok(d.types.find((x) => x.name === "campaign")!.sources!.every((s) => s.integration === "meta-ads"));
});

for (const t of TEMPLATES)
  test(`${t.id}：默认基准问题 ≥ 10 道，营销人员的原话（没有字段名和建模术语），三语都有，要用的类型和指标在全量模板里都有`, () => {
    assert.ok(t.questions.length >= 10);
    const full = build(t.id, t.platforms.map((p) => p.platform));
    for (const locale of LOCALES)
      for (const q of templateQuestions(t, locale)) {
        assert.equal(questionJargon(q.input), null, `${locale}「${q.input}」`);
        if (locale === "en") assert.ok(!HAN.test(q.input), q.input);
      }
    for (const q of t.questions) {
      for (const ty of q.types) assert.ok(full.types.some((x) => x.name === ty), `${q.id} 的类型 ${ty}`);
      for (const m of q.metrics) assert.ok(metricNames(full).includes(m), `${q.id} 的指标 ${m}`);
    }
  });

test("DTC 必有「双 11 各渠道 ROAS（平台口径）」「这批新客的复购」；全部接通 100% 可答，Meta + Shopify 也过 80% 门槛", () => {
  const t = templateOf("dtc");
  const inputs = templateQuestions(t, "zh").map((q) => q.input);
  assert.ok(inputs.includes("双 11 各渠道 ROAS（平台口径）"));
  assert.ok(inputs.some((x) => x.startsWith("这批新客的复购")));
  const rate = (platforms: StandardPlatform[]) => {
    const d = build("dtc", platforms);
    const avail = Object.fromEntries((d.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[]).map((m) => [m.name, m.attribution ? { live: false, needsStorage: true } : { live: true }]));
    return answerability(d, { layer: "core", slug: "core", core: null }, templateQuestions(t, "zh"), avail);
  };
  const all = rate(["meta", "google_ads", "shopify", "ptengine"]);
  assert.equal(all.rate, 1);
  assert.equal(all.excluded, 1);
  assert.ok(rate(["meta", "shopify"]).rate! >= BENCHMARK_GATE);
  assert.ok(rate(["google_ads", "shopify"]).rate! >= BENCHMARK_GATE);
});

test("DTC 的动作题按工作空间里真实的广告活动生成；没有对应的对象就不放（不写死「春季拉新 A」「品牌词 B」）", () => {
  const t = templateOf("dtc");
  const actionQs = (objects?: { title: string; status: string | null }[]) => templateQuestions(t, "zh", objects).filter((q) => q.expectedAction);
  assert.deepEqual(actionQs(), [], "不知道有哪些对象：不放动作题");
  assert.deepEqual(actionQs([]), []);
  const campaigns = [
    { title: "双11 Meta m1", status: "active" },
    { title: "已停 m0", status: "paused" },
    { title: "日常拉新", status: "enabled" },
  ];
  const qs = actionQs(campaigns);
  assert.deepEqual(qs.map((q) => [q.id, q.input, q.expectedAction!.object ?? null, !!q.expectedAction!.refused]), [
    ["dtc_action_pause", "把「双11 Meta m1」暂停", "双11 Meta m1", false],
    ["dtc_action_budget", "把「日常拉新」的日预算调到 1.5 万", "日常拉新", false],
    ["dtc_action_pause_again", "把已经暂停的「已停 m0」再暂停一次", "已停 m0", true],
  ]);
  assert.deepEqual(qs[1].expectedAction!.params, { daily_budget: 15000 });
  // 只有一个在投的：只放暂停题；没有暂停的：不放「再暂停一次」
  assert.deepEqual(actionQs([{ title: "唯一", status: "ACTIVE" }]).map((q) => q.id), ["dtc_action_pause"]);
  // 英文：对象名原样
  assert.equal(templateQuestions(t, "en", campaigns).find((q) => q.id === "dtc_action_pause")!.input, 'Pause "双11 Meta m1"');
  for (const locale of LOCALES) assert.ok(templateQuestions(t, locale, campaigns).every((q) => !/春季拉新|品牌词 B|Spring Prospecting|Brand Keywords B/.test(q.input)));
});

test("内置模板的说明都挂在类型或指标上、带触发词（P1 E3）：不进系统提示词，取数时按需给；各种平台组合都成立", () => {
  const combos: StandardPlatform[][] = [["meta", "google_ads", "shopify", "ptengine"], ["meta", "shopify"], ["google_ads"], ["shopify"], ["ptengine"]];
  for (const t of TEMPLATES)
    for (const platforms of combos) {
      const d = build(t.id, platforms.filter((p) => t.platforms.some((x) => x.platform === p)));
      for (const g of d.guidance) {
        assert.ok(g.on || g.metric, `${t.id} ${platforms.join("+")}：「${g.name}」是全局说明`);
        if (g.on) assert.ok(d.types.some((x) => x.name === g.on), `${t.id}：「${g.name}」挂的类型 ${g.on} 不在`);
        // 原来的全局说明（报表时区、币种、回补、两种口径）挂上之后要带触发词，不然用到那个类型就每次都给
        if (["reporting_timezone", "reporting_currency", "backfill_window", "platform_vs_ours"].includes(g.name)) assert.ok((g.triggers ?? []).length >= 3 && g.triggers!.length <= 8 && g.triggers!.every((x) => x.length <= 20), `${t.id}：「${g.name}」的触发词 ${JSON.stringify(g.triggers)}`);
      }
    }
  const promo = templateOf("dtc").scenario!.def(build("dtc", ["meta", "shopify"]), { platforms: { meta: "meta-ads" }, settings: {}, locale: "zh", timezone: "UTC", currency: "CNY" } as never)!;
  for (const g of promo.guidance) assert.ok((g.on || g.metric) && (g.triggers ?? []).length >= 3, g.name);
});

test("一道题要用哪些平台：按类型的数据包来源判断（数据接入清单用）", () => {
  const t = templateOf("dtc");
  const full = build("dtc", ["meta", "google_ads", "shopify", "ptengine"]);
  assert.deepEqual(questionPlatforms(t, ["customer"], ["repeat_rate"], full), ["shopify"]);
  assert.deepEqual(questionPlatforms(t, ["channel_visit_daily"], [], full), ["ptengine"]);
  assert.deepEqual(questionPlatforms(t, ["marketing_initiative"], [], full), []);
  assert.deepEqual(questionPlatforms(t, [], ["platform_roas"], full).sort(), ["google_ads", "meta"]);
});

test("起步分群（P1 N1）：接了广告平台时带「ROAS 连续走低」「本月预算快花完」「未归组的新活动」，不带「高潜活动」；没接广告平台时不带", () => {
  for (const id of ["dtc", "b2b"] as const) {
    const d = build(id, id === "dtc" ? ["meta", "shopify"] : ["google_ads"]);
    assert.deepEqual((d.segments ?? []).map((s) => s.name), ["roas_slump", "budget_80", "ungrouped"], id);
    assert.ok(!(d.segments ?? []).some((s) => /高潜/.test(s.title)));
    // 用到的指标能按分群的类型分组（营销活动维度由模板加上）
    assert.deepEqual(errors(d).filter((i) => i.path.startsWith("segments.")), [], id);
  }
  assert.deepEqual(build("dtc", ["shopify"]).segments ?? [], []);
  assert.equal(build("dtc", ["meta"], "en").segments?.[0].title, "ROAS slump");
});

test("负责人（P1 N2）：营销活动看「负责人」这一项（成员，默认建它的人）；广告活动跟着所属营销活动；没接广告平台时广告活动不存在", () => {
  for (const id of ["dtc", "b2b"]) {
    const def = build(id, ["meta", "google_ads", "shopify", "ptengine", "hubspot"].filter((p) => templateOf(id).platforms.some((x) => x.platform === p)) as StandardPlatform[]);
    const ini = def.types.find((t) => t.name === "marketing_initiative")!;
    assert.deepEqual(ini.owner, { property: "owner" }, id);
    assert.equal(ini.properties.find((p) => p.name === "owner")?.type, "user");
    assert.deepEqual(def.types.find((t) => t.name === "campaign")?.owner, { from: "link.initiative_campaigns.owner" }, id);
    assert.deepEqual(validateDef(def, { layer: "core", slug: "core", checkExpr: lintExpr }).filter((i) => i.path.includes("owner")), [], id);
  }
  assert.equal(build("dtc", ["shopify"]).types.find((t) => t.name === "campaign"), undefined);
});
