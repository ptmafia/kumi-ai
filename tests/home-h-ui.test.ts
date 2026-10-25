// 首页「今天」与看板当一等公民（docs/superpowers/specs/2026-10-25-h-design.md 第二节）：还没接数据时的起步卡、昨天的数一行、
// 每条「为什么提醒」、应用 ⋯ 菜单「放到首页」、首页看板卡片的状态。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { todayState } = await import("../src/features/home/todayModel.ts");
const { PulseRow, TodayRow, TodayStart } = await import("../src/features/home/Today.tsx");
const { pinState } = await import("../src/features/home/HomePins.tsx");
const { appMenuItems } = await import("../src/features/apps/appMenu.ts");
const { todayItem } = await import("../shared/today.ts");

const ready = (o: any = {}) => ({ status: "ready", items: [], computedAt: 1, partial: false, gaps: [], hasData: true, ...o });

test("还没接数据（没有已发布的口径、也没有条目）：显示起步卡；孵化格子期间不显示；只是把板块都关了的照旧不显示", () => {
  assert.equal(todayState({ data: ready({ hasData: false, noData: true }) as any, error: "", offline: false, shown: 0, start: true }), "start");
  assert.equal(todayState({ data: ready({ status: "pending", hasData: false, noData: true }) as any, error: "", offline: false, shown: 0, start: true }), "start");
  assert.equal(todayState({ data: ready({ hasData: false, noData: true }) as any, error: "", offline: false, shown: 0, start: false }), "hidden");
  assert.equal(todayState({ data: ready({ hasData: false, noData: false }) as any, error: "", offline: false, shown: 0, start: true }), "hidden");
});

test("起步卡：讲清接上以后每天这里有什么；能接数据的人有「接上数据」「上传一份表格」，成员只有上传并写明接平台找谁", () => {
  const owner = renderToStaticMarkup(h(TodayStart, { canConnect: true, onConnect: () => {}, onUpload: () => {} }));
  assert.match(owner, /接上数据后，Kumi 每天早上在这里告诉你哪里变了/);
  assert.match(owner, /每条都写清为什么/);
  assert.match(owner, /接上数据/);
  assert.match(owner, /上传一份表格/);
  const member = renderToStaticMarkup(h(TodayStart, { canConnect: false, onConnect: () => {}, onUpload: () => {} }));
  assert.doesNotMatch(member, />接上数据</);
  assert.match(member, /接平台要所有者或编辑者来做/);
});

const pulse = [
  { metric: "spend", title: "花费", ontologyId: "o", day: "2026-10-16", value: 12850, mean: 12480, change: 0.03, format: "currency", currency: "CNY", better: null, platforms: ["Meta"] },
  { metric: "platform_roas", title: "ROAS（平台口径）", ontologyId: "o", day: "2026-10-16", value: 2.1, mean: 2.5, change: -0.16, format: "ratio", better: "up", platforms: ["Meta"] },
];

test("昨天的数一行：写日子，每格是按钮（读屏名字带值与比平时），点了追问；有「为什么是这几个」", () => {
  const html = renderToStaticMarkup(h(PulseRow, { pulse: pulse as any, busy: false, onAsk: () => {} }));
  assert.match(html, /data-today-pulse/);
  assert.match(html, /昨天 /);
  assert.equal((html.match(/<button[^>]*data-pulse=/g) ?? []).length, 2);
  assert.match(html, /aria-label="花费 ¥12,850，比平时 \+3%/);
  assert.match(html, /比平时 −16%/);
  assert.match(html, /aria-expanded="false"/);
});

test("每条都有「为什么提醒」：按钮收着（aria-expanded=false，控制说明段落）", () => {
  const item = todayItem({ kind: "connection", items: [{ id: "i1", name: "Meta 广告", mcp: false }], at: 1 } as any);
  const html = renderToStaticMarkup(h(TodayRow, { item, busy: false, onAct: () => {}, onDismiss: () => {}, onMute: () => {} }));
  assert.match(html, /为什么提醒/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-controls="today-[^"]+-why"/);
});

test("应用 ⋯ 菜单：「放到首页」/「从首页拿掉」（不传首页状态时不出现；应用不可用时不出现）", () => {
  const app = { ref: "res:a1", name: "投放看板", source: "workspace", version: 1, visibility: "private", canEdit: true, mine: true, available: true, installed: true, pinned: true } as any;
  const labels = (x: any) => appMenuItems(x, { canEditWorkspace: true }).map((m) => m.label);
  assert.ok(labels({ ...app, onHome: false }).includes("放到首页"));
  assert.ok(labels({ ...app, onHome: true }).includes("从首页拿掉"));
  assert.ok(!labels(app).some((l) => /首页/.test(l)));
  assert.ok(!labels({ ...app, onHome: false, available: false }).some((l) => /首页/.test(l)));
});

test("首页看板卡片的状态：加载中 / 正常 / 要先授权 / 不可用 / 出错", () => {
  assert.equal(pinState(null, null), "loading");
  assert.equal(pinState(null, "boom"), "error");
  assert.equal(pinState({ available: false } as any, null), "unavailable");
  assert.equal(pinState({ available: true, install: { installed: false, pendingScopes: [] }, permissions: { scopes: ["data"] } } as any, null, () => true), "consent");
  assert.equal(pinState({ available: true } as any, null, () => false), "ready");
});

test("「今天」起步卡在的时候，「试试」不再重复「接入数据」「上传文件」", async () => {
  const { homeSuggestionsFor } = await import("../src/features/home/homeModel.ts");
  const list = ["connect", "upload", "about", "ontology"].map((starter) => ({ kind: "starter", starter })) as any;
  assert.deepEqual(homeSuggestionsFor(list, { onboardingPending: false, todayStart: true }).map((s: any) => s.starter), ["about", "ontology"]);
  assert.equal(homeSuggestionsFor(list, { onboardingPending: false }).length, 4);
});

test("复核：昨天的数每格看得出能点（读屏名字说明点了做什么，有「追问」的图标）", () => {
  const html = renderToStaticMarkup(h(PulseRow, { pulse: pulse as any, busy: false, onAsk: () => {} }));
  assert.match(html, /aria-label="花费 ¥12,850，比平时 \+3%。点了在对话里拆开看"/);
  assert.match(html, /data-pulse-ask/);
});
