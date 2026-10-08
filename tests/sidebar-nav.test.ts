// 侧边栏（feat/sidebar）：「最近」只列真实会话、商店管理移进设置、按「我要做什么」分组、计数只在需要处理时出现、会话前的 Agent 标识。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { SessionList } = await import("../src/app/SessionList.tsx");
const { sessionKind } = await import("../shared/session-kind.ts");
const { filterSessions } = await import("../src/features/sessions/filter.ts");

const session = (id: string, extra: any = {}) =>
  ({ id, agentId: "a", name: "会话 " + id, archived: 0, createdAt: 1, updatedAt: Date.now(), activeRun: null, ...extra }) as any;
const boot = (sessions: any[], role = "owner") => ({ sessions, runs: [], resources: [], workspace: { id: "w", name: "工作空间", role } }) as any;
const noop = async () => {};

test("sessionKind：调试（三种语言的前缀）、评估、应用发起的会话各自认得出来，其余是真实会话", () => {
  assert.equal(sessionKind({ name: "周报" }), "chat");
  assert.equal(sessionKind({ name: "调试 · 助手" }), "debug");
  assert.equal(sessionKind({ name: "Debug · Helper" }), "debug");
  assert.equal(sessionKind({ name: "[评估] 回归集 · 3" }), "eval");
  assert.equal(sessionKind({ name: "周报", appRef: "res:x" }), "app");
});

test("侧栏「最近」只列真实会话：调试、评估、应用发起的会话都不列", () => {
  const html = renderToStaticMarkup(
    h(SessionList, {
      data: boot([session("real", { name: "真实会话" }), session("d", { name: "调试 · lovable" }), session("e", { name: "[评估] 集 · 1" }), session("app", { name: "应用里的会话", appRef: "res:1" })]),
      route: { name: "home" },
      refresh: noop,
    }),
  );
  assert.match(html, /真实会话/);
  assert.doesNotMatch(html, /lovable/);
  assert.doesNotMatch(html, /\[评估\]/);
  assert.doesNotMatch(html, /应用里的会话/);
});

test("全部会话：默认不显示调试与评估会话；「调试」「评估」筛选各自列出", () => {
  const list = [session("real", { name: "真实" }), session("app", { name: "应用", appRef: "res:1" }), session("d", { name: "调试 · x" }), session("e", { name: "[评估] y" })];
  assert.deepEqual(filterSessions(list, { archived: false, query: "" }).map((s) => s.id).sort(), ["app", "real"]);
  assert.deepEqual(filterSessions(list, { archived: false, query: "", kind: "debug" }).map((s) => s.id), ["d"]);
  assert.deepEqual(filterSessions(list, { archived: false, query: "", kind: "eval" }).map((s) => s.id), ["e"]);
});

test("「商店管理」不在侧边栏的「应用」里（平台管理员也不在）", async () => {
  const { AppSidebarSection } = await import("../src/features/apps/AppSidebarSection.tsx");
  const html = renderToStaticMarkup(h(AppSidebarSection, { pinned: [], route: { name: "home" }, isPlatformAdmin: true, onUnpin: () => {}, onReorder: () => {} } as any));
  assert.match(html, /探索应用/);
  assert.doesNotMatch(html, /商店管理/);
});

test("「商店管理」在设置里平台管理员才看得到的「平台管理」分区；平台管理员即使不是编辑者也有「设置」入口", async () => {
  const { settingsSections, settingsEntryVisible } = await import("../src/features/settings/nav.ts");
  const owner = settingsSections("owner", false);
  assert.ok(owner.every((s) => !s.items.includes("store")));
  const admin = settingsSections("member", true);
  assert.deepEqual(admin.at(-1), { title: "平台管理", items: ["store"] });
  assert.deepEqual(admin[0].items, ["models", "data"]);
  assert.equal(settingsEntryVisible("member", true), true);
  assert.equal(settingsEntryVisible("member", false), false);
});

test("设置页的「商店管理」：平台管理员在设置的左侧导航里看到它并处于选中状态", async () => {
  const { SettingsPage } = await import("../src/features/settings/SettingsPage.tsx");
  const html = renderToStaticMarkup(
    h(SettingsPage, { tab: "store", data: { ...boot([]), isPlatformAdmin: true, user: { id: "u" } }, refresh: noop } as any),
  );
  assert.match(html, /平台管理/);
  assert.match(html, /aria-current="page"[^>]*>商店管理</);
});
