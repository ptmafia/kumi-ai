/** 数据保留期清理（审查 D2）：过了保留期且已结束的运行，清掉它们的事件 / 追踪 / 命令 / 幂等记录（运行行本身保留作历史）；过期的登录会话、OAuth state、应用令牌、邀请清掉；在跑的运行与审计日志不动。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, countRows } from "./helpers/db.ts";

await setupTestDb("retention");
after(async () => {
  await teardownTestDb();
});
const { runRetention } = await import("../server/studio/retention");
const { now } = await import("../server/store");
await seedWorkspace({ workspaceId: "ws_ret", userId: "u_ret", name: "R" });
const DAY = 86_400_000;
const old = now() - 100 * DAY;

async function seedRun(id: string, status: string, createdAt: number) {
  await insertRow("sessions", { id: "s_" + id, workspaceId: "ws_ret", agentId: "a", name: id, createdAt, updatedAt: createdAt });
  await insertRow("runs", { id, workspaceId: "ws_ret", sessionId: "s_" + id, status, mode: "live", snapshot: "{}", createdAt });
  await insertRow("events", { workspaceId: "ws_ret", runId: id, type: "x", data: "{}", createdAt });
  await insertRow("spans", { id: "sp_" + id, workspaceId: "ws_ret", runId: id, parentId: null, name: "n", attributes: "{}", startedAt: createdAt, endedAt: createdAt, status: "ok", error: null });
  await insertRow("run_commands", { id: "cmd_" + id, workspaceId: "ws_ret", runId: id, kind: "steer", payload: "{}", createdAt, handledAt: createdAt, result: null });
}

test("只清过了保留期、已结束的运行的明细；运行行、近期的、还在跑的都保留", async () => {
  await seedRun("run_old_done", "completed", old);
  await seedRun("run_old_running", "running", old + 1000);
  await seedRun("run_new_done", "completed", now());
  const r = await runRetention({ days: 90 });
  assert.equal(r.runs, 1);
  assert.equal(await countRows("events", { runId: "run_old_done" }), 0);
  assert.equal(await countRows("spans", { runId: "run_old_done" }), 0);
  assert.equal(await countRows("run_commands", { runId: "run_old_done" }), 0);
  assert.equal(await countRows("runs", { id: "run_old_done" }), 1, "运行行保留");
  assert.equal(await countRows("events", { runId: "run_old_running" }), 1);
  assert.equal(await countRows("events", { runId: "run_new_done" }), 1);
  assert.equal((await runRetention({ days: 90 })).runs, 0, "游标推进，不重复扫描");
  // 当时还在跑的运行结束后，下一次清理会处理它（游标停在它前面，没有跳过）
  const { repo } = await import("../server/db/data-source.ts");
  const { Runs } = await import("../server/db/entities.ts");
  await repo(Runs).update({ id: "run_old_running" }, { status: "interrupted" });
  assert.equal((await runRetention({ days: 90 })).runs, 1);
  assert.equal(await countRows("events", { runId: "run_old_running" }), 0);
});

test("过期的登录会话 / OAuth state / 应用令牌清掉，未过期的保留", async () => {
  await insertRow("auth_sessions", { token: "t_old", userId: "u_ret", expiresAt: now() - 1000 });
  await insertRow("auth_sessions", { token: "t_live", userId: "u_ret", expiresAt: now() + DAY });
  await insertRow("oauth_states", { state: "st_old", workspaceId: "ws_ret", resourceId: "r", userId: "u_ret", expiresAt: now() - 1000 });
  await insertRow("app_tokens", { tokenHash: "h".repeat(64), workspaceId: "ws_ret", userId: "u_ret", appRef: "res:x", scopes: "[]", readOnly: false, expiresAt: now() - 1000, createdAt: old });
  const r = await runRetention({ days: 90 });
  assert.ok(r.expired >= 3);
  assert.deepEqual((await findRows("auth_sessions", {})).map((x: any) => x.token), ["t_live"]);
  assert.equal(await countRows("oauth_states", { state: "st_old" }), 0);
  assert.equal(await countRows("app_tokens", {}), 0);
});

test("同一毫秒创建的多个运行跨批次也都会被清（游标是 (createdAt, id)，不会因为时间相同跳过）", async () => {
  const t = now() - 95 * DAY; // 游标之后、仍在保留期之外
  for (const id of ["run_tie_a", "run_tie_b", "run_tie_c"]) await seedRun(id, "completed", t);
  const r = await runRetention({ days: 90, batch: 1 });
  assert.ok(r.runs >= 3, JSON.stringify(r));
  for (const id of ["run_tie_a", "run_tie_b", "run_tie_c"]) assert.equal(await countRows("events", { runId: id }), 0, id);
});
