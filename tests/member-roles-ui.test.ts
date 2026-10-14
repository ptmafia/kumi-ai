// K-15 前端：成员改角色的确认文案、谁能改 / 能转让给谁、转让时的名称确认、通知与审计的文案。纯函数 + 静态渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { canChangeRole, canTransferTo, roleChangeCopy, transferConfirmed, type Member } from "../src/features/settings/members/members.ts";
import { MemberRoleControl } from "../src/features/settings/members/MembersPage.tsx";
import { notificationTarget, notificationText, type NotificationItem } from "../src/app/notifications.ts";
import { NotificationRow } from "../src/app/NotificationsPopover.tsx";
import { auditActionLabel, auditTarget } from "../src/features/settings/audit/audit.ts";

const m = (o: Partial<Member> = {}): Member => ({ id: "u2", name: "佐藤", email: "s@example.com", role: "editor", ...o });

test("谁能改：别人能改角色，自己不能；只能转让给非所有者的别人", () => {
  assert.equal(canChangeRole(m(), "u1"), true);
  assert.equal(canChangeRole(m({ id: "u1", role: "owner" }), "u1"), false);
  assert.equal(canTransferTo(m(), "u1"), true);
  assert.equal(canTransferTo(m({ role: "viewer" }), "u1"), true);
  assert.equal(canTransferTo(m({ role: "owner" }), "u1"), false, "已经是所有者");
  assert.equal(canTransferTo(m({ id: "u1" }), "u1"), false, "不能转给自己");
});

test("改角色的确认说明影响：升为所有者、降为查看者（API Key 同步降级、资产保留）、所有者降为编辑者", () => {
  const up = roleChangeCopy(m(), "owner");
  assert.equal(up.title, "把「佐藤」改为所有者？");
  assert.match(up.description, /管理成员/);
  assert.equal(up.confirmLabel, "改为所有者");
  const down = roleChangeCopy(m(), "viewer");
  assert.match(down.description, /API Key/);
  assert.match(down.description, /资产/);
  assert.equal(down.tone, "danger");
  const owner = roleChangeCopy(m({ role: "owner" }), "editor");
  assert.match(owner.description, /不能再管理成员/);
  assert.equal(roleChangeCopy(m({ role: "viewer" }), "editor").tone, "primary");
});

test("转让确认：输入的工作空间名称去掉首尾空格后一致才能确认", () => {
  assert.equal(transferConfirmed(" 营销部 ", "营销部"), true);
  assert.equal(transferConfirmed("营销", "营销部"), false);
  assert.equal(transferConfirmed("", ""), false);
});

test("成员行的角色：自己是静态标签；别人是可选的下拉（读屏能听到是谁的角色）", () => {
  const self = renderToStaticMarkup(h(MemberRoleControl, { member: m({ id: "u1", role: "owner" }), selfId: "u1", onPick: () => undefined }));
  assert.match(self, /所有者/);
  assert.doesNotMatch(self, /combobox/);
  const other = renderToStaticMarkup(h(MemberRoleControl, { member: m(), selfId: "u1", onPick: () => undefined }));
  assert.match(other, /role="combobox"/);
  assert.match(other, /aria-label="佐藤 的角色"/);
});

const ntf = (o: Partial<NotificationItem> = {}): NotificationItem => ({ id: "n", kind: "role", actorName: "林", assetId: null, assetAvailable: false, data: { role: "editor", previous: "viewer" }, createdAt: 0, read: false, ...o });
test("通知：角色变化与转让所有者；没有操作者名字时用被动句；转让后去成员页", () => {
  assert.equal(notificationText(ntf()), "林 把你的角色改为「编辑者」");
  assert.equal(notificationText(ntf({ actorName: "" })), "你的角色已改为「编辑者」");
  assert.equal(notificationText(ntf({ data: { role: "owner", transfer: true } })), "林 把工作空间所有者身份转让给了你");
  assert.equal(notificationText(ntf({ actorName: "", data: { role: "owner", transfer: true } })), "工作空间所有者身份已转让给你");
  assert.deepEqual(notificationTarget(ntf({ data: { role: "owner", transfer: true } })), { name: "settings", tab: "members" });
  assert.equal(notificationTarget(ntf()), null);
  // 没有去处的角色通知不是「已删除」
  assert.doesNotMatch(renderToStaticMarkup(h(NotificationRow, { item: ntf(), onOpen: () => undefined })), /已删除/);
});

test("审计：改角色写「名字（之前 → 之后）」，转让写「名字（所有者）」", () => {
  const l = { members: [{ id: "u2", name: "佐藤" }], keys: [], resources: [] };
  const base = { id: "a", seq: 1, workspaceId: "w", userId: "u1", createdAt: 0 };
  assert.equal(auditActionLabel("member.role"), "修改成员角色");
  assert.equal(auditActionLabel("member.owner.transfer"), "转让所有者身份");
  assert.deepEqual(auditTarget({ ...base, action: "member.role", target: "u2", detail: { role: "editor", previous: "viewer" } }, l), { text: "佐藤（查看者 → 编辑者）", mono: false });
  assert.deepEqual(auditTarget({ ...base, action: "member.owner.transfer", target: "u2", detail: { role: "owner", previous: "editor", self: "editor" } }, l), { text: "佐藤（编辑者 → 所有者）", mono: false });
});

test("K-23：成员角色——确认说明、标签、能运行但不能改配置、不能接收资产", async () => {
  const { canEdit, canRun, ROLE_LABEL } = await import("../src/app/permissions.ts");
  const { successorOptions } = await import("../src/features/settings/members/members.ts");
  assert.equal(ROLE_LABEL.member, "成员");
  assert.equal(canRun("member"), true);
  assert.equal(canEdit("member"), false);
  assert.equal(canRun("viewer"), false);
  const down = roleChangeCopy(m({ role: "editor" }), "member");
  assert.equal(down.tone, "danger");
  assert.match(down.description, /不能新建或修改/);
  assert.match(down.description, /API Key/);
  const up = roleChangeCopy(m({ role: "viewer" }), "member");
  assert.equal(up.tone, "primary");
  assert.doesNotMatch(up.description, /API Key/);
  assert.deepEqual(successorOptions([m({ id: "a", role: "member" }), m({ id: "b", role: "editor" })], "x").map((x) => x.id), ["b"]);
  const other = renderToStaticMarkup(h(MemberRoleControl, { member: m({ role: "member" }), selfId: "u1", onPick: () => undefined }));
  assert.match(other, /成员/);
});

test("K-23：成员能处理确认，但不显示「以后自动执行」（会改 Agent 配置）", async () => {
  const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
  const approval = { actionId: "a1", name: "update_bid", tool: "mcp_x", agentId: "ag", args: {} };
  const base = { approval, source: null, label: "update_bid", timeoutSeconds: 300, canEdit: true, onDecide: async () => {} };
  assert.match(renderToStaticMarkup(h(ApprovalCard, base as any)), /以后自动执行/);
  const html = renderToStaticMarkup(h(ApprovalCard, { ...base, canAutoApprove: false } as any));
  assert.doesNotMatch(html, /以后自动执行/);
  assert.match(html, /允许执行|允许/);
});
