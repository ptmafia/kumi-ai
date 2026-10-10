// 本体 M1 可用性收尾（计划 M1-12）：设置表单、去填写、确认卡不重复、只读口径抽屉按卡片版本
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// ---------------------------------------------------------------- 确认卡：标题与「本体动作 · 改预算」框不重复

const ontologyPreview = {
  component: "diff" as const,
  data: {
    rows: [{ label: "预算", before: null, after: 6000 }],
    ontologyAction: { name: "set_budget", title: "改预算", op: "update", typeTitle: "营销活动", object: { _oid: "o1", title: "双 11" }, linksAdded: [], linksRemoved: [], warnings: [] },
    rowParams: { "0": "/params/amount" },
  },
  impact: [],
  editable: ["/params/amount"],
  schema: { type: "object" },
  fields: { 预算: "/params/amount" },
  warnings: [],
};

test("本体动作确认卡：动作名只在标题里出现一次，对象写在标题下面", async () => {
  const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
  const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
  const approval = { actionId: "act_1", name: "本体动作 · 改预算", tool: "onto_set_budget", agentId: "a", args: { object: "o1", params: { amount: 6000 } }, preview: ontologyPreview };
  const summary = summarizeApproval(approval.tool, approval.args, [], ontologyPreview as never);
  assert.ok(summary);
  assert.equal(summary!.subject, "对象：营销活动「双 11」");
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: approval as never, source: null, label: approval.name, summary, timeoutSeconds: 1800, canEdit: true, onDecide: async () => {} }));
  const plain = html.replace(/<[^>]+>/g, "\n");
  assert.equal(plain.split("本体动作 · 改预算").length - 1, 2, "标题一次 +「以后自动允许」一次，不再有单独一框");
  assert.match(html, /data-approval-subject[^>]*>对象：营销活动「双 11」</);
  assert.ok(html.indexOf("data-approval-subject") < html.indexOf("6,000"), "对象在前后对比之前");
});

test("确认卡：摘要标题和卡片标题不同时照常显示（系统集成动作不受影响）", async () => {
  const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
  const approval = { actionId: "act_2", name: "int_x_send", tool: "int_x_send", agentId: "a", args: { a: 1 } };
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: approval as never, source: null, label: "int_x_send", summary: { title: "邮件 · 发送", facts: ["收件人：4200"], code: [] }, timeoutSeconds: 1800, canEdit: true, onDecide: async () => {} }));
  assert.match(html, />邮件 · 发送</);
  assert.match(html, /收件人：4200/);
});
