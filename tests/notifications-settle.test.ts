// 等人处理的提醒处理过了就标已读（真实模型走查 11 G7）：只标 ref 对得上的那一条，同一会话里别的还在等的不动
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRows } from "./helpers/db.ts";

await setupTestDb("notifications-settle");
after(teardownTestDb);
const { notify, settlePendingNotice } = await import("../server/assets/notifications.ts");

test("提问回答过：那一条提醒标已读，另一条还在等的不动；别的人的不动", async () => {
  const base = { workspaceId: "ws_n", actorId: "", assetId: "session_x" };
  await notify({ ...base, userId: "u_a", kind: "question_pending", data: { name: "定两个指标的口径", assetKind: "conversation", ref: "act_q1" } });
  await notify({ ...base, userId: "u_a", kind: "question_pending", data: { name: "还在等", assetKind: "conversation", ref: "act_q2" } });
  await notify({ ...base, userId: "u_b", kind: "question_pending", data: { name: "别人的", assetKind: "conversation", ref: "act_q1" } });
  await settlePendingNotice({ workspaceId: "ws_n", userId: "u_a", kind: "question_pending", ref: "act_q1" });
  const rows = (await findRows("notifications", { workspaceId: "ws_n" })) as any[];
  const read = (u: string, ref: string) => rows.find((r) => r.userId === u && JSON.parse(r.data).ref === ref)!.readAt != null;
  assert.equal(read("u_a", "act_q1"), true);
  assert.equal(read("u_a", "act_q2"), false);
  assert.equal(read("u_b", "act_q1"), false);
});

test("走查 12 G7：处理过的提醒记下结果（已同意 / 已拒绝 / 已回答 / 已过期），已经手动标过已读的也补上；铃铛文字改成结果", async () => {
  const base = { workspaceId: "ws_g7", actorId: "", assetId: "session_y" };
  await notify({ ...base, userId: "u_a", kind: "approval_pending", data: { name: "建自动规则", tool: "x", assetKind: "conversation", ref: "act_a1" } });
  await notify({ ...base, userId: "u_a", kind: "approval_pending", data: { name: "保存本体变更", assetKind: "conversation", ref: "act_a2" } });
  await notify({ ...base, userId: "u_a", kind: "question_pending", data: { name: "定口径", assetKind: "conversation", ref: "act_q3" } });
  // act_a2 先被手动标了已读
  const before = (await findRows("notifications", { workspaceId: "ws_g7" })) as any[];
  const a2 = before.find((r) => JSON.parse(r.data).ref === "act_a2");
  const { repo } = await import("../server/db/data-source.ts");
  const { Notifications } = await import("../server/db/entities.ts");
  await repo(Notifications).update({ id: a2.id }, { readAt: 1 });
  await settlePendingNotice({ workspaceId: "ws_g7", userId: "u_a", kind: "approval_pending", ref: "act_a1", outcome: "approved" });
  await settlePendingNotice({ workspaceId: "ws_g7", userId: "u_a", kind: "approval_pending", ref: "act_a2", outcome: "rejected" });
  await settlePendingNotice({ workspaceId: "ws_g7", userId: "u_a", kind: "question_pending", ref: "act_q3", outcome: "answered" });
  const rows = (await findRows("notifications", { workspaceId: "ws_g7" })) as any[];
  const of = (ref: string) => rows.find((r) => JSON.parse(r.data).ref === ref)!;
  assert.equal(JSON.parse(of("act_a1").data).outcome, "approved");
  assert.equal(JSON.parse(of("act_a2").data).outcome, "rejected");
  assert.equal(Number(of("act_a2").readAt), 1, "手动标过已读的时间不动");
  assert.equal(JSON.parse(of("act_q3").data).outcome, "answered");
  assert.ok(of("act_a1").readAt != null && of("act_q3").readAt != null);
});
