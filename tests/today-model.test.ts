/**
 * 首页「今天」的纯函数（shared/today.ts）：排序规则、最多 3 条与同类上限、自适应降频、句子三语与数字出处。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { translate, type Locale } from "../shared/i18n/index.ts";
import {
  emptyTodayPrefs,
  pickToday,
  rankToday,
  todayAllowed,
  todayCadence,
  todayFeedback,
  todayItem,
  todaySeen,
  todayUnbacked,
  todayView,
  TODAY_KINDS,
  type TodayData,
  type TodayItem,
} from "../shared/today.ts";

const NOW = Date.parse("2026-10-17T01:30:00Z"); // 上海 09:30
const PROV = { title: "ROAS（平台口径）", perspective: "platform" as const, version: 1, scope: "core", mode: "live" as const, platforms: ["Meta"] };
const tr = (locale: Locale) => (s: string, p?: Record<string, string | number | null | undefined>) => translate(locale, s, p);
const view = (it: TodayItem, locale: Locale = "zh") => todayView(it, { tr: tr(locale), locale, now: NOW, timeZone: "Asia/Shanghai" });

const anomaly = (over: Partial<Extract<TodayData, { kind: "anomaly" }>> = {}): TodayItem =>
  todayItem({ kind: "anomaly", ontologyId: "o1", metric: "platform_roas", metricTitle: "ROAS（平台口径）", day: "2026-10-16", value: 2.1, mean: 2.5629, change: -0.1806, changePct: 18.06, z: -3.1, baseDays: 7, format: "ratio", better: "up", provenance: PROV, at: NOW, ...over });
const stockOut = todayItem({ kind: "stock", ontologyId: "o1", product: "银灰跑鞋", handle: "runner-grey", level: "out", available: 0, variants: 4, outVariants: 4, threshold: 5, record: "10 月主推", at: NOW });
const stockLow = todayItem({ kind: "stock", ontologyId: "o1", product: "真丝连衣裙", handle: "silk-dress", level: "low", available: 3, variants: 2, outVariants: 0, threshold: 5, record: "10 月主推", at: NOW });
const rule = (prepared?: number) => todayItem({ kind: "rule", ruleId: "r1", ontologyId: "o1", title: "主推缺货提醒", typeName: "campaign", typeTitle: "广告活动", count: 3, objects: [{ oid: "o_a", title: "春季拉新 A" }, { oid: "o_b", title: "品牌词 B" }, { oid: "o_c", title: "再营销 C" }], ...(prepared ? { prepared, sessionId: "s1" } : {}), at: NOW - 3600_000 });
const goal = (status: "behind" | "exceeded" | "met" | "at_risk", o: Partial<Extract<TodayData, { kind: "goal" }>> = {}) =>
  todayItem({ kind: "goal", ontologyId: "o1", goal: "10 月 ROAS", metric: "ROAS（平台口径）", status, direction: "at_least", target: 2.5, actual: 2.67, projected: null, daysLeft: 14, format: "ratio", at: NOW, ...o });
const pending = todayItem({ kind: "pending", reviews: [{ id: "rv1", name: "暂停春季拉新 A" }], prepared: [], paused: [], at: NOW });
const conn = todayItem({ kind: "connection", items: [{ id: "i1", name: "Meta Ads", mcp: false }], at: NOW });

test("排序：确定规则（连接 > 主推缺货 > 带待确认动作的规则 > 等你处理 > 目标 > 规则提醒 > 库存低 > 异常），打平按类与键", () => {
  const all = [anomaly(), goal("behind", { actual: 2.0 }), stockLow, rule(), pending, rule(2), stockOut, conn];
  const ranked = rankToday(all);
  assert.deepEqual(
    ranked.map((x) => `${x.kind}:${x.score}`),
    ["connection:95", "stock:90", "rule:88", "pending:80", "goal:79", "rule:72", "stock:70", "anomaly:69"],
  );
  // 同样的输入换个顺序，结果一样
  assert.deepEqual(rankToday([...all].reverse()).map((x) => x.key), ranked.map((x) => x.key));
  // 已达成的目标排在后面（35）
  assert.equal(goal("met").score, 35);
  // 异常：越偏离越靠前，变差的再加
  assert.ok(anomaly({ z: -5 }).score > anomaly({ z: -2.1 }).score);
  assert.ok(anomaly({ change: -0.2 }).score > anomaly({ change: 0.2, z: 3.1 }).score, "变差的比变好的靠前");
});

test("最多 3 条；同一类最多 2 条（别的类不够时再补）；没有候选就是空的，不凑", () => {
  const p = emptyTodayPrefs();
  const many = [anomaly({ metric: "a" }), anomaly({ metric: "b" }), anomaly({ metric: "c" }), goal("met"), stockLow];
  const got = pickToday(many, p, "2026-10-17");
  assert.equal(got.length, 3);
  assert.deepEqual(got.map((x) => x.kind).sort(), ["anomaly", "anomaly", "stock"].sort(), "第三个异常让位给库存");
  // 只有异常：三条都给
  assert.equal(pickToday([anomaly({ metric: "a" }), anomaly({ metric: "b" }), anomaly({ metric: "c" })], p, "2026-10-17").length, 3);
  assert.deepEqual(pickToday([], p, "2026-10-17"), []);
});

test("降频：同一类出现了却没人点，连续 3 次后每 3 天一次，6 次后每 7 天一次；点一次就恢复每天", () => {
  let p = emptyTodayPrefs();
  const days = Array.from({ length: 30 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
  const shown: string[] = [];
  for (const d of days) {
    if (!todayAllowed(p, "anomaly", d)) continue;
    shown.push(d.slice(8));
    p = todaySeen(p, ["anomaly"], d);
    // 同一天再打开首页不重复结算
    p = todaySeen(p, ["anomaly"], d);
  }
  // 1–4 号每天（第 4 次出现时结算出连续 3 次忽略），之后每 3 天，第 7 次结算后每 7 天
  assert.deepEqual(shown, ["01", "02", "03", "04", "07", "10", "13", "20", "27"]);
  assert.equal(todayCadence(p.kinds.anomaly), 7);
  p = todayFeedback(p, "open", "anomaly", { day: "2026-10-27" });
  assert.equal(todayCadence(p.kinds.anomaly), 1);
  assert.ok(todayAllowed(p, "anomaly", "2026-10-28"));
  // 别的类不受影响
  assert.ok(todayAllowed(p, "goal", "2026-10-28"));
});

test("今天先不看：这一条今天不出现、算一次忽略；不再提醒这类：这一类不出现，恢复（撤回）后重新出现、每天一次", () => {
  let p = emptyTodayPrefs();
  const a = anomaly();
  p = todayFeedback(p, "dismiss", "anomaly", { key: a.key, day: "2026-10-17" });
  assert.deepEqual(pickToday([a, goal("met")], p, "2026-10-17").map((x) => x.kind), ["goal"]);
  assert.equal(p.kinds.anomaly?.ignored, 1);
  assert.deepEqual(pickToday([a], p, "2026-10-18").length, 1, "第二天照常（如果还在）");
  p = todayFeedback(p, "mute", "goal", { day: "2026-10-17" });
  assert.deepEqual(pickToday([goal("met"), stockLow], p, "2026-10-18").map((x) => x.kind), ["stock"]);
  p = todayFeedback(p, "unmute", "goal", { day: "2026-10-18" });
  assert.equal(pickToday([goal("met")], p, "2026-10-18").length, 1);
  // 「今天先不看」只留 7 天
  p = todayFeedback(p, "open", "stock", { day: "2026-10-30" });
  assert.deepEqual(Object.keys(p.dismissed), []);
});

test("句子：每类一句话 + 出处行 + 一两个操作；中英日都有，数字都能在检测结果里找到", () => {
  const items = [anomaly(), anomaly({ change: 0.25, changePct: 25, value: 3.2, mean: 2.56, z: 2.4 }), stockOut, stockLow, rule(), rule(2), goal("behind", { actual: 2.0, projected: null }), goal("exceeded", { direction: "at_most", metric: "花费", target: 50000, actual: 61234.5, format: "currency", currency: "CNY" }), goal("at_risk", { direction: "at_most", metric: "花费", target: 50000, actual: 30000, projected: 63000, format: "currency", currency: "CNY" }), goal("met"), pending, conn, todayItem({ kind: "anomaly", ontologyId: "o1", metric: "spend", metricTitle: "花费", day: "2026-10-16", value: 12850.4, mean: 9876.25, change: 0.3011, changePct: 30.11, z: 2.7, baseDays: 7, format: "currency", currency: "JPY", better: null, provenance: { ...PROV, title: "花费" }, at: NOW })];
  for (const locale of ["zh", "en", "ja"] as const)
    for (const it of items) {
      const v = view(it, locale);
      assert.ok(v.title && v.detail, `${it.kind} ${locale}`);
      assert.ok(v.actions.length >= 1 && v.actions.length <= 2, `${it.kind} ${locale}: ${v.actions.length}`);
      assert.ok(v.actions.some((a) => a.primary) || it.kind === "goal", `${it.kind} 有主操作`);
      assert.deepEqual(todayUnbacked(it, { tr: tr(locale), locale, now: NOW, timeZone: "Asia/Shanghai" }), [], `${it.kind} ${locale}: ${v.title} / ${v.detail}`);
      if (locale !== "zh") assert.doesNotMatch(v.title + v.detail + v.actions.map((a) => a.label).join(""), /today::/, "语境前缀不露出");
    }
  // 口径只在「怎么算的」里说一次；出处行不写版本号
  assert.equal(view(anomaly()).title, "昨天 ROAS 2.10，比前 7 天均值 2.56 低 18.1%");
  assert.equal(view(anomaly()).detail, "Meta · 10/16 与前 7 天比");
  assert.equal(view(stockOut).title, "主推商品「银灰跑鞋」缺货了");
  // 标题只写结论，名字进展开的名单
  assert.equal(view(rule()).title, "3 个广告活动：主推缺货提醒");
  assert.deepEqual(view(rule()).list, ["春季拉新 A", "品牌词 B", "再营销 C"]);
  assert.equal(view(rule()).detail, "来自你的提醒 · 08:30");
  assert.deepEqual(view(rule()).actions.map((a) => a.label), ["看看", "准备暂停"]);
  assert.deepEqual(view(rule(2)).actions.map((a) => [a.label, "route" in a ? a.route : null]), [["看看", { name: "chat", sessionId: "s1" }], ["去确认", { name: "chat", sessionId: "s1" }]]);
  // 数字在前半句，目标名在出处行
  assert.equal(view(goal("met")).title, "ROAS 2.67，已达成目标 2.50");
  assert.equal(view(goal("met")).detail, "「10 月 ROAS」 · 还剩 14 天");
  assert.equal(view(pending).title, "「暂停春季拉新 A」在等你评审");
  assert.equal(view(anomaly(), "en").title.startsWith("Yesterday"), true, view(anomaly(), "en").title);
  // 「看原因」发给 Kumi 的那句话带上提醒自己的数和对比期间（3008 2026-10-25：只带了 16.1%，模型自己除错了，回答「并没有高 16.1%」）
  const why = (it: TodayItem, locale: Locale = "zh") => (view(it, locale).actions[0] as { prompt: string }).prompt;
  assert.equal(why(anomaly()), "昨天（2026-10-16）ROAS（平台口径）是 2.10，比前 7 天（2026-10-09–2026-10-15）均值 2.56 低了 18.1%，为什么？");
  assert.equal(why(anomaly(), "en"), "Yesterday (2026-10-16) ROAS（平台口径） was 2.10, 18.1% below the average of 2.56 for the previous 7 days (2026-10-09–2026-10-15). Why?");
  assert.match(why(anomaly({ change: 0.161, changePct: 16.1, value: 13049.52, mean: 11243.09, format: "currency", currency: "USD" }), "ja"), /13,050.*11,243.*16\.1%/);
});

test("出处核对认得出编出来的数：句子里的数不在检测结果里就报出来", () => {
  // 模拟写错的模板：数据里的均值和句子里的不一样
  const it = anomaly();
  const fake = { ...it, data: { ...it.data, mean: 3 } } as TodayItem;
  const shown = todayView(it, { tr: tr("zh"), locale: "zh", now: NOW });
  assert.match(shown.title, /2\.56/);
  const bad = todayUnbacked({ ...fake, data: { ...fake.data } } as TodayItem, { tr: () => shown.title, locale: "zh", now: NOW });
  assert.ok(bad.includes("2.56"), JSON.stringify(bad));
});

test("类的顺序与设置里一致", () => {
  assert.deepEqual([...TODAY_KINDS], ["connection", "stock", "site", "rule", "pending", "goal", "anomaly", "onsite"]);
});
