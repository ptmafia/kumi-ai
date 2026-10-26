/**
 * 「等你处理」界面（src/features/decisions/）：等了多久、过期 / 截止、分组、侧栏数字（只数卡着的、取不到加「+」、只剩不急的出项不出数、
 * 还没取到时沿用会话里的数）、首页一行、去处；行的静态渲染（三层、主按钮在前、收起时一句推荐）；侧栏与首页、对话接到同一个仓。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { badgeView, deskView, expiresText, homeLine, routeOf, waitedText } from "../src/features/decisions/model.ts";
import { DecisionRow, DoneLine } from "../src/features/decisions/DecisionRow.tsx";
import { decisionText, dt, type DecisionItem } from "../shared/decisions.ts";

const NOW = Date.parse("2026-10-26T02:00:00Z");
const it = (o: Partial<DecisionItem> & Pick<DecisionItem, "id" | "kind">): DecisionItem => ({
  urgency: "blocking",
  title: dt("「{t}」", { t: o.id }),
  blocker: dt("卡在这里"),
  since: NOW - 2 * 3_600_000,
  score: 50,
  actions: [{ id: "go", label: dt("去做"), undo: "revert", primary: true }],
  ...o,
});

test("等了多久与过期：刚刚 / 分钟 / 小时 / 天；评审写截止，其余写作废", () => {
  assert.equal(waitedText(NOW - 10_000, NOW), "刚刚");
  assert.equal(waitedText(NOW - 25 * 60_000, NOW), "等了 25 分钟");
  assert.equal(waitedText(NOW - 2 * 3_600_000, NOW), "等了 2 小时");
  assert.equal(waitedText(NOW - 3 * 86_400_000, NOW), "等了 3 天");
  assert.match(expiresText({ kind: "review", expiresAt: NOW + 3_600_000 }, NOW)!, /截止$/);
  assert.match(expiresText({ kind: "rule_action", expiresAt: NOW + 3_600_000 }, NOW)!, /前没处理就作废$/);
  assert.equal(expiresText({ kind: "approval" }, NOW), null);
});

test("侧栏数字：只数卡着的；卡着的类取不到时「N+」；只剩不急的出项不出数；都没有不出；还没取到沿用会话里的数；本地收起的立刻减", () => {
  const later = it({ id: "paused:a", kind: "paused", urgency: "later", recommendation: { text: dt("恢复"), reason: dt("r"), actionId: "go" } });
  const desk = { items: [it({ id: "approval:1", kind: "approval" }), it({ id: "review:1", kind: "review" }), later], gaps: [] };
  assert.deepEqual(badgeView(desk), { show: true, count: 2, plus: false, text: "2" });
  assert.deepEqual(badgeView({ ...desk, gaps: [{ kind: "review" }] }), { show: true, count: 2, plus: true, text: "2+" });
  assert.deepEqual(badgeView({ ...desk, gaps: [{ kind: "learned" }] }).text, "2", "不急的类取不到不加「+」");
  assert.deepEqual(badgeView({ items: [later], gaps: [] }), { show: true, count: 0, plus: false, text: "" });
  assert.deepEqual(badgeView({ items: [], gaps: [{ kind: "review" }] }), { show: true, count: 0, plus: true, text: "" }, "一件都没取到时不写「0+」");
  assert.deepEqual(badgeView({ items: [], gaps: [] }), { show: false, count: 0, plus: false, text: "" });
  assert.deepEqual(badgeView(null, new Set(), 3), { show: true, count: 3, plus: false, text: "3" });
  assert.equal(badgeView(desk, new Set(["approval:1"])).count, 1);
  assert.deepEqual(
    deskView(desk).later.map((x) => x.id),
    ["paused:a"],
  );
});

test("首页一行：有卡着的写件数与最急的一件（在花钱的最急）；只剩不急的；都没有", () => {
  const hot = it({ id: "rule_action:x", kind: "rule_action", score: 10, hot: dt("还在花钱") });
  const l = homeLine({ items: [it({ id: "approval:1", kind: "approval", score: 80 }), hot], gaps: [] });
  assert.equal(l.state, "blocking");
  assert.equal(l.state === "blocking" && l.top.id, "rule_action:x");
  assert.equal(l.state === "blocking" && l.count, "2");
  assert.deepEqual(homeLine({ items: [it({ id: "paused:b", kind: "paused", urgency: "later" })], gaps: [] }), { state: "later", later: 1 });
  assert.deepEqual(homeLine({ items: [], gaps: [] }), { state: "none" });
});

test("去处：会话、评审、自动化、规则抽屉、本体待处理 / 口径、连接、设置", () => {
  assert.deepEqual(routeOf({ name: "chat", sessionId: "s" }), { name: "chat", sessionId: "s" });
  assert.deepEqual(routeOf({ name: "ontology", ontologyId: "o", tab: "pending" }), { name: "ontologyScene", id: "o", open: "pending" });
  assert.deepEqual(routeOf({ name: "ontology", ontologyId: "o", tab: "metrics" }), { name: "ontologyScene", id: "o", tab: "metrics" });
  assert.deepEqual(routeOf({ name: "connections", integrationId: "i" }), { name: "connections", tab: "integrations", id: "i" });
  assert.deepEqual(routeOf({ name: "settings", tab: "billing" }), { name: "settings", tab: "billing" });
});

test("名字清单按语言加引号：中文「A」「B」，英文 “A”, “B”，多了写「等 N 个」", () => {
  const x = dt("暂停 {names}", {}, { names: ["A", "B", "C", "D"] });
  assert.equal(decisionText("zh", x), "暂停 「A」「B」「C」等 1 个");
  assert.match(decisionText("en", dt("decisions::{action} {names}", { action: "Pause" }, { names: ["A", "B"] })), /Pause “A”, “B”/);
});

test("一行的三层：标题、卡在哪 · 等了多久、推荐框（推荐 + 理由 + 出处）；主按钮在前；收起时只有一句推荐与「展开」", () => {
  const item = it({
    id: "rule_action:r",
    kind: "rule_action",
    since: Date.now() - 2 * 3_600_000 - 1000,
    hot: dt("还在花钱：昨天 ¥5,300"),
    recommendation: { text: dt("暂停 2 个"), reason: dt("跳出率升到 78%"), source: dt("自动规则 · 跳出率"), actionId: "pause" },
    actions: [
      { id: "reject", label: dt("不做"), undo: "none" },
      { id: "pause", label: dt("暂停这 2 个"), undo: "delay", primary: true },
      { id: "defer", label: dt("先不"), undo: "none" },
    ],
    link: { name: "chat", sessionId: "s1" },
  });
  const html = renderToStaticMarkup(h(DecisionRow, { item }));
  assert.match(html, /还在花钱：昨天 ¥5,300/);
  assert.match(html, /卡在这里 · 等了 2 小时/);
  assert.match(html, /Kumi 推荐：暂停 2 个/);
  assert.match(html, /跳出率升到 78%/);
  assert.ok(html.indexOf('data-decision-action="pause"') < html.indexOf('data-decision-action="reject"'), "主按钮在前");
  assert.match(html, /在会话里看/);
  const small = renderToStaticMarkup(h(DecisionRow, { item, collapsed: true }));
  assert.match(small, /推荐暂停 2 个：跳出率升到 78%/);
  assert.match(small, /展开/);
  assert.doesNotMatch(small, /data-decision-action/);
  const done = renderToStaticMarkup(h(DoneLine, { r: { id: "dr1", itemId: "x", kind: "rule_action", actionId: "pause", title: dt("t"), done: dt("已暂停 2 个"), by: "u", at: NOW, revertLabel: dt("恢复原样"), revertDelay: true }, itemId: "x", busy: false }));
  assert.match(done, /已暂停 2 个/);
  assert.match(done, /恢复原样/);
});

test("接线：侧栏、窄栏、标签页标题、首页孵化格子用同一个数，点了去「等你处理」；首页「今天」顶上一行；对话回答下面的卡片", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  for (const f of ["src/app/Sidebar.tsx", "src/app/SidebarRail.tsx", "src/app/Shell.tsx", "src/features/home/HomePage.tsx"]) assert.match(read(f), /useDecisionBadge\(data\)/, f);
  for (const f of ["src/app/Sidebar.tsx", "src/app/SidebarRail.tsx"]) assert.match(read(f), /go\(\{ name: "decisions" \}\)/, f);
  assert.match(read("src/features/home/HomePage.tsx"), /top=\{<DecisionsHomeLine \/>\}/);
  assert.match(read("src/features/home/Today.tsx"), /x\.kind !== "pending"/);
  assert.match(read("src/features/conversation/Transcript.tsx"), /turnHasDecisions\(t\) && <DecisionsInline \/>/);
});

test("对话里的卡：按步骤的工具名（today_brief）与结果的 details.kind 认，不按显示名", async () => {
  const { turnHasDecisions } = await import("../src/features/conversation/Transcript.tsx");
  const steps = (toolName: string, kind?: string) => ({ items: [{ type: "steps", steps: [{ name: "看今天的提醒", toolName, ...(kind ? { details: { kind } } : {}) }] }] });
  assert.equal(turnHasDecisions(steps("today_brief", "decisions")), true);
  assert.equal(turnHasDecisions(steps("today_brief")), false);
  assert.equal(turnHasDecisions(steps("show_card", "decisions")), false);
});

test("拍板后要在某个连接里接着做（补上有内置模板的平台）：当场打开那个连接；回执行有「在会话里看 / 打开看看」", () => {
  const src = readFileSync(new URL("../src/features/decisions/store.ts", import.meta.url), "utf8");
  assert.match(src, /r\.link\?\.name === "connections" && r\.link\.integrationId\) go\(routeOf\(r\.link\)\)/);
  assert.match(readFileSync(new URL("../src/features/decisions/DecisionRow.tsx", import.meta.url), "utf8"), /data-decision-open/);
});
