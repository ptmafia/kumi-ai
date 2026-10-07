/**
 * 资产都能放进目录、按目录管理权限（docs/superpowers/specs/2026-10-07-folder-permissions-design.md）：
 * 跟随目录（移进目录自己私有）、移动对权限的影响（dryRun）、在目录里新建默认跟随、目录里有不能进回收站的资产时不能删目录、
 * 分享信息带继承说明、Agent 运行不受目录权限影响、所有者角色仍能管理配置类、不能放进目录的类型。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
const now = () => Date.now();

await setupTestDb("folder-permissions");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});
const { addResource, sha } = await import("../server/store");
const repo = await import("../server/assets/repo");

const ws = "ws_fp";
await seedWorkspace({ workspaceId: ws, userId: "u_fp_owner", name: "F" });
const owner = { workspaceId: ws, userId: "u_fp_owner", role: "owner" as const };
const alice = await addMember(ws, "u_fp_alice", "editor");
await addMember(ws, "u_fp_bob", "editor");
await addMember(ws, "u_fp_carol", "editor");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `pi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_fp_owner");
const ALICE = await cookieOf("u_fp_alice");
const BOB = await cookieOf("u_fp_bob");
const CAROL = await cookieOf("u_fp_carol");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};
const agentData = (extra: any = {}) =>
  ({
    description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [],
    memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: false, maxTurns: 4, maxTokens: 512,
    timeoutSeconds: 60, approvalTimeoutSeconds: 60, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
    temperature: 0.3, starters: [], promptTemplates: [], status: "ready", ...extra,
  }) as any;

let folderId = "";
let agentId = "";
test("移动的影响（dryRun）：Agent 默认全员可编辑，移进私有目录会收窄；保持现有分享不收窄；不实际移动", async () => {
  const f = await call(ALICE, "/assets/folders", "POST", { name: "销售组" });
  folderId = f.body.id;
  const a = await call(ALICE, "/resources", "POST", { kind: "agent", name: "销售助手", data: agentData() });
  agentId = a.body.id;
  const follow = await call(ALICE, `/assets/${agentId}`, "PATCH", { parentId: folderId, dryRun: true });
  assert.equal(follow.status, 200, JSON.stringify(follow.body));
  assert.equal(follow.body.from, "edit");
  assert.equal(follow.body.to, "private");
  assert.equal(follow.body.effectiveAfter, "private");
  assert.equal(follow.body.narrows, true);
  assert.equal(follow.body.folder.name, "销售组");
  const keep = await call(ALICE, `/assets/${agentId}`, "PATCH", { parentId: folderId, sharing: "keep", dryRun: true });
  assert.equal(keep.body.narrows, false);
  assert.equal((await call(ALICE, `/assets/${agentId}`)).body.asset.parentId, null, "dryRun 不移动");
  assert.equal((await call(BOB, `/resources/${agentId}`)).status, 200, "移动前全员可见");
});

test("跟随目录：Agent 移进目录后只有目录给到的人能看、能改、能用；目录授权给谁就是谁", async () => {
  const moved = await call(ALICE, `/assets/${agentId}`, "PATCH", { parentId: folderId });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.visibility ?? moved.body.asset?.visibility ?? (await call(ALICE, `/assets/${agentId}`)).body.asset.visibility, "private");
  assert.equal((await call(BOB, `/resources/${agentId}`)).status, 404, "目录没给 Bob");
  assert.ok(!(await call(BOB, "/bootstrap")).body.resources.some((r: any) => r.id === agentId));
  assert.equal((await call(BOB, "/sessions", "POST", { agentId })).status, 404, "用不了这个 Agent");
  // 只在目录上设权限：给 Bob 可编辑
  assert.equal((await call(ALICE, `/assets/${folderId}/sharing`, "PUT", { grants: [{ userId: "u_fp_bob", permission: "edit" }] })).status, 200);
  const r = await call(BOB, `/resources/${agentId}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.permission, "edit");
  assert.equal((await call(BOB, "/sessions", "POST", { agentId })).status, 201, "目录给了就能用");
  assert.equal((await call(CAROL, `/resources/${agentId}`)).status, 404, "没给的人仍然看不到");
  // 资产库列表：显示「跟随目录」
  const list = await call(ALICE, `/assets?parentId=${folderId}`);
  assert.equal(list.body.items.find((x: any) => x.id === agentId).exposure, "folder");
});

test("分享信息带继承说明：所在目录、目录链给全体成员的权限、目录上的人", async () => {
  const s = await call(ALICE, `/assets/${agentId}/sharing`);
  assert.equal(s.body.visibility, "private");
  assert.equal(s.body.inherited.folder.id, folderId);
  assert.equal(s.body.inherited.visibility, "private");
  const who = Object.fromEntries(s.body.inherited.grants.map((g: any) => [g.userId, g.permission]));
  assert.equal(who.u_fp_alice, "manage", "目录所有者");
  assert.equal(who.u_fp_bob, "edit");
  assert.equal((await call(ALICE, `/assets/${folderId}/sharing`)).body.inherited, null, "根目录下的没有继承");
});

test("单独授权叠加在目录之上；保持现有分享移动时不改可见性", async () => {
  const skill = await call(ALICE, "/assets/folders", "POST", { name: "公开目录" });
  await call(ALICE, `/assets/${skill.body.id}/sharing`, "PUT", { visibility: "view" });
  const t = await addResource(alice, "tool", "查询订单", { description: "", type: "http", url: "https://example.com/orders", method: "GET", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
  const impact = await call(ALICE, `/assets/${t.id}`, "PATCH", { parentId: skill.body.id, dryRun: true });
  assert.equal(impact.body.narrows, false, "工具默认全员可查看，目录也是全员可查看");
  await call(ALICE, `/assets/${t.id}`, "PATCH", { parentId: folderId, sharing: "keep" });
  assert.equal((await call(ALICE, `/assets/${t.id}/sharing`)).body.visibility, "view", "keep 不改");
  assert.equal((await call(CAROL, `/resources/${t.id}`)).status, 200, "自己仍然全员可查看");
});

test("在目录里新建默认跟随目录；移出到根目录恢复类型默认", async () => {
  const p = await repo.createAsset(alice, "page", "目录里的页面", { content: "<p>x</p>" }, { parentId: folderId });
  assert.equal(p.visibility, "private");
  assert.equal((await call(BOB, `/assets/${p.id}`)).status, 200, "目录给了 Bob");
  const out = await call(ALICE, `/assets/${agentId}`, "PATCH", { parentId: null, dryRun: true });
  assert.equal(out.body.to, "edit", "Agent 的默认是全员可编辑");
  assert.equal(out.body.widens, true);
  await call(ALICE, `/assets/${agentId}`, "PATCH", { parentId: null });
  assert.equal((await call(CAROL, `/resources/${agentId}`)).status, 200, "回到根目录后全员可见");
});

test("目录里有 Agent 等不能进回收站的资产：目录不能删；移出后可以", async () => {
  await call(ALICE, `/assets/${agentId}`, "PATCH", { parentId: folderId });
  const del = await call(ALICE, `/assets/${folderId}`, "DELETE");
  assert.equal(del.status, 409);
  assert.match(del.body.error, /不能进回收站/);
  assert.equal((await call(ALICE, `/resources/${agentId}`)).status, 200, "Agent 还在");
  const tools = (await call(ALICE, `/assets?parentId=${folderId}`)).body.items.filter((x: any) => !["page", "folder"].includes(x.kind));
  for (const x of tools) await call(ALICE, `/assets/${x.id}`, "PATCH", { parentId: null });
  assert.equal((await call(ALICE, `/assets/${folderId}`, "DELETE")).status, 200);
});

test("Agent 运行时加载它绑定的工具不受目录权限影响（工具在别人看不到的目录里也照常编译）", async () => {
  const f = await call(ALICE, "/assets/folders", "POST", { name: "私有工具" });
  const tool = await addResource(alice, "tool", "私有工具", { description: "", type: "http", url: "https://example.com/x", method: "GET", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
  await call(ALICE, `/assets/${tool.id}`, "PATCH", { parentId: f.body.id });
  assert.equal((await call(BOB, `/resources/${tool.id}`)).status, 404, "Bob 看不到这个工具");
  const a = await addResource(alice, "agent", "用私有工具的 Agent", agentData({ toolIds: [tool.id] }));
  const bob = { workspaceId: ws, userId: "u_fp_bob", role: "editor" as const, trusted: true }; // 与运行时（wiring.ts）相同
  await insertRow("sessions", { id: "s_fp_run", workspaceId: ws, agentId: a.id, name: "s", createdAt: now(), updatedAt: now() });
  const { compileTools } = await import("../server/studio/tools");
  const tc: any = { ctx: bob, agentId: a.id, runId: "r", sessionId: "s_fp_run", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [a.id], mcpServers: [], mcpConnections: [] };
  const names = (await compileTools(tc)).map((t) => t.name);
  assert.ok(names.includes("tool_" + tool.id.slice(-12)), "绑定的工具照常可用");
});

test("所有者角色：配置类资产放在别人的私有目录里也能管理；模型连接、记忆不能放进目录", async () => {
  const f = await call(ALICE, "/assets/folders", "POST", { name: "Alice 的私有目录" });
  const a = await call(ALICE, "/resources", "POST", { kind: "agent", name: "藏起来的 Agent", data: agentData() });
  await call(ALICE, `/assets/${a.body.id}`, "PATCH", { parentId: f.body.id });
  const r = await call(OWNER, `/resources/${a.body.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.permission, "manage");
  const provider = await addResource(owner, "provider", "模型", { protocol: "openai", baseUrl: "https://api.example.com/v1", model: "m" }, "sk-x");
  assert.equal((await call(OWNER, `/assets/${provider.id}`, "PATCH", { parentId: f.body.id })).status, 400);
  const mem = await addResource(owner, "memory", "记忆", { scope: "workspace", content: "x", enabled: true });
  assert.equal((await call(OWNER, `/assets/${mem.id}`, "PATCH", { parentId: f.body.id })).status, 400);
});
