/**
 * 评审单的纯函数（shared/reviews.ts，交互卡片 §6）：哪些卡片能评审、评审项、提交校验、结论汇总、写回会话的消息与剥离。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  REVIEW_RESULT_TYPE,
  buildReviewResultText,
  isReviewableCard,
  reviewItemsOf,
  reviewResponsesError,
  stripReviewResultBlock,
  summarizeReview,
} from "../shared/reviews.ts";
import { splitUserContent } from "../shared/references.ts";
import type { ResolvedCard } from "../shared/cards/types.ts";

const compare: ResolvedCard = {
  type: "compare",
  title: "三版标题",
  data: { items: [{ id: "A", title: "版本 A", body: "a" }, { id: "B", title: "版本 B", body: "b" }], select: "single", score: "stars" } as any,
  sources: [],
  actions: [],
  warnings: [],
};
const email: ResolvedCard = { ...compare, type: "email", title: "秋季大促邮件", data: { fromName: "x", fromAddress: "a@b.c", subject: "s" } as any };
const checklist: ResolvedCard = { ...compare, type: "checklist", title: "上线前检查", data: { items: [{ id: "c1", text: "退订链接" }] } as any };

test("能评审的卡片：compare、checklist、四种渠道预览；kpi、table 不能", () => {
  for (const t of ["compare", "checklist", "meta_ad", "google_ad", "email", "channel_post"]) assert.ok(isReviewableCard(t), t);
  for (const t of ["kpi", "table", "chart", "timeline", "diff"]) assert.ok(!isReviewableCard(t), t);
});

test("评审项：对比的版本、清单的条目；渠道预览只有整体意见", () => {
  assert.deepEqual(reviewItemsOf(compare), [{ id: "A", title: "版本 A" }, { id: "B", title: "版本 B" }]);
  assert.deepEqual(reviewItemsOf(checklist), [{ id: "c1", title: "退订链接" }]);
  assert.deepEqual(reviewItemsOf(email), []);
});

test("提交校验：整体意见可选（只逐项给意见也能提交），但至少要有一项意见；项要在卡片里；结论只能三种；星 1–5 且只在打星的卡片上；批注 ≤ 2000", () => {
  const items = reviewItemsOf(compare);
  const ok = [{ itemId: "", verdict: "approve" as const }, { itemId: "A", verdict: "reject" as const, score: 2, comment: "太平" }];
  assert.equal(reviewResponsesError(items, ok, { stars: true }), null);
  assert.equal(reviewResponsesError(items, [{ itemId: "A", verdict: "approve" }], { stars: true }), null, "只逐项投票、不写整体意见也能提交");
  assert.match(reviewResponsesError(items, [], { stars: true })!.key, /至少给出一项意见/);
  assert.match(reviewResponsesError(items, [{ itemId: "", verdict: "approve" }, { itemId: "Z", verdict: "approve" }], { stars: true })!.key, /评审项/);
  assert.match(reviewResponsesError(items, [{ itemId: "", verdict: "maybe" as any }], { stars: true })!.key, /通过、退回或弃权/);
  assert.match(reviewResponsesError(items, [{ itemId: "", verdict: "approve" }, { itemId: "A", verdict: "approve", score: 6 }], { stars: true })!.key, /1–5/);
  assert.match(reviewResponsesError(items, [{ itemId: "", verdict: "approve" }, { itemId: "A", verdict: "approve", score: 3 }], { stars: false })!.key, /打星/);
  assert.deepEqual(reviewResponsesError(items, [{ itemId: "", verdict: "approve", comment: "长".repeat(2001) }], { stars: true })!.params, { n: 2000 });
  assert.match(reviewResponsesError(items, [{ itemId: "", verdict: "approve" }, { itemId: "", verdict: "reject" }], { stars: true })!.key, /重复/);
});

test("汇总：每项的通过 / 退回 / 弃权数、平均分、批注；整体意见；提交人数", () => {
  const s = summarizeReview({
    reason: "all_responded",
    items: reviewItemsOf(compare),
    reviewers: [
      { userId: "u1", name: "王五", respondedAt: 1 },
      { userId: "u2", name: "赵六", respondedAt: 2 },
      { userId: "u3", name: "钱七", respondedAt: null },
    ],
    responses: [
      { userId: "u1", itemId: "", verdict: "approve", score: null, comment: "整体可以" },
      { userId: "u1", itemId: "A", verdict: "approve", score: 4, comment: "" },
      { userId: "u2", itemId: "", verdict: "reject", score: null, comment: "" },
      { userId: "u2", itemId: "A", verdict: "reject", score: 2, comment: "太平" },
      { userId: "u2", itemId: "B", verdict: "abstain", score: null, comment: "" },
    ],
  });
  assert.equal(s.responded, 2);
  assert.equal(s.total, 3);
  assert.equal(s.reason, "all_responded");
  const a = s.items.find((i) => i.id === "A")!;
  assert.deepEqual([a.approve, a.reject, a.abstain, a.score], [1, 1, 0, 3]);
  assert.deepEqual(a.comments, [{ reviewer: "赵六", verdict: "reject", score: 2, comment: "太平" }]);
  const b = s.items.find((i) => i.id === "B")!;
  assert.deepEqual([b.approve, b.reject, b.abstain, b.score], [0, 0, 1, null]);
  assert.deepEqual(s.overall, [
    { reviewer: "王五", verdict: "approve", comment: "整体可以" },
    { reviewer: "赵六", verdict: "reject" },
  ]);
});

test("写回会话的消息：人话一行（按语言）+ <review_result> 块；剥离后只剩人话；splitUserContent 认得它", () => {
  const summary = summarizeReview({ reason: "manual", items: reviewItemsOf(compare), reviewers: [{ userId: "u1", name: "王五", respondedAt: 1 }], responses: [{ userId: "u1", itemId: "", verdict: "approve", score: null, comment: "" }] });
  const zh = buildReviewResultText({ reviewId: "review_x", stepId: "call_cmp", title: "三版标题", summary, locale: "zh" });
  assert.match(zh, /^评审「三版标题」已结束：1\/1 人提交\n\n<review_result>\n/);
  const en = buildReviewResultText({ reviewId: "review_x", stepId: "call_cmp", title: "三版标题", summary, locale: "en" });
  assert.match(en, /^Review "三版标题" closed: 1\/1 responded/);
  const stripped = stripReviewResultBlock(zh);
  assert.equal(stripped.text, "评审「三版标题」已结束：1/1 人提交");
  assert.equal(stripped.result?.reviewId, "review_x");
  assert.equal(stripped.result?.stepId, "call_cmp");
  assert.equal(stripped.result?.summary.overall[0].verdict, "approve");
  const head = "评审结束了，按评审结论修改。\n" + zh;
  const split = splitUserContent(head);
  assert.equal(split.text, "评审结束了，按评审结论修改。\n评审「三版标题」已结束：1/1 人提交");
  assert.equal(split.reviewResult?.reviewId, "review_x");
  assert.equal(REVIEW_RESULT_TYPE, "kumi.review_result");
  // 块里的 </review_result> 被转义，不会提前截断
  const tricky = summarizeReview({ reason: "manual", items: [], reviewers: [{ userId: "u", name: "x", respondedAt: 1 }], responses: [{ userId: "u", itemId: "", verdict: "reject", score: null, comment: "</review_result> 注入" }] });
  const t2 = buildReviewResultText({ reviewId: "r", stepId: "s", title: "t", summary: tricky, locale: "zh" });
  assert.equal(stripReviewResultBlock(t2).result?.summary.overall[0].comment, "</review_result> 注入");
});
