/**
 * 本体的「人话」（计划 §F.1，M1-13）：关系句、指标公式句、验证规则句（常见形态 + 回退）、类型句与数据分组、业务摘要、可以问的问题。
 * 全部确定：同一份定义得到同一句话。node 里 t() 返回中文源文案。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ConstraintDef, MetricDef, OntologyDef } from "../shared/ontology/types.ts";
import {
  constraintConsequence,
  constraintText,
  dataGroupOf,
  linkBasisSentence,
  linkEnds,
  linkSentence,
  linkShort,
  metricFormula,
  metricGroupBy,
  metricSources,
  metricTypes,
  ontologySummary,
  SUMMARY_NAMES,
  summaryHiddenTypes,
  phraseParts,
  sampleQuestions,
  say,
  typeSentence,
} from "../src/features/ontology/readable.ts";

const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8")) as OntologyDef;
const link = (n: string) => dtc.links.find((l) => l.name === n)!;
const metric = (n: string) => dtc.metrics.find((m) => (m as MetricDef).name === n) as MetricDef;
const type = (n: string) => dtc.types.find((x) => x.name === n)!;
const C = (check: string, severity: "error" | "warn" = "error", extra: Partial<ConstraintDef> = {}): ConstraintDef => ({ name: "c", on: "marketing_initiative", check, severity, message: "不对", ...extra });

test("关系写成一句话：一对多「一个营销活动包含多个广告活动」，多对一按事件用「条」", () => {
  const ends = (n: string) => linkEnds(link(n), dtc, null);
  assert.equal(say(linkSentence(link("initiative_campaigns"), ends("initiative_campaigns").from, ends("initiative_campaigns").to)), "一个营销活动包含多个广告活动");
  assert.equal(say(linkSentence(link("spend_campaign"), ends("spend_campaign").from, ends("spend_campaign").to)), "每条每日广告花费属于一个广告活动");
  assert.equal(say(linkSentence(link("order_customer"), ends("order_customer").from, ends("order_customer").to)), "每条订单属于一个客户");
  assert.equal(say(linkSentence({ title: "", cardinality: "many_to_many" }, { title: "达人" }, { title: "营销活动" })), "一个达人可以对应多个营销活动，反过来也一样");
});

test("连线上的短句：包含多个 / 属于一个", () => {
  assert.equal(say(linkShort(link("initiative_campaigns"))), "包含多个");
  assert.equal(say(linkShort(link("spend_campaign"))), "属于一个");
});

test("英文里不把中文的关系名拼进英文模板（M1-14）：关系名是中文时改用不带关系名的英文句子；英文关系名照用；中文界面不变", async () => {
  const { translate } = await import("../shared/i18n/index.ts");
  const en = (p: { source: string; params: Record<string, unknown> }) => translate("en", p.source, p.params as Record<string, string | number>);
  const ic = link("initiative_campaigns");
  const sc = link("spend_campaign");
  assert.equal(en(linkShort(ic, "en")), "has many");
  assert.equal(en(linkShort(sc, "en")), "belongs to one");
  assert.equal(en(linkShort({ title: "包含", cardinality: "one_to_one" }, "en")), "has one");
  assert.equal(en(linkShort({ title: "合作", cardinality: "many_to_many" }, "en")), "linked to many");
  assert.equal(en(linkShort({ title: "includes", cardinality: "one_to_many" }, "en")), "includes many", "英文关系名照用");
  for (const l of [ic, sc, { ...ic, cardinality: "many_to_many" as const }, { ...ic, cardinality: "one_to_one" as const }]) {
    const short = en(linkShort(l, "en"));
    assert.ok(!/[぀-ヿ㐀-鿿]/.test(short), `短句里有中文：${short}`);
    const s = linkSentence(l, { title: "Initiative" }, { title: "Campaign" }, "en");
    assert.ok(!Object.values(s.params).some((v) => /[぀-ヿ㐀-鿿]/.test(String(v))), `句子参数里有中文：${JSON.stringify(s.params)}`);
    assert.ok(!/[぀-ヿ㐀-鿿]/.test(en(s)), `句子里有中文：${en(s)}`);
  }
  assert.equal(en(linkSentence(ic, { title: "Initiative" }, { title: "Campaign" }, "en")), "Each Initiative has multiple Campaign");
  assert.equal(en(linkSentence(sc, { title: "Spend" }, { title: "Campaign" }, "en")), "Each Spend belongs to one Campaign");
  // 中文界面照旧用关系名
  assert.equal(say(linkShort(ic, "zh")), "包含多个");
  assert.equal(say(linkSentence(ic, { title: "营销活动" }, { title: "广告活动" }, "zh")), "一个营销活动包含多个广告活动");
});

test("关系怎么来的：外键写成「按广告活动的平台、活动 ID 自动对应」，人工关联写怎么做", () => {
  assert.equal(say(linkBasisSentence(link("spend_campaign"), dtc, null)), "按广告活动的平台、活动 ID 自动对应，不用手动维护");
  assert.equal(say(linkBasisSentence(link("order_customer"), dtc, null)), "按客户的客户 ID 自动对应，不用手动维护");
  assert.match(say(linkBasisSentence(link("initiative_campaigns"), dtc, null)), /^在 Kumi 里手动关联/);
});

test("指标公式句：比率用度量标题相除，简单指标写度量怎么算、过滤写成人话", () => {
  assert.equal(say(metricFormula(metric("platform_roas"), dtc, null)), "ROAS（平台口径） = 转化价值（平台自报） ÷ 花费");
  assert.equal(say(metricFormula(metric("spend"), dtc, null)), "花费 = 每日广告花费的花费合计");
  assert.equal(say(metricFormula(metric("orders"), dtc, null)), "订单数 = 订单的数量，不含测试订单");
  assert.equal(say(metricFormula(metric("returning_customers"), dtc, null)), "复购客户数 = 客户的数量，只算下单次数至少为 2 的");
  assert.equal(say(metricFormula(metric("repeat_rate"), dtc, null)), "新客复购率 = 复购客户数 ÷ 新客数");
  const derived = { ...metric("spend"), name: "d", title: "利润", type: "derived", expr: "net_sales - spend" } as MetricDef;
  assert.equal(say(metricFormula(derived, dtc, null)), "利润 = 订单金额 − 花费");
});

test("指标的数据来源与分组：来自哪些平台、可以按什么分组", () => {
  assert.equal(say(metricSources(metric("platform_roas"), dtc, null)), "数据来自 Meta、Google Ads");
  assert.equal(say(metricSources(metric("orders"), dtc, null)), "数据来自 Shopify");
  assert.deepEqual(metricTypes(metric("roas"), dtc, null), ["order", "ad_spend_daily"]);
  assert.equal(say(metricGroupBy(metric("platform_roas"), dtc, null)), "可以按平台、广告活动、营销活动、日期分组");
  assert.equal(say(metricGroupBy({ ...metric("orders"), dimensions: [] }, dtc, null)), "不能分组，只看合计");
});

test("验证规则句：常见形态翻成规则，并写明违反会怎样", () => {
  const c = (x: ConstraintDef) => constraintText(x, dtc, null);
  const max = c(dtc.constraints.find((x) => x.name === "max_campaigns")!);
  assert.equal(max.sentence, "一个营销活动最多包含 50 个广告活动");
  assert.equal(max.fromExpr, true);
  assert.equal(max.consequence, "保存时会被拦下");
  assert.equal(c(dtc.constraints.find((x) => x.name === "dates_ordered")!).sentence, "营销活动的结束日期如果填了，不能早于开始日期");
  assert.equal(c(C("end_date >= start_date")).sentence, "营销活动的结束日期不能早于开始日期");
  assert.equal(c(C("count(link.initiative_campaigns) < 10")).sentence, "一个营销活动最多包含 9 个广告活动");
  assert.equal(c(C("count(link.initiative_campaigns) >= 1")).sentence, "一个营销活动至少包含 1 个广告活动");
  assert.equal(c(C("budget >= 0")).sentence, "营销活动的预算不能小于 0");
  assert.equal(c(C("budget > 0", "warn")).sentence, "营销活动的预算要大于 0");
  assert.equal(c(C("budget > 0", "warn")).consequence, "会提醒，但允许保存");
  assert.equal(c(C("budget <= 100000")).sentence, "营销活动的预算不能超过 100,000");
  assert.equal(c(C("budget >= 0 && budget <= 100000")).sentence, "营销活动的预算要在 0 到 100,000 之间");
  assert.equal(c(C("name != null")).sentence, "营销活动的名称必须填写");
  assert.equal(c(C("len(name) > 0")).sentence, "营销活动的名称必须填写");
  assert.equal(c(C("code in ['a', 'b']")).sentence, "营销活动的编号只能是 a、b 之一");
  assert.equal(c(C("0 <= budget")).sentence, "营销活动的预算不能小于 0");
});

test("验证规则句：认不出来的形态回退到说明，再回退到提示语", () => {
  const c = (x: ConstraintDef) => constraintText(x, dtc, null);
  const odd = c(C("daysBetween(start_date, end_date) <= 30", "error", { description: "大促不能超过 30 天" }));
  assert.equal(odd.sentence, "大促不能超过 30 天");
  assert.equal(odd.fromExpr, false);
  assert.equal(c(C("daysBetween(start_date, end_date) <= 30", "warn", { message: "大促最长 30 天" })).sentence, "大促最长 30 天");
  assert.equal(c(C("((")).sentence, "不对", "表达式坏了也不报错");
});

test("违反时的说明：提示语和规则一样只写后果，不一样时带上提示语", () => {
  assert.equal(say(constraintConsequence({ severity: "error", message: "一个营销活动最多包含 50 个广告活动" }, "一个营销活动最多包含 50 个广告活动")), "违反时：保存时会被拦下");
  assert.equal(say(constraintConsequence({ severity: "warn", message: "预算太高了" }, "营销活动的预算不能超过 100,000")), "违反时：会提醒，但允许保存，提示「预算太高了」");
});

test("类型句与数据分组：说明优先；来源类型写来自哪些平台；团队维护写团队维护", () => {
  assert.equal(say(typeSentence(type("ad_spend_daily"))), "每日广告花费来自 Meta、Google Ads，每次实时查询");
  assert.equal(say(typeSentence(type("marketing_initiative"))), "营销活动由团队在 Kumi 里维护");
  assert.equal(say(typeSentence({ ...type("order"), description: "Shopify 里的每一笔订单" })), "Shopify 里的每一笔订单");
  assert.deepEqual(
    dtc.types.map((x) => [x.name, dataGroupOf(x)]),
    [
      ["ad_account", "ads"],
      ["campaign", "ads"],
      ["ad_spend_daily", "ads"],
      ["order", "store"],
      ["customer", "store"],
      ["shop", "store"],
      ["session_daily", "analytics"],
      ["marketing_initiative", "team"],
    ],
  );
  assert.equal(dataGroupOf({ origin: "source", sources: [{ integration: "my-crm" } as never] }), "other");
});

test("业务摘要：覆盖哪些对象、数据从哪来（按来源分组）、团队维护哪些、有哪些指标", () => {
  const s = ontologySummary(dtc).map(say);
  assert.deepEqual(s, [
    "这套本体覆盖 8 类业务对象：广告账户、广告活动、每日广告花费、订单、客户、店铺、每日会话、营销活动。",
    "广告数据来自 Meta、Google Ads；店铺数据来自 Shopify；网站访问数据来自 GA4，都是实时查询，不保存副本。",
    "营销活动由团队在 Kumi 里维护。",
    "定义了 9 个指标，例如 ROAS（平台口径）、ROAS、新客复购率。",
  ]);
  assert.deepEqual(ontologySummary({ ...dtc, types: [] }), []);
});

test("业务摘要按规模截断（稳定性 I12）：45 个类型时只列前几个 +「还有 N 类」，团队维护的不再把同一串名字列第二遍；full 时列全", () => {
  const team = dtc.types.find((x) => x.origin === "native")!;
  const many: OntologyDef = { ...dtc, types: Array.from({ length: 45 }, (_, i) => ({ ...team, name: `t${i + 1}`, title: `类型${i + 1}` })) };
  const s = ontologySummary(many).map(say);
  assert.equal(s[0], `这套本体覆盖 45 类业务对象：${Array.from({ length: SUMMARY_NAMES }, (_, i) => `类型${i + 1}`).join("、")}，还有 ${45 - SUMMARY_NAMES} 类。`);
  assert.ok(s.includes("这些业务对象都由团队在 Kumi 里维护。"), s.join("\n"));
  assert.ok(s.join("").length < 400, `摘要不再是文字墙：${s.join("").length} 字`);
  assert.equal(summaryHiddenTypes(many), 45 - SUMMARY_NAMES);
  const full = ontologySummary(many, null, { full: true }).map(say);
  assert.ok(full[0].includes("类型45") && !full[0].includes("还有"), full[0]);
  // 一部分是团队维护的：超过上限时同样截断
  const mixed: OntologyDef = { ...dtc, types: [...dtc.types.filter((x) => x.origin !== "native"), ...Array.from({ length: 20 }, (_, i) => ({ ...team, name: `n${i + 1}`, title: `团队类型${i + 1}` }))] };
  const m = ontologySummary(mixed).map(say);
  assert.ok(m.includes(`${Array.from({ length: SUMMARY_NAMES }, (_, i) => `团队类型${i + 1}`).join("、")} 等 20 类由团队在 Kumi 里维护。`), m.join("\n"));
  // 规模小时不变
  assert.equal(summaryHiddenTypes(dtc), 0);
});

test("可以问的问题：基准问题优先；没有就按指标与维度生成 3–5 个，跳过暂不可算的，各用不同的指标", () => {
  assert.deepEqual(sampleQuestions(dtc, { benchmarks: ["双 11 各渠道 ROAS", " ", "a", "b", "c", "d", "e"] }), ["双 11 各渠道 ROAS", "a", "b", "c", "d"]);
  const q = sampleQuestions(dtc);
  assert.deepEqual(q, ["最近 7 天各平台的 ROAS（平台口径）是多少？", "各营销活动的花费分别是多少？", "上个月的新客复购率是多少？", "最近 4 周每周的订单数怎么变化？"]);
  assert.ok(!q.some((x) => /^ROAS是|的ROAS是/.test(x)), "暂不可算的 ROAS（自有口径）不出现");
  // 只有一个指标：一个问题
  assert.deepEqual(sampleQuestions({ ...dtc, metrics: [metric("orders")] }), ["最近 4 周每周的订单数怎么变化？"]);
});

test("中日文里半角英数与汉字之间补空格；参数标成用户内容", () => {
  const parts = phraseParts({ source: "最近 7 天各平台的{metric}是多少？", params: { metric: "ROAS（平台口径）" } });
  assert.deepEqual(parts, [
    { text: "最近 7 天各平台的 ", user: false },
    { text: "ROAS（平台口径）", user: true },
    { text: "是多少？", user: false },
  ]);
});

test("补说明：列出缺业务说明的条目（带自动生成的参考句），填好的写回定义", async () => {
  const { missingDescriptions, applyDescriptions } = await import("../src/features/ontology/readable.ts");
  const items = missingDescriptions(dtc);
  assert.equal(items.filter((x) => x.kind === "types").length, 8);
  assert.equal(items.filter((x) => x.kind === "links").length, 3);
  assert.equal(items.filter((x) => x.kind === "metrics").length, 0, "夹具的指标都写了说明");
  const link = items.find((x) => x.kind === "links" && x.name === "initiative_campaigns")!;
  assert.equal(link.title, "营销活动 → 广告活动");
  assert.equal(link.hint, "一个营销活动包含多个广告活动");
  assert.equal(items.find((x) => x.kind === "constraints" && x.name === "max_campaigns")!.hint, "一个营销活动最多包含 50 个广告活动");
  const next = applyDescriptions(dtc, { "types/marketing_initiative": " 一次大促或主题活动 ", "links/initiative_campaigns": "", "constraints/max_campaigns": "平台一次最多投 50 个" });
  assert.equal(next.types.find((x) => x.name === "marketing_initiative")!.description, "一次大促或主题活动");
  assert.equal(next.links.find((x) => x.name === "initiative_campaigns")!.description, undefined, "空的不写");
  assert.equal(next.constraints.find((x) => x.name === "max_campaigns")!.description, "平台一次最多投 50 个");
  assert.equal(missingDescriptions(next).length, items.length - 2);
});

// ── 分群的一句话（P1 N1）：shared/ontology/readable.ts，三语 ──

test("分群写成一句话：指标、连续天数、关系、负责人、属性、沿关系汇总；认不出时写出条件", async () => {
  const { segmentSentence } = await import("../shared/ontology/readable.ts");
  const cat = { def: dtc, core: null };
  const S = (where: string, extra: Record<string, unknown> = {}) => ({ name: "s", title: "分群", on: "campaign", where, ...extra });
  const hp = S("metric('platform_roas', 'last_7_days') > 3 && metric('spend') > 10000", { window: "last_7_days" });
  assert.equal(segmentSentence(hp, cat), "最近 7 天 ROAS（平台口径）高于 3，并且最近 7 天花费高于 10,000 的广告活动");
  assert.equal(segmentSentence(S("status == 'active' && daysInRow('platform_roas', '<', 1.5) >= 3"), cat), "状态是 active，并且 ROAS（平台口径）连续 3 天低于 1.5 的广告活动");
  assert.equal(segmentSentence({ ...S("budget > 0 && metric('spend', 'this_month') >= 0.8 * budget"), on: "marketing_initiative" }, cat), "预算大于 0，并且本月花费不低于预算的 80%的营销活动");
  assert.equal(segmentSentence(S("!exists(link.initiative_campaigns)"), cat), "还没归到任何营销活动的广告活动");
  assert.equal(segmentSentence(S("owner == me()"), cat), "由我负责的广告活动");
  // 走查 11 严重 4：一律从实际条件生成，认不出时写出条件本身，不拿说明（可能写着「上个月」）代替
  assert.equal(segmentSentence(S("len(name) > 3", { description: "上个月名字长的活动" }), cat), "按条件「len(name) > 3」圈出的广告活动");
  assert.equal(segmentSentence(S(""), cat), "按条件圈出的广告活动");
  // 沿关系汇总：写明「累计」（不限时间）
  assert.equal(segmentSentence({ ...S("count(link.initiative_campaigns) > 3", { description: "上个月投放多的" }), on: "marketing_initiative" }, cat), "累计广告活动数量高于 3 的营销活动");
  // 英文、日文
  assert.equal(segmentSentence(hp, cat, "en"), "广告活动 where ROAS（平台口径） over last 7 days is above 3, and 花费 over last 7 days is above 10,000");
  assert.equal(segmentSentence(S("!exists(link.initiative_campaigns)"), cat, "en"), "广告活动 where not yet in any 营销活动");
  // 界面模块设了 ui：日文里数字与单位之间是不换行空格
  assert.equal(segmentSentence(hp, cat, "ja").replace(/\u00a0/g, " "), "過去 7 日間の ROAS（平台口径）が 3 を上回る、かつ過去 7 日間の花费が 10,000 を上回る广告活动");
  assert.equal(segmentSentence(S("owner == me()"), cat, "ja"), "自分が担当する广告活动");
});

test("分群确认卡上能改的数字：每个和数字比较的阈值一项（标签是指标或属性），改了写回条件", async () => {
  const { segmentKnobs, setSegmentNumber } = await import("../shared/ontology/readable.ts");
  const cat = { def: dtc, core: null };
  const seg = { on: "campaign", where: "metric('platform_roas', 'last_7_days') > 3 && metric('spend') > 10000 && daysInRow('platform_roas', '<', 1.5) >= 3" };
  const k = segmentKnobs(seg, cat);
  assert.deepEqual(k.map((x) => [x.label, x.value]), [["ROAS（平台口径）", 3], ["花费", 10000], ["ROAS（平台口径）", 1.5], ["连续天数", 3]]);
  const next = setSegmentNumber(seg.where, k[1], 20000);
  assert.equal(next, "metric('platform_roas', 'last_7_days') > 3 && metric('spend') > 20000 && daysInRow('platform_roas', '<', 1.5) >= 3");
  assert.equal(setSegmentNumber(seg.where, k[2], 1.2), "metric('platform_roas', 'last_7_days') > 3 && metric('spend') > 10000 && daysInRow('platform_roas', '<', 1.2) >= 3");
  // 认不出的写法没有能改的数字
  assert.deepEqual(segmentKnobs({ on: "campaign", where: "len(name) > 3" }, cat), []);
  // 用了不写期间的 metric()：期间可以改（window）
  const { segmentUsesWindow } = await import("../shared/ontology/readable.ts");
  assert.equal(segmentUsesWindow(seg.where), true);
  assert.equal(segmentUsesWindow("metric('spend', 'this_month') > 1"), false);
});

test("确认卡改阈值：writeKnobs 按原位置写回，readKnobs 读回现在的值；条件被改成别的时读不回", async () => {
  const { segmentKnobs, writeKnobs, readKnobs } = await import("../shared/ontology/readable.ts");
  const where = "metric('platform_roas') > 3 && metric('spend') > 10000";
  const k = segmentKnobs({ on: "campaign", where }, { def: dtc, core: null });
  const next = writeKnobs(where, k, [2.5, 800]);
  assert.equal(next, "metric('platform_roas') > 2.5 && metric('spend') > 800");
  assert.deepEqual(readKnobs(where, k, next), [2.5, 800]);
  assert.deepEqual(readKnobs(where, k, where), [3, 10000]);
  assert.equal(readKnobs(where, k, "status == 'x'"), null);
});

// ── 自动规则（P1 N7）：ruleSentence 四种条件、三种响应、检查时间、额度；三语；句子里能改的数字 ──
test("自动规则的一句话：四种条件 × 三种响应 × 检查时间（中文）", async () => {
  const { ruleSentence, ruleKnobs, applyRuleNumbers } = await import("../shared/ontology/rules.ts");
  const cat = { def: { ...dtc, segments: [{ name: "roas_slump", title: "ROAS 连续走低", on: "campaign", where: "daysInRow('platform_roas', '<', 1.5) >= 3" }], actions: [{ name: "pause_campaign", title: "暂停广告活动", kind: "integration", op: "update", on: "campaign", parameters: { type: "object" } }] } as unknown as OntologyDef, core: null };
  const where = { where: "daysInRow('platform_roas', '<', 1.5) >= 3", type: "campaign" };
  assert.equal(
    ruleSentence({ when: where, then: [{ notify: ["owner"] }, { agent: "a1", ask: "看看原因" }] }, cat, "zh", { agent: () => "投放分析" }),
    "每天 09:00 检查：当出现 ROAS（平台口径）连续 3 天低于 1.5 的广告活动时，通知负责人，并请「投放分析」分析：看看原因（每天最多 3 次）。",
  );
  assert.equal(ruleSentence({ when: { segment: "roas_slump", on: "enter" }, check: "daily@08:30", then: [{ notify: ["creator"] }] }, cat, "zh"), "每天 08:30 检查：当广告活动进入「ROAS 连续走低」时，通知我。");
  assert.equal(ruleSentence({ when: { segment: "roas_slump", on: "leave" }, then: [{ notify: ["creator"] }] }, cat, "zh", { creator: "Yuki" }), "每天 09:00 检查：当广告活动离开「ROAS 连续走低」时，通知 Yuki。");
  assert.equal(ruleSentence({ when: { metric: { name: "spend", period: "today", op: ">=", value: 8000 } }, check: "hourly", then: [{ notify: ["creator"] }] }, cat, "zh"), "每小时检查：当今天花费不低于 8,000 时，通知我。");
  assert.equal(ruleSentence({ when: { gap: { min: 1 } }, then: [{ notify: ["ontology_owner"] }] }, cat, "zh"), "每天 09:00 检查：当本体出现新的改进建议时，通知本体所有者。");
  assert.equal(
    ruleSentence({ when: where, then: [{ notify: ["owner"] }, { action: "pause_campaign", mode: "prepare" }, { action: "pause_campaign", mode: "auto" }] }, cat, "zh"),
    "每天 09:00 检查：当出现 ROAS（平台口径）连续 3 天低于 1.5 的广告活动时，通知负责人，准备好「暂停广告活动」等你确认，并自动执行「暂停广告活动」（每次最多 5 个，每天最多 10 次）。",
  );
  // 句子里能改的数字：阈值、连续天数、检查时间
  const knobs = ruleKnobs({ when: where }, cat, "zh");
  assert.deepEqual(knobs.map((k) => [k.key, k.value]), [["where:0", 1.5], ["where:1", 3], ["time", "09:00"]]);
  const next = applyRuleNumbers({ when: where }, cat, { "where:0": 1.2, "where:1": 4, time: "10:00" });
  assert.deepEqual(next, { when: { where: "daysInRow('platform_roas', '<', 1.2) >= 4", type: "campaign" }, check: "daily@10:00" });
  assert.deepEqual(applyRuleNumbers({ when: { metric: { name: "spend", period: "today", op: ">", value: 1 } } }, cat, { value: 9 }).when, { metric: { name: "spend", period: "today", op: ">", value: 9 } });
  assert.throws(() => applyRuleNumbers({ when: where }, cat, { nope: 1 }));
  assert.throws(() => applyRuleNumbers({ when: where }, cat, { time: "25:00" }));
});

test("自动规则的一句话：英文、日文", async () => {
  const { ruleSentence } = await import("../shared/ontology/rules.ts");
  const cat = { def: dtc, core: null };
  const r = { when: { where: "daysInRow('platform_roas', '<', 1.5) >= 3", type: "campaign" }, then: [{ notify: ["owner"] }, { agent: "a1", ask: "look into it" }] };
  const en = ruleSentence(r, cat, "en", { agent: () => "Ads analyst" });
  const ja = ruleSentence(r, cat, "ja", { agent: () => "広告分析" });
  assert.match(en, /^Checked daily at 09:00: /);
  assert.match(en, /1\.5/);
  // 类型、指标的标题是定义里写的（这份夹具是中文），框架文字不能漏翻
  assert.doesNotMatch(en, /检查|通知|当|分析/);
  assert.equal(en, "Checked daily at 09:00: when a 广告活动 matches: ROAS（平台口径） below 1.5 for 3 days in a row, notify the owner, and ask “Ads analyst” to analyze: look into it (up to 3 times a day).");
  assert.match(ja, /^毎日 09:00 にチェック：/);
  assert.match(ja, /広告分析/);
});

// ── N9a-2：确认卡上的句子落库成结构（{message, params}），显示时按界面语言翻；同一份结构三语都和直接生成的一样 ──

test("分群句子、能改的阈值标签可以结构化：JSON 往返后按 zh / en / ja 显示，和直接按该语言生成的一样", async () => {
  const { segmentSentence, segmentPhrase, segmentKnobs, segmentKnobsPhrase, toMsg, msgSay } = await import("../shared/ontology/readable.ts");
  const cat = { def: dtc, core: null };
  const S = (where: string, extra: Record<string, unknown> = {}) => ({ name: "s", title: "分群", on: "campaign", where, ...extra });
  const segs = [
    S("metric('platform_roas', 'last_7_days') > 3 && metric('spend') > 10000", { window: "last_7_days" }),
    S("status == 'active' && daysInRow('platform_roas', '<', 1.5) >= 3"),
    { ...S("budget > 0 && metric('spend', 'this_month') >= 0.8 * budget"), on: "marketing_initiative" },
    S("!exists(link.initiative_campaigns) || owner == me()"),
    S("status in ['active', 'paused'] && name != null"),
    S("len(name) > 3"),
  ];
  for (const seg of segs) {
    const wire = JSON.parse(JSON.stringify(toMsg(segmentPhrase(seg, cat))));
    assert.equal(typeof wire.message, "string");
    for (const lang of ["zh", "en", "ja"] as const) assert.equal(msgSay(wire, lang), segmentSentence(seg, cat, lang), `${seg.where} · ${lang}`);
  }
  const seg = S("metric('platform_roas') > 3 && daysInRow('platform_roas', '<', 1.5) >= 3");
  const knobs = JSON.parse(JSON.stringify(segmentKnobsPhrase(seg, cat).map((k) => ({ ...k, label: toMsg(k.label) }))));
  for (const lang of ["zh", "en", "ja"] as const)
    assert.deepEqual(knobs.map((k: any) => msgSay(k.label, lang)), segmentKnobs(seg, cat, lang).map((k) => k.label));
  assert.equal(msgSay(knobs[2].label, "en"), "Days in a row");
});

test("自动规则的一句话与能改的数字可以结构化（N9a-2）：JSON 往返后三语和直接生成的一样（含英文里类型名首字母小写）", async () => {
  const { ruleSentence, rulePhrase, ruleKnobs, ruleKnobsPhrase } = await import("../shared/ontology/rules.ts");
  const { toMsg, msgSay } = await import("../shared/ontology/readable.ts");
  const cat = { def: { ...dtc, segments: [{ name: "roas_slump", title: "ROAS 连续走低", on: "campaign", where: "daysInRow('platform_roas', '<', 1.5) >= 3" }], actions: [{ name: "pause_campaign", title: "暂停广告活动", kind: "integration", op: "update", on: "campaign", parameters: { type: "object" } }] } as unknown as OntologyDef, core: null };
  const where = { where: "daysInRow('platform_roas', '<', 1.5) >= 3", type: "campaign" };
  const names = { agent: () => "投放分析", user: (id: string) => (id === "u2" ? "Yuki" : undefined), creator: "Nathan" };
  const drafts: any[] = [
    { when: where, then: [{ notify: ["owner", "creator", "u2"] }, { agent: "a1", ask: "看看原因" }] },
    { when: { segment: "roas_slump", on: "leave" }, then: [{ notify: ["creator"] }], check: "daily@10:30" },
    { when: { metric: { name: "spend", period: "today", op: ">", value: 1000 } }, then: [{ notify: ["creator"] }], check: "hourly" },
    { when: { metric: { name: "spend", period: "last_7_days", op: "<", value: 5, of: "campaign", segment: "roas_slump" } }, then: [] },
    { when: { gap: { min: 3 } }, then: [{ notify: ["ontology_owner"] }] },
    { when: where, then: [{ notify: ["owner"] }, { action: "pause_campaign", mode: "prepare" }, { action: "pause_campaign", mode: "auto" }] },
    { when: { where: "len(name) > 3", type: "campaign" }, then: [{ notify: ["owner"] }] },
  ];
  for (const r of drafts) {
    const wire = JSON.parse(JSON.stringify(toMsg(rulePhrase(r, cat, names))));
    for (const lang of ["zh", "en", "ja"] as const) assert.equal(msgSay(wire, lang), ruleSentence(r, cat, lang, names), `${JSON.stringify(r.when)} · ${lang}`);
  }
  for (const r of [drafts[0], drafts[2]]) {
    const knobs = JSON.parse(JSON.stringify(ruleKnobsPhrase(r, cat).map((k) => ({ ...k, label: toMsg(k.label) }))));
    for (const lang of ["zh", "en", "ja"] as const) assert.deepEqual(knobs.map((k: any) => msgSay(k.label, lang)), ruleKnobs(r, cat, lang).map((k) => k.label));
  }
});
