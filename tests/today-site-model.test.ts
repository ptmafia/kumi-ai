/**
 * 首页「今天」的「广告落地页」（site）纯函数：句子四种组合（跳出率飙升 / 点了没到站 × 一个 / 多个活动）、三语数字出处、
 * 排序分数、按钮带上的「今天」这一条（看看 / 准备暂停），以及联合检测的判断（server/today/site.ts siteSignals）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { translate, LOCALES, type Locale } from "../shared/i18n/index.ts";
import { emptyTodayPrefs, pickToday, rankToday, todayItem, todayScore, todayUnbacked, todayView, TODAY_KINDS, TODAY_KIND_LABEL, todayGapsView, type SiteObject, type TodayData, type TodayItem } from "../shared/today.ts";

const NOW = Date.parse("2026-10-17T01:30:00Z");
const tr = (locale: Locale) => (s: string, p?: Record<string, string | number | null | undefined>) => translate(locale, s, p);
const view = (it: TodayItem, locale: Locale = "zh") => todayView(it, { tr: tr(locale), locale, now: NOW, timeZone: "Asia/Shanghai" });

const obj = (over: Partial<SiteObject> = {}): SiteObject => ({ oid: "o_a", title: "2611_retarget", utm: "2611_retarget", spend: 3200, clicks: 1200, visits: 800, bounceRate: 0.78, baseBounceRate: 0.52, per100: 66.67, basePer100: 85, ...over });
const site = (signal: "bounce" | "arrival", objects: SiteObject[]): TodayItem =>
  todayItem({ kind: "site", ontologyId: "o1", signal, day: "2026-10-16", count: objects.length, objects, currency: "CNY", platforms: ["Meta", "Ptengine"], at: NOW } as TodayData);

test("site 是「今天」的一类：有名字、排在主推库存之后；跳出率飙升 80、点了没到站 85，都是坏消息", () => {
  assert.ok(TODAY_KINDS.includes("site"));
  assert.equal(TODAY_KINDS.indexOf("site"), TODAY_KINDS.indexOf("stock") + 1);
  assert.equal(translate("zh", TODAY_KIND_LABEL.site), "广告落地页");
  const b = site("bounce", [obj()]);
  const a = site("arrival", [obj({ visits: 300 })]);
  assert.equal(todayScore(b.data), 80);
  assert.equal(todayScore(a.data), 85);
  assert.equal(b.tone, "bad");
  assert.equal(b.key, "site:o1:bounce:2026-10-16");
  assert.deepEqual(pickToday([b, a], emptyTodayPrefs(), "2026-10-17").map((x) => x.key), [a.key, b.key]);
  assert.deepEqual(rankToday([b]).map((x) => x.kind), ["site"]);
});

test("一个活动 · 跳出率飙升：标题、出处、按钮逐字照设计", () => {
  const v = view(site("bounce", [obj()]));
  assert.equal(v.title, "「2611_retarget」落地页跳出率升到 78%，广告还在花钱");
  assert.equal(v.detail, "昨天花费 ¥3,200 · 前 7 天跳出率 52% · Meta × Ptengine");
  assert.deepEqual(
    v.actions.map((x) => [x.id, x.label, x.primary, "prompt" in x ? x.prompt : null, "prompt" in x ? x.today?.intent : null]),
    [
      ["look", "看看", false, "看看「2611_retarget」落地页跳出率为什么升高", "look"],
      ["prepare_pause", "准备暂停", true, "准备暂停「2611_retarget」", "prepare_pause"],
    ],
  );
  assert.equal(v.list, undefined);
});

test("多个活动 · 跳出率飙升：标题只写几个，名字放进展开的名单", () => {
  const v = view(site("bounce", [obj(), obj({ oid: "o_b", title: "双11_brand", utm: "双11_brand" })]));
  assert.equal(v.title, "2 个广告活动的落地页跳出率升高，广告还在花钱");
  assert.equal(v.detail, "Meta × Ptengine · 10/16 与前 7 天比");
  // 名单带上数：一眼看出哪个更严重（设计复核 I4）
  assert.deepEqual(v.list, ["2611_retarget · 跳出率 52% → 78% · 昨天花费 ¥3,200", "双11_brand · 跳出率 52% → 78% · 昨天花费 ¥3,200"]);
  assert.deepEqual(v.actions.map((x) => ("prompt" in x ? x.prompt : "")), ["看看落地页跳出率升高的 2 个广告活动", "准备暂停落地页跳出率升高的 2 个广告活动"]);
});

test("一个 / 多个活动 · 点了广告没到网站", () => {
  const one = view(site("arrival", [obj({ visits: 300, per100: 25 })]));
  assert.equal(one.title, "「2611_retarget」昨天广告点击 1,200 次，网站只记到 300 次访问");
  assert.equal(one.detail, "昨天花费 ¥3,200 · 平时每 100 次点击约 85 次到站 · Meta × Ptengine");
  // 没到站可能只是活动参数丢了（广告其实在带来生意）：主按钮先查落地页，暂停降为次要（设计复核 C2）
  assert.deepEqual(one.actions.map((x) => [x.id, x.label, x.primary, "prompt" in x ? x.prompt : ""]), [
    ["look", "检查落地页", true, "检查「2611_retarget」的落地页：点了广告为什么没到网站？"],
    ["prepare_pause", "准备暂停", false, "准备暂停「2611_retarget」"],
  ]);
  const two = view(site("arrival", [obj(), obj({ oid: "o_b", title: "B" })]));
  assert.equal(two.title, "2 个广告活动点了广告却没到网站");
  assert.deepEqual(two.actions.map((x) => ("prompt" in x ? x.prompt : "")), ["检查点了广告却没到网站的 2 个广告活动的落地页", "准备暂停点了广告却没到网站的 2 个广告活动"]);
  assert.deepEqual(two.list, ["2611_retarget · 点击 1,200 → 到站 800 · 昨天花费 ¥3,200", "B · 点击 1,200 → 到站 800 · 昨天花费 ¥3,200"]);
});

test("三种语言写出来的数字都找得到出处；英文不留中文、日文另写", () => {
  for (const it of [site("bounce", [obj()]), site("bounce", [obj(), obj({ oid: "o_b", title: "B" })]), site("arrival", [obj({ visits: 300 })]), site("arrival", [obj(), obj({ oid: "o_b", title: "B" })])])
    for (const locale of LOCALES) {
      assert.deepEqual(todayUnbacked(it, { tr: tr(locale), locale, now: NOW }), [], `${it.key} ${locale}`);
      if (locale === "zh") continue;
      const v = view(it, locale);
      const zh = view(it, "zh");
      assert.notEqual(v.title, zh.title, locale);
      if (locale === "en") for (const s of [v.title, v.detail, ...v.actions.flatMap((a) => [a.label, "prompt" in a ? a.prompt : ""])]) assert.ok(!/[一-鿿]/.test(s), `${locale}: ${s}`);
    }
});

test("缺数据那一行写「落地页数据」", () => {
  assert.equal(todayGapsView([{ check: "site", platform: "Ptengine", reason: "timeout", whole: true }], tr("zh")).line, "Ptengine 落地页数据这次没取到，下个整点再看");
});

// ---------------------------------------------------------------- 联合检测的判断（server/today/site.ts siteSignals，纯函数）

const { siteSignals, matchKey } = await import("../server/today/site.ts");
const DAY = "2026-10-16";
const BASE = ["2026-10-09", "2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15"];
const series = (base: number[], y: number) => new Map([...BASE.map((d, i) => [d, base[i]] as [string, number]).filter(([, v]) => v !== undefined && !Number.isNaN(v)), [DAY, y]]);
const flat = (v: number, y: number, n = 7) => series(Array.from({ length: 7 }, (_, i) => (i < 7 - n ? NaN : v)), y);
type Ad = { oid: string; title: string; spend: Map<string, number>; clicks: Map<string, number> | null; landingUtm?: string | null };
const ad = (o: Partial<Ad> = {}): Ad => ({ oid: "o_a", title: "2611_retarget", spend: flat(1000, 1000), clicks: flat(100, 100), ...o });
const visits = (o: { utm?: string; visits?: Map<string, number>; bounced?: Map<string, number> } = {}) => ({ utm: o.utm ?? "2611_retarget", visits: o.visits ?? flat(100, 100), bounced: o.bounced ?? flat(50, 80) });
const run = (ads: Ad[], site: ReturnType<typeof visits>[]) => siteSignals({ day: DAY, base: BASE, ads, site });

test("活动对上活动参数：NFKC、去空白、不分大小写", () => {
  assert.equal(matchKey("  ２６１１_Retarget  "), "2611_retarget");
  assert.equal(matchKey("Spring   Sale"), "spring sale");
});

test("跳出率飙升：昨天 80% vs 前 7 天 50%，昨天 100 次访问，花费照常 → 出一条，数都在", () => {
  const r = run([ad()], [visits()]);
  assert.equal(r.arrival.length, 0);
  assert.deepEqual(r.bounce, [{ oid: "o_a", title: "2611_retarget", utm: "2611_retarget", spend: 1000, clicks: 100, visits: 100, bounceRate: 0.8, baseBounceRate: 0.5, per100: 100, basePer100: 100 }]);
});

test("跳出率不报：样本不到 30 次、前 7 天不到 5 天有访问、只高 10 个百分点、广告收量（< 前 7 天日均的 80%）或停了", () => {
  assert.equal(run([ad()], [visits({ visits: flat(100, 29), bounced: flat(50, 25) })]).bounce.length, 0, "样本太少");
  assert.equal(run([ad()], [visits({ visits: flat(100, 100, 4), bounced: flat(50, 80, 4) })]).bounce.length, 0, "基线不足 5 天");
  assert.equal(run([ad()], [visits({ bounced: flat(50, 60) })]).bounce.length, 0, "只高 10 个百分点");
  assert.equal(run([ad({ spend: flat(1000, 790) })], [visits()]).bounce.length, 0, "广告收量了");
  assert.equal(run([ad({ spend: flat(1000, 0) })], [visits()]).bounce.length, 0, "广告停了");
  assert.equal(run([ad({ spend: flat(1000, 800) })], [visits()]).bounce.length, 1, "80% 刚好算还在花");
});

test("点了没到站：昨天点击 200、访问 40（前 7 天每 100 次点击 100 次访问）→ 出一条；点击不到 50、平时就到不了站（< 0.2）的不报", () => {
  const r = run([ad({ clicks: flat(100, 200) })], [visits({ visits: flat(100, 40), bounced: flat(50, 20) })]);
  assert.deepEqual(r.arrival.map((x) => [x.clicks, x.visits, x.per100, x.basePer100]), [[200, 40, 20, 100]]);
  assert.equal(run([ad({ clicks: flat(100, 49) })], [visits({ visits: flat(100, 10), bounced: flat(50, 5) })]).arrival.length, 0, "点击太少");
  assert.equal(run([ad({ clicks: flat(1000, 200) })], [visits({ visits: flat(100, 10), bounced: flat(50, 5) })]).arrival.length, 0, "平时每 100 次点击只有 10 次访问：追踪本来就不通");
  assert.equal(run([ad({ clicks: null })], [visits({ visits: flat(100, 10), bounced: flat(50, 5) })]).arrival.length, 0, "没有点击数据");
});

test("对不上不猜：活动参数里没有这个活动；同一个活动参数对上两个同名活动（Meta 和 Google 都叫这个名字）都不下结论", () => {
  assert.equal(run([ad({ title: "别的活动" })], [visits()]).bounce.length, 0);
  assert.equal(run([ad(), ad({ oid: "o_g", title: "2611_RETARGET" })], [visits()]).bounce.length, 0);
});

test("按落地页实际带的活动参数对上（名字对不上时）；多个按昨天花费从高到低，最多 5 个", () => {
  assert.equal(run([ad({ title: "Retargeting Nov", landingUtm: "2611_retarget" })], [visits()]).bounce[0].title, "Retargeting Nov");
  const ads = Array.from({ length: 7 }, (_, i) => ad({ oid: `o${i}`, title: `c${i}`, spend: flat(1000 + i, 1000 + i) }));
  const site = Array.from({ length: 7 }, (_, i) => visits({ utm: `c${i}` }));
  const r = run(ads, site);
  assert.equal(r.bounce.length, 7);
  assert.deepEqual(r.bounce.slice(0, 2).map((x) => x.oid), ["o6", "o5"]);
});

test("代码复核：落地页实际带的活动参数优先于名称（名称恰好和邮件的参数同名时不对错）；两边的参数都先解码", () => {
  // 活动叫 brand，落地页带 brand_fb；网站上 brand（邮件）跳出飙升、brand_fb 正常 → 不报
  const ok = visits({ utm: "brand_fb", visits: flat(100, 100), bounced: flat(50, 50) });
  const mail = visits({ utm: "brand", visits: flat(100, 100), bounced: flat(50, 90) });
  assert.equal(run([ad({ title: "brand", landingUtm: "brand_fb" })], [ok, mail]).bounce.length, 0);
  // 落地页写的是动态宏（{{campaign.name}}）：按名称对
  assert.equal(run([ad({ title: "brand", landingUtm: "{{campaign.name}}" })], [mail]).bounce.length, 1);
  assert.equal(matchKey("Summer%20Sale"), "summer sale");
  assert.equal(matchKey("Summer+Sale"), "summer sale");
});

test("代码复核：网站访问整体都掉了一半（数据还没处理完、全站埋点挂了）→ 不报「没到站」，交给缺数据", () => {
  const a1 = ad({ oid: "a1", title: "c1", clicks: flat(100, 200) });
  const a2 = ad({ oid: "a2", title: "c2", clicks: flat(100, 100) });
  const r = run([a1, a2], [visits({ utm: "c1", visits: flat(100, 10), bounced: flat(50, 5) }), visits({ utm: "c2", visits: flat(100, 10), bounced: flat(50, 5) })]);
  assert.equal(r.arrival.length, 0);
  assert.equal(r.siteDrop, true);
  // 只有一个活动掉了：照报
  const r2 = run([a1, a2], [visits({ utm: "c1", visits: flat(100, 10), bounced: flat(50, 5) }), visits({ utm: "c2", visits: flat(100, 100), bounced: flat(50, 50) }), visits({ utm: "other", visits: flat(400, 400), bounced: flat(100, 100) })]);
  assert.deepEqual(r2.arrival.map((x) => x.oid), ["a1"]);
  assert.equal(r2.siteDrop, false);
  // 给了全站访问时按全站判断（全站照常、只有这两个活动掉了：照报）
  const r3 = siteSignals({ day: DAY, base: BASE, ads: [a1, a2], site: [visits({ utm: "c1", visits: flat(100, 10), bounced: flat(50, 5) }), visits({ utm: "c2", visits: flat(100, 10), bounced: flat(50, 5) })], total: flat(1000, 900) });
  assert.equal(r3.siteDrop, false);
  assert.deepEqual(r3.arrival.map((x) => x.oid).sort(), ["a1", "a2"]);
});

test("代码复核：名单超过显示上限时，准备暂停的那句话写实际会暂停几个", () => {
  const objs = Array.from({ length: 3 }, (_, i) => obj({ oid: `o${i}`, title: `c${i}` }));
  const it = todayItem({ kind: "site", ontologyId: "o1", signal: "bounce", day: "2026-10-16", count: 25, objects: objs, currency: "CNY", platforms: ["Meta", "Ptengine"], at: NOW } as TodayData);
  const v = view(it);
  assert.equal(v.title, "25 个广告活动的落地页跳出率升高，广告还在花钱");
  assert.equal(("prompt" in v.actions[1] && v.actions[1].prompt) || "", "准备暂停落地页跳出率升高、昨天花费最高的 3 个广告活动");
});
