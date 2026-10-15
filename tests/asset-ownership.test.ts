/**
 * 资产治理（docs/superpowers/specs/2026-10-07-asset-governance-design.md §4–§7、§9.5）：
 * 所有权转移、移出成员时交接、API Key 跟着成员资格走、通知、删除 Agent 的竞态、引用提示不泄露。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, findRow } from "./helpers/db.ts";

await setupTestDb("asset-ownership");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource, contextForApiKey } = await import("../server/store") as any;
/** 直接插一把属于某个成员的 Key（createApiKey 只能由所有者为自己建） */
const keyFor = async (userId: string, role = "editor") => {
  const token = "kumi_test_" + userId + "_" + Math.random().toString(36).slice(2);
  await insertRow("api_keys", { id: "key_" + Math.random().toString(36).slice(2), workspaceId: ws, userId, name: "k", hash: sha(token), role, agentIds: "[]", createdAt: Date.now(), lastUsedAt: null, expiresAt: null, revokedAt: null });
  return token;
};
const repo = await import("../server/assets/repo");
const { transferAsset, removeMember, handoverSummary } = await import("../server/assets/ownership");
const { defaultAgent } = await import("../shared/types");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_own";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_own_owner", name: "Own" });
const alice = await addMember(ws, "u_own_alice", "editor");
const bob = await addMember(ws, "u_own_bob", "editor");
const vic = await addMember(ws, "u_own_vic", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const BOB = await cookieOf("u_own_bob");
const OWNER = await cookieOf("u_own_owner");
const ALICE = await cookieOf("u_own_alice");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const page = (ctx: any, name: string, o: any = {}) => repo.createAsset(ctx, "page", name, { content: `<p>${name}</p>` }, o);
const status = async (p: Promise<unknown>) => p.then(() => 200, (e: any) => e.status);

test("所有者转移：新所有者可管理、原所有者保留可编辑、接收人收到通知", async () => {
  const p = await page(alice, "季度方案");
  const r = await transferAsset(alice, p.id, { toUserId: "u_own_bob" });
  assert.equal(r.transferred, 1);
  assert.equal((await repo.getAsset(bob, p.id, { withData: false })).permission, "manage");
  assert.equal((await repo.getAsset(alice, p.id, { withData: false })).permission, "edit");
  const n = await call(BOB, "/notifications");
  assert.ok(n.body.items.some((x: any) => x.kind === "transfer" && x.assetId === p.id && x.data.name === "季度方案"));
  assert.ok((await call(BOB, "/notifications/unread-count")).body.count >= 1);
});

test("转移的权限与校验：别人 403 / 看不到 404、API Key 403、不能转给查看者 / 非成员 / 现所有者", async () => {
  const p = await page(alice, "私人笔记");
  const shared = await page(alice, "共享笔记", { visibility: "view" });
  assert.equal(await status(transferAsset(bob, p.id, { toUserId: "u_own_bob" })), 404);
  assert.equal(await status(transferAsset(bob, shared.id, { toUserId: "u_own_bob" })), 403);
  assert.equal(await status(transferAsset({ ...alice, apiKeyId: "k" }, p.id, { toUserId: "u_own_bob" })), 403);
  assert.equal(await status(transferAsset(alice, p.id, { toUserId: "u_own_vic" })), 400);
  assert.equal(await status(transferAsset(alice, p.id, { toUserId: "nobody" })), 400);
  assert.equal(await status(transferAsset(alice, p.id, { toUserId: "u_own_alice" })), 400);
  // 产品稳定性审查 I6：工作空间所有者不能把成员的私有内容转给第三人（转了第三人就能看到——借转移绕过隐私）；
  // 私有内容只能作者本人转，或成员移出时在交接里转。所有者看得到的（分享出来的）仍可以转
  assert.equal(await status(transferAsset(owner, p.id, { toUserId: "u_own_bob", keepAccess: false })), 403);
  assert.equal(await status(repo.getAsset(bob, p.id)), 404, "第三人仍然看不到");
  assert.equal((await repo.getAsset(alice, p.id, { withData: false })).permission, "manage", "原作者不受影响");
  assert.equal(await status(transferAsset(owner, shared.id, { toUserId: "u_own_bob", keepAccess: false })), 200);
  assert.equal(await status(repo.getAsset(alice, shared.id)), 200, "分享出来的照常可见");
});

test("I6：所有者转移成员的私有目录 403，里面的内容一起不动；作者本人照常可以转", async () => {
  const f = await repo.createAsset(alice, "folder", "私人资料", {});
  const inside = await page(alice, "里面的笔记", { parentId: f.id });
  assert.equal(await status(transferAsset(owner, f.id, { toUserId: "u_own_bob", includeContents: true })), 403);
  assert.equal((await repo.rowOf(owner, f.id))!.ownerId, "u_own_alice");
  assert.equal((await repo.rowOf(owner, inside.id))!.ownerId, "u_own_alice");
  assert.equal(await status(transferAsset(alice, f.id, { toUserId: "u_own_bob", includeContents: true })), 200);
  assert.equal((await repo.rowOf(owner, inside.id))!.ownerId, "u_own_bob");
});

test("转移目录可以连同里面原所有者的内容一起转（别人放进去的不动）", async () => {
  const f = await repo.createAsset(alice, "folder", "项目", {}, { visibility: "edit" });
  const mine = await page(alice, "我的", { parentId: f.id });
  const bobs = await page(bob, "bob 的", { parentId: f.id });
  const r = await transferAsset(alice, f.id, { toUserId: "u_own_owner", includeContents: true });
  assert.equal(r.transferred, 2);
  assert.equal((await findRow<any>("assets", { id: mine.id })).ownerId, "u_own_owner");
  assert.equal((await findRow<any>("assets", { id: bobs.id })).ownerId, "u_own_bob");
});

test("应用重名：接收人已有同名应用时 409，什么都不改", async () => {
  const mk = (ctx: any) => repo.createAsset(ctx, "app", "Shop", { format: "app", nameKey: "shop", scriptName: `s-${ctx.userId}`, unpublishedAt: 1 });
  const a1 = await mk(alice);
  await mk(bob);
  assert.equal(await status(transferAsset(alice, a1.id, { toUserId: "u_own_bob" })), 409);
  assert.equal((await findRow<any>("assets", { id: a1.id })).ownerId, "u_own_alice");
});

test("移出成员：有资产必须指定接收人；交接后资产归接收人、授权撤销、API Key 吊销且立即失效、接收人收到通知", async () => {
  const carol = await addMember(ws, "u_own_carol", "editor");
  const p1 = await page(carol, "carol 的报告");
  const p2 = await page(alice, "给 carol 看", {});
  await repo.shareAsset(alice, p2.id, { grants: [{ userId: "u_own_carol", permission: "view" }] });
  void carol;
  const key = await keyFor("u_own_carol");
  assert.ok(await contextForApiKey(key));
  const sum = await handoverSummary(owner, "u_own_carol");
  assert.equal(sum.total, 1);
  assert.equal(sum.apiKeys, 1);
  assert.equal((await call(OWNER, "/members/u_own_carol", "DELETE")).status, 409);
  assert.equal((await call(OWNER, "/members/u_own_carol?transferTo=u_own_vic", "DELETE")).status, 400, "不能交给查看者");
  const r = await call(OWNER, "/members/u_own_carol?transferTo=u_own_bob", "DELETE");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.transferred, 1);
  assert.equal(r.body.revokedKeys, 1);
  assert.equal((await findRow<any>("assets", { id: p1.id })).ownerId, "u_own_bob");
  assert.equal(await countRows("asset_grants", { userId: "u_own_carol" }), 0);
  assert.equal(await countRows("memberships", { workspaceId: ws, userId: "u_own_carol" }), 0);
  assert.equal(await contextForApiKey(key), null);
  assert.ok((await call(BOB, "/notifications")).body.items.some((x: any) => x.kind === "handover" && x.data.count === 1));
  assert.equal(await status(removeMember(owner, "u_own_owner", null)), 400, "不能移除自己");
});

test("API Key 的有效角色随成员角色下调", async () => {
  await addMember(ws, "u_own_dave", "editor");
  const token = await keyFor("u_own_dave");
  assert.equal((await contextForApiKey(token)).role, "editor");
  const { repo: r } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  await r(Memberships).update({ workspaceId: ws, userId: "u_own_dave" }, { role: "viewer" });
  assert.equal((await contextForApiKey(token)).role, "viewer");
});

test("通知：分页、只能标自己的为已读、全部已读", async () => {
  for (let i = 0; i < 5; i++) {
    const p = await page(alice, `通知 ${i}`);
    await repo.shareAsset(alice, p.id, { grants: [{ userId: "u_own_bob", permission: "view" }] });
  }
  // 权限没提升不重复通知
  const before = (await call(BOB, "/notifications/unread-count")).body.count;
  const p = await page(alice, "再分享一次");
  await repo.shareAsset(alice, p.id, { grants: [{ userId: "u_own_bob", permission: "edit" }] });
  await repo.shareAsset(alice, p.id, { grants: [{ userId: "u_own_bob", permission: "view" }] });
  assert.equal((await call(BOB, "/notifications/unread-count")).body.count, before + 1);
  const first = await call(BOB, "/notifications?limit=3");
  assert.equal(first.body.items.length, 3);
  const second = await call(BOB, `/notifications?limit=3&cursor=${first.body.nextCursor}`);
  assert.ok(second.body.items.length > 0);
  assert.ok(!second.body.items.some((x: any) => first.body.items.some((y: any) => y.id === x.id)), "不重复");
  // 别人的通知标不了
  assert.equal((await call(ALICE, "/notifications/read", "POST", { ids: [first.body.items[0].id] })).body.updated, 0);
  await call(BOB, "/notifications/read", "POST", {});
  assert.equal((await call(BOB, "/notifications/unread-count")).body.count, 0);
});

test("删除 Agent 中途失败时 Agent 原样恢复（清理期间先标为删除中，不能再基于它新建会话）", async () => {
  const agent = await addResource(owner, "agent", "清理中", { ...defaultAgent, providerId: "demo" });
  const { createSession } = await import("../server/engine/sessions");
  await createSession(owner, agent.id, "会话");
  let fired = false;
  let blocked: boolean | null = null;
  repo.onPurge("conversation", async () => {
    if (fired) return;
    fired = true;
    // 此刻 Agent 应已标为删除中：趁清理新建会话必须失败
    blocked = await createSession(owner, agent.id, "趁乱新建").then(() => false, (e: any) => e.status === 404);
    throw Object.assign(new Error("模拟清理失败"), { status: 500 });
  });
  await assert.rejects(repo.purgeAsset(owner, agent.id));
  assert.equal(blocked, true, "清理期间不能再基于这个 Agent 新建会话");
  assert.equal((await findRow<any>("assets", { id: agent.id })).deletedAt, null, "失败后恢复");
  await repo.purgeAsset(owner, agent.id);
  assert.equal(await countRows("assets", { id: agent.id }), 0);
});

test("引用提示只写看得到的 Agent 名字，看不到的只给数量", async () => {
  const tool = await addResource(alice, "tool", "alice 的工具", { description: "", type: "http", url: "https://example.com", method: "POST", schema: {}, headers: {}, approval: false, enabled: true });
  const hidden = await addResource(bob, "agent", "bob 的私有 Agent", { ...defaultAgent, providerId: "demo", toolIds: [tool.id] });
  await repo.shareAsset(bob, hidden.id, { visibility: "private" });
  const r = await call(ALICE, `/assets/${tool.id}`, "DELETE");
  assert.equal(r.status, 409);
  assert.doesNotMatch(r.body.error, /bob 的私有 Agent/);
  assert.match(r.body.error, /1 个你无权查看/);
});

test("终审 1：工作空间所有者不能把别人的资产转给自己；个人 Agent 记忆不能转", async () => {
  const p = await page(alice, "alice 私人");
  assert.equal(await status(transferAsset(owner, p.id, { toUserId: "u_own_owner" })), 403);
  assert.equal((await findRow<any>("assets", { id: p.id })).ownerId, "u_own_alice");
  const agent = await addResource(owner, "agent", "记忆用", { ...defaultAgent, providerId: "demo" });
  const m = await addResource(alice, "memory", "偏好", { content: "x", scope: "agent", agentId: agent.id, enabled: true, source: "agent" } as any);
  assert.equal(await status(transferAsset(alice, m.id, { toUserId: "u_own_bob" })), 400);
});

test("终审 2：在已进回收站的目录里新建内容被拒（锁内复查父目录）", async () => {
  const f = await repo.createAsset(alice, "folder", "将被删", {});
  await repo.trashAsset(alice, f.id);
  assert.equal(await status(page(alice, "迟到的内容", { parentId: f.id })), 404);
});

test("终审 3 / 4：移出成员时撤销他建的分享链接；链接在创建者失去管理权限后失效", async () => {
  const erin = await addMember(ws, "u_own_erin", "editor");
  const p = await page(erin, "erin 的页面");
  const { createLink, openWorkspaceLink } = await import("../server/assets/links");
  const link = await createLink(erin, p.id, { audience: "workspace" });
  // 资产转走（不保留访问）：创建者不再能管理，链接失效
  await transferAsset(erin, p.id, { toUserId: "u_own_bob", keepAccess: false });
  assert.equal(await status(openWorkspaceLink("u_own_alice", link.token)), 404);
  const p2 = await page(erin, "erin 的第二个页面");
  const link2 = await createLink(erin, p2.id, { audience: "workspace" });
  await removeMember(owner, "u_own_erin", "u_own_bob");
  assert.equal((await findRow<any>("asset_links", { id: link2.id })).revokedAt != null, true, "移出时撤销");
  assert.equal(await status(openWorkspaceLink("u_own_alice", link2.token)), 404);
  assert.equal(await countRows("memberships", { workspaceId: ws, userId: "u_own_erin" }), 0);
});
