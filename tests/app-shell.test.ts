import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// src/api.ts 在模块顶层读 localStorage；Node 里没有，先给一个空实现再加载外壳组件
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { SessionList } = await import("../src/app/SessionList.tsx");
const { AccountMenu } = await import("../src/app/AccountMenu.tsx");
const { TooltipProvider } = await import("../src/components/ui/tooltip.tsx");
const { ErrorBoundary } = await import("../src/app/ErrorBoundary.tsx");
const { SessionBadges } = await import("../src/app/SessionBadges.tsx");

const boot = (recentSessions: any[], activeSessions: any[] = []) =>
  ({ recentSessions, activeSessions, agentRuns7d: {}, resources: [], workspace: { id: "w", name: "工作空间", role: "owner" } }) as any;
const session = (id: string, extra: any = {}) =>
  ({ id, agentId: "a", name: "会话 " + id, archived: 0, createdAt: 1, updatedAt: Date.now(), activeRun: null, ...extra }) as any;
const noop = async () => {};

test("侧栏会话列表：没有会话（全部归档了）、分组为空时，「全部 ›」入口仍然在", () => {
  const html = renderToStaticMarkup(h(SessionList, { data: boot([]), route: { name: "home" }, refresh: noop }));
  assert.match(html, /aria-label="全部会话"[^>]*>全部 ›</);
  assert.match(html, /还没有会话/);
});

test("侧栏会话列表：「全部 ›」只出现一次，在「对话」标题那一行，不跟着第一个分组", () => {
  const html = renderToStaticMarkup(h(SessionList, { data: boot([session("s1"), session("s2")]), route: { name: "home" }, refresh: noop }));
  assert.equal(html.match(/全部 ›/g)?.length, 1);
  assert.ok(html.indexOf(">会话<") < html.indexOf("全部 ›") && html.indexOf("全部 ›") < html.indexOf("今天"));
});

test("SessionBadges（M8）：运行中的静态点在名字前，待审批、调试标签与未读点在名字后；dense 用侧栏的小号标签", () => {
  const all = { running: true, awaitingApproval: true, debug: true, unread: false };
  const html = renderToStaticMarkup(h("div", null, h(SessionBadges, { badges: all, dense: true }, h("b", null, "名字"))));
  assert.match(html, /aria-label="运行中"[\s\S]*<b>名字<\/b>[\s\S]*待审批[\s\S]*试用/);
  assert.equal(html.match(/px-1\.5 text-micro/g)?.length, 2);
  const roomy = renderToStaticMarkup(h("div", null, h(SessionBadges, { badges: all }, h("b", null, "名字"))));
  assert.doesNotMatch(roomy, /text-micro/);
  assert.doesNotMatch(html, /animate-spin/, "运行中不转圈");
  const none = renderToStaticMarkup(h("div", null, h(SessionBadges, { badges: { running: false, awaitingApproval: false, debug: false, unread: false } }, h("b", null, "名字"))));
  assert.equal(none, "<div><b>名字</b></div>");
  const unread = renderToStaticMarkup(h("div", null, h(SessionBadges, { badges: { running: false, awaitingApproval: false, debug: false, unread: true }, dense: true }, h("b", null, "名字"))));
  assert.match(unread, /<b>名字<\/b>[\s\S]*data-session-unread[\s\S]*bg-accent-ink/);
  assert.match(unread, /aria-label="有新结果"/);
});

test("侧栏会话行用 SessionBadges 显示状态（调试会话不进「最近」，调试标签只在全部会话页出现）", () => {
  const html = renderToStaticMarkup(
    h(SessionList, { data: boot([session("s1", { activeRun: "r1", name: "周报" })], [session("s1", { activeRun: "r1", activeRunStatus: "awaiting_approval", name: "周报" })]), route: { name: "home" }, refresh: noop }),
  );
  assert.match(html, /aria-label="运行中"/);
  assert.match(html, /待审批/);
});

test("账号行（个人菜单）的可访问名称包含可见的用户名；第二行是当前工作空间；收起时只有头像", () => {
  const data = { ...boot([]), user: { id: "u", name: "走查员", email: "w@example.com" }, workspaces: [{ id: "w", name: "工作空间", role: "owner" }] } as any;
  const html = renderToStaticMarkup(h(TooltipProvider, null, h(AccountMenu, { data, refresh: noop, onSignedOut: () => {} })));
  assert.match(html, /aria-label="个人菜单 · 走查员"[\s\S]*>走查员<[\s\S]*>工作空间</);
  const compact = renderToStaticMarkup(h(TooltipProvider, null, h(AccountMenu, { data, refresh: noop, onSignedOut: () => {}, compact: true })));
  assert.match(compact, /aria-label="个人菜单 · 走查员"/);
  assert.doesNotMatch(compact, />工作空间</);
});

test("页面错误边界：路由 hash 变了就重置，没变则保留错误", () => {
  const err = new Error("boom");
  assert.equal(ErrorBoundary.getDerivedStateFromProps({ resetKey: "#/agents", children: null }, { resetKey: "#/agents", error: err }), null);
  assert.deepEqual(ErrorBoundary.getDerivedStateFromProps({ resetKey: "#/assets", children: null }, { resetKey: "#/agents", error: err }), {
    resetKey: "#/assets",
    error: null,
  });
  assert.equal(ErrorBoundary.getDerivedStateFromError("x").error?.message, "x");
});

test("页面错误边界：出错时显示「页面出错了」、错误信息和「重试」", () => {
  const b = new ErrorBoundary({ resetKey: "#/", children: h("p", null, "正常内容") });
  assert.match(renderToStaticMarkup(h("div", null, b.render())), /正常内容/);
  b.state = { resetKey: "#/", error: new Error("读取配置失败") };
  const html = renderToStaticMarkup(h("div", null, b.render()));
  assert.match(html, /页面出错了/);
  assert.match(html, /读取配置失败/);
  assert.match(html, />重试</);
  assert.doesNotMatch(html, /正常内容/);
});

test("⌘K / Ctrl+K 打开搜索：两种修饰键都认；输入框、文本框里也能唤起（只认本平台主修饰键、对话框里不抢），可编辑区域里不抢；带 Shift / Alt、输入法变换中不算", async () => {
  const { isSearchShortcut, searchShortcut } = await import("../src/app/search.ts");
  const k = (o: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }>) => ({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });
  const body = { tagName: "BODY" };
  assert.equal(isSearchShortcut(k({ metaKey: true }), body), true);
  assert.equal(isSearchShortcut(k({ ctrlKey: true, key: "K" }), body), true);
  assert.equal(isSearchShortcut(k({ metaKey: true }), { tagName: "BUTTON" }), true);
  assert.equal(isSearchShortcut(k({}), body), false);
  assert.equal(isSearchShortcut(k({ metaKey: true, shiftKey: true }), body), false);
  assert.equal(isSearchShortcut(k({ ctrlKey: true, altKey: true }), body), false);
  assert.equal(isSearchShortcut(k({ metaKey: true, isComposing: true }), body), false);
  // 输入框 / 文本框里也能唤起（稳定性 M16：首页一打开焦点就在输入框，按 ⌘K 没反应）：只认本平台的主修饰键——
  // Mac 上文本框里的 Ctrl+K 是「删到行尾」，不抢；其他系统认 Ctrl+K。对话框里的输入框不抢（不在对话框上再叠一层搜索）
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
    assert.equal(isSearchShortcut(k({ metaKey: true }), { tagName }, true), true, tagName);
    assert.equal(isSearchShortcut(k({ ctrlKey: true }), { tagName }, true), false, `Mac ${tagName} 里的 Ctrl+K 留给系统`);
    assert.equal(isSearchShortcut(k({ ctrlKey: true }), { tagName }, false), true, `其他系统 ${tagName} 里的 Ctrl+K`);
    assert.equal(isSearchShortcut(k({ metaKey: true }), { tagName, closest: (s: string) => (s.includes("dialog") ? {} : null) }, true), false, `对话框里的 ${tagName}`);
  }
  assert.equal(isSearchShortcut(k({ ctrlKey: true }), body, true), true, "不在输入框时 Mac 上 Ctrl+K 也认");
  assert.equal(isSearchShortcut(k({ metaKey: true }), { tagName: "DIV", isContentEditable: true }), false, "可编辑区域（富文本）里 ⌘K 常是插入链接，不抢");
  assert.deepEqual(searchShortcut(true), { aria: "Meta+K", hint: "⌘K" });
  assert.deepEqual(searchShortcut(false), { aria: "Control+K", hint: "Ctrl K" });
});

test("侧栏「搜索」在 aria-keyshortcuts 里写明快捷键，提示不拼进按钮名字；查看者的「新会话」保留可见但不可用，并说明原因", async () => {
  const { Sidebar } = await import("../src/app/Sidebar.tsx");
  const { TooltipProvider } = await import("../src/components/ui/tooltip.tsx");
  const data = (role: string) =>
    ({ user: { id: "u", name: "小王", email: "w@example.com" }, workspaces: [], workspace: { id: "w", name: "工作空间", role }, resources: [], recentSessions: [], activeSessions: [], agentRuns7d: {}, settings: {} }) as any;
  const render = (role: string) =>
    renderToStaticMarkup(h(TooltipProvider, null, h(Sidebar, { data: data(role), route: { name: "home" }, refresh: noop, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  const owner = render("owner");
  // 方案 D：方块搜索按钮，名字「搜索」，快捷键在 aria-keyshortcuts（悬停提示里写「搜索与打开 ⌘K」）
  assert.match(owner, /<button[^>]*aria-label="搜索"[^>]*aria-keyshortcuts="(Meta|Control)\+K"[^>]*>/);
  // 查看者没有「新会话」，搜索是整行，提示 kbd 只给看的人
  assert.match(render("viewer"), /<button[^>]*aria-keyshortcuts="(Meta|Control)\+K"[^>]*>[\s\S]*?搜索[\s\S]*?<kbd aria-hidden="true"[^>]*>(⌘K|Ctrl K)<\/kbd>/);
  const ownerNew = owner.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*新会话[\s\S]*?<\/button>/)![0];
  assert.doesNotMatch(ownerNew, /aria-disabled/);
  // 门槛 M11：没权限的不显示、不置灰——查看者没有「新会话」（首页写「你是查看者，可以浏览会话和本体」）
  const viewer = render("viewer");
  assert.doesNotMatch(viewer, />新会话</);
  assert.doesNotMatch(viewer, /aria-disabled/);
});

test("K-31：有等你处理的确认或提问时，浏览器标签标题前面写「（N 项等你处理）」", async () => {
  const { pendingApprovalCount, titleWithPending } = await import("../src/app/sessions.ts");
  const active = [{ id: "a", activeRun: "r1", activeRunStatus: "awaiting_approval" }, { id: "b", activeRun: "r2", activeRunStatus: "running" }] as any;
  assert.equal(pendingApprovalCount(active), 1);
  assert.equal(titleWithPending("Kumi", 1), "（1 项等你处理）Kumi");
  assert.equal(titleWithPending("Kumi", 0), "Kumi");
});

test("K-31：「等你确认」通知的文案与去处（回到会话）", async () => {
  const { notificationText, notificationTarget } = await import("../src/app/notifications.ts");
  const n = { kind: "approval_pending" as any, actorName: "", data: { name: "写入文件", assetKind: "conversation" }, assetId: "session_1", assetAvailable: true };
  assert.equal(notificationText(n), "有一个操作在等你确认：写入文件");
  assert.deepEqual(notificationTarget(n), { name: "chat", sessionId: "session_1" });
});

test("「等你确认」通知（N9a-2）：带工具名时，认得的工具按界面语言写名字（不用服务端存的中文标签）；认不出的照用", async () => {
  const { notificationText } = await import("../src/app/notifications.ts");
  const n = (data: Record<string, unknown>) => ({ kind: "approval_pending" as any, actorName: "", data: { assetKind: "conversation", ...data }, assetId: "session_1", assetAvailable: true }) as any;
  assert.equal(notificationText(n({ name: "SERVER_LABEL", tool: "save_ontology" })), "有一个操作在等你确认：保存本体变更");
  assert.equal(notificationText(n({ name: "Ptengine · 查询", tool: "int_abcdefgh12_query" })), "有一个操作在等你确认：Ptengine · 查询");
});

test("K-38：「请你开启新建应用需要的设置」通知去设置页", async () => {
  const { notificationText, notificationTarget } = await import("../src/app/notifications.ts");
  const n = { kind: "setup_request" as any, actorName: "佐藤 健", data: { topic: "apps", settings: "publish" }, assetId: null, assetAvailable: false };
  assert.equal(notificationText(n as any), "佐藤 健 想新建应用，请你开启需要的设置");
  assert.deepEqual(notificationTarget(n as any), { name: "settings", tab: "publish" });
  // 执行服务没有独立的设置页了：只读状态在「数据与存储」
  assert.deepEqual(notificationTarget({ ...n, data: { topic: "apps", settings: "data" } } as any), { name: "settings", tab: "data" });
});
