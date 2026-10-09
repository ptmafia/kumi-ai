/**
 * 评审单迁移（1758000030000-Reviews，交互卡片 §6.1、§8）：asset_reviews / review_reviewers / review_responses 三张表，三方言。
 * 列与默认值、大文本超过 64 KB、复合主键、重复执行不报错。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, findRow, findRows } from "./helpers/db.ts";

await setupTestDb("reviews-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");
const { Reviews1758000030000 } = await import("../server/db/migrations/1758000030000-Reviews.ts");
const t = Date.now();

test("asset_reviews：快照与汇总能存超过 64 KB；默认 open、continueOnClose 是布尔", async () => {
  const big = JSON.stringify({ body: "x".repeat(70_000) });
  await insertRow("asset_reviews", {
    id: "review_1",
    workspaceId: "ws_r",
    sessionId: "s_r",
    stepId: "call_cmp",
    agentId: "a_r",
    snapshot: big,
    items: JSON.stringify([{ id: "A", title: "版本 A" }]),
    instructions: "看看语气",
    dueAt: t + 1000,
    continueOnClose: true,
    createdBy: "u_r",
    createdAt: t,
    updatedAt: t,
  });
  const row = await findRow("asset_reviews", { id: "review_1" });
  assert.equal(row.status, "open");
  assert.equal(JSON.parse(row.snapshot).body.length, 70_000);
  assert.equal(Boolean(row.continueOnClose), true);
  assert.equal(row.closedAt, null);
  assert.equal(row.summary ?? null, null);
  assert.equal(row.deliveredAt ?? null, null);
  await insertRow("asset_reviews", { ...row, id: "review_2", summary: big, status: "closed", closedAt: t, closedBy: "u_r", continueOnClose: false });
  assert.equal(JSON.parse((await findRow("asset_reviews", { id: "review_2" })).summary).body.length, 70_000);
});

test("review_reviewers / review_responses：复合主键，同一人的整体意见 itemId 为空串", async () => {
  await insertRow("review_reviewers", { reviewId: "review_1", userId: "u_a", required: true, respondedAt: null });
  await insertRow("review_reviewers", { reviewId: "review_1", userId: "u_b", required: false, respondedAt: t });
  const rs = await findRows("review_reviewers", { reviewId: "review_1" });
  assert.equal(rs.length, 2);
  assert.ok(rs.every((r: any) => r.reviewerKind === "member"));
  await assert.rejects(insertRow("review_reviewers", { reviewId: "review_1", userId: "u_a", required: false, respondedAt: null }));
  await insertRow("review_responses", { reviewId: "review_1", userId: "u_a", itemId: "", verdict: "approve", score: null, comment: "整体可以", updatedAt: t });
  await insertRow("review_responses", { reviewId: "review_1", userId: "u_a", itemId: "A", verdict: "reject", score: 2, comment: "", updatedAt: t });
  const mine = await findRows("review_responses", { reviewId: "review_1", userId: "u_a" });
  assert.equal(mine.length, 2);
  assert.equal(mine.find((r: any) => r.itemId === "A").score, 2);
  await assert.rejects(insertRow("review_responses", { reviewId: "review_1", userId: "u_a", itemId: "A", verdict: "approve", comment: "", updatedAt: t }));
});

test("迁移幂等：再执行一次 up 不报错，数据不动", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new Reviews1758000030000().up(q);
  } finally {
    await q.release();
  }
  assert.equal((await findRow("asset_reviews", { id: "review_1" })).stepId, "call_cmp");
});
