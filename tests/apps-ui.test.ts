/** 应用界面的纯展示组件（spec 2026-10-06 §3 / §6）：静态渲染检查。页面级接线（取数、桥）在 AppPage / ExplorePage。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppFrame, APP_FRAME_SANDBOX } from "../src/components/AppFrame.tsx";
import { AppIcon } from "../src/features/apps/AppIcon.tsx";
import { AppSidebarSection } from "../src/features/apps/AppSidebarSection.tsx";
import { AppCard } from "../src/features/apps/AppCard.tsx";
import { AppConsentView } from "../src/features/apps/AppConsentView.tsx";
import { AppBarView } from "../src/features/apps/AppBarView.tsx";

const detail = (o: any = {}) => ({
  ref: "res:artifact_1",
  name: "周报助手",
  description: "每周一键生成周报",
  url: "https://a-1-weekly.apps.example.com/",
  ownerId: "u1",
  ownerName: "小王",
  version: 3,
  visibility: "workspace",
  installs: 4,
  installed: false,
  pinned: false,
  mine: false,
  available: true,
  manifest: { manifestVersion: 1, name: "周报助手", description: "", entry: "/", agents: { writer: { description: "写周报" } }, permissions: ["agents.chat:writer", "data.user"], tools: [], network: [], backend: null },
  permissions: [
    { scope: "agents.chat:writer", label: "以你的身份调用 Agent（写周报）" },
    { scope: "data.user", label: "保存只属于你的应用数据" },
  ],
  install: { installed: false, pinned: false, position: 0, grantedScopes: [], pendingScopes: ["agents.chat:writer", "data.user"], agentBindings: {}, unboundSlots: ["writer"] },
  agents: [{ id: "agent_1", name: "写作助手" }],
  ...o,
});

test("AppFrame：只渲染 https 地址，固定的 sandbox，不带 Studio 地址作 Referer", () => {
  const html = renderToStaticMarkup(h(AppFrame, { url: "https://a-1-weekly.apps.example.com/", title: "周报助手" }));
  assert.match(html, new RegExp(`sandbox="${APP_FRAME_SANDBOX}"`));
  assert.match(html, /referrerPolicy="no-referrer"|referrerpolicy="no-referrer"/);
  assert.match(html, /src="https:\/\/a-1-weekly\.apps\.example\.com\/"/);
  assert.doesNotMatch(renderToStaticMarkup(h(AppFrame, { url: "javascript:alert(1)", title: "x" })), /<iframe/);
  assert.doesNotMatch(renderToStaticMarkup(h(AppFrame, { url: "http://insecure.example/", title: "x" })), /<iframe/);
});

test("AppIcon：有图标用 data URL，没有用名字首字", () => {
  assert.match(renderToStaticMarkup(h(AppIcon, { name: "周报助手", iconUrl: "data:image/svg+xml;base64,AAAA" })), /<img[^>]+src="data:image\/svg\+xml;base64,AAAA"/);
  assert.match(renderToStaticMarkup(h(AppIcon, { name: "周报助手" })), /周/);
});

test("侧边栏「应用」分组：固定的应用按顺序 + 探索应用；当前页高亮；不可用的标注", () => {
  const html = renderToStaticMarkup(
    h(AppSidebarSection, {
      pinned: [
        { ref: "res:b", name: "看板", position: 1, available: true },
        { ref: "res:a", name: "周报助手", position: 0, available: true },
        { ref: "res:c", name: "旧应用", position: 2, available: false },
      ],
      route: { name: "app", ref: "res:a" },
      onUnpin: () => {},
      onReorder: () => {},
    } as any),
  );
  assert.match(html, /应用/);
  assert.ok(html.indexOf("周报助手") < html.indexOf("看板"), "按 position 排序");
  assert.match(html, /探索应用/);
  assert.match(html, /aria-current="page"[^>]*>[\s\S]*?周报助手/);
  assert.match(html, /不可用/);
});

test("AppCard：图标、名称、简介、作者 · 版本 · 安装数；已安装显示「打开」，没装显示「安装」", () => {
  const notInstalled = renderToStaticMarkup(h(AppCard, { app: detail(), onOpen: () => {} } as any));
  for (const s of ["周报助手", "每周一键生成周报", "小王", "v3", "4 人在用", "安装"]) assert.ok(notInstalled.includes(s), s);
  assert.match(renderToStaticMarkup(h(AppCard, { app: detail({ installed: true }), onOpen: () => {} } as any)), /打开/);
  const mine = renderToStaticMarkup(h(AppCard, { app: detail({ mine: true, visibility: "private" }), onOpen: () => {}, onToggleShare: () => {} } as any));
  assert.match(mine, /分享到空间/);
  assert.match(mine, /仅自己可见/);
});

test("授权页：列出每项权限说明、为每个插槽选 Agent；插槽没选完不能确认", () => {
  const html = renderToStaticMarkup(h(AppConsentView, { detail: detail(), bindings: {}, onBind: () => {}, busy: false, onConfirm: () => {}, onCancel: () => {} } as any));
  assert.match(html, /以你的身份调用 Agent（写周报）/);
  assert.match(html, /保存只属于你的应用数据/);
  assert.match(html, /写周报/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>[^<]*安装并打开/);
  const ready = renderToStaticMarkup(h(AppConsentView, { detail: detail(), bindings: { writer: "agent_1" }, onBind: () => {}, busy: false, onConfirm: () => {}, onCancel: () => {} } as any));
  assert.doesNotMatch(ready, /<button[^>]*disabled=""[^>]*>[^<]*安装并打开/);
  const update = renderToStaticMarkup(
    h(AppConsentView, {
      detail: detail({ install: { installed: true, pinned: true, position: 0, grantedScopes: ["data.user"], pendingScopes: ["agents.chat:writer"], agentBindings: { writer: "agent_1" }, unboundSlots: [] } }),
      bindings: {},
      onBind: () => {},
      busy: false,
      onConfirm: () => {},
      onCancel: () => {},
    } as any),
  );
  assert.match(update, /新版本申请了新的权限/);
  assert.match(update, /确认并打开/);
});

test("应用栏：名称与版本、固定开关、作者能改分享、等待确认的审批带批准 / 拒绝", () => {
  const html = renderToStaticMarkup(
    h(AppBarView, {
      detail: detail({ installed: true, pinned: true, mine: true, install: { ...detail().install, installed: true, pinned: true } }),
      approvals: [{ actionId: "act1", name: "发送邮件" }],
      onDecide: () => {},
      onTogglePin: () => {},
      onToggleShare: () => {},
      onUninstall: () => {},
    } as any),
  );
  assert.match(html, /周报助手/);
  assert.match(html, /v3/);
  assert.match(html, /role="switch"/);
  assert.match(html, /已分享到空间/);
  assert.match(html, /等待你确认/);
  assert.match(html, /发送邮件/);
  assert.match(html, /批准/);
  assert.match(html, /拒绝/);
});
