// 资产治理第二部分的前端（docs/superpowers/specs/2026-10-07-asset-governance-design.md §5、§9.1、§9.5）：
// 通知文案与去处、链接落地的去处、公开链接页、移出成员的交接说明、分享设置。纯函数 + 静态渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assetRoute } from "../src/app/assetRoute.ts";
import { badgeText, notificationTarget, notificationText, type NotificationItem } from "../src/app/notifications.ts";
import { NotificationRow } from "../src/app/NotificationsPopover.tsx";
import { PublicLinkBody, publicLinkError, publicLinkFooter, publicLinkPath } from "../src/app/PublicLinkPage.tsx";
import { canConfirmRemoval, handoverAssetLines, removeSuccessText, successorOptions, type Member } from "../src/features/settings/members/members.ts";
import { HandoverDetails } from "../src/features/settings/members/RemoveMemberDialog.tsx";
import { PublicLinksToggle, publicLinksEnabled } from "../src/features/settings/SharingPage.tsx";
import { SETTINGS_LABEL, visibleSettingsTabs } from "../src/features/settings/nav.ts";

const ntf = (o: Partial<NotificationItem> = {}): NotificationItem => ({
  id: "ntf_1",
  kind: "share",
  actorName: "王五",
  assetId: "asset_1",
  assetAvailable: true,
  data: { name: "周报", assetKind: "page", permission: "edit" },
  createdAt: Date.UTC(2026, 9, 7, 8, 30),
  read: false,
  ...o,
});

test("通知文案：分享带权限、转移区分是否连同目录内容、交接按数量；缺名字时有兜底", () => {
  assert.equal(notificationText(ntf()), "王五 与你分享了「周报」（可编辑）");
  assert.equal(notificationText(ntf({ data: { name: "周报" } })), "王五 与你分享了「周报」");
  assert.equal(notificationText(ntf({ kind: "transfer", data: { name: "周报", count: 1 } })), "王五 把「周报」的所有权转给了你");
  assert.equal(notificationText(ntf({ kind: "transfer", data: { name: "资料", assetKind: "folder", count: 4 } })), "王五 把「资料」连同其中 3 项内容转给了你");
  assert.equal(notificationText(ntf({ kind: "handover", assetId: null, data: { name: "李四", count: 1 } })), "王五 把 李四 名下的 1 个资产交接给了你");
  assert.equal(notificationText(ntf({ kind: "handover", assetId: null, data: { name: "李四", count: 12 } })), "王五 把 李四 名下的 12 个资产交接给了你");
  // 没有操作者名字：用不带操作者的句子（日文不能出现「誰かさん」）
  assert.equal(notificationText(ntf({ actorName: "", data: {} })), "「未命名」已分享给你");
  assert.equal(notificationText(ntf({ actorName: "", kind: "transfer", data: { name: "周报", count: 1 } })), "「周报」的所有权已转给你");
  assert.equal(notificationText(ntf({ actorName: " ", kind: "handover", assetId: null, data: { name: "李四", count: 2 } })), "李四 名下的 2 个资产已交接给你");
});

test("通知去处：按资产类型；资产已删除的不能打开；交接去资产库", () => {
  assert.deepEqual(notificationTarget(ntf()), { name: "asset", assetId: "asset_1" });
  assert.deepEqual(notificationTarget(ntf({ data: { assetKind: "folder" } })), { name: "assets", folderId: "asset_1" });
  assert.deepEqual(notificationTarget(ntf({ data: { assetKind: "conversation" } })), { name: "chat", sessionId: "asset_1" });
  assert.equal(notificationTarget(ntf({ assetAvailable: false })), null);
  assert.equal(notificationTarget(ntf({ assetId: null })), null);
  assert.deepEqual(notificationTarget(ntf({ kind: "handover", assetId: null, assetAvailable: false })), { name: "assets" });
  assert.equal(badgeText(3), "3");
  assert.equal(badgeText(120), "99+");
});

test("assetRoute：每种类型都有去处（连接类去连接与能力对应页签）", () => {
  assert.deepEqual(assetRoute("agent", "a1"), { name: "agent", agentId: "a1" });
  assert.deepEqual(assetRoute("app", "a1"), { name: "app", ref: "res:a1" });
  assert.deepEqual(assetRoute("skill", "a1"), { name: "connections", tab: "skills" });
  assert.deepEqual(assetRoute("tool", "a1"), { name: "connections", tab: "skills" });
  assert.deepEqual(assetRoute("mcp", "a1"), { name: "connections", tab: "mcp" });
  assert.deepEqual(assetRoute("memory", "a1"), { name: "settings", tab: "assistant" });
  for (const k of ["page", "file", "message", "table", undefined]) assert.deepEqual(assetRoute(k, "a1"), { name: "asset", assetId: "a1" }, String(k));
});

test("通知行：未读有圆点和读屏提示；资产已删除的禁用并写明", () => {
  const unread = renderToStaticMarkup(h(NotificationRow, { item: ntf(), onOpen: () => {} }));
  assert.match(unread, /未读：/);
  assert.match(unread, /bg-accent-ink/);
  assert.match(unread, /页面 · /);
  assert.doesNotMatch(unread, /disabled=""/);
  const gone = renderToStaticMarkup(h(NotificationRow, { item: ntf({ read: true, assetAvailable: false }), onOpen: () => {} }));
  assert.match(gone, /disabled=""/);
  assert.match(gone, /已删除/);
  assert.doesNotMatch(gone, /未读：/);
});

test("公开链接：错误按状态码说明；页面走沙箱 iframe，文件给下载地址，消息按 Markdown 渲染且不放行原始 HTML", () => {
  assert.equal(publicLinkError(404).title, "链接无效或已失效");
  assert.equal(publicLinkError(404).retry, false);
  assert.equal(publicLinkError(429).title, "访问太频繁，请稍后重试");
  assert.equal(publicLinkError(undefined).retry, true);
  assert.equal(publicLinkPath("a/b"), "/api/public/links/a%2Fb");
  const base = { name: "周报", description: "", updatedAt: 1, content: "", file: null };
  const page = renderToStaticMarkup(h(PublicLinkBody, { token: "tok", link: { ...base, kind: "page", content: "<h1>hi</h1>" } }));
  assert.match(page, /<iframe[^>]*sandbox="allow-scripts"/);
  assert.doesNotMatch(page, /allow-same-origin/);
  const file = renderToStaticMarkup(h(PublicLinkBody, { token: "tok", link: { ...base, kind: "file", file: { fileName: "a.pdf", mimeType: "application/pdf", size: 2048 } } }));
  assert.match(file, /href="\/api\/public\/links\/tok\/file"/);
  assert.match(file, /a\.pdf/);
  const msg = renderToStaticMarkup(h(PublicLinkBody, { token: "tok", link: { ...base, kind: "message", content: "**加粗**<script>alert(1)</script>" } }));
  assert.match(msg, /<strong>加粗<\/strong>/);
  assert.doesNotMatch(msg, /<script>/);
  // 消息的描述（服务端给的纯文本摘录）两行截断显示；页脚说明来源、只读与有效期
  const withCtx = renderToStaticMarkup(h(PublicLinkBody, { token: "tok", link: { ...base, kind: "message", description: "本周转化率下降", content: "正文", workspaceName: "市场部", sharedBy: "王五", expiresAt: null } }));
  assert.match(withCtx, /<p class="[^"]*line-clamp-2[^"]*"[^>]*>本周转化率下降<\/p>/);
  assert.match(withCtx, /<footer[^>]*>市场部 的 王五 分享 · 只读<\/footer>/);
  assert.equal(publicLinkFooter({ sharedBy: "", workspaceName: "", expiresAt: null }), "只读");
  assert.match(publicLinkFooter({ sharedBy: "王五", expiresAt: Date.now() + 86400000 }), /^王五 分享 · 只读 · 有效期至 /);
});

const members: Member[] = [
  { id: "u_owner", name: "所有者", email: "o@x", role: "owner" },
  { id: "u_ed", name: "编辑", email: "e@x", role: "editor" },
  { id: "u_view", name: "只读", email: "v@x", role: "viewer" },
  { id: "u_leave", name: "离开的人", email: "l@x", role: "editor" },
];

test("移出成员：接收人排除本人与查看者；有资产时必须选人；提示写明转了多少、吊销了多少", () => {
  assert.deepEqual(successorOptions(members, "u_leave").map((m) => m.id), ["u_owner", "u_ed"]);
  const h0 = { assets: {}, total: 0, personalMemories: 0, transferable: 0, apiKeys: 0, running: 0 };
  const h3 = { assets: { page: 1, file: 2 }, total: 3, personalMemories: 0, transferable: 3, apiKeys: 2, running: 1 };
  assert.equal(canConfirmRemoval(null, ""), false);
  assert.equal(canConfirmRemoval(h0, ""), true);
  assert.equal(canConfirmRemoval(h3, ""), false);
  assert.equal(canConfirmRemoval(h3, "u_ed"), true);
  assert.deepEqual(handoverAssetLines(h3), ["文件：2", "页面：1"]);
  assert.equal(removeSuccessText({ transferred: 3, revokedKeys: 2 }, "编辑"), "已移除成员：3 个资产已转给 编辑，2 个 API Key 已吊销");
  assert.equal(removeSuccessText({ transferred: 3, revokedKeys: 0 }, "编辑"), "已移除成员：3 个资产已转给 编辑");
  assert.equal(removeSuccessText({ transferred: 0, revokedKeys: 1 }, ""), "已移除成员：1 个 API Key 已吊销");
  assert.equal(removeSuccessText({ transferred: 0, revokedKeys: 0 }, ""), "已移除成员");
});

test("交接说明：列出资产、选择接收人、Key 吊销与运行中提醒；没有可接收的人时说明原因；只用 span（外层是 <p>）", () => {
  const handover = { assets: { page: 1 }, total: 2, personalMemories: 1, transferable: 1, apiKeys: 1, running: 2 };
  const html = renderToStaticMarkup(
    h(HandoverDetails, { load: { status: "ready", handover }, name: "离开的人", candidates: successorOptions(members, "u_leave"), transferTo: "", onPick: () => {} }),
  );
  assert.match(html, /离开的人 名下有 1 个资产/);
  assert.match(html, /页面：1/);
  assert.match(html, /个人记忆会被删除/);
  assert.match(html, /选择接收人/);
  assert.match(html, /1 个 API Key 会被吊销/);
  assert.match(html, /2 个会话正在运行/);
  assert.doesNotMatch(html, /<(div|p)\b/);
  const none = renderToStaticMarkup(h(HandoverDetails, { load: { status: "ready", handover }, name: "离开的人", candidates: [], transferTo: "", onPick: () => {} }));
  assert.match(none, /没有可以接收资产的成员/);
  const empty = renderToStaticMarkup(
    h(HandoverDetails, { load: { status: "ready", handover: { assets: {}, total: 0, personalMemories: 0, transferable: 0, apiKeys: 0, running: 0 } }, name: "x", candidates: [], transferTo: "", onPick: () => {} }),
  );
  assert.doesNotMatch(empty, /选择接收人|没有可以接收/);
  assert.match(renderToStaticMarkup(h(HandoverDetails, { load: { status: "loading" }, name: "x", candidates: [], transferTo: "", onPick: () => {} })), /正在统计/);
});

test("分享设置：只有所有者看得到；开关读 settings.sharing.publicLinks，默认关闭", () => {
  assert.ok(visibleSettingsTabs("owner").includes("sharing"));
  assert.ok(!visibleSettingsTabs("editor").includes("sharing"));
  assert.equal(SETTINGS_LABEL.sharing, "分享");
  assert.equal(publicLinksEnabled({} as any), false);
  assert.equal(publicLinksEnabled({ sharing: { publicLinks: true } } as any), true);
  const html = renderToStaticMarkup(h(PublicLinksToggle, { enabled: false, busy: false, onChange: () => {} }));
  assert.match(html, /role="switch"/);
  assert.match(html, /aria-checked="false"/);
  assert.match(html, /关闭后所有公开链接暂时打不开，重新打开后未过期的会恢复/);
});

test("只有个人 Agent 记忆的成员：不需要选接收人就能移出", async () => {
  const { canConfirmRemoval } = await import("../src/features/settings/members/members.ts");
  assert.equal(canConfirmRemoval({ assets: { memory: 2 }, total: 2, personalMemories: 2, transferable: 0, apiKeys: 0, running: 0 }, ""), true);
  assert.equal(canConfirmRemoval({ assets: { page: 1 }, total: 1, personalMemories: 0, transferable: 1, apiKeys: 0, running: 0 }, ""), false);
});
