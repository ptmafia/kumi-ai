// UX 审查（2026-10-14）设置部分：「以后自动执行」按人生效（#17）——「个性化」里列自己的、能恢复询问；
// 「Kumi 助手 → 权限与执行」只说明按人生效、不列别人的；Kumi 会话确认卡写明只对你自己生效。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MyAutoApprove } from "../src/features/settings/assistant/MyAutoApprove.tsx";
import { ApprovalCard } from "../src/features/conversation/ApprovalCard.tsx";

test("个性化 → 自动执行的操作：列自己的，能恢复询问；没有时写「还没有」（#17）", () => {
  const html = renderToStaticMarkup(h(MyAutoApprove, { data: { assistant: { agentId: "k", canEdit: false, version: 1, approval: "sandbox", autoApprove: ["table_insert"] }, resources: [] } as any }));
  assert.match(html, /data-my-auto-approve/);
  assert.match(html, /只对你自己的会话生效/);
  assert.match(html, /恢复询问/);
  // 默认上限「始终询问」不影响个人授权（主控裁定 2026-10-14）
  const ask = renderToStaticMarkup(h(MyAutoApprove, { data: { assistant: { agentId: "k", canEdit: false, version: 1, approval: "ask", autoApprove: ["table_insert"] }, resources: [] } as any }));
  assert.match(ask, /只对你自己的会话生效/);
  assert.doesNotMatch(ask, /暂不自动执行/);
  // 所有者关了「允许成员设置自动执行」：个人授权暂不生效，列表照列并写明原因
  const off = renderToStaticMarkup(h(MyAutoApprove, { data: { assistant: { agentId: "k", canEdit: false, version: 1, approval: "sandbox", memberAutoApprove: false, autoApprove: ["table_insert"] }, resources: [] } as any }));
  assert.match(off, /允许成员设置自动执行/);
  assert.match(off, /暂不自动执行/);
  assert.match(off, /恢复询问/, "关着时照样能恢复询问");
  const none = renderToStaticMarkup(h(MyAutoApprove, { data: { assistant: { agentId: "k", canEdit: false, version: 1 }, resources: [] } as any }));
  assert.match(none, /还没有/);
  assert.equal(renderToStaticMarkup(h(MyAutoApprove, { data: { resources: [] } as any })), "", "没有 Kumi 时不显示");
});

test("确认卡：Kumi 会话的「以后自动执行」旁写「只对你自己的会话生效」（#17）", () => {
  const approval = { actionId: "a1", name: "加一行", tool: "table_insert", agentId: "k", args: { row: 1 } } as any;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "加一行", timeoutSeconds: 300, canEdit: true, canAutoApprove: true, autoApproveNote: "只对你自己的会话生效", onDecide: async () => {} }));
  assert.match(html, /以后自动执行「[^」]*」[\s\S]*· 只对你自己的会话生效/);
});

test("确认卡：永远要确认的调用（alwaysAsk / 带说明的记忆写入）不给「以后自动执行」", () => {
  const base = { actionId: "a1", name: "加一行", tool: "table_insert", agentId: "k", args: { row: 1 } } as any;
  const card = (approval: any) => renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "加一行", timeoutSeconds: 300, canEdit: true, canAutoApprove: true, autoApproveNote: "只对你自己的会话生效", onDecide: async () => {} }));
  assert.match(card(base), /以后自动执行/);
  assert.doesNotMatch(card({ ...base, alwaysAsk: true }), /以后自动执行/);
  assert.doesNotMatch(card({ ...base, tool: "remember", notice: "external_content" }), /以后自动执行/);
});

test("自动执行的操作：每一项写人能读的名字和类别，不露出 tool_19af715f6930 这类内部标识；已删除的工具写明已删除", () => {
  const resources = [{ id: "res_00019af715f6930", kind: "tool", name: "计算器", data: {} }] as any;
  const html = renderToStaticMarkup(
    h(MyAutoApprove, { data: { assistant: { agentId: "k", canEdit: false, version: 1, approval: "sandbox", autoApprove: ["tool_19af715f6930", "table_insert", "tool_deadbeef0000"] }, resources } as any }),
  );
  assert.match(html, /计算器/);
  assert.doesNotMatch(html, /tool_19af715f6930|tool_deadbeef0000|table_insert/, "不显示内部标识");
  assert.match(html, /工具/, "第二行写类别");
  assert.match(html, /已删除的工具/);
});
