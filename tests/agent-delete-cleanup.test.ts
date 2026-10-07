/** 删除 Agent（审查 D4）：它的会话走与「删除会话」同一条清理路径——正文（JSONL / 数据库存储）、附件、沙箱一并清掉，不留孤儿。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, countRows } from "./helpers/db.ts";

await setupTestDb("agent-delete");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { createApiKey, dataDir } = await import("../server/store");
const { createSession, openSessionStore, closeSessionStore } = await import("../server/studio/sessions");
const { addAgent } = await import("./helpers/apps.ts");
const { ctx } = await seedWorkspace({ workspaceId: "ws_del", userId: "u_del", name: "D" });

test("删除 Agent 时清掉它所有会话的正文与会话行", async () => {
  const agentId = await addAgent(ctx, "要删的");
  const s = await createSession(ctx, agentId, "s");
  await openSessionStore(ctx, s.id);
  const row = await findRow("sessions", { id: s.id });
  const path = String(row.storagePath || "");
  const file = path && !path.startsWith("db://") ? join(dataDir, "sessions", path) : "";
  if (file) assert.ok(existsSync(file), "正文文件存在：" + file);
  await closeSessionStore(ctx, s.id);
  // 删除需要 manage：工作空间所有者（编辑者角色的 API Key 删不了别人建的 Agent）
  const key = (await createApiKey(ctx, "k", "editor", [], null)).key;
  const denied = await fetch(`${base}/api/resources/${agentId}`, { method: "DELETE", headers: { authorization: `Bearer ${key}` } });
  assert.equal(denied.status, 403, "编辑者 Key 不能删除");
  const { purgeAsset } = await import("../server/assets/repo");
  await purgeAsset(ctx, agentId);
  assert.equal(await countRows("sessions", { agentId }), 0);
  if (file) assert.equal(existsSync(file), false, "正文文件被删");
  assert.equal(await countRows("session_meta", { sessionId: s.id }), 0);
});
