// 侧边栏（feat/sidebar）：「最近」只列真实会话、商店管理移进设置、按「我要做什么」分组、计数只在需要处理时出现、会话前的 Agent 标识。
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

test("「商店管理」不在侧边栏的「应用」里（平台管理员也不在）", async () => {
  const { AppSidebarSection } = await import("../src/features/apps/AppSidebarSection.tsx");
  const html = renderToStaticMarkup(h(AppSidebarSection, { pinned: [], route: { name: "home" }, isPlatformAdmin: true, onUnpin: () => {}, onReorder: () => {} } as any));
  assert.match(html, /探索应用/);
  assert.doesNotMatch(html, /商店管理/);
});

test("「商店管理」在设置里平台管理员才看得到的「平台管理」分区；平台管理员即使不是编辑者也有「设置」入口", async () => {
  const { settingsSections } = await import("../src/features/settings/nav.ts");
  const owner = settingsSections("owner", false);
  assert.ok(owner.every((s) => !s.items.includes("store")));
  const admin = settingsSections("member", true);
  // 计费 B9：平台管理多一个「订阅」（含价目），计划 §I「平台管理分区 1 → 2」
  assert.deepEqual(admin.at(-1), { title: "平台管理", items: ["store", "subscriptions", "quality"] });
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

test("侧栏分组：标题栏（Kumi、通知铃铛、收起）→ 新会话、搜索 →「团队」→「应用」→「最近」→ 底部设置；不再有「构建」", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} }));
  order(html, ['aria-label="Kumi"', 'aria-label="通知"', 'aria-label="收起侧栏"', "新会话", "搜索", ">团队<", "本体", "资产库", "自动化", "连接与能力", ">应用<", "探索应用", ">最近<", "全部会话 ›", "真实会话", 'aria-label="个人菜单 · 走查员"']);
  assert.doesNotMatch(html, />构建</);
  // 单一主助手（设计 §4.5、效果图 07）：「团队」恰为本体、资产库、自动化（2026-10-15）、连接与能力，没有 Agent 入口；评估收进「Kumi 助手 → 质量」（一致性审查附录 A-6）
  assert.deepEqual([...html.matchAll(/data-nav="([a-z]+)"/g)].map((m) => m[1]), ["ontology", "assets", "automations", "connections"]);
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
    renderToStaticMarkup(h(Sidebar, { data: fullBoot("owner", { unreadNotifications: n }), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} }));
  assert.doesNotMatch(render(0), /data-slot="bell-badge"/);
  assert.match(render(3), /aria-label="通知（3 条未读）"[\s\S]*?data-slot="bell-badge"[^>]*bg-err-fg[^>]*>3</);
  assert.match(render(12), /aria-label="通知（12 条未读）"[\s\S]*?data-slot="bell-badge"[^>]*>9\+</);
});

test("窄屏抽屉里的侧栏不再放铃铛（顶部栏已经有一个）", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {}, bell: false }));
  assert.doesNotMatch(html, /aria-label="通知/);
});

test("侧栏「团队」所有角色一样（「连接与能力」对成员、查看者也可见，编辑按钮在页签里按角色显示）；查看者不显示「新会话」（门槛 M11）", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const render = (role: string) =>
    renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot(role), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  for (const role of ["owner", "editor", "member", "viewer"]) {
    const html = render(role);
    order(html, [">团队<", "本体", "资产库", "自动化", "连接与能力"]);
    assert.doesNotMatch(html, /data-nav="agents"/, role);
  }
  // 门槛 M11：查看者不显示「新会话」（不再置灰 + 悬停说明）
  assert.doesNotMatch(render("viewer"), />新会话</);
});

test("收起的侧栏（图标栏）与展开时同一套分组：团队的四个入口、应用；底部是账号头像；Agent 编辑页归在「连接与能力」下高亮", async () => {
  const { SidebarRail } = await import("../src/app/SidebarRail.tsx");
  const rail = (role: string, route: any = { name: "agent", agentId: "a1" }) => renderToStaticMarkup(tip(h(SidebarRail, { data: fullBoot(role), route, refresh: noop, onExpand: () => {}, onSearch: () => {} })));
  const owner = rail("owner");
  order(owner, ['aria-label="展开侧栏"', 'aria-label="通知"', 'aria-label="新会话"', 'aria-label="搜索"', 'aria-label="本体"', 'aria-label="资产库"', 'aria-label="自动化"', 'aria-label="连接与能力"', 'aria-label="探索应用"', 'aria-label="个人菜单 · 走查员"']);
  assert.doesNotMatch(owner, /aria-label="设置"/);
  assert.doesNotMatch(owner, /aria-label="Agent"/);
  const current = /aria-current="page"[^>]*aria-label="连接与能力"|aria-label="连接与能力"[^>]*aria-current="page"/;
  assert.match(owner, current);
  assert.match(rail("owner", { name: "connections", tab: "agents" }), current);
  const member = rail("member");
  assert.match(member, /aria-label="连接与能力"/);
  assert.doesNotMatch(member, /aria-label="设置"/);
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
  order(html, ['aria-label="通知"', "新会话", "搜索", 'aria-label="3 项等你处理"', ">等你处理<", ">团队<"]);
  assert.doesNotMatch(html, /待确认/);
  const rail = renderToStaticMarkup(tip(h(SidebarRail, { data, route: { name: "home" }, refresh: noop, onExpand: () => {}, onSearch: () => {} })));
  order(rail, ['aria-label="展开侧栏"', 'aria-label="通知"', 'aria-label="新会话"', 'aria-label="3 项等你处理"', 'aria-label="本体"']);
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
const pins = (n: number) => Array.from({ length: n }, (_, i) => ({ ref: `res:app${i}`, name: `应用${i}`, position: i, available: true, iconUrl: null }));

test("侧栏「应用」：固定的应用最多显示 5 个（按固定顺序），其余收进「更多（n）」；不多于 5 个时没有「更多」", async () => {
  const { AppSidebarSection } = await import("../src/features/apps/AppSidebarSection.tsx");
  const html = renderToStaticMarkup(h(AppSidebarSection, { pinned: pins(12).reverse(), route: { name: "home" }, onUnpin: () => {}, onReorder: () => {} } as any));
  order(html, ["应用0", "应用4", "更多（7）", "探索应用"]);
  assert.doesNotMatch(html, /应用5</);
  assert.equal(html.match(/draggable="true"/g)?.length, 5);
  const few = renderToStaticMarkup(h(AppSidebarSection, { pinned: pins(5), route: { name: "home" }, onUnpin: () => {}, onReorder: () => {} } as any));
  assert.doesNotMatch(few, /更多/);
});

test("侧栏「应用」：当前打开的是收起的那部分里的应用时直接展开全部（都能拖动排序），并给「收起」", async () => {
  const { AppSidebarSection } = await import("../src/features/apps/AppSidebarSection.tsx");
  const html = renderToStaticMarkup(h(AppSidebarSection, { pinned: pins(12), route: { name: "app", ref: "res:app9" }, onUnpin: () => {}, onReorder: () => {} } as any));
  assert.match(html, /应用11</);
  assert.equal(html.match(/draggable="true"/g)?.length, 12);
  assert.match(html, />收起</);
});

test("收起的图标栏：固定的应用也最多 5 个，其余给「更多应用」去「探索应用 → 已安装」", async () => {
  const { SidebarRail } = await import("../src/app/SidebarRail.tsx");
  const html = renderToStaticMarkup(tip(h(SidebarRail, { data: fullBoot("owner", { apps: { pinned: pins(12) } }), route: { name: "home" }, refresh: noop, onExpand: () => {}, onSearch: () => {} })));
  assert.match(html, /aria-label="应用4"/);
  assert.doesNotMatch(html, /aria-label="应用5"/);
  assert.match(html, /aria-label="更多应用（7）"/);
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

test("「最近」：标题与「全部会话 ›」吸在滚动区顶部；滚动区标了 recent-scroll，上下边缘淡出只在可滚动时出现", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const html = renderToStaticMarkup(tip(h(Sidebar, { data: fullBoot("owner"), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  assert.match(html, /data-slot="recent-scroll"/);
  assert.match(html, /data-slot="recent-head" class="[^"]*sticky top-0[^"]*bg-surface-2/);
  assert.match(html, /data-slot="recent-fade-top"[^>]*class="[^"]*opacity-0/);
  assert.match(html, /data-slot="recent-fade-bottom"[^>]*class="[^"]*opacity-0/);
});

test("侧栏「自动化」：名字后面是数量（灰色数字，不是待办角标）；没有时不显示数字；在自动化列表 / 详情时高亮", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const render = (n: number | undefined, route: any = { name: "home" }) => renderToStaticMarkup(h(Sidebar, { data: fullBoot("owner", n === undefined ? {} : { automations: n }), route, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} }));
  const row = (html: string) => html.match(/<button[^>]*data-nav="automations"[\s\S]*?<\/button>/)![0];
  assert.match(row(render(4)), /truncate">自动化<\/span><span class="text-caption text-ink-4 tabular-nums">4<\/span>/);
  assert.doesNotMatch(row(render(4)), /bg-accent-ink|bg-warn-bg/);
  assert.doesNotMatch(row(render(0)), /tabular-nums/);
  assert.doesNotMatch(row(render(undefined)), /tabular-nums/);
  assert.match(row(render(2, { name: "automation", id: "rule_x" })), /aria-current="page"/);
  assert.match(row(render(2, { name: "automations", tab: "paused" })), /aria-current="page"/);
});
