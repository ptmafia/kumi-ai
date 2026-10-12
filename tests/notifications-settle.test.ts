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
