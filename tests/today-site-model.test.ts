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
  assert.deepEqual(v.list, ["2611_retarget", "双11_brand"]);
  assert.deepEqual(v.actions.map((x) => ("prompt" in x ? x.prompt : "")), ["看看落地页跳出率升高的 2 个广告活动", "准备暂停落地页跳出率升高的 2 个广告活动"]);
});

test("一个 / 多个活动 · 点了广告没到网站", () => {
  const one = view(site("arrival", [obj({ visits: 300, per100: 25 })]));
  assert.equal(one.title, "「2611_retarget」昨天广告点击 1,200 次，网站只记到 300 次访问");
  assert.equal(one.detail, "前 7 天每 100 次点击约有 85 次访问 · 可能是落地页打不开或活动参数丢了");
  assert.deepEqual(one.actions.map((x) => ("prompt" in x ? x.prompt : "")), ["看看「2611_retarget」点了广告为什么没到网站", "准备暂停「2611_retarget」"]);
  const two = view(site("arrival", [obj(), obj({ oid: "o_b", title: "B" })]));
  assert.equal(two.title, "2 个广告活动点了广告却没到网站");
  assert.deepEqual(two.actions.map((x) => ("prompt" in x ? x.prompt : "")), ["看看点了广告却没到网站的 2 个广告活动", "准备暂停点了广告却没到网站的 2 个广告活动"]);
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
