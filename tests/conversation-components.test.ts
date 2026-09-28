import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UserMessage, AssistantText } from "../src/features/conversation/Messages.tsx";
import { StepGroup } from "../src/features/conversation/Steps.tsx";
import { ApprovalCard, splitApprovalName } from "../src/features/conversation/ApprovalCard.tsx";
import { RunErrorItem } from "../src/features/conversation/Notices.tsx";
import { ArtifactCard } from "../src/features/conversation/ArtifactCard.tsx";

const step = (over: any = {}) => ({ id: "s", kind: "tool", kindLabel: "工具", name: "示例营销指标", toolName: "tool_x", args: {}, argsSummary: "range: 7d", status: "done", durationMs: 600, children: [], ...over });
const noop = async () => {};

test("UserMessage 用用户气泡底色，保留换行", () => {
  const html = renderToStaticMarkup(h(UserMessage, { text: "第一行\n第二行", createdAt: 0 }));
  assert.match(html, /bg-user-bubble/);
  assert.match(html, /whitespace-pre-wrap/);
});

test("AssistantText 渲染 Markdown 表格；流式中显示光标，且不显示复制按钮", () => {
  const html = renderToStaticMarkup(h(AssistantText, { markdown: "| a |\n|---|\n| 1 |", streaming: false, createdAt: 0, showTokens: false }));
  assert.match(html, /<table>/);
  const streaming = renderToStaticMarkup(h(AssistantText, { markdown: "你好", streaming: true, createdAt: 0, showTokens: false }));
  assert.match(streaming, /animate-pulse/);
  assert.doesNotMatch(streaming, /复制/);
});

test("StepGroup：已结束的步骤折叠成一行摘要", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ kind: "skill", kindLabel: "技能", name: "landing", durationMs: 400 }), step()], live: false }));
  assert.match(html, /完成 2 个步骤 · 技能 landing、工具 示例营销指标 · 1\.0s/);
  assert.doesNotMatch(html, /range: 7d/);
});

test("StepGroup：运行中自动展开，显示每一步的参数摘要，等待确认的步骤带提示", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ status: "running", durationMs: undefined }), step({ id: "b", status: "awaiting" })], live: true }));
  assert.match(html, /range: 7d/);
  assert.match(html, /等待你确认/);
});

test("StepGroup：有失败或未完成的步骤时，摘要写出数量", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ status: "error" }), step({ id: "b", status: "stopped", durationMs: undefined })], live: false }));
  assert.match(html, /2 个步骤/);
  assert.match(html, /1 个失败/);
  assert.match(html, /1 个未完成/);
});

test("splitApprovalName 拆出子 Agent 来源", () => {
  assert.deepEqual(splitApprovalName("投放执行员 · ads / update_bid"), { source: "投放执行员", name: "ads / update_bid" });
  assert.deepEqual(splitApprovalName("示例营销指标"), { source: null, name: "示例营销指标" });
});

const approval = { actionId: "a1", name: "投放执行员 · ads / update_bid", tool: "mcp_x", agentId: "ag", args: { campaign_id: "cmp_1", bid_change: "-10%" } };

test("ApprovalCard：标题、来源标签、参数键值表、以后自动允许、允许执行按钮", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /需要你确认：ads \/ update_bid/);
  assert.match(html, /来自子 Agent · 投放执行员/);
  assert.match(html, /campaign_id/);
  assert.match(html, /以后自动允许/);
  assert.match(html, /允许执行/);
  assert.match(html, /5 分钟内未处理将自动拒绝/);
});

test("ApprovalCard retry_after_interrupt 变体：红色提示、换一个标题、不提供自动允许、确认按钮换文案", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: { ...approval, reason: "retry_after_interrupt" }, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /上次执行结果未知，确认再执行一次？/);
  assert.match(html, /可能已经生效/);
  assert.doesNotMatch(html, /以后自动允许/);
  assert.match(html, /确认再执行一次/);
});

test("ApprovalCard：查看者只能看，没有按钮", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, timeoutSeconds: 300, canEdit: false, onDecide: noop }));
  assert.match(html, /查看者无法处理审批/);
  assert.doesNotMatch(html, /允许执行/);
});

test("RunErrorItem：有 onRetry 时显示重试按钮", () => {
  assert.match(renderToStaticMarkup(h(RunErrorItem, { message: "模型服务返回 429", onRetry: () => {} })), /重试/);
  assert.doesNotMatch(renderToStaticMarkup(h(RunErrorItem, { message: "x" })), /重试/);
});

test("ArtifactCard：显示大小和保存状态", () => {
  const html = renderToStaticMarkup(h(ArtifactCard, { title: "落地页诊断报告", bytes: 12 * 1024, saved: false, onOpen: () => {} }));
  assert.match(html, /HTML 页面 · 12 KB · 未保存/);
});
