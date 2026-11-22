// 侧边栏（方案 D，2026-10-24）：新会话 + 方块搜索、「等你处理」（有事时）、对话列表占满其余高度、底部「工作空间」菜单（本体、资产库、自动化、
// 连接与能力、固定的应用、全部应用）、账号行；商店管理在设置里；计数只在需要处理时出现；会话前的 Agent 标识。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { SessionList } = await import("../src/app/SessionList.tsx");
const { TooltipProvider } = await import("../src/components/ui/tooltip.tsx");
const tip = (el: any) => h(TooltipProvider, null, el);

const session = (id: string, extra: any = {}) =>
  ({ id, agentId: "a", name: "会话 " + id, archived: 0, createdAt: 1, updatedAt: Date.now(), activeRun: null, kind: "conversation", ...extra }) as any;
const boot = (recentSessions: any[], role = "owner", activeSessions: any[] = []) => ({ recentSessions, activeSessions, agentRuns7d: {}, resources: [], workspace: { id: "w", name: "工作空间", role } }) as any;
const noop = async () => {};

test("侧栏「最近」= bootstrap 的 recentSessions（服务端按类型取的真实会话，评估会话再多也挤不掉）；没有时写「还没有会话」", () => {
  const html = renderToStaticMarkup(h(SessionList, { data: boot([session("real", { name: "真实会话" })]), route: { name: "home" }, refresh: noop }));
  assert.match(html, /真实会话/);
  assert.match(renderToStaticMarkup(h(SessionList, { data: boot([]), route: { name: "home" }, refresh: noop })), /还没有会话/);
});

test("「商店管理」在设置里平台管理员才看得到的「平台管理」分区；平台管理员即使不是编辑者也有「设置」入口", async () => {
  const { settingsSections } = await import("../src/features/settings/nav.ts");
  const owner = settingsSections("owner", false);
  assert.ok(owner.every((s) => !s.items.includes("store")));
  const admin = settingsSections("member", true);
  // 计费 B9：平台管理多一个「订阅」（含价目），计划 §I「平台管理分区 1 → 2」
  // 客户自定义域名第 1 期整改 A15：平台管理多一个「域名健康」
  assert.deepEqual(admin.at(-1), { title: "平台管理", items: ["store", "subscriptions", "quality", "pilot", "domain-health"] });
  assert.deepEqual(admin[0].items, ["models", "usage", "connected-apps", "data", "personalization"]);
});

test("设置页的「商店管理」：平台管理员在设置的左侧导航里看到它并处于选中状态", async () => {
  const { SettingsPage } = await import("../src/features/settings/SettingsPage.tsx");
  const html = renderToStaticMarkup(
    h(SettingsPage, { tab: "store", data: { ...boot([]), isPlatformAdmin: true, user: { id: "u" } }, refresh: noop } as any),
  );
  assert.match(html, /平台管理/);
  assert.match(html, /aria-current="page"[^>]*>商店管理</);
});

// —— 3. 按「我要做什么」分组 ——
const fullBoot = (role: string, extra: any = {}) =>
  ({
    user: { id: "u", name: "走查员", email: "w@example.com" },
    workspaces: [{ id: "w", name: "工作空间", role }],
    workspace: { id: "w", name: "工作空间", role },
    resources: [1, 2, 3, 4, 5].map((i) => ({ id: "a" + i, kind: "agent", name: "Agent " + i, data: {} })),
    recentSessions: [session("s1", { name: "真实会话", agentId: "a1" })],
    activeSessions: [],
    agentRuns7d: {},
    apps: { pinned: [] },
    isPlatformAdmin: false,
    unreadNotifications: 0,
    ...extra,
  }) as any;
const order = (html: string, labels: string[]) => {
  const at = labels.map((l) => html.indexOf(l));
  assert.ok(at.every((i) => i >= 0), `都要出现：${labels.filter((_, i) => at[i] < 0).join("、")}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, `顺序应为 ${labels.join(" → ")}`);
};

test("侧栏（方案 D）：标题栏（Kumi、通知铃铛、收起）→ 新会话 + 方块搜索（同一行）→ 对话列表（「会话 · 全部 ›」）→「工作空间」一行 → 账号行", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  order(html, ['aria-label="Kumi"', 'aria-label="通知"', 'aria-label="收起侧栏"', ">新会话<", "data-sidebar-search", ">会话<", "全部 ›", "真实会话", "data-workspace-row", ">工作空间<", 'aria-label="个人菜单 · 走查员"']);
  // 新会话与搜索在同一行（flex 容器里），搜索是方块按钮：名字「搜索」，快捷键在 aria-keyshortcuts，提示不拼进名字
  assert.match(html, /<div class="mb-0.5 flex gap-1.5">[\s\S]*?>新会话<[\s\S]*?<button[^>]*data-sidebar-search[^>]*aria-label="搜索"[^>]*aria-keyshortcuts="(Meta|Control)\+K"/);
  assert.doesNotMatch(html, />构建</);
  // 本体、资产库、自动化、连接与能力、应用不再常驻侧栏（收进「工作空间」菜单）；没有「团队」「应用」分组、「探索应用」
  assert.doesNotMatch(html, /data-nav=/);
  assert.doesNotMatch(html, />团队<|>应用<|探索应用|>最近</);
  // 没在工作空间的页面上：「工作空间」行写一行小字说明里面有什么，不高亮
  assert.match(html, /data-workspace-row[^>]*>[\s\S]*?>工作空间<\/span>[\s\S]*?本体 · 应用 · 自动化/);
  assert.doesNotMatch(html.match(/<button[^>]*data-workspace-row[^>]*>/)![0], /bg-selected font-medium/);
  assert.doesNotMatch(html, /商店管理/);
  assert.doesNotMatch(html, /truncate">评估</);
  assert.doesNotMatch(html, /truncate">Agent</);
  // 「通知」不再是主菜单里的一行（只剩标题栏的铃铛）
  assert.doesNotMatch(html, /truncate">通知</);
  assert.equal(html.match(/aria-label="通知/g)?.length, 1);
});

test("通知铃铛：没有未读时没有红点；有未读时红点显示数量（超过 9 显示 9+），读屏名字带未读数", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const { bellBadge } = await import("../src/app/notifications.ts");
  assert.equal(bellBadge(0), null);
  assert.equal(bellBadge(3), "3");
  assert.equal(bellBadge(9), "9");
  assert.equal(bellBadge(10), "9+");
  const render = (n: number) =>
    renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner", { unreadNotifications: n }), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  assert.doesNotMatch(render(0), /data-slot="bell-badge"/);
  assert.match(render(3), /aria-label="通知（3 条未读）"[\s\S]*?data-slot="bell-badge"[^>]*bg-err-fg[^>]*>3</);
  assert.match(render(12), /aria-label="通知（12 条未读）"[\s\S]*?data-slot="bell-badge"[^>]*>9\+</);
});

test("窄屏抽屉里的侧栏不再放铃铛（顶部栏已经有一个）", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {}, bell: false })));
  assert.doesNotMatch(html, /aria-label="通知/);
});

test("「工作空间」所有角色都有（菜单项所有角色一样，编辑按钮在各页里按角色显示）；查看者不显示「新会话」（门槛 M11），搜索占整行并写快捷键", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const render = (role: string) =>
    renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot(role), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  for (const role of ["owner", "editor", "member", "viewer"]) assert.match(render(role), /data-workspace-row/, role);
  // 门槛 M11：查看者不显示「新会话」（不再置灰 + 悬停说明）；搜索不再是孤零零的方块，是整行「搜索 ⌘K」
  const viewer = render("viewer");
  assert.doesNotMatch(viewer, />新会话</);
  assert.match(viewer, /<button[^>]*data-sidebar-search[^>]*>[\s\S]*?>搜索<\/span><kbd[^>]*>(⌘K|Ctrl K)</);
});

test("「工作空间」菜单（方案 D）：本体、资产库、自动化（数量）、连接与能力 → 分隔线 →「固定的应用」最多 3 个（按固定顺序）→「全部应用」；当前页打勾、aria-current", async () => {
  const { WorkspaceMenuItems } = await import("../src/app/WorkspaceMenu.tsx");
  const { workspaceMenuModel } = await import("../src/app/sidebarNav.ts");
  const { DropdownMenu: P } = await import("radix-ui");
  const menu = (route: any, extra: any = {}, current: any = null) => {
    const data = fullBoot("member", extra);
    const model = workspaceMenuModel(route, data.apps.pinned, current);
    return renderToStaticMarkup(h(P.Root, { open: true }, h(P.Trigger, null, "t"), h(P.Content, null, h(WorkspaceMenuItems, { data, route, model }))));
  };
  const html = menu({ name: "home" }, { automations: 4, apps: { pinned: pins(5).reverse() } });
  order(html, ['data-nav="ontology"', ">本体<", 'data-nav="assets"', ">资产库<", 'data-nav="automations"', ">自动化<", ">4<", 'data-nav="connections"', ">连接与能力<", 'role="separator"', ">固定的应用<", ">应用0<", ">应用1<", ">应用2<", 'data-nav="apps"', ">全部应用<"]);
  assert.doesNotMatch(html, /应用3</);
  assert.doesNotMatch(html, /aria-current/);
  // 数量是灰色数字，不是待办角标；没有时不显示
  assert.match(html, />自动化<\/span><span class="text-caption text-ink-4 tabular-nums">4</);
  assert.doesNotMatch(menu({ name: "home" }), /tabular-nums/);
  // 没有固定的应用：没有「固定的应用」小标题，仍有「全部应用」
  const none = menu({ name: "home" });
  assert.doesNotMatch(none, /固定的应用/);
  assert.match(none, />全部应用</);
  // 当前页：自动化详情、Agent 编辑页（归在「连接与能力」）、全部应用、固定的应用
  const cur = (html: string, attr: string) => assert.match(html, new RegExp(`<div(?=[^>]*role="menuitem")(?=[^>]*${attr})(?=[^>]*aria-current="page")[^>]*>`), attr);
  cur(menu({ name: "automation", id: "rule_x" }), 'data-nav="automations"');
  cur(menu({ name: "agent", agentId: "a1" }), 'data-nav="connections"');
  cur(menu({ name: "apps", tab: "installed" }), 'data-nav="apps"');
  cur(menu({ name: "app", ref: "res:app1" }, { apps: { pinned: pins(5) } }), 'data-app="res:app1"');
  assert.equal(menu({ name: "agent", agentId: "a1" }).match(/aria-current="page"/g)?.length, 1);
});

test("「工作空间」行：当前页在工作空间里时高亮并写「工作空间 · 本体」；在应用页写应用名，行尾有当前应用的 ⋯（应用页没有外框条）", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const render = (route: any, extra: any = {}) =>
    renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner", extra), route, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  const row = (html: string) => html.match(/<button[^>]*data-workspace-row[\s\S]*?<\/button>/)![0];
  for (const [route, label] of [
    [{ name: "ontology" }, "本体"],
    [{ name: "asset", assetId: "x" }, "资产库"],
    [{ name: "automations" }, "自动化"],
    [{ name: "agent", agentId: "a1" }, "连接与能力"],
    [{ name: "apps", tab: "discover" }, "全部应用"],
  ] as const) {
    const r = row(render(route));
    assert.match(r, /bg-selected font-medium/, label);
    // 主名单独一段、不截断（日文「ワークスペース」曾被截成「ワー…」）；当前页名接在后面，放不下时截断它
    assert.match(r, new RegExp(`<span class="shrink-0">工作空间</span><span class="[^"]*truncate[^"]*">· ${label}</span>`), label);
    assert.doesNotMatch(r, /本体 · 应用 · 自动化/, "当前项写出来后不再放说明小字");
  }
  // 固定的应用：写应用名、⋯ 打开当前应用的菜单
  const app = render({ name: "app", ref: "res:app4" }, { apps: { pinned: pins(5) } });
  assert.match(row(app), />· 应用4</);
  assert.match(app, /aria-label="应用操作 · 应用4"/);
  assert.match(row(app), /aria-keyshortcuts="Shift\+F10 ContextMenu"/);
  // 不在应用页：没有 ⋯
  assert.doesNotMatch(render({ name: "ontology" }), /应用操作/);
});

test("收起的图标栏与展开时同一套（方案 D）：新会话、搜索、对话入口、底部「工作空间」与账号头像；当前页在工作空间里时「工作空间」高亮并写出当前项", async () => {
  const { SidebarRail } = await import("../src/app/SidebarRail.tsx");
  const rail = (role: string, route: any = { name: "home" }, extra: any = {}) => renderToStaticMarkup(tip(h(SidebarRail, { data: fullBoot(role, extra), route, refresh: noop, onExpand: () => {}, onSearch: () => {} })));
  const owner = rail("owner");
  order(owner, ['aria-label="展开侧栏"', 'aria-label="通知"', 'aria-label="新会话"', 'aria-label="搜索"', 'aria-label="全部会话"', 'aria-label="工作空间"', 'aria-label="个人菜单 · 走查员"']);
  for (const gone of ["本体", "资产库", "自动化", "连接与能力", "探索应用", "设置", "Agent"]) assert.doesNotMatch(owner, new RegExp(`aria-label="${gone}"`));
  // 「对话」「工作空间」图标下带一行小字
  assert.match(owner, /aria-label="全部会话"[^>]*data-rail-caption=""[\s\S]*?>会话<\/span>/);
  assert.match(owner, /aria-label="工作空间"[^>]*data-rail-caption=""[\s\S]*?>工作空间<\/span>/);
  // Agent 编辑页归在「连接与能力」下
  assert.match(rail("owner", { name: "agent", agentId: "a1" }), /<button(?=[^>]*aria-label="工作空间 · 连接与能力")(?=[^>]*class="[^"]* bg-selected text-ink)[^>]*>/);
  assert.doesNotMatch(owner.match(/<button[^>]*aria-label="工作空间"[^>]*>/)![0], / bg-selected text-ink/);
  assert.match(rail("member", { name: "connections", tab: "agents" }), /aria-label="工作空间 · 连接与能力"/);
  // 在全部会话页上「对话」高亮
  assert.match(rail("owner", { name: "sessions" }), /aria-current="page"[^>]*aria-label="全部会话"|aria-label="全部会话"[^>]*aria-current="page"/);
  // 查看者没有「新会话」，其余一样
  const viewer = rail("viewer");
  assert.doesNotMatch(viewer, /aria-label="新会话"/);
  assert.match(viewer, /aria-label="工作空间"/);
});

// —— 4. 计数只在需要处理时出现 ——
test("侧栏不显示 Agent 总数；没有等你处理的事时不出现「等你处理」", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  assert.doesNotMatch(html, /Agent<\/span><span class="text-micro text-ink-3">5</);
  assert.doesNotMatch(html, />5</);
  assert.doesNotMatch(html, /待确认|等你处理/);
});

test("有等你处理的会话时：侧栏顶部「等你处理」带数量——确认与提问的总数（与标签页标题、会话里运行状态条「N 项等你处理」同一个口径，含调试会话），图标栏也有", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const { SidebarRail } = await import("../src/app/SidebarRail.tsx");
  const { pendingApprovalCount } = await import("../src/app/sessions.ts");
  const data = fullBoot("member", {
    activeSessions: [
      // 一个确认 + 一个提问在等：算 2 项；服务端还没给出数的按 1 项
      session("s1", { name: "真实会话", activeRun: "r1", activeRunStatus: "awaiting_approval", pendingCount: 2 }),
      session("s2", { name: "x", kind: "debug", activeRun: "r2", activeRunStatus: "awaiting_approval" }),
      session("s3", { name: "跑着", activeRun: "r3", activeRunStatus: "running" }),
    ],
  });
  assert.equal(pendingApprovalCount(data.activeSessions), 3);
  const html = renderToStaticMarkup(tip(h(Sidebar, { data, route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  order(html, ['aria-label="通知"', ">新会话<", "data-sidebar-search", 'aria-label="3 项等你处理"', ">等你处理<", ">会话<", "data-workspace-row"]);
  assert.doesNotMatch(html, /待确认/);
  const rail = renderToStaticMarkup(tip(h(SidebarRail, { data, route: { name: "home" }, refresh: noop, onExpand: () => {}, onSearch: () => {} })));
  order(rail, ['aria-label="展开侧栏"', 'aria-label="通知"', 'aria-label="新会话"', 'aria-label="搜索"', 'aria-label="3 项等你处理"', 'aria-label="全部会话"', 'aria-label="工作空间"']);
  // 图标栏的铃铛与展开时一样有数量红点
  const unread = renderToStaticMarkup(tip(h(SidebarRail, { data: { ...data, unreadNotifications: 4 }, route: { name: "home" }, refresh: noop, onExpand: () => {}, onSearch: () => {} })));
  assert.match(unread, /aria-label="通知（4 条未读）"[\s\S]*?data-slot="bell-badge"[^>]*>4</);
});

test("「等你处理」点了去最近一个在等人的会话", async () => {
  const { nextPendingSession } = await import("../src/app/sessions.ts");
  const active = [
    session("old", { activeRun: "r1", activeRunStatus: "awaiting_approval", updatedAt: 1 }),
    session("new", { activeRun: "r2", activeRunStatus: "awaiting_approval", updatedAt: 5 }),
    session("run", { activeRun: "r3", activeRunStatus: "running", updatedAt: 9 }),
  ];
  assert.equal(nextPendingSession(active)?.id, "new");
  assert.equal(nextPendingSession([]), null);
});

// —— 5. 最近会话更好区分 ——
test("「最近」每条会话前有所属 Agent 的小标识（AgentAvatar 的颜色），悬停看得到 Agent 名与完整标题；状态图标保留", () => {
  const s1 = session("s1", { name: "很长很长的会话标题", agentId: "w", activeRun: "r1" });
  const data = {
    // 运行状态以运行中的会话为准（轮询更新）
    ...boot([s1, session("s2", { name: "另一个", agentId: "gone" })], "owner", [{ ...s1, activeRunStatus: "awaiting_approval" }]),
    resources: [{ id: "w", kind: "agent", name: "写手", data: { color: "violet" } }],
  };
  const html = renderToStaticMarkup(h(SessionList, { data, route: { name: "home" }, refresh: noop }));
  assert.match(html, /title="写手 · 很长很长的会话标题"[\s\S]*?bg-agent-violet-bg[\s\S]*?很长很长的会话标题/);
  assert.match(html, /title="已删除的 Agent · 另一个"/);
  assert.match(html, /aria-label="运行中"/);
  assert.match(html, /待审批/);
  assert.match(html, /truncate/);
});

test("单一主助手（效果图 07）：和 Kumi 的会话行首是 Kumi 标志、悬停写「Kumi · 标题」；属于某个 Agent 的会话仍是那个 Agent 的头像", () => {
  const data = {
    ...boot([session("k1", { name: "双 11 各渠道 ROAS", agentId: "kumi" }), session("k2", { name: "老会话", agentId: "kumi_sys" }), session("w1", { name: "周报看板数据核对", agentId: "w" })]),
    assistant: { agentId: "kumi", canEdit: true, version: 1 },
    resources: [
      { id: "w", kind: "agent", name: "周报看板助手", data: { color: "violet" } },
      // bootstrap.assistant 缺时按配置上的 system 标记认
      { id: "kumi_sys", kind: "agent", name: "Kumi", data: { system: "kumi" } },
    ],
  };
  const html = renderToStaticMarkup(h(SessionList, { data, route: { name: "home" }, refresh: noop }));
  assert.match(html, /title="Kumi · 双 11 各渠道 ROAS"[^>]*>\s*<svg[^>]*viewBox="0 0 240 240"/);
  assert.match(html, /title="Kumi · 老会话"[^>]*>\s*<svg[^>]*viewBox="0 0 240 240"/);
  assert.match(html, /title="周报看板助手 · 周报看板数据核对"[\s\S]*?bg-agent-violet-bg/);
  assert.doesNotMatch(html, /已删除的 Agent/);
});

// —— 固定的应用很多时 ——
const pins = (n: number) => Array.from({ length: n }, (_, i) => ({ ref: `res:app${i}`, name: `应用${i}`, position: i, available: true, iconUrl: null, source: "workspace", version: 1, visibility: "private", canEdit: true, mine: true }));

test("「工作空间」菜单的应用：固定的应用最多 3 个（按固定顺序）；正在看的应用不在前 3 个里时接在后面，没固定的标「正在查看」；离开应用页就不在", async () => {
  const { workspaceMenuModel } = await import("../src/app/sidebarNav.ts");
  const refs = (m: any) => m.apps.map((a: any) => a.ref);
  assert.deepEqual(refs(workspaceMenuModel({ name: "home" }, pins(12).reverse() as any, null)), ["res:app0", "res:app1", "res:app2"]);
  assert.deepEqual(workspaceMenuModel({ name: "home" }, [], null), { apps: [], current: null });
  // 固定在第 10 个的应用正打开着：接在后面，标的是应用名
  const deep = workspaceMenuModel({ name: "app", ref: "res:app9" }, pins(12) as any, null);
  assert.deepEqual(refs(deep), ["res:app0", "res:app1", "res:app2", "res:app9"]);
  assert.equal(deep.apps[3].temp, undefined);
  assert.deepEqual(deep.current, { key: "app", label: "应用9" });
  // 没固定、正在看的应用（应用页登记了详情）：临时接在后面
  const graph = { ref: "res:graph", name: "图谱浏览器", source: "workspace", version: 1, visibility: "private", canEdit: true, mine: true, available: true, installed: true, pinned: false } as any;
  const temp = workspaceMenuModel({ name: "app", ref: "res:graph" }, pins(2) as any, graph);
  assert.deepEqual(refs(temp), ["res:app0", "res:app1", "res:graph"]);
  assert.equal(temp.apps[2].temp, true);
  assert.equal(temp.current?.label, "图谱浏览器");
  // 离开应用页：不再出现；详情还没加载完（登记的是别的应用）：不出现，标签退回「应用」
  assert.deepEqual(refs(workspaceMenuModel({ name: "assets" }, pins(2) as any, graph)), ["res:app0", "res:app1"]);
  const loading = workspaceMenuModel({ name: "app", ref: "res:graph" }, pins(2) as any, null);
  assert.deepEqual(refs(loading), ["res:app0", "res:app1"]);
  assert.equal(loading.current?.label, "应用");
  // 应用设置页也算在那个应用上
  assert.equal(workspaceMenuModel({ name: "appSettings", ref: "res:app1" }, pins(2) as any, null).current?.label, "应用1");
});

test("收起的图标栏：不再列固定的应用；在应用页上「工作空间」上面多一个当前应用（高亮，Shift+F10 打开应用菜单）", async () => {
  const { SidebarRail } = await import("../src/app/SidebarRail.tsx");
  const render = (route: any) => renderToStaticMarkup(tip(h(SidebarRail, { data: fullBoot("owner", { apps: { pinned: pins(12) } }), route, refresh: noop, onExpand: () => {}, onSearch: () => {} })));
  const home = render({ name: "home" });
  assert.doesNotMatch(home, /aria-label="应用\d+"/);
  assert.doesNotMatch(home, /更多应用/);
  const app = render({ name: "app", ref: "res:app7" });
  order(app, ['aria-label="全部会话"', 'aria-label="应用7"', 'aria-label="工作空间 · 应用7"', 'aria-label="个人菜单 · 走查员"']);
  assert.match(app, /aria-current="page"[^>]*aria-label="应用7"|aria-label="应用7"[^>]*aria-current="page"/);
});

// —— 底部只有账号行（feat/account-menu）——
test("侧栏底部只有一行账号：头像、显示名、第二行是当前工作空间；不再有单独的「设置」、工作空间菜单、个人菜单三行", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  assert.match(html, /aria-label="个人菜单 · 走查员"[^>]*>[\s\S]*?>走查员<[\s\S]*?>工作空间</);
  assert.doesNotMatch(html, />设置</);
  assert.doesNotMatch(html, />所有者</, "工作空间菜单那一行（名称 + 角色）不在侧栏上了，角色在账号菜单里");
  assert.equal(html.match(/data-slot="dropdown-menu-trigger"/g)?.length ?? 0, html.match(/aria-haspopup="menu"/g)?.length ?? 0);
});

test("对话列表：标题行「会话 · 全部 ›」吸在滚动区顶部；滚动区标了 recent-scroll、占满其余高度，上下边缘淡出只在可滚动时出现", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  assert.match(html, /data-slot="recent-scroll"/);
  assert.match(html, /data-slot="recent-head" class="[^"]*sticky top-0[^"]*bg-surface-2[^"]*">会话<button[^>]*aria-label="全部会话"[^>]*>全部 ›<\/button>/);
  assert.match(html, /<div class="relative -mx-1 flex min-h-0 flex-1 flex-col"><div[^>]*data-slot="recent-scroll"/);
  assert.match(html, /data-slot="recent-fade-top"[^>]*class="[^"]*opacity-0/);
  assert.match(html, /data-slot="recent-fade-bottom"[^>]*class="[^"]*opacity-0/);
});

