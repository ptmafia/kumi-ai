/**
 * 交互卡片迁移（1758000029000）：actions.kind（默认 approval）/ preview / editedArgs / answer、asset_messages.card。三方言。
 * 旧行（迁移前插入、不带新列）由默认值回填；大文本列能存超过 64 KB；重复执行不报错。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("interactive-ui-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { getDataSource } = await import("../server/db/data-source.ts");
const { InteractiveUi1758000029000 } = await import("../server/db/migrations/1758000029000-InteractiveUi.ts");
const workspaceId = "ws_iu_mig";
await seedWorkspace({ workspaceId, userId: "u_iu", name: "IU" });
await insertRow("sessions", { id: "s_iu", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_1", workspaceId, sessionId: "s_iu", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
const base = { workspaceId, runId: "run_1", toolCallId: "call_1", name: "x", args: "{}", status: "awaiting_approval", result: null, createdAt: now(), updatedAt: now() };

test("actions：不写 kind 时是 approval；preview / editedArgs / answer 可空，能存超过 64 KB", async () => {
  await insertRow("actions", { ...base, id: "act_old" });
  const old = await findRow("actions", { id: "act_old" });
  assert.equal(old.kind, "approval");
  assert.equal(old.preview, null);
  assert.equal(old.editedArgs, null);
  assert.equal(old.answer, null);
  const big = JSON.stringify({ html: "x".repeat(70_000) });
  await insertRow("actions", { ...base, id: "act_new", kind: "question", preview: big, editedArgs: big, answer: big, status: "awaiting_input" });
  const row = await findRow("actions", { id: "act_new" });
  assert.equal(row.kind, "question");
  for (const c of ["preview", "editedArgs", "answer"]) assert.equal(JSON.parse(row[c]).html.length, 70_000, c);
});

test("asset_messages.card 可空、能存大卡片", async () => {
  await insertRow("asset_messages", { id: "md_1", content: "文字", sessionId: "s", entryId: "e", agentId: "a" });
  assert.equal((await findRow("asset_messages", { id: "md_1" })).card ?? null, null);
  await insertRow("asset_messages", { id: "md_2", content: "文字", sessionId: "s", entryId: "e2", agentId: "a", card: JSON.stringify({ rows: "y".repeat(70_000) }) });
  assert.equal(JSON.parse((await findRow("asset_messages", { id: "md_2" })).card).rows.length, 70_000);
});

test("迁移幂等：再执行一次 up 不报错，数据不动", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new InteractiveUi1758000029000().up(q);
  } finally {
    await q.release();
  }
  assert.equal((await findRow("actions", { id: "act_new" })).kind, "question");
});
