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
import { StoreListingRow } from "../src/features/apps/StoreListingRow.tsx";

const detail = (o: any = {}) => ({
  ref: "res:artifact_1",
  source: "workspace",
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
  manifest: { manifestVersion: 2, name: "周报助手", description: "", entry: "/", agents: { writer: { description: "写周报" } }, permissions: ["agents.chat:writer", "data.user"], tools: [], network: [], backend: null },
  permissions: [
    { scope: "agents.chat:writer", label: "以你的身份调用 Agent（写周报）" },
    { scope: "data.user", label: "保存只属于你的应用数据" },
  ],
  install: { installed: false, pinned: false, position: 0, grantedScopes: [], pendingScopes: ["agents.chat:writer", "data.user"], agentBindings: {}, unboundSlots: ["writer"] },
  agents: [{ id: "agent_1", name: "写作助手" }],
  ...o,
});

test("AppFrame：只渲染 https 地址，固定的 sandbox，不带 Kumi 地址作 Referer", async () => {
  const html = renderToStaticMarkup(h(AppFrame, { url: "https://a-1-weekly.apps.example.com/", title: "周报助手" }));
  assert.match(html, new RegExp(`sandbox="${APP_FRAME_SANDBOX}"`));
  assert.match(html, /referrerPolicy="no-referrer"|referrerpolicy="no-referrer"/);
  assert.match(html, /src="https:\/\/a-1-weekly\.apps\.example\.com\/"/);
  assert.doesNotMatch(renderToStaticMarkup(h(AppFrame, { url: "javascript:alert(1)", title: "x" })), /<iframe/);
  assert.doesNotMatch(renderToStaticMarkup(h(AppFrame, { url: "http://insecure.example/", title: "x" })), /<iframe/);
  const { isAppFrameUrl } = await import("../src/components/AppFrame.tsx");
  assert.equal(isAppFrameUrl("https://kumi.example.com/x", "https://kumi.example.com"), false, "与 Kumi 同源的地址不嵌");
});

test("AppIcon：有图标用 data URL，没有用名字首字", () => {
  assert.match(renderToStaticMarkup(h(AppIcon, { name: "周报助手", iconUrl: "data:image/svg+xml;base64,AAAA" })), /<img[^>]+src="data:image\/svg\+xml;base64,AAAA"/);
  assert.match(renderToStaticMarkup(h(AppIcon, { name: "周报助手" })), /周/);
  // 没有图标：首字 + 底色（与 Agent 默认头像同一套规则与色板），不再是一律的墨色方块
  const plain = renderToStaticMarkup(h(AppIcon, { name: "周报助手" }));
  assert.match(plain, /bg-agent-(blue|violet|teal)-bg text-agent-\1-fg/);
  assert.doesNotMatch(plain, /bg-ink/);
  assert.match(renderToStaticMarkup(h(AppIcon, { name: "weekly report" })), />W</, "拉丁字母大写");
  assert.match(renderToStaticMarkup(h(AppIcon, { name: "  週次レポート" })), />週</, "日文汉字、去掉首尾空白");
  assert.match(renderToStaticMarkup(h(AppIcon, { name: "👨‍👩‍👧 家庭账本" })), />👨‍👩‍👧</, "按字素取第一个（合成表情不拆开）");
  // 同一个名字在侧栏、探索、商店、应用页颜色一致
  assert.equal(renderToStaticMarkup(h(AppIcon, { name: "周报助手", className: "size-10" })).match(/bg-agent-\w+-bg/)![0], plain.match(/bg-agent-\w+-bg/)![0]);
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
  const mine = renderToStaticMarkup(h(AppCard, { app: detail({ mine: true, visibility: "private" }), onOpen: () => {}, onShare: () => {} } as any));
  assert.match(mine, /分享…/, "分享改为打开通用分享对话框");
  assert.doesNotMatch(mine, /分享到空间|取消分享/);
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

test("应用栏：名称与版本、固定开关、作者能改分享、等待确认的审批带允许执行 / 拒绝", () => {
  const html = renderToStaticMarkup(
    h(AppBarView, {
      detail: detail({ installed: true, pinned: true, mine: true, install: { ...detail().install, installed: true, pinned: true } }),
      approvals: [{ actionId: "act1", name: "发送邮件" }],
      onDecide: () => {},
      onTogglePin: () => {},
      onShare: () => {},
      onUninstall: () => {},
    } as any),
  );
  assert.match(html, /周报助手/);
  assert.match(html, /v3/);
  assert.match(html, /role="switch"/);
  assert.match(html, /已分享到工作空间/);
  assert.match(html, /等待你确认/);
  assert.match(html, /发送邮件/);
  assert.match(html, /允许执行/);
  assert.match(html, /拒绝/);
});

test("商店应用卡片标出「商店」；探索页推荐分两块（商店 / 本空间分享）", async () => {
  const html = renderToStaticMarkup(h(AppCard, { app: detail({ source: "store", visibility: "store", ref: "store:l1" }), onOpen: () => {} } as any));
  assert.match(html, /商店/);
  const { discoverSections } = await import("../src/features/apps/model.ts");
  const sections = discoverSections([detail({ source: "store", visibility: "store", ref: "store:l1" }), detail({ ref: "res:x", visibility: "workspace" }), detail({ ref: "res:mine", mine: true, visibility: "workspace" })] as any);
  assert.deepEqual(sections.map((s: any) => [s.title, s.apps.map((a: any) => a.ref)]), [
    ["应用商店", ["store:l1"]],
    ["工作空间分享", ["res:x"]],
  ]);
});

test("应用栏：平台管理员能把空间应用上架到商店；商店应用不显示分享", () => {
  const forAdmin = renderToStaticMarkup(
    h(AppBarView, { detail: detail({ installed: true, mine: true, install: { ...detail().install, installed: true } }), approvals: [], isPlatformAdmin: true, onDecide() {}, onTogglePin() {}, onShare() {}, onUninstall() {}, onListInStore() {} } as any),
  );
  assert.match(forAdmin, /应用操作/);
  const storeApp = renderToStaticMarkup(
    h(AppBarView, { detail: detail({ source: "store", visibility: "store", ref: "store:l1", install: { ...detail().install, installed: true } }), approvals: [], isPlatformAdmin: true, onDecide() {}, onTogglePin() {}, onShare() {}, onUninstall() {} } as any),
  );
  assert.match(storeApp, /来自应用商店/);
  assert.doesNotMatch(storeApp, /已分享到工作空间|仅自己可见/);
});

test("商店管理的一行：名称、版本、来源作者、状态；上架中给「更新上架版本」「下架」，已下架给「重新上架」", () => {
  const listing = { id: "l1", name: "周报助手", sourceVersion: 3, ownerName: "小王", status: "listed", url: "https://x/", listedAt: 1, updatedAt: 1, manifest: { permissions: ["data.user"] } };
  const on = renderToStaticMarkup(h(StoreListingRow, { listing, busy: false, onUpdate() {}, onDelist() {}, onRelist() {} } as any));
  for (const s of ["周报助手", "v3", "小王", "上架中", "更新上架版本", "下架"]) assert.ok(on.includes(s), s);
  const off = renderToStaticMarkup(h(StoreListingRow, { listing: { ...listing, status: "delisted" }, busy: false, onUpdate() {}, onDelist() {}, onRelist() {} } as any));
  assert.match(off, /已下架/);
  assert.match(off, /重新上架/);
});

test("审查 I5：作者在应用栏有「管理（资产详情）」；所有人有「权限」；不可用的已安装应用卡片能卸载", async () => {
  const bar = renderToStaticMarkup(
    h(AppBarView, { detail: detail({ mine: true, install: { ...detail().install, installed: true } }), approvals: [], onDecide() {}, onTogglePin() {}, onShare() {}, onUninstall() {}, onManage() {}, onPermissions() {} } as any),
  );
  assert.match(bar, /应用操作/);
  const { appMenuActions } = await import("../src/features/apps/AppBarView.tsx");
  const labels = (d: any, canList = false) => appMenuActions(d, canList).map((x: any) => x.label);
  assert.deepEqual(labels(detail({ mine: true, visibility: "private" })), ["权限", "版本历史", "分享…", "管理（资产详情）", "卸载"]);
  assert.deepEqual(labels(detail({ mine: true, visibility: "workspace" })), ["权限", "版本历史", "分享…", "管理（资产详情）", "卸载"], "已分享的也是打开分享对话框，不再是开关");
  assert.deepEqual(labels(detail({ mine: false })), ["权限", "版本历史", "卸载"]);
  assert.deepEqual(labels(detail({ mine: false }), true), ["权限", "版本历史", "上架到应用商店", "卸载"]);
  // 存为团队模板：能编辑且有源码（docs/superpowers/specs/2026-10-07-app-creation-design.md §5）；商店应用没有版本历史
  assert.deepEqual(labels(detail({ mine: false, canEdit: true, hasSource: true })), ["权限", "版本历史", "重命名…", "存为团队模板…", "卸载"]);
  assert.deepEqual(labels(detail({ mine: false, canEdit: true, hasSource: false })), ["权限", "版本历史", "重命名…", "卸载"], "没有源码不能存模板");
  assert.deepEqual(labels(detail({ mine: false, source: "store", ref: "store:x" })), ["权限", "卸载"]);
  const gone = renderToStaticMarkup(h(AppCard, { app: detail({ installed: true, available: false, unavailableReason: "应用已不再分享" }), onOpen() {}, onUninstall() {} } as any));
  assert.match(gone, /应用已不再分享/);
  assert.match(gone, />卸载</);
});

test("审查 I6：权限管理列出每项权限，已授权的可撤销，撤销过的可恢复", async () => {
  const { AppPermissionsView } = await import("../src/features/apps/AppPermissionsView.tsx");
  const html = renderToStaticMarkup(
    h(AppPermissionsView, {
      detail: detail({ install: { ...detail().install, installed: true, grantedScopes: ["data.user"], revokedScopes: ["agents.chat:writer"], pendingScopes: [] } }),
      busy: false,
      onRevoke() {},
      onGrant() {},
    } as any),
  );
  assert.match(html, /保存只属于你的应用数据[\s\S]*?撤销/);
  assert.match(html, /以你的身份调用 Agent（写周报）[\s\S]*?恢复/);
});

test("权限管理的按钮用 grant:: 语境键：日文按钮成组（取り消す / 元に戻す / 許可），不借资产库的「復元」、连接的「認証」", async () => {
  const { readFileSync } = await import("node:fs");
  const { translate } = await import("../shared/i18n/index.ts");
  const src = readFileSync(new URL("../src/features/apps/AppPermissionsView.tsx", import.meta.url), "utf8");
  for (const key of ["撤销", "grant::恢复", "grant::授权"]) assert.ok(src.includes(`t("${key}")`), `应用权限页应使用 ${key}`);
  assert.doesNotMatch(src, /t\("恢复"\)|t\("授权"\)/);
  assert.deepEqual(["撤销", "grant::恢复", "grant::授权"].map((k) => translate("ja", k)), ["取り消す", "元に戻す", "許可"]);
  assert.deepEqual(["撤销", "grant::恢复", "grant::授权"].map((k) => translate("en", k)), ["Revoke", "Grant again", "Grant"]);
  // 中文显示不变
  assert.deepEqual(["grant::恢复", "grant::授权"].map((k) => translate("zh", k)), ["恢复", "授权"]);
  // 资产库与连接里的同一中文保持原来的意思
  assert.equal(translate("ja", "恢复"), "復元");
  assert.equal(translate("ja", "授权"), "認証");
});

test("授权页标题：已安装只是插槽失效时写「为应用选择 Agent」，不说新权限（审查 minor）", () => {
  const html = renderToStaticMarkup(
    h(AppConsentView, {
      detail: detail({ install: { installed: true, pinned: true, position: 0, grantedScopes: ["agents.chat:writer", "data.user"], pendingScopes: [], revokedScopes: [], agentBindings: {}, unboundSlots: ["writer"] } }),
      bindings: {},
      onBind() {},
      busy: false,
      onConfirm() {},
      onCancel() {},
    } as any),
  );
  assert.doesNotMatch(html, /新版本申请了新的权限/);
  assert.match(html, /请为应用重新选择 Agent/);
});

const withTools = (o: any = {}) =>
  detail({
    manifest: {
      ...detail().manifest,
      tools: [
        { name: "save_note", description: "保存一条笔记", parameters: { type: "object" }, effect: "write" },
        { name: "lookup", description: "查笔记", parameters: { type: "object" }, effect: "read" },
      ],
      network: ["api.example.com"],
    },
    ...o,
  });

test("授权页列出应用给 Agent 提供的工具与出网主机", () => {
  const html = renderToStaticMarkup(h(AppConsentView, { detail: withTools(), bindings: { writer: "agent_1" }, onBind() {}, busy: false, onConfirm() {}, onCancel() {} } as any));
  assert.match(html, /提供 2 个工具给 Agent/);
  assert.match(html, /保存一条笔记/);
  assert.match(html, /api\.example\.com/);
});

test("给 Agent 用的工具：列出工具（写入类标「需要你确认」）与可勾选的 Agent", async () => {
  const { AppToolAgentsView } = await import("../src/features/apps/AppToolAgentsView.tsx");
  const html = renderToStaticMarkup(
    h(AppToolAgentsView, {
      detail: withTools({ agents: [{ id: "agent_1", name: "写作助手" }, { id: "agent_2", name: "客服" }], install: { ...detail().install, installed: true, toolAgents: ["agent_1"] } }),
      busy: false,
      onChange() {},
    } as any),
  );
  assert.match(html, /save_note/);
  assert.match(html, /需要你确认/);
  assert.match(html, /写作助手/);
  assert.match(html, /客服/);
  assert.match(html, /aria-checked="true"[\s\S]*?写作助手|写作助手[\s\S]*?aria-checked="true"/);
  // 可选项用 toolAgentChoices（Kumi 在首位）；插槽用的 agents 不含 Kumi
  const withKumi = renderToStaticMarkup(
    h(AppToolAgentsView, { detail: withTools({ agents: [{ id: "agent_1", name: "写作助手" }], toolAgentChoices: [{ id: "kumi_1", name: "Kumi" }, { id: "agent_1", name: "写作助手" }] }), busy: false, onChange() {} } as any),
  );
  assert.match(withKumi, /Kumi[\s\S]*写作助手/);
  const none = renderToStaticMarkup(h(AppToolAgentsView, { detail: detail(), busy: false, onChange() {} } as any));
  assert.match(none, /没有提供工具/);
});

test("拖动排序：拖到某一项前面、或拖到末尾（target 为 null）", async () => {
  const { reorderRefs } = await import("../src/features/apps/model.ts");
  assert.deepEqual(reorderRefs(["a", "b", "c"], "c", "a"), ["c", "a", "b"]);
  assert.deepEqual(reorderRefs(["a", "b", "c"], "a", null), ["b", "c", "a"]);
  assert.deepEqual(reorderRefs(["a", "b", "c"], "b", "b"), ["a", "b", "c"]);
});

test("资产详情的编辑权限：应用只有作者能改；其他资产按角色", async () => {
  const { assetEditable } = await import("../src/features/assets/model.ts");
  const app = { data: { format: "app", ownerId: "u1" } } as any;
  assert.equal(assetEditable(app, "editor", "u1"), true);
  assert.equal(assetEditable(app, "owner", "u2"), false);
  assert.equal(assetEditable({ data: { format: "html" } } as any, "editor", "u2"), true);
  assert.equal(assetEditable({ data: { format: "html" } } as any, "viewer", "u2"), false);
});

test("应用发布设置：路径形式下提示所有应用共用一个来源的风险与切换方法", async () => {
  const { PublishToggle } = await import("../src/features/settings/PublishFields.tsx");
  const path = renderToStaticMarkup(h(PublishToggle, { available: true, enabled: true, busy: false, onChange() {}, urlTemplate: "https://kumi-dispatch.x.workers.dev/{name}/" } as any));
  assert.match(path, /隔离不完整/);
  const sub = renderToStaticMarkup(h(PublishToggle, { available: true, enabled: true, busy: false, onChange() {}, urlTemplate: "https://{name}.apps.example.com/" } as any));
  assert.doesNotMatch(sub, /隔离不完整/);
});

test("创建应用：阶段（仅自己可见 → 已分享 → 已上架）；前置条件的说明与「去设置」只给能设置的项；内置模板 8 个且都有预设描述", async () => {
  const { stageOf, missingInfo, BUILTIN_TEMPLATES, titleOf } = await import("../src/features/apps/creation.ts");
  assert.equal(stageOf({ listed: false, visibility: "private" }), "private");
  assert.equal(stageOf({ listed: false, visibility: "workspace" }), "shared");
  assert.equal(stageOf({ listed: true, visibility: "private" }), "listed");
  assert.equal(missingInfo("publish_disabled").settings, "publish");
  assert.equal(missingInfo("sandbox_missing").settings, undefined, "执行服务由平台开通，工作空间设置里改不了");
  assert.match(missingInfo("sandbox_missing").label, /平台管理员/);
  assert.equal(missingInfo("viewer").settings, undefined);
  assert.equal(missingInfo("publish_unavailable").settings, undefined, "平台没开通，工作空间设置里也改不了");
  assert.equal(BUILTIN_TEMPLATES.length, 8);
  assert.ok(BUILTIN_TEMPLATES.every((t) => t.prompt.length > 20 && t.title && t.summary));
  assert.equal(titleOf("做一个报销申请表单\n要有金额"), "做一个报销申请表单");
  const card = renderToStaticMarkup(h(AppCard, { app: detail({ mine: true, listed: true }), onOpen() {}, onIterate() {} } as any));
  assert.match(card, /已上架商店/);
  assert.match(card, />接着改</);
});

test("#/store 对非平台管理员：说明 + 回到「探索应用」的入口，不是一句话的死路", async () => {
  const { StorePage } = await import("../src/features/apps/StorePage.tsx");
  const html = renderToStaticMarkup(h(StorePage, { isPlatformAdmin: false }));
  assert.match(html, /只有平台管理员可以管理应用商店/);
  assert.match(html, /商店里的应用可以在「探索应用」里查看和安装。/);
  assert.match(html, /<button[^>]*>去探索应用<\/button>/);
});

test("新建应用「选素材」：服务端只给我能编辑的 HTML 页面与 zip，分页、搜索（规模化审查 S-48）", async () => {
  const { materialsPath } = await import("../src/features/apps/creation.ts");
  assert.equal(materialsPath("", null), "/assets?kind=page%2Cfile&flat=1&need=edit&publishable=1&limit=50");
  assert.equal(materialsPath(" 官网 ", "c1"), "/assets?kind=page%2Cfile&flat=1&need=edit&publishable=1&limit=50&q=%E5%AE%98%E7%BD%91&cursor=c1");
});
