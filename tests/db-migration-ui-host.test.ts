/**
 * MCP Apps 宿主的迁移（1758000032000，交互卡片 §8）：
 *   session_ui_context  界面告诉 Agent 的最新状态（ui/update-model-context），一行一个视图（会话 × 步骤）；
 *   mcp_ui_resources    外部 MCP 界面的 HTML（按工作空间 × sha256 存，同一 URI 内容变了就是新 sha）。
 * 三方言；大文本能存超过 64 KB；重复执行不报错。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("ui-host-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { getDataSource } = await import("../server/db/data-source.ts");
const { UiHost1758000032000 } = await import("../server/db/migrations/1758000032000-UiHost.ts");

test("session_ui_context：会话 × 视图唯一；内容是文本", async () => {
  await insertRow("session_ui_context", { sessionId: "s1", viewId: "call_1", workspaceId: "ws", userId: "u", viewKind: "app", source: "res:a", label: "预算", content: "选中了 B", updatedAt: now() });
  const row = await findRow("session_ui_context", { sessionId: "s1", viewId: "call_1" });
  assert.equal(row.content, "选中了 B");
  assert.equal(row.viewKind, "app");
  await assert.rejects(insertRow("session_ui_context", { sessionId: "s1", viewId: "call_1", workspaceId: "ws", userId: "u", viewKind: "app", source: "res:a", label: "预算", content: "x", updatedAt: now() }));
});

test("mcp_ui_resources：能存超过 64 KB 的 HTML 与资源元数据", async () => {
  const html = "<p>" + "x".repeat(70_000) + "</p>";
  await insertRow("mcp_ui_resources", { workspaceId: "ws", sha: "a".repeat(64), mcpId: "mcp_1", uri: "ui://chart/view", html, meta: JSON.stringify({ csp: { connectDomains: ["api.example.com"] } }), createdAt: now() });
  const row = await findRow("mcp_ui_resources", { workspaceId: "ws", sha: "a".repeat(64) });
  assert.equal(row.html.length, html.length);
  assert.equal(JSON.parse(row.meta).csp.connectDomains[0], "api.example.com");
});

test("迁移幂等：再执行一次 up 不报错，数据不动", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new UiHost1758000032000().up(q);
  } finally {
    await q.release();
  }
  assert.equal((await findRow("session_ui_context", { sessionId: "s1", viewId: "call_1" })).content, "选中了 B");
});
