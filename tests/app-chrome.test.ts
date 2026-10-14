/**
 * 应用页外框（docs/ui-patterns.md「应用页与侧边栏应用菜单」）：应用页没有 Kumi 的外框条，操作在侧边栏应用条目的 ⋯ / 右键菜单里；
 * 菜单项按权限显隐（不置灰）；未固定的应用打开时在侧边栏临时出现、离开就消失；应用页按 E = 接着改；⌘K 能搜到「接着改「应用名」」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { appMenuItems, isIterateShortcut, isMenuKey, requestAppAction, setCurrentApp, currentApp, scopeShortLabel, type AppMenuInfo } from "../src/features/apps/appMenu.ts";

const info = (o: Partial<AppMenuInfo> = {}): AppMenuInfo => ({
  ref: "res:atlas",
  name: "Ontology Atlas",
  source: "workspace",
  version: 4,
  visibility: "private",
  canEdit: true,
  mine: true,
  available: true,
  installed: true,
  pinned: true,
  ...o,
});
const labels = (i: AppMenuInfo, canEditWorkspace = true) => appMenuItems(i, { canEditWorkspace }).map((m) => m.label);

test("菜单：作者 / 有编辑权的人——接着改（E）、取消固定、分享与可见范围（当前范围）、版本历史（版本号）、在新窗口打开、分隔线、应用设置与权限", () => {
  const items = appMenuItems(info(), { canEditWorkspace: true });
  assert.deepEqual(
    items.map((m) => m.label),
    ["接着改", "从侧边栏取消固定", "分享与可见范围", "版本历史", "在新窗口打开", "应用设置与权限"],
  );
  assert.equal(items[0].hint, "E");
  assert.equal(items.find((m) => m.action === "share")!.hint, "仅自己");
  assert.equal(items.find((m) => m.action === "versions")!.hint, "v4");
  assert.equal(items.find((m) => m.action === "settings")!.separated, true, "设置前面有分隔线");
  assert.equal(appMenuItems(info({ visibility: "workspace" }), { canEditWorkspace: true }).find((m) => m.action === "share")!.hint, "工作空间");
});

test("菜单：只读的人不出现「接着改」「应用设置与权限」「分享与可见范围」（不置灰，直接不显示）；装了的人仍有「应用权限」（撤销权限、卸载）", () => {
  // 别人分享给我的、只能查看
  assert.deepEqual(labels(info({ canEdit: false, mine: false, visibility: "workspace" })), ["从侧边栏取消固定", "版本历史", "在新窗口打开", "应用权限"]);
  // 工作空间角色是查看者：即使对应用有编辑权也不能接着改（不能发起会话）
  assert.ok(!labels(info(), false).includes("接着改"));
  // 有编辑权但不是作者：能接着改、能改设置，不能改分享
  assert.deepEqual(labels(info({ mine: false })), ["接着改", "从侧边栏取消固定", "版本历史", "在新窗口打开", "应用设置与权限"]);
  // 商店应用：没有版本历史、分享、接着改
  assert.deepEqual(labels(info({ source: "store", ref: "store:l1", visibility: "store", mine: false, canEdit: false })), ["从侧边栏取消固定", "在新窗口打开", "应用权限"]);
});

test("菜单：未固定（临时条目）给「固定到侧边栏」；还没装的（授权页上）没有固定与权限", () => {
  assert.ok(labels(info({ pinned: false })).includes("固定到侧边栏"));
  assert.ok(!labels(info({ pinned: false })).includes("从侧边栏取消固定"));
  const notInstalled = labels(info({ installed: false, pinned: false, canEdit: false, mine: false }));
  assert.deepEqual(notInstalled, ["版本历史", "在新窗口打开"]);
});

test("可见范围的短标签", () => {
  assert.equal(scopeShortLabel("private"), "仅自己");
  assert.equal(scopeShortLabel("workspace"), "工作空间");
  assert.equal(scopeShortLabel("folder"), "跟随目录");
});

test("快捷键 E：不带修饰键、不在输入框 / iframe / 对话框 / 菜单里；Shift+F10 与菜单键打开条目菜单", () => {
  const key = (o: any = {}) => ({ key: "e", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });
  const el = (tagName: string, inside: string | null = null) => ({ tagName, closest: (sel: string) => (inside && sel.includes(inside) ? {} : null) });
  assert.equal(isIterateShortcut(key(), el("BODY")), true);
  assert.equal(isIterateShortcut(key({ key: "E" }), el("BUTTON")), true, "大写（Caps Lock）也算");
  assert.equal(isIterateShortcut(key(), null), true);
  for (const tag of ["INPUT", "TEXTAREA", "SELECT", "IFRAME"]) assert.equal(isIterateShortcut(key(), el(tag)), false, tag);
  assert.equal(isIterateShortcut(key(), { tagName: "DIV", isContentEditable: true }), false);
  assert.equal(isIterateShortcut(key(), el("BUTTON", 'role="dialog"')), false, "对话框里");
  assert.equal(isIterateShortcut(key(), el("DIV", 'role="menu"')), false, "菜单里");
  for (const m of ["metaKey", "ctrlKey", "altKey", "shiftKey"]) assert.equal(isIterateShortcut(key({ [m]: true }), el("BODY")), false, m);
  assert.equal(isIterateShortcut(key({ isComposing: true }), el("BODY")), false, "输入法组字");
  assert.equal(isIterateShortcut(key({ repeat: true }), el("BODY")), false, "按住不放不重复打开");
  assert.equal(isMenuKey({ key: "F10", shiftKey: true }), true);
  assert.equal(isMenuKey({ key: "ContextMenu", shiftKey: false }), true);
  assert.equal(isMenuKey({ key: "F10", shiftKey: false }), false);
});

test("当前打开的应用：正打开着就直接执行；登记时有等着它的操作（侧边栏 / ⌘K 点进来的）马上执行", () => {
  const calls: string[] = [];
  setCurrentApp({ info: info(), handlers: { iterate: () => calls.push("iterate"), versions: () => calls.push("versions") } });
  requestAppAction("res:atlas", "iterate");
  assert.deepEqual(calls, ["iterate"]);
  // 别的应用：先跳过去（go），详情加载完登记时执行
  const g = globalThis as any;
  const saved = g.location;
  g.location = { hash: "#/apps/res%3Aatlas" };
  try {
    requestAppAction("res:weekly", "versions");
    assert.equal(g.location.hash, "#/apps/res%3Aweekly");
    setCurrentApp({ info: info({ ref: "res:weekly", name: "周报助手" }), handlers: { versions: () => calls.push("weekly:versions") } });
    assert.deepEqual(calls, ["iterate", "weekly:versions"]);
    // 只执行一次
    setCurrentApp({ info: info({ ref: "res:weekly", name: "周报助手" }), handlers: { versions: () => calls.push("again") } });
    assert.deepEqual(calls, ["iterate", "weekly:versions"]);
  } finally {
    g.location = saved;
    setCurrentApp(null);
  }
  assert.equal(currentApp(), null);
});

test("侧边栏：未固定的应用打开时临时出现（标「正在查看」、带同一 ⋯ 菜单）；离开应用页 / 固定后不再是临时条目", async () => {
  const { AppSidebarSection } = await import("../src/features/apps/AppSidebarSection.tsx");
  const pinned = [{ ref: "res:atlas", name: "Ontology Atlas", position: 0, available: true, source: "workspace", version: 4, visibility: "private", canEdit: true, mine: true }];
  const base = { pinned, onPin() {}, onUnpin() {}, onReorder() {}, canEditWorkspace: true } as any;
  const temp = info({ ref: "res:graph", name: "图谱浏览器", pinned: false });
  const viewing = renderToStaticMarkup(h(AppSidebarSection, { ...base, route: { name: "app", ref: "res:graph" }, current: temp }));
  assert.match(viewing, /data-temp-app="res:graph"/);
  assert.match(viewing, /图谱浏览器/);
  assert.match(viewing, /正在查看/);
  assert.match(viewing, /aria-label="应用操作 · 图谱浏览器"/, "临时条目也有 ⋯ 菜单");
  assert.ok(viewing.indexOf("图谱浏览器") > viewing.indexOf("Ontology Atlas") && viewing.indexOf("图谱浏览器") < viewing.indexOf("探索应用"), "在固定的应用后面、「探索应用」前面");
  // 离开应用页：消失（应用页卸载时 current 也清掉，这里只换路由也不显示）
  const left = renderToStaticMarkup(h(AppSidebarSection, { ...base, route: { name: "assets" }, current: temp }));
  assert.doesNotMatch(left, /正在查看|图谱浏览器/);
  // 已经固定的应用：不重复出现临时条目
  const pinnedOpen = renderToStaticMarkup(h(AppSidebarSection, { ...base, route: { name: "app", ref: "res:atlas" }, current: info() }));
  assert.doesNotMatch(pinnedOpen, /正在查看/);
  assert.equal(pinnedOpen.match(/Ontology Atlas/g)!.length >= 1, true);
  // 详情还没加载完（current 是别的应用）：不显示
  assert.doesNotMatch(renderToStaticMarkup(h(AppSidebarSection, { ...base, route: { name: "app", ref: "res:graph" }, current: null })), /正在查看/);
});

test("侧边栏应用条目：每个条目都有 ⋯（悬停、获得焦点、打开时、当前页可见），条目声明了 Shift+F10 打开菜单", async () => {
  const { AppSidebarSection } = await import("../src/features/apps/AppSidebarSection.tsx");
  const pinned = [
    { ref: "res:atlas", name: "Ontology Atlas", position: 0, available: true, source: "workspace", version: 4, visibility: "private", canEdit: true, mine: true },
    { ref: "res:weekly", name: "周报助手", position: 1, available: true, source: "workspace", version: 2, visibility: "workspace", canEdit: false, mine: false },
  ];
  const html = renderToStaticMarkup(h(AppSidebarSection, { pinned, route: { name: "app", ref: "res:atlas" }, current: null, onPin() {}, onUnpin() {}, onReorder() {}, canEditWorkspace: true } as any));
  assert.equal(html.match(/aria-label="应用操作 · /g)!.length, 2);
  assert.match(html, /aria-keyshortcuts="Shift\+F10 ContextMenu"/);
  assert.match(html, /group-hover:opacity-100/);
});
