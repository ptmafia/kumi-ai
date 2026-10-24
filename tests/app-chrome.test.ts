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

test("当前打开的应用：「接着改」正打开着就直接执行；别的应用先打开它，详情加载完登记时马上执行（只一次）", () => {
  const calls: string[] = [];
  setCurrentApp({ info: info(), handlers: { iterate: () => calls.push("iterate") } });
  requestAppAction("res:atlas", "iterate");
  assert.deepEqual(calls, ["iterate"]);
  const g = globalThis as any;
  const saved = g.location;
  g.location = { hash: "#/apps/res%3Aatlas" };
  try {
    requestAppAction("res:weekly", "iterate");
    assert.equal(g.location.hash, "#/apps/res%3Aweekly");
    setCurrentApp({ info: info({ ref: "res:weekly", name: "周报助手" }), handlers: { iterate: () => calls.push("weekly:iterate") } });
    assert.deepEqual(calls, ["iterate", "weekly:iterate"]);
    setCurrentApp({ info: info({ ref: "res:weekly", name: "周报助手" }), handlers: { iterate: () => calls.push("again") } });
    assert.deepEqual(calls, ["iterate", "weekly:iterate"]);
    // 打开后不能接着改（授权页上、没权限）：等着的操作丢掉，不会在之后误触发
    requestAppAction("res:other", "iterate");
    setCurrentApp({ info: info({ ref: "res:other" }), handlers: {} });
    setCurrentApp({ info: info({ ref: "res:other" }), handlers: { iterate: () => calls.push("late") } });
    assert.deepEqual(calls, ["iterate", "weekly:iterate"]);
  } finally {
    g.location = saved;
    setCurrentApp(null);
  }
  assert.equal(currentApp(), null);
});

test("菜单去哪：分享 → 应用设置 #sharing，版本历史 → #versions，应用设置与权限 → 应用设置页；只能用的人的「应用权限」→ #permissions", async () => {
  const { menuRoute } = await import("../src/features/apps/appMenu.ts");
  const { toHash, parseHash } = await import("../src/app/routes.ts");
  assert.equal(toHash(menuRoute(info(), "share")), "#/apps/res%3Aatlas/settings#sharing");
  assert.equal(toHash(menuRoute(info(), "versions")), "#/apps/res%3Aatlas/settings#versions");
  assert.equal(toHash(menuRoute(info(), "settings")), "#/apps/res%3Aatlas/settings");
  assert.equal(toHash(menuRoute(info({ canEdit: false }), "settings")), "#/apps/res%3Aatlas/settings#permissions");
  assert.deepEqual(parseHash("#/apps/res%3Aatlas/settings#versions"), { name: "appSettings", ref: "res:atlas", section: "versions" });
  assert.deepEqual(parseHash("#/apps/res%3Aatlas/settings"), { name: "appSettings", ref: "res:atlas" });
  assert.deepEqual(parseHash("#/apps/res%3Aatlas/settings#nope"), { name: "appSettings", ref: "res:atlas" }, "不认识的锚点忽略");
  assert.deepEqual(parseHash("#/apps/res%3Aatlas"), { name: "app", ref: "res:atlas" });
});

test("⌘K：「接着改「应用名」」——当前打开的应用排第一（提示 E）；空查询只给当前应用；按应用名或「接着改」匹配；只列能改的", async () => {
  const { iterateItems } = await import("../src/app/search.ts");
  const pinned = [
    { ref: "res:weekly", name: "周报助手", position: 0, available: true, source: "workspace", version: 2, visibility: "workspace", canEdit: true, mine: true },
    { ref: "res:ro", name: "只读看板", position: 1, available: true, source: "workspace", version: 1, visibility: "workspace", canEdit: false, mine: false },
    { ref: "store:x", name: "商店应用", position: 2, available: true, source: "store", version: 1, visibility: "store", canEdit: false, mine: false },
  ] as any;
  const cur = info();
  const all = iterateItems("接着改", pinned, cur, true);
  assert.deepEqual(all.map((i) => i.label), ["接着改「Ontology Atlas」", "接着改「周报助手」"]);
  assert.equal(all[0].hint, "E");
  assert.equal(all[1].hint, undefined);
  assert.ok(all.every((i) => i.group === "apps" && i.kind === "iterate"));
  assert.deepEqual(iterateItems("", pinned, cur, true).map((i) => i.appRef), ["res:atlas"]);
  assert.deepEqual(iterateItems("", pinned, null, true), []);
  assert.deepEqual(iterateItems("周报", pinned, cur, true).map((i) => i.appRef), ["res:weekly"]);
  assert.deepEqual(iterateItems("改 周报", pinned, null, true).map((i) => i.appRef), ["res:weekly"]);
  assert.deepEqual(iterateItems("接着改", pinned, cur, false), [], "查看者不能接着改");
  // 当前应用即使匹配分数更低也排第一（「周报助手」名字里有「助手」，当前应用只靠「改」匹配）
  const both = iterateItems("改", [...pinned, { ...pinned[0], ref: "res:改版", name: "改版助手", position: 3 }], cur, true);
  assert.equal(both[0].appRef, "res:atlas");
  assert.equal(both[1].appRef, "res:改版", "名称命中的排在只靠动词命中的前面");
});

test("⌘K 按名字打开应用（侧栏方案 D：应用不常驻侧栏）：目录里装了的排前面，没装的标「未安装」；「打开 / 应用」也算命中；空查询不列；多了给「查看全部」", async () => {
  const { openAppItems, SEARCH_LIMITS, SEARCH_ASSET_KINDS } = await import("../src/app/search.ts");
  const catalog = [
    { ref: "store:spend", name: "花费看板", description: "各渠道花费", installed: false, available: true },
    { ref: "res:atlas", name: "Ontology Atlas", description: "本体图", installed: true, available: true },
    { ref: "res:spend2", name: "花费周报", description: "", installed: true, available: true, iconUrl: "data:x" },
    { ref: "res:gone", name: "花费旧版", description: "", installed: false, available: false },
  ] as any[];
  const hits = openAppItems("花费", catalog, []);
  assert.deepEqual(hits.map((i) => i.appRef), ["res:spend2", "store:spend"], "装了的排前面；不可用且没装的不列");
  assert.ok(hits.every((i) => i.group === "apps" && i.kind === "app"));
  assert.deepEqual(hits[0].route, { name: "app", ref: "res:spend2" });
  assert.equal(hits[0].iconUrl, "data:x");
  assert.equal(hits[0].meta, undefined);
  assert.equal(hits[1].meta, "未安装");
  assert.deepEqual(openAppItems("打开 atlas", catalog, []).map((i) => i.appRef), ["res:atlas"]);
  assert.deepEqual(openAppItems("", catalog, []), []);
  // 目录还没取回来：先用固定的应用
  const pinned = [{ ref: "res:weekly", name: "周报助手", position: 0, available: true, source: "workspace", version: 1, visibility: "workspace", canEdit: true, mine: true }] as any;
  assert.deepEqual(openAppItems("周报", null, pinned).map((i) => i.appRef), ["res:weekly"]);
  // 多了：末尾「查看全部 n 个应用」去全部应用页
  const many = Array.from({ length: SEARCH_LIMITS.apps + 2 }, (_, i) => ({ ref: `res:a${i}` as const, name: `报表 ${i}`, description: "", installed: true, available: true }));
  const capped = openAppItems("报表", many, []);
  assert.equal(capped.length, SEARCH_LIMITS.apps + 1);
  assert.deepEqual(capped.at(-1), { id: "more:apps", group: "apps", kind: "more", label: `查看全部 ${SEARCH_LIMITS.apps + 2} 个应用`, route: { name: "apps", tab: "discover" } });
  // 应用自己一组，资产检索不再重复列应用
  assert.ok(!(SEARCH_ASSET_KINDS as readonly string[]).includes("app"));
});

test("应用页源码：没有外框条（AppBarView、固定开关、页头 page-bar），登记当前应用并接上 E；应用设置路由是单独的应用设置页", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../src/features/apps/AppPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /<AppBarView|<Switch|data-slot="page-bar"/);
  assert.match(page, /useAppPageChrome\(/);
  assert.match(page, /<AppApprovalsBar /);
  const view = readFileSync(new URL("../src/app/RouteView.tsx", import.meta.url), "utf8");
  assert.equal([...view.matchAll(/<AppPage key=/g)].length, 1);
  assert.match(view, /case "appSettings":\s*return <AppSettingsPage /, "应用设置是单独的页面（src/features/apps/settings/AppSettingsPage.tsx）");
  assert.doesNotMatch(page, /settings\?: AppSettingsSection|leaveSettings/, "应用页不再用对话框代替设置页");
});
