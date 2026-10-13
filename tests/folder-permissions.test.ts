/**
 * 资产都能放进目录、按目录管理权限（docs/superpowers/specs/2026-10-07-folder-permissions-design.md）：
 * 跟随目录（移进目录自己私有）、移动对权限的影响（dryRun）、在目录里新建默认跟随、目录里有不能进回收站的资产时不能删目录、
 * 分享信息带继承说明、Agent 运行不受目录权限影响、所有者角色仍能管理配置类、不能放进目录的类型。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows } from "./helpers/db.ts";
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
  return `kumi_session=tok_${userId}`;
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
    temperature: 0.3, starters: [], promptTemplates: [], status: "draft", ...extra,
  }) as any;

let folderId = "";
let hiddenToolId = "";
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
  hiddenToolId = t.id;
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
  // 工具在技能里管、资产库不列（附录 A-1 / A-24）：用户看不到也移不出，不能因为它删不了目录——移回根目录、不删
  assert.ok(!tools.some((x: any) => x.id === hiddenToolId), "资产库目录列表里不列工具");
  assert.equal((await call(ALICE, `/assets/${folderId}`, "DELETE")).status, 200);
  assert.equal((await call(ALICE, `/resources/${hiddenToolId}`)).status, 200, "目录里的工具没被删");
  const tool = await repo.getAsset(alice, hiddenToolId, { withData: false });
  assert.equal(tool.parentId, null, "移回根目录");
  assert.ok(!tool.deletedAt, "不进回收站");
});

test("Agent 运行时加载它绑定的工具不受目录权限影响（工具在别人看不到的目录里也照常编译）", async () => {
  const f = await call(ALICE, "/assets/folders", "POST", { name: "私有工具" });
  const tool = await addResource(alice, "tool", "私有工具", { description: "", type: "http", url: "https://example.com/x", method: "GET", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
  await call(ALICE, `/assets/${tool.id}`, "PATCH", { parentId: f.body.id });
  assert.equal((await call(BOB, `/resources/${tool.id}`)).status, 404, "Bob 看不到这个工具");
  const a = await addResource(alice, "agent", "用私有工具的 Agent", agentData({ toolIds: [tool.id] }));
  const bob = { workspaceId: ws, userId: "u_fp_bob", role: "editor" as const, trusted: true }; // 与运行时（wiring.ts）相同
  await insertRow("sessions", { id: "s_fp_run", workspaceId: ws, agentId: a.id, name: "s", createdAt: now(), updatedAt: now() });
  const { compileTools } = await import("../server/engine/tools");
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

// ---------- 终审修复（评审 C1、I1–I5、M1–M4） ----------
const bobCtx = { workspaceId: ws, userId: "u_fp_bob", role: "editor" as const };
const carolCtx = { workspaceId: ws, userId: "u_fp_carol", role: "editor" as const };
const toolData = (url = "https://example.com/r") => ({ description: "", type: "http", url, method: "GET", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });

test("C1：彻底删除（?purge=1）一个正常目录，里面有能删但不能进回收站的资产时同样拦下，不会连带删掉被引用的工具", async () => {
  const f = await repo.createAsset(owner, "folder", "C1 目录", {});
  const tool = await addResource(owner, "tool", "C1 工具", toolData());
  assert.equal((await call(OWNER, `/assets/${tool.id}`, "PATCH", { parentId: f.id, sharing: "keep" })).status, 200);
  const agent = await addResource(owner, "agent", "C1 Agent", agentData({ toolIds: [tool.id] }));
  assert.equal((await call(OWNER, `/assets/${agent.id}`, "PATCH", { parentId: f.id, sharing: "keep" })).status, 200);
  const del = await call(OWNER, `/assets/${f.id}?purge=1`, "DELETE");
  assert.equal(del.status, 409, JSON.stringify(del.body));
  assert.equal((await call(OWNER, `/resources/${agent.id}`)).status, 200, "Agent 还在");
  // 工具资产库不列（在技能里管）：不拦删除，移回根目录、不删（附录 A-1 / A-24）
  assert.equal((await call(OWNER, `/assets/${agent.id}`, "PATCH", { parentId: null, sharing: "keep" })).status, 200);
  assert.equal((await call(OWNER, `/assets/${f.id}?purge=1`, "DELETE")).status, 200);
  assert.equal((await call(OWNER, `/resources/${tool.id}`)).status, 200, "工具还在");
  assert.equal((await repo.getAsset(owner, tool.id, { withData: false })).parentId, null, "工具移回根目录");
});

test("M3：保留期清理（系统身份）彻底删除回收站里的目录时，混进去的 Agent 移回根目录、不删；移动在锁内复查目标目录", async () => {
  const f = await repo.createAsset(alice, "folder", "M3 目录", {});
  const a = await addResource(alice, "agent", "M3 Agent", agentData());
  await call(ALICE, `/assets/${a.id}`, "PATCH", { parentId: f.id });
  // 模拟并发：目录在 Agent 移进去之后被移进回收站
  await updateRows("assets", { id: f.id }, { deletedAt: Date.now() - 31 * 86_400_000 });
  await repo.purgeAsset({ workspaceId: ws, userId: "", role: "owner", system: true } as any, f.id);
  const back = await repo.getAsset(alice, a.id, { withData: false });
  assert.equal(back.parentId, null, "移回根目录");
  const { moveSubtree } = await import("../server/assets/paths");
  const { transaction } = await import("../server/store");
  const g = await repo.createAsset(alice, "folder", "M3 已删目录", {});
  await updateRows("assets", { id: g.id }, { deletedAt: Date.now() });
  await assert.rejects(transaction(() => moveSubtree(ws, a.id, g.id)), (e: any) => e.status === 404);
});

test("I5：目录里别人的应用（只有作者能删）不阻止删目录，移回根目录", async () => {
  const f = await repo.createAsset(alice, "folder", "I5 目录", {}, { visibility: "edit" });
  const app = await repo.createAsset(bobCtx, "app", "Bob 的应用", { format: "app", unpublishedAt: 1 }, { visibility: "view" });
  await call(BOB, `/assets/${app.id}`, "PATCH", { parentId: f.id, sharing: "keep" });
  assert.equal((await call(ALICE, `/assets/${f.id}`, "DELETE")).status, 200);
  assert.equal((await repo.getAsset(bobCtx, app.id, { withData: false })).parentId, null);
});

test("I3：分享信息只说出调用者看得到的目录；看不到的不给名字和授权的人", async () => {
  const f = await repo.createAsset(alice, "folder", "Alice 的秘密目录", {});
  await call(ALICE, `/assets/${f.id}/sharing`, "PUT", { grants: [{ userId: "u_fp_bob", permission: "view" }] });
  const a = await call(ALICE, "/resources", "POST", { kind: "agent", name: "I3 Agent", data: agentData() });
  await call(ALICE, `/assets/${a.body.id}`, "PATCH", { parentId: f.id });
  const s = await call(OWNER, `/assets/${a.body.id}/sharing`);
  assert.equal(s.status, 200);
  assert.equal(s.body.inherited.folder, null);
  assert.equal(s.body.inherited.hidden, true);
  assert.deepEqual(s.body.inherited.grants, []);
  assert.ok(!JSON.stringify(s.body).includes("秘密目录"));
  const mine = await call(ALICE, `/assets/${a.body.id}/sharing`);
  assert.equal(mine.body.inherited.folder.name, "Alice 的秘密目录");
  assert.equal(mine.body.inherited.hidden, false);
});

test("I4：从只给某些人的目录移走（全体成员都是不可见），逐人算出会失去访问的人，需要确认", async () => {
  const a1 = await repo.createAsset(alice, "folder", "I4 销售组", {});
  await call(ALICE, `/assets/${a1.id}/sharing`, "PUT", { grants: [{ userId: "u_fp_bob", permission: "edit" }] });
  const b1 = await repo.createAsset(alice, "folder", "I4 客服组", {});
  await call(ALICE, `/assets/${b1.id}/sharing`, "PUT", { grants: [{ userId: "u_fp_carol", permission: "edit" }] });
  const p = await repo.createAsset(alice, "page", "I4 页面", { content: "x" }, { parentId: a1.id });
  const toB = await call(ALICE, `/assets/${p.id}`, "PATCH", { parentId: b1.id, dryRun: true });
  assert.equal(toB.body.effectiveBefore, "private");
  assert.equal(toB.body.effectiveAfter, "private");
  assert.equal(toB.body.narrows, true);
  assert.equal(toB.body.losingCount, 1);
  assert.deepEqual(toB.body.losing.map((l: any) => [l.userId, l.before, l.after]), [["u_fp_bob", "edit", "none"]]);
  const toRoot = await call(ALICE, `/assets/${p.id}`, "PATCH", { parentId: null, dryRun: true });
  assert.equal(toRoot.body.narrows, true, "页面默认私有：移到根目录后 Bob 失去访问");
});

test("I1：Agent 绑定的技能被移进别人看不到的目录，别人改这个 Agent 时绑定保留；新加看不到的仍然拒绝", async () => {
  const f = await repo.createAsset(alice, "folder", "I1 私有目录", {});
  const s1 = await addResource(alice, "tool", "I1 工具", toolData("https://example.com/i1"));
  const s2 = await addResource(alice, "tool", "I1 工具 2", toolData("https://example.com/i1b"));
  const ag = await call(ALICE, "/resources", "POST", { kind: "agent", name: "I1 团队 Agent", data: agentData({ toolIds: [s1.id] }) });
  await call(ALICE, `/assets/${s1.id}`, "PATCH", { parentId: f.id });
  await call(ALICE, `/assets/${s2.id}`, "PATCH", { parentId: f.id });
  const got = await call(BOB, `/resources/${ag.body.id}`);
  assert.deepEqual(got.body.hiddenRefs, [s1.id]);
  assert.ok((await call(BOB, "/bootstrap")).body.resources.find((r: any) => r.id === ag.body.id).hiddenRefs.includes(s1.id));
  const put = await call(BOB, `/resources/${ag.body.id}`, "PUT", { kind: "agent", name: "I1 团队 Agent", data: agentData({ toolIds: [s1.id], prompt: "改过" }) });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body.data.toolIds, [s1.id]);
  const add = await call(BOB, `/resources/${ag.body.id}`, "PUT", { kind: "agent", name: "I1 团队 Agent", data: agentData({ toolIds: [s1.id, s2.id] }) });
  assert.equal(add.status, 404, "新加看不到的工具不行");
});

test("I2：应用跟随目录时标为 folder（不是「仅自己可见」）", async () => {
  const f = await repo.createAsset(alice, "folder", "I2 目录", {}, { visibility: "view" });
  const app = await repo.createAsset(alice, "app", "I2 应用", { format: "app", unpublishedAt: 1 }, { visibility: "view" });
  await call(ALICE, `/assets/${app.id}`, "PATCH", { parentId: f.id });
  const r = await call(CAROL, `/resources/${app.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.visibility, "folder");
});

test("M2：移动预览与真正移动的检查一致——移进自己的子目录、非作者移动应用都在预览时就拒绝", async () => {
  const outer = await repo.createAsset(alice, "folder", "M2 外层", {});
  const inner = await repo.createAsset(alice, "folder", "M2 内层", {}, { parentId: outer.id });
  assert.equal((await call(ALICE, `/assets/${outer.id}`, "PATCH", { parentId: inner.id, dryRun: true })).status, 400);
  const f = await repo.createAsset(alice, "folder", "M2 目录", {});
  await call(ALICE, `/assets/${f.id}/sharing`, "PUT", { grants: [{ userId: "u_fp_carol", permission: "manage" }] });
  const app = await repo.createAsset(alice, "app", "M2 应用", { format: "app", unpublishedAt: 1 }, { parentId: f.id });
  assert.equal((await call(CAROL, `/assets/${app.id}`, "PATCH", { parentId: null, dryRun: true })).status, 403);
});
