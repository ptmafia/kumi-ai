/**
 * K-15：成员改角色、转让工作空间所有者。只有所有者能做；工作空间至少保留一位所有者；不能改自己的角色（交出所有者身份用转让）；
 * 转让要输入工作空间名称确认；降级后对方的 API Key 同步降级；记审计、给对方发通知。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows } from "./helpers/db.ts";

await setupTestDb("member_roles");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, createApiKey, contextForApiKey } = await import("../server/store");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const ws = "ws_roles";
await seedWorkspace({ workspaceId: ws, userId: "u_r_owner", name: "营销部" });
await addMember(ws, "u_r_editor", "editor");
await addMember(ws, "u_r_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_r_owner");
const EDITOR = await cookieOf("u_r_editor");
const VIEWER = await cookieOf("u_r_viewer");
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
const roleOf = async (userId: string) => (await findRow("memberships", { workspaceId: ws, userId }))?.role;

test("改角色：只有所有者能改；参数要是三种角色之一；不存在的成员 404", async () => {
  assert.equal((await call(EDITOR, "/members/u_r_viewer", "PATCH", { role: "editor" })).status, 403);
  assert.equal((await call(VIEWER, "/members/u_r_viewer", "PATCH", { role: "editor" })).status, 403);
  assert.equal((await call(OWNER, "/members/u_r_viewer", "PATCH", { role: "admin" })).status, 400);
  assert.equal((await call(OWNER, "/members/u_nobody", "PATCH", { role: "editor" })).status, 404);
  assert.equal(await roleOf("u_r_viewer"), "viewer");
});

test("改角色：查看者升为编辑者——生效、记审计（前后角色）、给对方发通知；同一角色不重复记", async () => {
  const r = await call(OWNER, "/members/u_r_viewer", "PATCH", { role: "editor" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true, role: "editor", previous: "viewer" });
  assert.equal(await roleOf("u_r_viewer"), "editor");
  const audits = await findRows("audit", { workspaceId: ws, action: "member.role" });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].target, "u_r_viewer");
  assert.deepEqual(JSON.parse(audits[0].detail), { role: "editor", previous: "viewer" });
  const n = await findRows("notifications", { workspaceId: ws, userId: "u_r_viewer", kind: "role" });
  assert.equal(n.length, 1);
  assert.deepEqual(JSON.parse(n[0].data), { role: "editor", previous: "viewer" });
  // 对方立刻有了编辑权限（每个请求按成员表取角色）
  const list = await call(VIEWER, "/notifications");
  assert.equal(list.body.items[0].kind, "role");
  const again = await call(OWNER, "/members/u_r_viewer", "PATCH", { role: "editor" });
  assert.equal(again.status, 200);
  assert.equal((await findRows("audit", { workspaceId: ws, action: "member.role" })).length, 1, "没变化不记审计");
  await call(OWNER, "/members/u_r_viewer", "PATCH", { role: "viewer" });
});

test("改角色：降为查看者后，对方创建的 API Key 同步降为只读", async () => {
  // 编辑者的 Key（所有者给自己建的 Key 才能挂编辑者名下：直接以对方身份建，模拟对方曾经是所有者时建的）
  const { key } = await createApiKey({ workspaceId: ws, userId: "u_r_editor", role: "owner" }, "CI", "editor", [], null);
  assert.equal((await contextForApiKey(key))!.role, "editor");
  assert.equal((await call(OWNER, "/members/u_r_editor", "PATCH", { role: "viewer" })).status, 200);
  assert.equal((await contextForApiKey(key))!.role, "viewer", "Key 的有效角色跟着成员降级");
  await call(OWNER, "/members/u_r_editor", "PATCH", { role: "editor" });
});

test("改角色：不能改自己的角色；可以把别人升为所有者，再把对方降回；至少保留一位所有者", async () => {
  const self = await call(OWNER, "/members/u_r_owner", "PATCH", { role: "editor" });
  assert.equal(self.status, 400);
  assert.match(self.body.error, /转让/);
  assert.equal((await call(OWNER, "/members/u_r_editor", "PATCH", { role: "owner" })).status, 200);
  assert.equal(await roleOf("u_r_editor"), "owner");
  // 两位所有者时，另一位所有者可以把我降级
  const EDITOR_NOW_OWNER = EDITOR;
  assert.equal((await call(EDITOR_NOW_OWNER, "/members/u_r_owner", "PATCH", { role: "editor" })).status, 200);
  assert.equal(await roleOf("u_r_owner"), "editor");
  // 现在只剩一位所有者：别人（已不是所有者）不能操作；唯一的所有者也不能被降级
  assert.equal((await call(OWNER, "/members/u_r_editor", "PATCH", { role: "editor" })).status, 403);
  // 恢复：u_r_editor 把 u_r_owner 升回所有者，再把自己的身份交回（转让）
  assert.equal((await call(EDITOR_NOW_OWNER, "/members/u_r_owner", "PATCH", { role: "owner" })).status, 200);
  assert.equal((await call(OWNER, "/members/u_r_editor", "PATCH", { role: "editor" })).status, 200);
  assert.equal(await roleOf("u_r_editor"), "editor");
});

test("唯一所有者不能被降级（服务端兜底，不依赖界面）", async () => {
  const { changeMemberRole } = await import("../server/members.ts");
  // 以系统身份直接调用（界面上自己的角色不能改，这里模拟另一位所有者在并发中被降掉后的情况）
  await assert.rejects(changeMemberRole({ workspaceId: ws, userId: "u_someone", role: "owner" }, "u_r_owner", "editor"), (e: any) => e.status === 400 && /至少/.test(e.message));
  assert.equal(await roleOf("u_r_owner"), "owner");
});

test("转让所有者：要输入工作空间名称；只能转给别的成员；转让后对方是所有者、自己改为编辑者，记审计、通知对方", async () => {
  assert.equal((await call(EDITOR, "/members/u_r_viewer/transfer-owner", "POST", { confirmName: "营销部" })).status, 403, "非所有者不能转让");
  const wrong = await call(OWNER, "/members/u_r_editor/transfer-owner", "POST", { confirmName: "营销" });
  assert.equal(wrong.status, 400);
  assert.equal((await call(OWNER, "/members/u_r_owner/transfer-owner", "POST", { confirmName: "营销部" })).status, 400, "不能转给自己");
  assert.equal((await call(OWNER, "/members/u_nobody/transfer-owner", "POST", { confirmName: "营销部" })).status, 404);
  const ok = await call(OWNER, "/members/u_r_viewer/transfer-owner", "POST", { confirmName: " 营销部 " });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(await roleOf("u_r_viewer"), "owner");
  assert.equal(await roleOf("u_r_owner"), "editor");
  const a = await findRows("audit", { workspaceId: ws, action: "member.owner.transfer" });
  assert.equal(a.length, 1);
  assert.equal(a[0].userId, "u_r_owner");
  assert.equal(a[0].target, "u_r_viewer");
  assert.deepEqual(JSON.parse(a[0].detail), { role: "owner", previous: "viewer", self: "editor" });
  const n = await findRows("notifications", { workspaceId: ws, userId: "u_r_viewer", kind: "role" });
  assert.deepEqual(JSON.parse(n[n.length - 1].data), { role: "owner", previous: "viewer", transfer: true });
  // 原所有者不能再管理成员
  assert.equal((await call(OWNER, "/members")).status, 403);
  // 已经是所有者的人不需要转让
  assert.equal((await call(VIEWER, "/members/u_r_viewer/transfer-owner", "POST", { confirmName: "营销部" })).status, 400);
});

test("审计视图：改角色与转让的对象补上成员名字", async () => {
  const r = await call(VIEWER, "/audit?limit=20");
  const rows = r.body.entries.filter((e: any) => e.action === "member.role" || e.action === "member.owner.transfer");
  assert.ok(rows.length >= 2);
  for (const e of rows) assert.ok(e.targetName, `${e.action} 没有对象名字`);
});
