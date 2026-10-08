/**
 * 评审单前端（交互卡片 §6）：路由、资产库筛选与去处、通知文案、会话里的评审结论（custom 消息与接着运行的用户消息）、
 * review_updated 事件、卡片上的「发起评审」与状态条、确认卡的评审单预览。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHash, toHash } from "../src/app/routes.ts";
import { assetRoute } from "../src/app/assetRoute.ts";
import { KIND_OPTIONS, LIBRARY_KINDS } from "../src/features/assets/library.ts";
import { notificationTarget, notificationText } from "../src/app/notifications.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { runEventEffect } from "../src/features/conversation/runEvents.ts";
import { CardView } from "../src/features/cards/CardView.tsx";
import { CardEnvContext } from "../src/features/cards/CardImage.tsx";
import { PreviewPanel } from "../src/features/cards/PreviewPanel.tsx";
import { ReviewResultCard } from "../src/features/reviews/ReviewResultCard.tsx";
import { ReviewStatusLine } from "../src/features/reviews/ReviewStatusLine.tsx";
import { buildReviewResultText, summarizeReview } from "../shared/reviews.ts";
import type { CardDetails } from "../shared/cards/types.ts";

const summary = summarizeReview({
  reason: "all_responded",
  items: [{ id: "A", title: "版本 A" }],
  reviewers: [{ userId: "u1", name: "王五", respondedAt: 1 }],
  responses: [
    { userId: "u1", itemId: "", verdict: "approve", score: null, comment: "可以" },
    { userId: "u1", itemId: "A", verdict: "reject", score: 2, comment: "太平" },
  ],
});
const text = buildReviewResultText({ reviewId: "review_1", stepId: "call_cmp", title: "三版标题", summary, locale: "zh" });

test("路由：#/reviews/:id ↔ review；资产库能按「评审单」筛选，点开去评审页", () => {
  assert.deepEqual(parseHash("#/reviews/review_1"), { name: "review", reviewId: "review_1" });
  assert.equal(toHash({ name: "review", reviewId: "review_1" }), "#/reviews/review_1");
  assert.deepEqual(assetRoute("review", "review_1"), { name: "review", reviewId: "review_1" });
  assert.ok(LIBRARY_KINDS.includes("review"));
  assert.ok(KIND_OPTIONS.some((o) => o.value === "review" && o.label === "评审单"));
});

test("通知：请你评审、评审了（合并后写人数）、结束 / 撤销 / 到期；点开去评审页", () => {
  const base = { actorName: "张三", assetId: "review_1", assetAvailable: true };
  assert.equal(notificationText({ ...base, kind: "review_requested", data: { name: "三版标题" } }), "张三 请你评审「三版标题」");
  assert.equal(notificationText({ ...base, kind: "review_responded", data: { name: "三版标题", count: 3 } }), "张三 等 3 人评审了「三版标题」");
  assert.equal(notificationText({ ...base, kind: "review_responded", data: { name: "三版标题", count: 1 } }), "张三 评审了「三版标题」");
  assert.equal(notificationText({ ...base, kind: "review_closed", data: { name: "三版标题", reason: "cancelled" } }), "张三 撤销了评审「三版标题」");
  assert.equal(notificationText({ ...base, kind: "review_closed", data: { name: "三版标题", reason: "expired" } }), "评审「三版标题」已到截止时间");
  assert.deepEqual(notificationTarget({ kind: "review_requested", assetId: "review_1", assetAvailable: true, data: { assetKind: "review" } }), { name: "review", reviewId: "review_1" });
});

test("会话：custom 的评审结论挂在当前一轮；接着运行的用户消息剥掉块、带上评审结论", () => {
  const label = () => ({ name: "x", kind: "tool" as const });
  const turns = buildTurns({
    messages: [
      { id: "u1", role: "user", content: "给我两版", data: { role: "user", content: "给我两版" }, runId: "r1", createdAt: 1 },
      { id: "c1", role: "custom", content: text, data: { role: "custom", customType: "kumi.review_result", content: text, display: true }, runId: "", createdAt: 2 },
      { id: "u2", role: "user", content: "评审结束了，按评审结论修改。\n" + text, data: { role: "user" }, runId: "r2", createdAt: 3 },
    ] as any,
    running: false,
    partial: "",
    tools: {},
    approvals: [],
    notices: [],
    error: null,
    label: label as any,
  });
  const item = turns[0].items.find((i) => i.type === "review_result") as any;
  assert.equal(item.result.reviewId, "review_1");
  assert.equal(turns[1].user!.text, "评审结束了，按评审结论修改。\n评审「三版标题」已结束：1/1 人提交");
  assert.equal(turns[1].user!.reviewResult?.summary.items[0].reject, 1);
});

test("review_updated：回放到的也刷新状态条", () => {
  assert.deepEqual(runEventEffect({ id: 1, type: "review_updated", data: {}, createdAt: 0 } as any, { afterId: 5, replaySince: null }), { type: "reviewUpdated" });
});

test("评审结论卡：每项计数、平均星、批注、整体意见、链接；状态条", () => {
  const html = renderToStaticMarkup(h(ReviewResultCard, { result: { reviewId: "review_1", stepId: "call_cmp", card: "三版标题", summary } }));
  assert.match(html, /评审结论 · 三版标题/);
  assert.match(html, /通过 0 · 退回 1 · 弃权 0/);
  assert.match(html, /平均 2 星/);
  assert.match(html, /太平/);
  assert.match(html, /王五：/);
  assert.match(renderToStaticMarkup(h(ReviewStatusLine, { review: { id: "r", stepId: "s", status: "open", responded: 1, total: 3, dueAt: 0 } })), /评审中 · 1\/3/);
});

const compare: CardDetails = {
  kind: "card",
  v: 1,
  card: { type: "compare", title: "三版标题", data: { items: [{ id: "A", title: "版本 A", body: "a" }, { id: "B", title: "版本 B", body: "b" }], select: "single" } as any, sources: [], actions: [{ id: "rv", label: "请人评审", kind: "review" }], warnings: [] },
  verification: { status: "no_numbers", checked: 0, unverified: [], invalidSources: [] },
};

test("卡片：能评审的卡片有 review 按钮；不能发起评审（查看者 / 已有进行中的）时不显示；kpi 卡片不显示", () => {
  const render = (d: CardDetails, props: Record<string, unknown>) => renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s" } }, h(CardView, { details: d, ...props })));
  assert.match(render(compare, { onRequestReview: () => {} }), /请人评审/);
  assert.doesNotMatch(render(compare, {}), /请人评审/);
  const kpi = { ...compare, card: { ...compare.card, type: "kpi", data: { items: [{ label: "x", value: 1 }] } } } as any;
  assert.doesNotMatch(render(kpi, { onRequestReview: () => {} }), /请人评审/);
});

test("确认卡：start_review 的预览是评审单的样子（卡片、评审人、截止时间、说明）", () => {
  const preview = {
    component: "review" as const,
    data: { card: { type: "compare", title: "三版标题" }, reviewers: [{ userId: "u1", name: "王五" }], unknownReviewers: [] },
    impact: [],
    editable: ["/reviewerIds", "/dueAt", "/instructions"],
    schema: {},
    fields: {},
    warnings: [],
  };
  const html = renderToStaticMarkup(h(PreviewPanel, { preview, args: { stepId: "call_cmp", reviewerIds: ["u1"], dueAt: "2026-10-10T10:00:00Z", instructions: "看语气" }, editing: false, onArgs: () => {} }));
  assert.match(html, /三版标题/);
  assert.match(html, /王五/);
  assert.match(html, /看语气/);
  const empty = renderToStaticMarkup(h(PreviewPanel, { preview, args: { stepId: "call_cmp" }, editing: false, onArgs: () => {} }));
  assert.match(empty, /还没有选评审人/);
});
