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
  // 所有者上限「始终询问」：个人授权暂不生效，列表照列并写明原因（安全复审 A 的上限）
  const capped = renderToStaticMarkup(h(MyAutoApprove, { data: { assistant: { agentId: "k", canEdit: false, version: 1, approval: "ask", autoApprove: ["table_insert"] }, resources: [] } as any }));
  assert.match(capped, /始终询问/);
  assert.match(capped, /暂不自动执行/);
  const none = renderToStaticMarkup(h(MyAutoApprove, { data: { assistant: { agentId: "k", canEdit: false, version: 1 }, resources: [] } as any }));
  assert.match(none, /还没有/);
  assert.equal(renderToStaticMarkup(h(MyAutoApprove, { data: { resources: [] } as any })), "", "没有 Kumi 时不显示");
});

test("确认卡：Kumi 会话的「以后自动执行」旁写「只对你自己的会话生效」（#17）", () => {
  const approval = { actionId: "a1", name: "加一行", tool: "table_insert", agentId: "k", args: { row: 1 } } as any;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "加一行", timeoutSeconds: 300, canEdit: true, canAutoApprove: true, autoApproveNote: "只对你自己的会话生效", onDecide: async () => {} }));
  assert.match(html, /以后自动执行「[^」]*」[\s\S]*· 只对你自己的会话生效/);
});
