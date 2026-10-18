/**
 * 单指标问数快速通道的识别规则（shared/fast-answer.ts）：正例（中英日）走快速通道，有任何歧义都退回原路径。
 * 口径族的判断在服务端（tests/fast-answer-run.test.ts 覆盖）：这里只看纯函数交回了几个指标。
 */
import type { MemoryEntry } from "../shared/personal-memory.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recognizeFastQuestion, fastNextSteps, parseFastAnswer, periodPhrase, previousPhrase, termSpans, type FastMetricEntry } from "../shared/fast-answer.ts";

const platform = [
  { dimension: "platform", value: "meta", label: "Meta" },
  { dimension: "platform", value: "google_ads", label: "Google Ads" },
];
const CATALOG: FastMetricEntry[] = [
  { name: "core.spend", terms: ["花费", "广告花费", "消耗", "ad spend", "cost", "広告費", "spend"], spendVerb: true, options: platform },
  { name: "core.clicks", terms: ["点击", "点击量", "clicks", "クリック"], options: platform },
  { name: "core.ctr", terms: ["点击率", "CTR", "クリック率"], options: platform },
  { name: "core.platform_roas", terms: ["ROAS（平台口径）", "ROAS", "平台 ROAS", "platform ROAS"], qualifiers: ["平台口径", "platform-reported", "プラットフォーム基準"], options: platform },
  { name: "core.roas", terms: ["ROAS", "投产比"], qualifiers: ["店铺口径"] },
  { name: "core.orders", terms: ["订单数", "单量", "orders", "注文数"] },
];
const rec = (text: string) => recognizeFastQuestion(text, CATALOG);
const ok = (text: string) => {
  const r = rec(text);
  assert.ok(r.ok, `${text} → ${JSON.stringify(r)}`);
  return r as Extract<typeof r, { ok: true }>;
};
const no = (text: string, reason?: string) => {
  const r = rec(text);
  assert.equal(r.ok, false, `${text} 应退回：${JSON.stringify(r)}`);
  if (reason) assert.equal((r as { reason: string }).reason, reason, `${text}：${JSON.stringify(r)}`);
};

test("正例（中文）：一个指标 + 一个时间（+ 一个选项）", () => {
  assert.deepEqual(ok("今天花了多少"), { ok: true, metrics: ["core.spend"], period: "today", periodText: "今天" });
  assert.deepEqual(ok("今天花了多少钱？"), { ok: true, metrics: ["core.spend"], period: "today", periodText: "今天" });
  const m = ok("上周 Meta 花费");
  assert.equal(m.period, "last_week");
  assert.deepEqual(m.metrics, ["core.spend"]);
  assert.deepEqual(m.filter, { dimension: "platform", value: "meta", label: "Meta" });
  assert.equal(ok("昨天的点击率是多少").metrics.join(), "core.ctr", "「点击率」里的「点击」不算另一个指标");
  assert.equal(ok("本月一共多少订单数").period, "this_month");
  assert.equal(ok("最近 7 天的广告花费").period, "last_7_days");
  assert.equal(ok("最近七天的花费").period, "last_7_days");
  assert.equal(ok("上个月 Google Ads 的消耗").filter?.value, "google_ads");
  assert.equal(ok("这周花了多少").period, "this_week");
});

test("正例（英文、日文）", () => {
  assert.deepEqual(ok("How much did we spend yesterday?"), { ok: true, metrics: ["core.spend"], period: "yesterday", periodText: "yesterday" });
  assert.equal(ok("Meta ad spend last week").filter?.value, "meta");
  assert.equal(ok("What was our CTR this month?").metrics.join(), "core.ctr");
  assert.equal(ok("clicks in the last 14 days").period, "last_14_days");
  assert.deepEqual(ok("先週のMetaの広告費は？").metrics, ["core.spend"]);
  assert.equal(ok("今日いくら使った？").period, "today");
  assert.equal(ok("直近7日間のクリック率を教えて").period, "last_7_days");
});

test("口径族：说 ROAS 交回两个（由服务端判断要不要先问）；说了「平台 ROAS / 平台口径」时口径词算这句话的一部分", () => {
  assert.deepEqual(ok("本月 ROAS").metrics.sort(), ["core.platform_roas", "core.roas"]);
  assert.deepEqual(ok("本月平台 ROAS").metrics, ["core.platform_roas"], "被更长的叫法包住的「ROAS」不算另一个");
  const q = ok("本月 ROAS（平台口径）");
  assert.ok(q.metrics.includes("core.platform_roas"));
  assert.equal(ok("上周 platform ROAS").metrics.join(), "core.platform_roas");
});

test("反例：时间不清楚、不止一个时间", () => {
  no("花了多少", "no_period");
  no("双 11 花了多少", "multi_period");
  no("上上周花了多少", "multi_period");
  no("前天花了多少", "multi_period");
  no("今天和昨天各花了多少", "multi_period");
  no("今天花了多少钱？和昨天这个时候比多了还是少了？", "multi_period");
  no("去年 10 月的花费", "multi_period");
  no("最近 365 天的花费", "no_period");
  no("上周末花了多少", "multi_period");
  no("Q3 spend this year", "multi_period");
});

test("反例：不止一个指标、没有指标、不止一个筛选", () => {
  no("最近 7 天每天的花费和 ROAS");
  no("上周卖了多少", "no_metric");
  no("How much did Shopify sell last week?", "no_metric");
  no("双11 Meta 和 Google 各花了多少");
  no("上周 Meta 和 Google Ads 的花费", "multi_filter");
});

test("反例：多出别的词（分组、排名、原因、对象名、否定、写操作……）都退回", () => {
  no("上周 ROAS 最差的 3 个广告活动是哪些", "extra_words");
  no("上周每天的花费", "extra_words");
  no("上周各渠道的花费", "extra_words");
  no("上周按活动看花费", "extra_words");
  no("为什么上周花费涨了", "extra_words");
  no("上周春季新品活动花了多少", "extra_words");
  no("上周抖音投放花了多少钱", "extra_words");
  no("上个月抖音投放花了多少钱", "extra_words");
  no("今天没花钱吗");
  no("把今天的花费发给我", "extra_words");
  no("暂停今天花费最高的活动", "extra_words");
  no("today's spend vs yesterday", "multi_period");
  no("spend by campaign last week", "extra_words");
  no("why did spend go up last week", "extra_words");
  no("先週の広告費をキャンペーン別に", "extra_words");
  no("上周花费的趋势", "extra_words");
  no("帮我分析下 Meta 的花费", "no_period");
  no("今天花了多少".repeat(12), "too_long");
});

test("叫法的位置：英文整词、空格可有可无；中文逐字可夹空白", () => {
  assert.equal(termSpans("roic 是多少", "ROI").length, 0);
  assert.equal(termSpans("上周平台roas", "平台 ROAS").length, 1);
  assert.equal(termSpans("上周 platform  roas", "platform ROAS").length, 1);
  assert.equal(termSpans("a", "a").length, 0, "一个字的叫法不认");
});

test("期间的说法与上一期（三语）", () => {
  assert.equal(periodPhrase("last_week", "zh"), "上周");
  assert.equal(periodPhrase("last_7_days", "zh"), "最近 7 天");
  assert.equal(periodPhrase("today", "en"), "today");
  assert.equal(periodPhrase("this_month", "ja"), "今月");
  assert.equal(previousPhrase("last_week", "zh"), "上上周");
  assert.equal(previousPhrase("this_week", "zh"), null, "本周还没过完，不给上一期");
  assert.equal(previousPhrase("yesterday", "en"), "the day before");
});

test("下一步：按维度拆开、走势、和上一期或目标比；最多 3 条，文案按提问的语言", () => {
  const zh = fastNextSteps({ lang: "zh", period: "last_week", metric: "花费", filter: "Meta", breakdowns: [{ name: "campaign", title: "广告活动" }] });
  assert.deepEqual(zh.map((s) => s.label), ["按广告活动拆开", "每天的走势", "和上上周比"]);
  assert.equal(zh[0].prompt, "把上周的 Meta 花费按广告活动拆开看看");
  assert.equal(zh[1].prompt, "上周每天的 Meta 花费");
  assert.equal(zh[2].prompt, "上周的 Meta 花费和上上周比怎么样");
  const today = fastNextSteps({ lang: "zh", period: "today", metric: "花费", breakdowns: [{ name: "platform", title: "平台" }], hasGoal: true });
  assert.deepEqual(today.map((s) => s.label), ["按平台拆开", "最近 7 天的走势", "和目标比"]);
  const en = fastNextSteps({ lang: "en", period: "yesterday", metric: "Spend", breakdowns: [] });
  assert.deepEqual(en.map((s) => s.label), ["Last 7 days trend", "Compare with the day before"]);
  assert.match(en[0].prompt, /^Daily Spend for the last 7 days$/);
  const ja = fastNextSteps({ lang: "ja", period: "this_month", metric: "広告費", breakdowns: [{ name: "campaign", title: "キャンペーン" }] });
  assert.deepEqual(ja.map((s) => s.label), ["キャンペーン別に見る", "日別の推移"], "今月はまだ終わっていない：前の期間とは比べない");
  for (const s of [...zh, ...today, ...en, ...ja]) assert.ok(s.label.length <= 32 && s.prompt.length <= 80, JSON.stringify(s));
});

test("记录解析：坏数据不带", () => {
  assert.equal(parseFastAnswer(null), null);
  assert.equal(parseFastAnswer({ v: 2 }), null);
  assert.deepEqual(parseFastAnswer({ v: 1, firstCardMs: 1234.4, nextSteps: [{ label: "a", prompt: "b" }, { label: "", prompt: "x" }, 3] }), { v: 1, firstCardMs: 1234, nextSteps: [{ label: "a", prompt: "b" }] });
});

test("币种重写提醒（快速通道走查里露成了用户气泡）：按开头 + 结尾认成隐藏的重写提醒，三语", async () => {
  const { currencyReminder, isCurrencyReminder } = await import("../shared/run-guard.ts");
  const { isNudgeText, isRewriteNudgeText } = await import("../server/engine/durable/run-state.ts");
  for (const lang of ["zh", "en", "ja"] as const) {
    const t = currencyReminder(lang, { data: ["CNY"], wrong: ["USD"] });
    assert.ok(isCurrencyReminder(t), t);
    assert.ok(isNudgeText(t) && isRewriteNudgeText(t), t);
  }
  assert.equal(isCurrencyReminder("（提醒：这次取到的数据币种是 CNY"), false);
});

// ---------------------------------------------------------------- 真实空间配置的回归（r13）

// 演示空间的记忆按新的整理提示由真实模型补了结构声明（server/evals/multilingual/run-memory-declare.ts；全量核对在 tests/lang-wp4-memory.test.ts）
const DEMO_MEMORIES: MemoryEntry[] = JSON.parse(readFileSync(new URL("./fixtures/fast-answer/demo-memories.declared.json", import.meta.url), "utf8")).memories;
/** 真实复测里走快速通道的几句：演示空间的记忆不能让它们退回 */
const FAST_QUESTIONS = ["今天花了多少", "上周 Meta 花费", "昨天花了多少钱", "How much did we spend yesterday?", "先週の Meta の広告費は？"];

test("r13：演示空间的个人记忆不让单指标问题退回——「花费指标只有…」声明为事实，不是在定义「花费」；声明为定义的照旧认", async () => {
  const { memoryDefinitions, memoryFormatRules } = await import("../server/engine/intent-hints.ts");
  for (const q of FAST_QUESTIONS) {
    assert.deepEqual(memoryDefinitions(DEMO_MEMORIES, q), [], q);
    assert.deepEqual(memoryFormatRules(DEMO_MEMORIES, q), [], q);
  }
  assert.deepEqual(memoryDefinitions([{ content: "用户的花费指标只有「平台自报花费合计」一个口径，不再区分自有口径。", kind: "fact" }], "上周 Meta 花费"), []);
  // 声明为定义的照旧认（门槛 H03-1）
  assert.equal(memoryDefinitions([{ content: "我们说新客指 90 天内首单", kind: "definition", term: "新客" }], "上个月来了多少新客？")[0]?.term, "新客");
  assert.equal(memoryDefinitions([{ content: "花费指的是含税的金额", kind: "definition", term: "花费", aliases: ["spend"] }], "今天花费多少")[0]?.term, "花费");
});
