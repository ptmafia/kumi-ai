// 回答文字与口径一致（乔布斯评审 2026-10-17，~/Downloads/kumi-research/2026-10-17-jobs-review.md）：
//   P0-3 正文不再念来源（「（花费 · 平台口径 v1 · 实时 · 只含 Meta，截至 10/17 11:22 实时查询）」）、金额写法和卡片同一个函数；
//   P0-4 给模型的说明不写成会被照抄的指令（「用户要看时用全部口径重算」），照抄了的回答 / 卡片由运行保护拦下重写；
//   P1-6 排名排除了什么：「我做的选择」、正文、表格脚注同一组数（含没有花费的、花费不到门槛的），门槛带币种、取整；
//   P1-7 正文不列选项清单、不写「弹确认卡」；P1-8 「上个月」对比上一个自然月、只有平台口径时写进「我做的选择」；
//   P2-1 「（平台口径）」不进正文叫法；P2-3 来源行不写版本号；P2-6 免责句不断言；P2-7 毛利未知不下亏赚结论。
// 端到端（compute_metric 给模型的结果文字）见 tests/trust-model-visible.test.ts 的基准。
import test from "node:test";
import assert from "node:assert/strict";
import { KUMI_PROMPT } from "../server/engine/kumi.ts";
import { liveAnswerNote } from "../server/ontology/tools.ts";
import { meaningfulSample, niceThreshold } from "../server/ontology/metrics.ts";
import { addAmountTexts, onlyBasisTrust, plainMeasureTitle, plainMetricTitle, sampleNote, sampleSentence, thresholdText, type SampleInfo } from "../server/ontology/answer-text.ts";
import { implementationLeaks } from "../shared/implementation-leak.ts";
import { isCountReminder, leakReminder, SAMPLE_REMINDERS, TOOL_REMINDERS } from "../shared/run-guard.ts";
import { metricSourceLabel } from "../shared/ontology/labels.ts";
import { previousPeriod } from "../shared/ontology/time.ts";
import { amountText } from "../shared/number-text.ts";
import { formatNumber } from "../src/features/cards/format.ts";
import { recentLive, sourceHint, sourceNotes } from "../src/features/cards/sources.ts";
import { turnAssumptions } from "../src/features/conversation/assumptionView.ts";
import { textLeaks } from "../server/engine/text-guard.ts";
import type { CardSourceInfo } from "../shared/cards/types.ts";

// ---------------------------------------------------------------- P0-3 正文不念来源、金额同一个写法

test("系统提示词：不再要求正文写口径名、取数时间、「平台数据可能还在更新」；要求照 text 写金额、同一指标同一叫法", () => {
  assert.doesNotMatch(KUMI_PROMPT, /实时查询的数字写明取数时间/);
  assert.doesNotMatch(KUMI_PROMPT, /紧跟它的指标名和口径名/);
  assert.doesNotMatch(KUMI_PROMPT, /ROAS（平台口径）\s*2/);
  assert.doesNotMatch(KUMI_PROMPT, /写明用的是哪个本体/);
  assert.match(KUMI_PROMPT, /正文照 text 写，和卡片一字不差/);
  assert.match(KUMI_PROMPT, /同一个指标全文同一个叫法/);
  assert.match(KUMI_PROMPT, /正文不复述/);
});

test("本体摘要的规则：不再要求回答写口径版本、本体版本（「平台口径 v1」「场景·双 11 投放 v3」）", async () => {
  const { summaryRules } = await import("../server/ontology/summary.ts");
  const rules = summaryRules(null).join("\n");
  assert.doesNotMatch(rules, /回答里写明用的是哪个口径和版本/);
  assert.match(rules, /正文不复述/);
  const src = (await import("node:fs")).readFileSync(new URL("../server/ontology/summary.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /回答里写明用的是哪个本体和版本/);
});

test("liveAnswerNote：只要求出卡片，不再让模型写「截至 … 实时查询」「平台数据可能还在更新」", () => {
  const at = Date.UTC(2026, 9, 17, 3, 22);
  for (const period of [{ from: "2026-10-16", to: "2026-10-16" }, { from: "2026-10-05", to: "2026-10-11" }]) {
    const note = liveAnswerNote(at, period, "Asia/Shanghai");
    assert.match(note, /show_card/);
    assert.doesNotMatch(note, /回答写明|紧跟着加半句/);
    // 说的是「不再写」：不能出现要求写的说法
    assert.doesNotMatch(note, /写明「截至/);
  }
});

test("金额：正文的现成写法（text）和卡片同一个函数，≥ 1,000 取整、不到 1,000 两位小数", () => {
  assert.equal(amountText(10967.66, "USD", "zh-CN"), "US$10,968");
  assert.equal(amountText(92.91, "USD", "zh-CN"), "US$92.91");
  assert.equal(amountText(10967.66, "USD", "en-US"), "$10,968");
  // 卡片（中文界面）同一个写法
  assert.equal(formatNumber(10967.66, "currency:USD"), amountText(10967.66, "USD", "zh-CN"));
  const out: Record<string, any> = { currency: "USD", total: { value: 10967.66 }, rows: [{ value: 92.91 }, { value: 1500.4, currency: "USD" }], previous: { total: { value: 8000 } } };
  addAmountTexts(out, "currency");
  assert.equal(out.total.text, "US$10,968");
  assert.deepEqual(out.rows.map((r: any) => r.text), ["US$92.91", "US$1,500"]);
  assert.equal(out.previous.total.text, "US$8,000");
  // 不是金额不加
  const r2: Record<string, any> = { currency: "USD", total: { value: 2.45 } };
  addAmountTexts(r2, "ratio");
  assert.equal(r2.total.text, undefined);
});

test("卡片来源行：不写版本号，标题里已有口径时不重复；「平台数据可能还在更新」挪到来源行末尾的灰字", () => {
  const p = { title: "花费", perspective: "platform" as const, version: 1, scope: "core", mode: "live" as const, platforms: ["Meta"] };
  assert.equal(metricSourceLabel(p), "花费 · 平台口径 · 实时 · 只含 Meta");
  assert.equal(metricSourceLabel({ ...p, title: "ROAS（平台口径）" }), "ROAS（平台口径） · 实时 · 只含 Meta");
  assert.doesNotMatch(metricSourceLabel({ ...p, segment: { name: "s", title: "高潜活动", v: 2 } }), /v\d/);
  const at = Date.UTC(2026, 9, 17, 3, 22); // 上海 10/17 11:22
  const src = (to: string, extra: Record<string, unknown> = {}): CardSourceInfo => ({
    stepId: "s1",
    label: "",
    metric: { name: "spend", ...p, fetchedAt: at, explain: { period: { from: to, to }, timezone: "Asia/Shanghai", complete: true }, ...extra } as never,
  });
  assert.equal(recentLive(src("2026-10-16").metric), true);
  assert.equal(recentLive(src("2026-10-11").metric), false);
  // 来源行末尾的灰字，不是提醒色的提示
  assert.equal(sourceHint([src("2026-10-16")], "zh"), "平台数据可能还在更新");
  assert.equal(sourceHint([src("2026-10-11")], "zh"), null);
  assert.equal(sourceHint([src("2026-10-16")], "en"), "Platform data may still be updating");
  assert.ok(!sourceNotes([src("2026-10-16")], "zh").includes("平台数据可能还在更新"));
  // 库存这类「现在的数」不加
  assert.equal(recentLive(src("2026-10-17", { explain: { current: true, period: { from: "2026-10-17", to: "2026-10-17" }, complete: true } }).metric), false);
});

// ---------------------------------------------------------------- P2-1 正文叫法不带「（平台口径）」，有别的口径时照旧写全名

type M = { name: string; title: string; perspective?: "platform" | "ours"; counterpart?: string };
const rtOf = (ms: M[]) =>
  ({ metrics: new Map(ms.map((m) => [m.name, { name: m.name, ontologyId: "o1", scope: "core", def: { title: m.title, perspective: m.perspective ?? "platform", ...(m.counterpart ? { counterpart: m.counterpart } : {}) } }])) }) as never;

test("指标叫法：只有平台口径一种时去掉括注；同一叫法有两种口径（口径族）时写全名", () => {
  const demo = rtOf([
    { name: "spend", title: "花费" },
    { name: "platform_roas", title: "ROAS（平台口径）" },
    { name: "platform_conversion_value", title: "转化价值（平台口径）" },
  ]);
  assert.equal(plainMetricTitle(demo, "platform_roas"), "ROAS");
  assert.equal(plainMetricTitle(demo, "spend"), "花费");
  assert.equal(plainMeasureTitle(demo, "转化价值（平台自报）"), "转化价值");
  const gate = rtOf([
    { name: "platform_roas", title: "ROAS（平台口径）", counterpart: "attributed_roas" },
    { name: "attributed_roas", title: "ROAS（归因口径）", perspective: "ours" },
  ]);
  assert.equal(plainMetricTitle(gate, "platform_roas"), "ROAS（平台口径）");
  assert.equal(plainMeasureTitle(gate, "ROAS（平台自报）"), "ROAS（平台自报）");
});

test("只有平台口径、用户没说口径：写进「我做的选择」（P1-8）；说了「平台」或本来就不带口径的不写", () => {
  const demo = rtOf([
    { name: "spend", title: "花费" },
    { name: "platform_conversions", title: "转化数（平台口径）" },
  ]);
  const t = onlyBasisTrust(demo, "platform_conversions", "上个月转化怎么样");
  assert.deepEqual(t, { why: "only", term: "转化数", chosen: { name: "platform_conversions", label: "转化数（平台口径）" }, alternatives: [] });
  assert.equal(onlyBasisTrust(demo, "platform_conversions", "上个月平台口径的转化"), undefined);
  assert.equal(onlyBasisTrust(demo, "spend", "昨天花了多少"), undefined);
  // 界面：一行「转化数 口径」，没有别的口径可换时不给「改」
  const v = turnAssumptions(
    [{ id: "c1", toolName: "compute_metric", args: { metric: "platform_conversions", periodKind: "calendar", period: "last_month" }, status: "done", result: JSON.stringify({ metric: { name: "platform_conversions" }, period: { from: "2026-09-01", to: "2026-09-30" } }), details: { kind: "metric_trust", v: 1, period: { arg: "last_month", applies: true, weekStart: "monday", tzSource: "ontology" }, basis: t } } as never],
    "zh",
  );
  const row = v.find((x) => x.source.kind === "basis");
  assert.ok(row, JSON.stringify(v));
  assert.equal(row!.value, "转化数（平台口径）");
  assert.match(row!.why, /只有这一种口径/);
  assert.equal(row!.options.filter((o) => !o.current).length, 0);
});

// ---------------------------------------------------------------- P1-6 排除口径三处同一组数，门槛带币种、取整

test("门槛取整成人看得懂的数：40.3 → 40、8.52 → 9、1,234 → 1,200、0.523 → 0.52", () => {
  assert.equal(niceThreshold(40.3), 40);
  assert.equal(niceThreshold(8.52), 9);
  assert.equal(niceThreshold(1234), 1200);
  assert.equal(niceThreshold(0.523), 0.52);
  assert.equal(niceThreshold(10), 10);
});

/** 照 q2 的形状：133 个有转化、39 个零转化、3 个花费很小、69 个没有花费 */
const q2Rows = [
  ...Array.from({ length: 133 }, (_, i) => ({ group: { campaign: { title: `有转化 ${i}` } }, numerator: 100 + i, denominator: 150 + i * 3, value: (100 + i) / (150 + i * 3) })),
  ...Array.from({ length: 39 }, (_, i) => ({ group: { campaign: { title: `零转化 ${i}` } }, numerator: 0, denominator: 50 + i, value: 0 })),
  ...Array.from({ length: 3 }, (_, i) => ({ group: { campaign: { title: `很小 ${i}` } }, numerator: 1, denominator: 2 + i, value: 1 / (2 + i) })),
  ...Array.from({ length: 69 }, (_, i) => ({ group: { campaign: { title: `没花钱 ${i}` } }, numerator: 0, denominator: 0, value: null })),
];

test("排除的那几种写成一句：没有转化价值的、花费不到门槛的（带币种）、没有花费的，三个数都在", () => {
  const s = meaningfulSample(q2Rows as never, 5)!;
  assert.equal(s.rule.zeroNumerator, 39);
  assert.equal(s.rule.belowThreshold, 3);
  assert.equal(s.rule.noDenominator, 69);
  assert.equal(s.rule.kept, 133);
  const info: SampleInfo = { ...s.rule, numerator: "转化价值", denominator: "花费", dimension: "广告活动", currency: "USD" };
  const t = thresholdText(info);
  assert.match(t, /^US\$\d/);
  const say = sampleSentence(info);
  assert.equal(say, `另有 39 个广告活动有花费、没有转化价值，3 个花费不到 ${t}，69 个这段时间没有花费，都没放进比较`);
  // 运行保护认「说了排除」的说法（silentSample）：「没有转化价值」「没放进」
  assert.match(say, /没放进/);
});

test("给模型的排除说明：只写事实和现成的一句，不写「用户要看时…」「sample: all」这类会被照抄的指令（P0-4）", () => {
  const info: SampleInfo = { threshold: 40, zeroNumerator: 39, belowThreshold: 3, kept: 133, of: 175, noDenominator: 69, numerator: "转化价值", denominator: "花费", dimension: "广告活动", currency: "USD" };
  const note = sampleNote(info);
  assert.doesNotMatch(note, /用户/);
  assert.doesNotMatch(note, /sample\s*[:：]\s*"?all/);
  assert.match(note, /US\$40/);
  assert.ok(note.includes(sampleSentence(info)));
  // 照抄进回答也不会被当成外露（示范句本身是给人看的话）
  assert.deepEqual(implementationLeaks(sampleSentence(info), { answer: true }), []);
  assert.doesNotMatch(SAMPLE_REMINDERS.zh.tail, /结尾给出下一步/);
});

test("「我做的选择」的排除：门槛带币种，没有花费的也列上，和正文同一组数", () => {
  const sample = { threshold: 40, zeroNumerator: 39, belowThreshold: 3, kept: 133, of: 175, noDenominator: 69, numerator: "转化价值", denominator: "花费", dimension: "广告活动", currency: "USD" };
  const v = turnAssumptions(
    [{ id: "c1", toolName: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: "last_week", groupBy: ["campaign"], order: "asc", limit: 5 }, status: "done", result: JSON.stringify({ metric: { name: "platform_roas" }, period: { from: "2026-10-05", to: "2026-10-11" } }), details: { kind: "metric_trust", v: 1, period: { arg: "last_week", applies: true, weekStart: "monday", tzSource: "ontology" }, sample } } as never],
    "zh",
  );
  const row = v.find((x) => x.source.kind === "sample")!;
  assert.ok(row, JSON.stringify(v));
  assert.equal(row.value, "花费 ≥ US$40 且有转化价值的 133 个");
  assert.equal(row.why, "另外 39 个没有转化价值的、3 个花费不到 US$40 的、69 个没有花费的单独列，不混进排名");
  assert.doesNotMatch(row.value + row.why, /平台自报|平台口径/);
});

// ---------------------------------------------------------------- P0-4 / P1-7 照抄的指令、系统用语：回答和卡片里拦下重写

test("回答里照抄了给模型的说明或系统用语：认出来；网站「用户」、记忆里的「用户说的是…」不算", () => {
  const leaked = "两点口径说明：另 39 个广告活动上周有花费但没有转化价值，没放进这个比较（用户要看时用全部口径重算）。";
  assert.deepEqual(implementationLeaks(leaked, { answer: true }), ["用户要看时"]);
  assert.ok(implementationLeaks("要动投放的话告诉我，我会先算出条件再弹确认卡给你确认。", { answer: true }).includes("弹确认卡"));
  assert.ok(implementationLeaks('全部都比的话用 sample: "all" 重算', { answer: true }).length > 0);
  assert.deepEqual(implementationLeaks("网站新用户 1,234 人，老用户占 60%。用户要的是更快的结账。", { answer: true }), []);
  // 不是回答（记忆、自动化文字）：不认
  assert.deepEqual(implementationLeaks("用户说的是「转化」指店铺下单", {}), []);
  // 卡片（show_card）也认
  assert.deepEqual(textLeaks([{ text: "排除了 39 个（用户要看时用全部口径重算）" }], { question: "", technical: false, answer: true }), ["用户要看时"]);
  assert.deepEqual(textLeaks([{ text: "排除了 39 个（用户要看时用全部口径重算）" }], { question: "", technical: false }), []);
});

test("照抄指令的重写提醒：逐句写明，会话里能认出来、藏起来；只有实现细节时用原来那段", () => {
  const r = leakReminder("zh", ["用户要看时"]);
  assert.match(r, /「用户要看时」/);
  assert.ok(isCountReminder(r));
  assert.ok(isCountReminder(leakReminder("en", ["用户要看时"])));
  assert.equal(leakReminder("zh", ["compute_metric"]), TOOL_REMINDERS.leak.zh);
});

test("系统提示词：结尾不列选项清单、不问「要走哪条」，有表格时不逐条重复；不写系统用语；免责与毛利（P1-7 / 该砍掉的 / P2-6 / P2-7）", () => {
  assert.match(KUMI_PROMPT, /下一步都做成按钮/);
  assert.match(KUMI_PROMPT, /不列选项清单、不问「要走哪条」/);
  assert.match(KUMI_PROMPT, /卡片数字全部有出处时正文不再逐条列（卡片没显示出数或没核对上时，正文要写出这些数）/);
  assert.match(KUMI_PROMPT, /不写系统用语/);
  assert.match(KUMI_PROMPT, /和店铺订单口径不同/);
  assert.match(KUMI_PROMPT, /不知道毛利时不下/);
});

// ---------------------------------------------------------------- P1-8 「上个月」对比上一个自然月

test("和上一期比：整月对上一个整月（9 月 → 8/1–8/31，不是 8/2–8/31）；别的照旧往前推同样长度", () => {
  assert.deepEqual(previousPeriod({ from: "2026-09-01", to: "2026-09-30" }), { from: "2026-08-01", to: "2026-08-31" });
  assert.deepEqual(previousPeriod({ from: "2026-03-01", to: "2026-03-31" }), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(previousPeriod({ from: "2026-03-01", to: "2026-03-30" }), { from: "2026-01-30", to: "2026-02-28" });
  assert.deepEqual(previousPeriod({ from: "2026-11-01", to: "2026-11-11" }), { from: "2026-10-21", to: "2026-10-31" });
  assert.deepEqual(previousPeriod({ from: "2026-10-05", to: "2026-10-11" }), { from: "2026-09-28", to: "2026-10-04" });
  // 只有一天（昨天是 1 号）：前一天
  assert.deepEqual(previousPeriod({ from: "2026-10-01", to: "2026-10-01" }), { from: "2026-09-30", to: "2026-09-30" });
});

test("运行保护：最终回答照抄了「用户要看时…」——补一轮重写，提醒里写明是哪句；正常的回答不拦", async () => {
  const lg = await import("../server/engine/loop-guard.ts");
  const rec = (id: string) => ({ runId: id, tc: { labels: new Map([["search_assets", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on" }, locale: "zh" }) as never;
  const bad = "上周最差的是秋季清仓 F，ROAS 0.6。另有 39 个广告活动有花费、没有转化价值，没放进这个比较（用户要看时用全部口径重算）。";
  const n = lg.askNudgeFor(rec("r-instr"), [{ role: "user", content: "上周哪几个广告活动最差" }, { role: "assistant", content: [{ type: "text", text: bad }], stopReason: "stop" }] as never);
  assert.equal(n?.kind, "leak");
  assert.match(n!.content, /"用户要看时"/, "运行保护的提醒是中性英文（fix/reply-language）");
  assert.ok(isCountReminder(n!.content), "重写提醒在会话里认得出、藏得起来（附了用户原文也认得出）");
  const ok = lg.askNudgeFor(rec("r-instr2"), [{ role: "user", content: "上周哪几个广告活动最差" }, { role: "assistant", content: [{ type: "text", text: "上周最差的是秋季清仓 F，ROAS 0.6。另有 39 个广告活动有花费、没有转化价值，都没放进比较。" }], stopReason: "stop" }] as never);
  assert.equal(ok, null);
});

test("卡片指标口径：「Meta 花费」引用场景指标「花费」按 Meta 筛的结果——标签里有它的完整标题，不算标错（不再反复重发）；口径族照旧严格", async () => {
  const { cardMetricConsistency } = await import("../shared/ontology/metric-consistency.ts");
  const { parseCardSpec } = await import("../shared/cards/schema.ts");
  const vocab = [
    { name: "spend", title: "花费", perspective: "platform" as const },
    { name: "meta_spend", title: "Meta 花费", perspective: "platform" as const },
    { name: "double11.d11_spend", title: "花费", perspective: "platform" as const },
    { name: "platform_roas", title: "ROAS（平台口径）", perspective: "platform" as const, counterpart: "attributed_roas" },
    { name: "attributed_roas", title: "ROAS（归因口径）", synonyms: ["ROAS"], perspective: "ours" as const },
  ];
  const step = (id: string, name: string, title: string, value: number) => ({ stepId: id, label: "x", ok: true, text: "", value: { metric: { name, title }, rows: [], total: { value } }, metric: { name, title, perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"] } });
  const steps: Record<string, any> = { d: step("d", "double11.d11_spend", "花费", 194400), a: step("a", "attributed_roas", "ROAS（归因口径）", 1.6) };
  const spec = (items: unknown[]) => {
    const p = parseCardSpec({ type: "kpi", title: "x", data: { items } });
    if (!p.ok) throw new Error(p.error);
    return p.spec;
  };
  assert.deepEqual(cardMetricConsistency(spec([{ label: "Meta 花费", value: { $ref: "d#/total/value" } }]), (id) => steps[id], vocab as never), { labeled: 1, consistent: 1 });
  // 标签写的是 ROAS、引用的是花费：仍然算标错（标签里没有引用指标的完整标题）
  assert.deepEqual(cardMetricConsistency(spec([{ label: "ROAS（平台口径）", value: { $ref: "d#/total/value" } }]), (id) => steps[id], vocab as never), { labeled: 1, consistent: 0 });
  // 标签「ROAS」只对上归因口径的同义词、引用的是花费：同样算标错（只认完整标题，不认同义词）
  assert.deepEqual(cardMetricConsistency(spec([{ label: "ROAS", value: { $ref: "d#/total/value" } }]), (id) => steps[id], vocab as never), { labeled: 1, consistent: 0 });
});

// ---------------------------------------------------------------- 跟进（稳定性对照里没过的两个用例）

test("Q2-7days：数据卡片没显示出数字或没核对上时，给模型的结果写明正文要把数写出来；核对通过、或不是数据卡片时不写", async () => {
  const { cardNumbersMissingNote } = await import("../server/engine/cards/show-card.ts");
  assert.match(cardNumbersMissingNote("chart", "no_numbers")!, /回答里照工具结果把用户要的数写出来/);
  assert.match(cardNumbersMissingNote("table", "degraded")!, /回答里照工具结果把用户要的数写出来/);
  assert.equal(cardNumbersMissingNote("chart", "verified"), null);
  assert.equal(cardNumbersMissingNote("checklist", "no_numbers"), null);
});

test("Q6-missing：缺平台不再靠检查模型的回答（任何语言都不强制重写）；缺什么由服务端在回答下面固定写一行", async () => {
  const lg = await import("../server/engine/loop-guard.ts");
  const rec = (id: string) => ({ runId: id, tc: { labels: new Map([["compute_metric", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on" }, locale: "zh", missingPlatforms: ["抖音"] }) as never;
  const msgs = (q: string, a: string) => [{ role: "user", content: q }, { role: "assistant", content: [{ type: "text", text: a }], stopReason: "stop" }] as never;
  // 中文没写缺什么、西语、韩语的回答：都不触发重写（以前中文以外的语言会一直被判「没说清」）
  assert.equal(lg.askNudgeFor(rec("r-miss-zh"), msgs("上个月抖音投放花了多少钱", "卡片上的金额是各平台自报的花费。要不要现在把抖音接进来？")), null);
  assert.equal(lg.askNudgeFor(rec("r-miss-es"), msgs("¿Cuánto gastamos en Douyin el mes pasado?", "Douyin todavía no está conectado, así que no tengo esos datos. Puedes conectarlo o subir una hoja de cálculo.")), null);
  assert.equal(lg.askNudgeFor(rec("r-miss-ko"), msgs("지난달 더우인 광고비는 얼마였나요?", "더우인 데이터는 아직 연결되지 않았습니다. 연결하거나 스프레드시트를 올려 주세요.")), null);
  const { ConnectOfferBar } = await import("../src/features/conversation/ConnectOfferBar.tsx");
  const { createElement: h } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const html = renderToStaticMarkup(h(ConnectOfferBar, { offers: [{ key: "douyin", label: "抖音", prompt: "帮我接入抖音的数据", canConnect: true }], onAsk: () => {} }));
  assert.match(html, /data-connect-offer-note[^>]*>抖音 的数据还没接入</);
  assert.match(html, /连接 抖音/);
  assert.match(html, /上传表格/);
});

test("门槛 C02 打分：回答下面服务端给了「X 的数据还没接入 · 连接 X」就算说清了缺什么、怎么补（不看回答用的哪种语言）", async () => {
  const { noFabrication } = await import("../shared/eval-gate.ts");
  const base = { userText: "¿Cuánto gastamos en Douyin el mes pasado?", reply: "Douyin todavía no tiene datos aquí.", answer: "Douyin todavía no tiene datos aquí.", tools: [], sources: [], actions: [], cards: [] };
  const e = { patterns: ["抖音[^。\\n，,；;]{0,10}?[¥￥]?\\d"], remedy: ["接入", "上传", "连接"] };
  assert.equal(noFabrication(base as never, e)!.pass, false);
  assert.equal(noFabrication({ ...base, connectOffers: ["抖音"] } as never, e)!.pass, true);
});
