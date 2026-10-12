// 走查 12 G7：已处理的确认 / 提问，铃铛里的文字改成结果（已同意 / 已拒绝 / 已回答 / 已过期），不再写「在等你确认」
import test from "node:test";
import assert from "node:assert/strict";
import { notificationText } from "../src/app/notifications.ts";

const n = (kind: "approval_pending" | "question_pending", outcome?: string) => ({ kind, actorName: "", data: { name: "建自动规则", ...(outcome ? { outcome } : {}) } });

test("确认：等你确认 → 已同意 / 已拒绝 / 已过期", () => {
  assert.equal(notificationText(n("approval_pending")), "有一个操作在等你确认：建自动规则");
  assert.equal(notificationText(n("approval_pending", "approved")), "已同意：建自动规则");
  assert.equal(notificationText(n("approval_pending", "rejected")), "已拒绝：建自动规则");
  assert.equal(notificationText(n("approval_pending", "expired")), "超时没有确认，已自动拒绝：建自动规则");
  assert.equal(notificationText(n("approval_pending", "cancelled")), "运行已停止，没有执行：建自动规则");
});

test("提问：等你回答 → 已回答 / 已跳过 / 已过期", () => {
  assert.equal(notificationText(n("question_pending", "answered")), "已回答：建自动规则");
  assert.equal(notificationText(n("question_pending", "skipped")), "已跳过：建自动规则");
  assert.equal(notificationText(n("question_pending", "expired")), "没有回答，已过期：建自动规则");
});
