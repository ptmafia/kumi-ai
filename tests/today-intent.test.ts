/**
 * 首页「今天」与对话（乔布斯评审 P0-1 / P0-5 / P1-1 / P1-2，fix/jobs-today）的纯函数：
 *   - 「看看」「准备暂停」不再跳规则后台、不再把名单拼进一句话：动作带上这一条（today: { key, intent }），发给 Kumi 的只是一句短话；
 *   - 对话里问「今天有什么要注意的」认得出来（中英日），问具体指标的不算；
 *   - 窄屏也看得到关键数字：标题短、数字在前半句。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { todayIntent, todayItem, todayView, todayUnbacked, plainMetricTitle, type TodayData } from "../shared/today.ts";

const NOW = Date.parse("2026-10-17T01:30:00Z");
const tr = (locale: Locale) => (s: string, p?: Record<string, string | number | null | undefined>) => translate(locale, s, p);
const objects = Array.from({ length: 14 }, (_, i) => ({ oid: `obj_${i}`, title: `【zt】【销量-合创】【silvie】【loafers】【heureuse_ak】【多落地页】 ${i + 1}` }));
const rule = (o: Partial<Extract<TodayData, { kind: "rule" }>> = {}) =>
  todayItem({ kind: "rule", ruleId: "r1", ontologyId: "o1", title: "Meta 活动 ROAS 连续走低", typeName: "campaign", typeTitle: "广告活动", count: 14, objects, at: NOW - 3600_000, ...o });

test("「准备暂停」「看看」：带上这一条（键 + 意图），发给 Kumi 的是一句不带名单的短话；名字只进展开的名单", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const it = rule();
    const v = todayView(it, { tr: tr(locale), locale, now: NOW, timeZone: "Asia/Shanghai" });
    const [look, pause] = v.actions as any[];
    assert.equal(look.id, "look");
    assert.deepEqual(look.today, { key: it.key, intent: "look" }, locale);
    assert.ok(!("route" in look), "看看不再跳到规则抽屉");
    assert.equal(pause.id, "prepare_pause");
    assert.deepEqual(pause.today, { key: it.key, intent: "prepare_pause" });
    for (const a of [look, pause]) {
      assert.ok(a.prompt.length < 80, `${locale} 短话：${a.prompt}`);
      assert.doesNotMatch(a.prompt, /【zt】/, "名单不写进消息正文");
    }
    assert.doesNotMatch(v.title, /【zt】/, `${locale} 标题不列名字：${v.title}`);
    assert.match(v.title, /14/);
    assert.equal(v.list?.length, 14);
    assert.deepEqual(todayUnbacked(it, { tr: tr(locale), locale, now: NOW }), []);
  }
  const zh = todayView(rule(), { tr: tr("zh"), locale: "zh", now: NOW, timeZone: "Asia/Shanghai" });
  assert.equal(zh.title, "14 个广告活动：Meta 活动 ROAS 连续走低");
  assert.equal((zh.actions[1] as any).prompt, "准备暂停「Meta 活动 ROAS 连续走低」提醒的 14 个广告活动");
  assert.equal((zh.actions[0] as any).prompt, "看看「Meta 活动 ROAS 连续走低」提醒的 14 个广告活动");
  // 来源写「你的提醒」，不写「自动规则」
  assert.match(zh.detail, /^来自你的提醒 · /);
  // 已经有会话（规则准备好了动作）：看看去那个会话
  const withSession = todayView(rule({ sessionId: "s1", prepared: 2 }), { tr: tr("zh"), locale: "zh", now: NOW });
  assert.deepEqual((withSession.actions[0] as any).route, { name: "chat", sessionId: "s1" });
  // 不是广告活动：只有看看（也开对话），没有准备暂停
  const other = todayView(rule({ typeName: "product", typeTitle: "商品" }), { tr: tr("zh"), locale: "zh", now: NOW });
  assert.deepEqual(other.actions.map((a) => a.id), ["look"]);
});

test("目标与异常：数字放前半句、指标名不带口径括注（口径只在「怎么算的」里说）", () => {
  const goal = todayItem({ kind: "goal", ontologyId: "o1", goal: "演示样例：2026 年 10 月 Meta 渠道 ROAS 目标 2.5", metric: "ROAS（平台口径）", status: "met", direction: "at_least", target: 2.5, actual: 2.62, projected: 2.7, daysLeft: 14, format: "ratio", at: NOW });
  const v = todayView(goal, { tr: tr("zh"), locale: "zh", now: NOW });
  assert.equal(v.title, "ROAS 2.62，已达成目标 2.50");
  assert.match(v.detail, /^「演示样例：2026 年 10 月 Meta 渠道 ROAS 目标 2\.5」 · 还剩 14 天/);
  assert.equal(todayView(goal, { tr: tr("en"), locale: "en", now: NOW }).title.startsWith("ROAS 2.62"), true);
  for (const locale of ["zh", "en", "ja"] as const) assert.deepEqual(todayUnbacked(goal, { tr: tr(locale), locale, now: NOW }), []);
  // 已达成的目标「看看」也带上这一条（r14：首页已有答案，点了还要等 78 秒重算）；「看怎么调」要分析，照常交给模型
  for (const locale of ["zh", "en", "ja"] as const) {
    const look = todayView(goal, { tr: tr(locale), locale, now: NOW }).actions[0] as any;
    assert.equal(look.id, "look");
    assert.deepEqual(look.today, { key: goal.key, intent: "look" }, locale);
  }
  const behind = todayItem({ kind: "goal", ontologyId: "o1", goal: "G", metric: "ROAS", status: "behind", direction: "at_least", target: 2.5, actual: 2.1, projected: 2.2, daysLeft: 14, format: "ratio", at: NOW });
  assert.equal((todayView(behind, { tr: tr("zh"), locale: "zh", now: NOW }).actions[0] as any).today, undefined);
  assert.equal(plainMetricTitle("ROAS（平台口径）"), "ROAS");
  assert.equal(plainMetricTitle("Spend (platform)"), "Spend");
  assert.equal(plainMetricTitle("花费"), "花费");
});

test("对话里问「今天有什么要注意的」认得出来；问具体指标、具体时间段的不算", () => {
  for (const s of [
    "今天有什么要注意的",
    "今天有什么要注意的？",
    "今天有什么需要我关注的",
    "今天怎么样",
    "今天情况如何？",
    "今天有什么情况",
    "今天的重点",
    "帮我看看今天有什么要注意的吗",
    "今天要注意什么",
    "有什么需要我注意的",
    "What should I look at today?",
    "Anything I should know today",
    "How are things going today?",
    "What needs my attention today?",
    "今日は何か注意することはある？",
    "今日の注意点は？",
    "今日はどう？",
  ])
    assert.equal(todayIntent(s), true, s);
  for (const s of ["今天花了多少钱", "今天 ROAS 怎么样", "今天的花费", "昨天有什么要注意的", "上周最差的广告活动", "How much did we spend today?", "今日の広告費は？", "把今天的花费做成表", "", "今天有什么要注意的？顺便把上周的花费列成表，按渠道拆开，再告诉我哪几天花得多"])
    assert.equal(todayIntent(s), false, s);
});
