/**
 * K-23（方案 A）：新增「成员」角色——能发起会话、运行看得到的 Agent、查看共享给自己的资产、整理与分享自己的产出；
 * 不能新建或修改 Agent、技能、工具、MCP、系统集成、模型连接等配置，不能发起评估，不能管理成员与设置。
 * 角色顺序：所有者 > 编辑者 > 成员 > 查看者。邀请、改角色、API Key 都支持它。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("member_role_access");
await import("../server/assets/hooks");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, createApiKey, contextForApiKey, requireEdit, requireRun } = await import("../server/store");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const ws = "ws_mrole";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_m_owner", name: "M" });
const member = await addMember(ws, "u_m_member", "member" as any);
await addMember(ws, "u_m_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_m_owner");
const MEMBER = await cookieOf("u_m_member");
const VIEWER = await cookieOf("u_m_viewer");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, "x-workspace-id": ws, cookie }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};
const agentId = await addAgent(owner, "周报助手");
// 成员只能用已发布的 Agent（草稿要编辑权限，review-a 的发布规范）：这里的场景用已发布的
{
  const { updateResource } = await import("../server/store");
  const { defaultAgent } = await import("../shared/types");
  await updateResource({ ...owner, role: "owner" }, agentId, "周报助手", { ...defaultAgent, providerId: "demo", status: "ready" });
}
// 编辑权限对全员开放的 Agent：成员也只能查看（配置类按角色封顶）
await call(OWNER, `/assets/${agentId}/sharing`, "PUT", { visibility: "edit" });

test("权限函数：requireRun 只挡查看者；requireEdit 挡成员与查看者", () => {
  assert.doesNotThrow(() => requireRun({ workspaceId: ws, userId: "x", role: "member" }));
  assert.throws(() => requireRun({ workspaceId: ws, userId: "x", role: "viewer" }), (e: any) => e.status === 403);
  assert.throws(() => requireEdit({ workspaceId: ws, userId: "x", role: "member" }), (e: any) => e.status === 403 && /成员/.test(e.message));
  assert.doesNotThrow(() => requireEdit({ workspaceId: ws, userId: "x", role: "editor" }));
});

test("成员：能发起会话并运行 Agent；查看者不能", async () => {
  const s = await call(MEMBER, "/sessions", "POST", { agentId });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const sid = s.body.id ?? s.body.session?.id;
  const r = await call(MEMBER, `/sessions/${sid}/runs`, "POST", { input: "你好" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  for (let i = 0; i < 200; i++) {
    const d = await call(MEMBER, `/sessions/${sid}`);
    if (!d.body.session.activeRun) break;
    await new Promise((res) => setTimeout(res, 25));
  }
  assert.equal((await call(VIEWER, "/sessions", "POST", { agentId })).status, 403);
});

test("成员：不能新建或修改配置（Agent、模型连接、技能），不能发起评估；Agent 权限封顶为查看", async () => {
  const agent = await call(MEMBER, `/resources/${agentId}`);
  assert.equal(agent.status, 200);
  assert.equal(agent.body.permission, "view", "全员可编辑的 Agent，成员也只能查看");
  assert.equal((await call(MEMBER, "/resources", "POST", { kind: "agent", name: "我的 Agent", data: {} })).status, 403);
  assert.equal((await call(MEMBER, `/resources/${agentId}`, "PUT", { name: "改名" })).status, 403);
  assert.equal((await call(MEMBER, "/resources", "POST", { kind: "provider", name: "p", data: { protocol: "openai", baseUrl: "https://x.example.com/v1", model: "m" }, secret: "k" })).status, 403);
  assert.equal((await call(MEMBER, "/evals/runs", "POST", { kind: "records", agentId })).status, 403);
  assert.equal((await call(MEMBER, "/members")).status, 403);
});

test("成员：能整理自己的产出（建目录）；成员名下的 Agent 也只能查看", async () => {
  const f = await call(MEMBER, "/assets/folders", "POST", { name: "我的产出" });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  const repo = await import("../server/assets/repo");
  const mine = await repo.createAsset({ ...owner }, "agent", "成员名下的 Agent", { providerId: "demo" }, { ownerId: "u_m_member" });
  assert.equal((await call(MEMBER, `/resources/${mine.id}`)).body.permission, "view");
  void member;
});

test("邀请、改角色、API Key 支持成员；Key 的有效角色不高于成员当前角色", async () => {
  const inv = await call(OWNER, "/members", "POST", { email: "m2@example.com", role: "member" });
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  assert.equal(inv.body.invite.role, "member");
  assert.equal((await call(OWNER, "/members/u_m_viewer", "PATCH", { role: "member" })).status, 200);
  assert.equal((await findRow("memberships", { workspaceId: ws, userId: "u_m_viewer" })).role, "member");
  const k = await call(OWNER, "/api-keys", "POST", { name: "坐席", role: "member" });
  assert.ok(k.status === 200 || k.status === 201, JSON.stringify(k.body));
  assert.equal((await contextForApiKey(k.body.key))!.role, "member");
  const { key } = await createApiKey({ workspaceId: ws, userId: "u_m_member", role: "owner" }, "旧 Key", "editor", [], null);
  assert.equal((await contextForApiKey(key))!.role, "member", "编辑者 Key 在成员手里降为成员");
  await call(OWNER, "/members/u_m_viewer", "PATCH", { role: "viewer" });
});

test("被拒文案按实际角色写（稳定性反馈 M8：查看者新建场景被拒却写「你是成员」）", async () => {
  const { createScenario } = await import("../server/ontology/defs.ts");
  const viewerCtx = { workspaceId: ws, userId: "u_m_viewer", role: "viewer" as const };
  const memberCtx = { workspaceId: ws, userId: "u_m_member", role: "member" as const };
  await assert.rejects(createScenario(viewerCtx, { name: "看者场景", slug: "viewer_s" }), (e: any) => e.status === 403 && /你是查看者/.test(e.message) && !/成员/.test(e.message));
  await assert.rejects(createScenario(memberCtx, { name: "成员场景", slug: "member_s" }), (e: any) => e.status === 403 && /你是成员/.test(e.message));
  // 守护：服务端不再有「把查看者和成员合并判断、却只写一种角色」的拒绝文案
  const { readFileSync, readdirSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : f.endsWith(".ts") ? [join(dir, f)] : []));
  const bad = walk("server").flatMap((f) =>
    readFileSync(f, "utf8")
      .split("\n")
      .map((line, i) => ({ f, i: i + 1, line }))
      .filter(({ line }) => /"viewer"/.test(line) && /"member"/.test(line) && /你是(成员|查看者)/.test(line)),
  );
  assert.deepEqual(bad.map((b) => `${b.f}:${b.i}`), []);
});
