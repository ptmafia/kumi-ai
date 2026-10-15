/**
 * 稳定性反馈 2026-10-14 M17：「以后自动执行」名单（POST /agents/:id/auto-approve）接受任意工具名，乱写的名字也写进名单，
 * 界面显示成「已删除的工具」。改成只收存在的工具：内置工具、看得到的自定义工具 / 系统集成动作 / MCP 服务、本体动作，
 * 或这个 Agent 的确认卡上真出现过的工具；撤回（enabled: false）任何名字都行（清掉旧的脏数据）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("auto-approve-validate");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const { kumiAgentId } = await import("../server/engine/kumi.ts");
const ws = "ws_aav";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_aav_owner", name: "AAV" });
await addMember(ws, "u_aav_member", "member");
await addMember(ws, "u_aav_viewer", "viewer");
for (const u of ["u_aav_owner", "u_aav_member", "u_aav_viewer"]) await insertRow("auth_sessions", { token: sha("tok_" + u), userId: u, expiresAt: Date.now() + 3600_000 });
const call = async (user: string, path: string, body: unknown) => {
  const r = await fetch(base + "/api" + path, { method: "POST", headers: { cookie: "kumi_session=tok_" + user, "x-workspace-id": ws, "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const kumi = await kumiAgentId(owner);
const grant = (user: string, tool: string, enabled = true) => call(user, `/agents/${kumi}/auto-approve`, { tool, enabled });

test("乱写的工具名 400、不进名单；查看者照旧 403", async () => {
  for (const junk of ["不存在的工具_<script>", "no_such_tool", "tool_000000000000", "int_deadbeef_send", "mcp_deadbeef_12345678", "onto_nope_do"]) {
    const r = await grant("u_aav_member", junk);
    assert.equal(r.status, 400, `${junk} → ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /工具/);
  }
  assert.equal((await grant("u_aav_viewer", "write")).status, 403);
});

test("存在的工具能加：内置工具、看得到的自定义工具；撤回任何名字都行", async () => {
  const add = await grant("u_aav_member", "table_insert");
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.deepEqual(add.body.autoApprove, ["table_insert"]);
  const tool = await addResource(owner, "tool", "计算器", { description: "算数", enabled: true, kind: "http", method: "POST", url: "https://example.com/x", parameters: { type: "object", properties: {} } } as any);
  const name = "tool_" + tool.id.slice(-12);
  const r = await grant("u_aav_owner", name);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 撤回：名单里没有的乱名字也 200（清旧数据用）
  assert.equal((await grant("u_aav_member", "不存在的工具_<script>", false)).status, 200);
  assert.equal((await grant("u_aav_member", "table_insert", false)).status, 200);
});

test("确认卡上真出现过的工具（这个 Agent 的运行里有 approval_required）能加", async () => {
  const runId = "run_aav_seen";
  await insertRow("sessions", { id: "s_aav", workspaceId: ws, agentId: kumi, name: "aav", createdAt: Date.now(), updatedAt: Date.now() });
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId: "s_aav", agentId: kumi, status: "completed", mode: "live", snapshot: "{}", createdAt: Date.now() });
  await insertRow("events", { workspaceId: ws, runId, type: "approval_required", data: JSON.stringify({ actionId: "a1", name: "某个新工具", tool: "brand_new_builtin", agentId: kumi, args: {} }), createdAt: Date.now() });
  const r = await grant("u_aav_member", "brand_new_builtin");
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("内置工具名单与界面的步骤名对照表同一份（新加内置工具要同时给它起名字）", async () => {
  const { BUILTIN_TOOL_NAMES } = await import("../shared/tool-names.ts");
  const { builtinToolNames } = await import("../src/features/conversation/labels.ts");
  assert.deepEqual([...BUILTIN_TOOL_NAMES].sort(), builtinToolNames().sort());
});
