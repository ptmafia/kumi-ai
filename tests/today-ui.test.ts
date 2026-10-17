/**
 * 首页「今天」界面的纯函数（src/features/home/todayModel.ts）：状态、去处、离线判断、设置里的降频说明；
 * 以及「今天」整块的静态渲染（加载中占位、标题、设置按钮）与个性化设置页的开关。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { checkedText, isOffline, todayRoute, todayState, todayViewOf } from "../src/features/home/todayModel.ts";
import { cadenceText } from "../src/features/home/TodaySettings.tsx";
import { TodaySection } from "../src/features/home/Today.tsx";
import { todayItem, type TodayResponse } from "../shared/today.ts";

const ready = (_shown: number, o: Partial<TodayResponse> = {}): TodayResponse => ({ status: "ready", items: [], computedAt: 1, partial: false, gaps: [], hasData: true, ...o });

test("状态：取到之前加载中 / 断网 / 出错；后台第一次在看是「正在看」（没有本体时不显示）；有就列出，没有写「一切正常」（没有本体时不显示）", () => {
  assert.equal(todayState({ data: null, error: "", offline: false, shown: 0 }), "loading");
  assert.equal(todayState({ data: null, error: "x", offline: false, shown: 0 }), "error");
  assert.equal(todayState({ data: null, error: "", offline: true, shown: 0 }), "offline");
  assert.equal(todayState({ data: { ...ready(0), status: "pending" }, error: "", offline: false, shown: 0 }), "pending");
  assert.equal(todayState({ data: { ...ready(0), status: "pending", hasData: false }, error: "", offline: false, shown: 0 }), "hidden");
  assert.equal(todayState({ data: ready(2), error: "", offline: false, shown: 2 }), "items");
  assert.equal(todayState({ data: ready(0), error: "", offline: false, shown: 0 }), "clear");
  assert.equal(todayState({ data: ready(0, { hasData: false }), error: "", offline: false, shown: 0 }), "hidden");
  // 断网但有上次的结果：照常显示（另加一行提示）
  assert.equal(todayState({ data: ready(1), error: "", offline: true, shown: 1 }), "items");
});

test("去处：会话、评审、自动化、本体的自动规则抽屉、系统集成 / MCP 连接", () => {
  assert.deepEqual(todayRoute({ name: "chat", sessionId: "s1" }), { name: "chat", sessionId: "s1" });
  assert.deepEqual(todayRoute({ name: "review", reviewId: "r1" }), { name: "review", reviewId: "r1" });
  assert.deepEqual(todayRoute({ name: "automations", tab: "paused" }), { name: "automations", tab: "paused" });
  assert.deepEqual(todayRoute({ name: "rules", ontologyId: "o1", ruleId: "ru1" }), { name: "ontologyScene", id: "o1", rules: "ru1" });
  assert.deepEqual(todayRoute({ name: "connection", id: "i1", mcp: false }), { name: "connections", tab: "integrations", id: "i1" });
  assert.deepEqual(todayRoute({ name: "connection", id: "mcp_1", mcp: true }), { name: "connections", tab: "mcp", id: "mcp_1" });
});

test("断网判断：没有 status、不是超时的才算断网；服务端报错、超时不算", () => {
  assert.equal(isOffline({ message: "网络连接失败" }), true);
  assert.equal(isOffline({ message: "x", status: 500 }), false);
  assert.equal(isOffline({ message: "x", timeout: true }), false);
});

test("「看过」的时间与设置里的降频说明", () => {
  const at = new Date(2026, 9, 17, 9, 5).getTime();
  assert.equal(checkedText(at, at + 3600_000), "09:05 看过");
  assert.match(checkedText(at, at + 2 * 86_400_000), /^10\/17 09:05 看过$/);
  assert.equal(checkedText(null), "");
  assert.equal(cadenceText(1), null);
  assert.equal(cadenceText(3), "最近几次都没点开，已改为每 3 天最多提醒一次");
});

test("一条的写法用界面语言：标题、出处、按钮", () => {
  const v = todayViewOf(todayItem({ kind: "connection", items: [{ id: "i1", name: "Meta Ads", mcp: false }], at: 1 }));
  assert.equal(v.title, "「Meta Ads」的连接需要重新授权");
  assert.deepEqual(v.actions.map((a) => a.label), ["重新授权"]);
});

test("静态渲染：加载中有两行占位（不跳动）、标题「今天」、设置按钮有读屏名字", () => {
  const html = renderToStaticMarkup(h(TodaySection, { onAsk: () => {}, busy: false }));
  assert.match(html, /data-home-today="loading"/);
  assert.match(html, /aria-labelledby="home-today-title"/);
  assert.match(html, />今天</);
  assert.match(html, /aria-label="「今天」的提醒设置"/);
  assert.equal((html.match(/data-slot="skeleton"/g) ?? []).length, 2);
});

test("没取到的数据：一行只说什么没取到、下个整点再看（不写「平台超时」「指标数据」这类机器话）；点开是完整列表写人话原因与哪类这次没法提醒（悬停 title 同样）；没有缺口时不渲染，旧结果只有 partial 时写笼统的一句", async () => {
  const { GapsNote } = await import("../src/features/home/Today.tsx");
  const gaps = [
    { check: "stock" as const, platform: "Shopify", reason: "timeout" as const, whole: true },
    { check: "anomaly" as const, platform: "Meta", reason: "rate_limited" as const, whole: false },
    { check: "goal" as const, platform: null, reason: "error" as const, whole: false },
  ];
  const html = renderToStaticMarkup(h(GapsNote, { gaps, partial: true }));
  assert.match(html, /<details data-today-gaps/);
  assert.match(html, /Shopify 库存、目标进度等 3 项这次没取到，下个整点再看/);
  assert.doesNotMatch(html, /平台超时|平台限流|指标数据|出错）/);
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.match(html, /<li>目标进度：平台这次出错了<\/li>/);
  assert.match(html, /title="Shopify 库存：平台这次响应太慢，这次没法提醒「主推商品库存」\n目标进度：平台这次出错了\nMeta 关键指标：平台这会儿请求太多"/);
  assert.equal(renderToStaticMarkup(h(GapsNote, { gaps: [], partial: false })), "");
  assert.match(renderToStaticMarkup(h(GapsNote, { gaps: [], partial: true })), /有的数据这次没取到/);
});

test("「一切正常」只在什么都取到了时说；有没取到的数据时改说「取到的数据里没有需要你看的变化」，图标不用绿色对勾", async () => {
  const { ClearNote } = await import("../src/features/home/Today.tsx");
  assert.match(renderToStaticMarkup(h(ClearNote, { gaps: false })), /今天一切正常，没有需要你看的变化/);
  const partial = renderToStaticMarkup(h(ClearNote, { gaps: true }));
  assert.match(partial, /取到的数据里没有需要你看的变化/);
  assert.doesNotMatch(partial, /一切正常|text-ok-fg/);
});
