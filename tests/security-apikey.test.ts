/**
 * API Key 的边界（安全审查 C2）：Key 不能审批工具调用、不能改自动批准、不能改资源；限定了 Agent 的 Key
 * 只能碰这些 Agent 的会话与运行；无效 Bearer 不能走到建工作空间。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("security-apikey");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { createApiKey, now } = await import("../server/store");
const { addAgent } = await import("./helpers/apps.ts");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_key", userId: "u_key", name: "K" });
const agentA = await addAgent(owner, "A");
const agentB = await addAgent(owner, "B");
const { key: scoped } = await createApiKey(owner, "只管 A", "editor", [agentA], null);
const { key: full } = await createApiKey(owner, "全部", "editor", [], null);
for (const [sid, aid] of [["s_a", agentA], ["s_b", agentB]] as const)
  await insertRow("sessions", { id: sid, workspaceId: "ws_key", agentId: aid, name: sid, createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_b", workspaceId: "ws_key", sessionId: "s_b", status: "awaiting_approval", mode: "live", snapshot: "{}", createdAt: now() });
await insertRow("actions", { id: "act_b", workspaceId: "ws_key", runId: "run_b", toolCallId: "t", name: "send_email", args: "{}", status: "awaiting_approval", result: null, createdAt: now(), updatedAt: now() });

const call = async (key: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("限定 Agent 的 Key 不能审批别的 Agent 的工具调用、不能改别的 Agent 的自动批准与配置、不能建其他资源", async () => {
  assert.equal((await call(scoped, "/actions/act_b/decision", "POST", { approved: true })).status, 404);
  assert.equal((await call(scoped, `/agents/${agentB}/auto-approve`, "POST", { tool: "send_email" })).status, 403);
  assert.equal((await call(scoped, `/resources/${agentB}`, "PUT", { kind: "agent", name: "x", data: {} })).status, 403);
  assert.equal((await call(scoped, `/resources/${agentB}`, "DELETE")).status, 403);
  assert.equal((await call(scoped, "/resources", "POST", { kind: "tool", name: "t", data: {} })).status, 403);
});

test("不限定 Agent 的编辑者 Key 保留文档承诺的能力：外部系统可以审批（docs/API.md）", async () => {
  const r = await call(full, "/actions/act_b/decision", "POST", { approved: false, reason: "外部系统拒绝" });
  assert.notEqual(r.status, 403, JSON.stringify(r.body));
});

test("限定 Agent 的 Key：别的 Agent 的会话 / 运行看不到也动不了；不能把 A 的运行接到 B 的会话上", async () => {
  assert.equal((await call(scoped, "/sessions/s_a")).status, 200);
  assert.equal((await call(scoped, "/sessions/s_b")).status, 404);
  assert.equal((await call(scoped, "/runs/run_b")).status, 404);
  assert.equal((await call(scoped, "/sessions/s_b/runs", "POST", { input: "hi" })).status, 404);
  assert.equal((await call(scoped, "/sessions", "POST", { agentId: agentB })).status, 403);
  const cross = await call(scoped, `/agents/${agentA}/runs`, "POST", { input: "hi", sessionId: "s_b" });
  assert.ok(cross.status === 404 || cross.status === 403, JSON.stringify(cross));
  const listed = await call(scoped, "/sessions");
  if (listed.status === 200 && Array.isArray(listed.body)) assert.ok(listed.body.every((s: any) => s.agentId === agentA));
});

test("无效的 Bearer kumi_… 不能走到建工作空间（401，不是 500）", async () => {
  assert.equal((await call("kumi_not-a-real-key", "/workspaces", "POST", { name: "x" })).status, 401);
});

test("新建 API Key 的有效期：不传默认 90 天（与界面推荐一致）；显式 null 才长期有效；传天数按天数", async () => {
  const { insertRow } = await import("./helpers/db.ts");
  const { sha } = await import("../server/store");
  await insertRow("auth_sessions", { token: sha("tok_u_key"), userId: "u_key", expiresAt: Date.now() + 3600_000 });
  const create = async (body: Record<string, unknown>) => {
    const r = await fetch(base + "/api/api-keys", {
      method: "POST",
      headers: { cookie: "kumi_session=tok_u_key", origin: base, "x-workspace-id": "ws_key", "content-type": "application/json" },
      body: JSON.stringify({ name: "CI", ...body }),
    });
    assert.equal(r.status, 201);
    return (await r.json()).record as { expiresAt: number | null };
  };
  const DAY = 86400000;
  const near = (v: number | null, days: number) => assert.ok(v !== null && Math.abs(v - (Date.now() + days * DAY)) < 60_000, `expiresAt=${v}`);
  near((await create({})).expiresAt, 90);
  assert.equal((await create({ expiresInDays: null })).expiresAt, null);
  near((await create({ expiresInDays: 30 })).expiresAt, 30);
});
