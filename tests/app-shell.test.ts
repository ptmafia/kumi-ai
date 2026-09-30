import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// src/api.ts 在模块顶层读 localStorage；Node 里没有，先给一个空实现再加载外壳组件
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { SessionList } = await import("../src/app/SessionList.tsx");
const { UserMenu } = await import("../src/app/UserMenu.tsx");
const { ErrorBoundary } = await import("../src/app/ErrorBoundary.tsx");
const { SessionBadges } = await import("../src/app/SessionBadges.tsx");

const boot = (sessions: any[]) =>
  ({ sessions, runs: [], workspace: { id: "w", name: "工作空间", role: "owner" } }) as any;
const session = (id: string, extra: any = {}) =>
  ({ id, agentId: "a", name: "会话 " + id, archived: 0, createdAt: 1, updatedAt: Date.now(), activeRun: null, ...extra }) as any;
const noop = async () => {};

test("侧栏会话列表：会话全部归档、分组为空时，「全部会话 ›」入口仍然在", () => {
  const html = renderToStaticMarkup(h(SessionList, { data: boot([session("s1", { archived: 1 })]), route: { name: "home" }, refresh: noop }));
  assert.match(html, /全部会话 ›/);
  assert.match(html, /还没有会话/);
});

test("侧栏会话列表：「全部会话 ›」只出现一次，在「最近」那一行，不跟着第一个分组", () => {
  const html = renderToStaticMarkup(h(SessionList, { data: boot([session("s1"), session("s2")]), route: { name: "home" }, refresh: noop }));
  assert.equal(html.match(/全部会话 ›/g)?.length, 1);
  assert.ok(html.indexOf("最近") < html.indexOf("全部会话 ›") && html.indexOf("全部会话 ›") < html.indexOf("今天"));
});

test("SessionBadges（M8）：运行中转圈在名字前，待审批、调试标签在名字后；dense 用侧栏的小号标签", () => {
  const all = { running: true, awaitingApproval: true, debug: true };
  const html = renderToStaticMarkup(h("div", null, h(SessionBadges, { badges: all, dense: true }, h("b", null, "名字"))));
  assert.match(html, /aria-label="运行中"[\s\S]*<b>名字<\/b>[\s\S]*待审批[\s\S]*调试/);
  assert.equal(html.match(/px-1\.5 text-micro/g)?.length, 2);
  const roomy = renderToStaticMarkup(h("div", null, h(SessionBadges, { badges: all }, h("b", null, "名字"))));
  assert.doesNotMatch(roomy, /text-micro/);
  const none = renderToStaticMarkup(h("div", null, h(SessionBadges, { badges: { running: false, awaitingApproval: false, debug: false } }, h("b", null, "名字"))));
  assert.equal(none, "<div><b>名字</b></div>");
});

test("侧栏会话行用 SessionBadges 显示状态", () => {
  const html = renderToStaticMarkup(
    h(SessionList, { data: { ...boot([session("s1", { activeRun: "r1", name: "调试 · 助手" })]), runs: [{ id: "r1", status: "awaiting_approval" }] }, route: { name: "home" }, refresh: noop }),
  );
  assert.match(html, /aria-label="运行中"/);
  assert.match(html, /待审批/);
  assert.match(html, /调试/);
});

test("个人菜单按钮的可访问名称包含可见的用户名", () => {
  const html = renderToStaticMarkup(h(UserMenu, { user: { id: "u", name: "走查员", email: "w@example.com" }, onSignedOut: () => {} }));
  assert.match(html, /aria-label="个人菜单 · 走查员"/);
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
