/** 资产模型终审的回归测试（docs/superpowers/plans/2026-10-07-production-hardening.md「H … 执行结果」）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, findRow } from "./helpers/db.ts";

await setupTestDb("assets-review");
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
const { sha, addResource, now } = await import("../server/store");
const repo = await import("../server/assets/repo");
const { defaultAgent } = await import("../shared/types");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_review";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_rv_owner", name: "RV" });
const alice = await addMember(ws, "u_rv_alice", "editor");
const bob = await addMember(ws, "u_rv_bob", "editor");
const cookieOf = async (userId: string) => {
  const token = "tok_" + userId;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const ALICE = await cookieOf("u_rv_alice");
const BOB_COOKIE = await cookieOf("u_rv_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const agent = await addResource(owner, "agent", "助手", { ...defaultAgent, providerId: "demo" });
const { createSession } = await import("../server/engine/sessions");

test("I1：只读分享的会话，别人不能插话、停止、取消排队、审批其中的动作", async () => {
  const s = await createSession(bob, agent.id, "bob 的会话");
  await repo.shareAsset(bob, s.id, { visibility: "view" });
  await insertRow("runs", { id: "run_rv1", workspaceId: ws, sessionId: s.id, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  await insertRow("actions", { id: "act_rv1", workspaceId: ws, runId: "run_rv1", toolCallId: "tc", name: "bash", args: "{}", status: "pending", result: null, createdAt: now(), updatedAt: now(), decidedBy: null, reason: null });
  assert.equal((await call(ALICE, `/runs/run_rv1`)).status, 200, "能看");
  assert.equal((await call(ALICE, `/runs/run_rv1/cancel`, "POST")).status, 403);
  assert.equal((await call(ALICE, `/runs/run_rv1/steer`, "POST", { input: "改成别的" })).status, 403);
  assert.equal((await call(ALICE, `/runs/run_rv1/queue/x`, "DELETE")).status, 403);
  assert.equal((await call(ALICE, `/actions/act_rv1/decision`, "POST", { approved: true })).status, 403);
  assert.equal((await findRow<any>("actions", { id: "act_rv1" })).status, "pending");
});

const page = (ctx: any, name: string, o: any = {}) => repo.createAsset(ctx, "page", name, { content: `<p>${name}</p>` }, o);

test("I2：模型连接、记忆这类不能放进目录（Agent、应用等可以，见 folder-permissions.test.ts）；删共享目录不会连带删掉别人放在里面的私有内容（移回根目录）；恢复目录只恢复同批进回收站的", async () => {
  const folder = await repo.createAsset(alice, "folder", "共享目录", {}, { visibility: "edit" });
  await assert.rejects(repo.createAsset(owner, "memory", "记忆", { scope: "workspace", content: "x", enabled: true }, { parentId: folder.id }), (e: any) => e.status === 400);
  const bobs = await page(bob, "bob 的私有页面", { parentId: folder.id });
  const early = await page(alice, "先删的", { parentId: folder.id });
  const later = await page(alice, "一起删的", { parentId: folder.id });
  await repo.trashAsset(alice, early.id);
  await repo.trashAsset(owner, folder.id);
  const b = await repo.getAsset(bob, bobs.id, { withData: false });
  assert.equal(b.deletedAt, null, "别人的私有内容不进回收站");
  assert.equal(b.parentId, null, "移回根目录");
  await repo.restoreAsset(alice, folder.id);
  assert.equal((await repo.getAsset(alice, later.id, { withData: false })).deletedAt, null);
  await assert.rejects(repo.getAsset(alice, early.id, { withData: false }), (e: any) => e.status === 404, "之前单独删的还在回收站");
});

test("I5：应用只有作者能改名、分享、删除（工作空间所有者角色也不行）", async () => {
  const app = await repo.createAsset(alice, "app", "小店", { format: "app", unpublishedAt: 1 }, { visibility: "view" });
  await assert.rejects(repo.purgeAsset(owner, app.id), (e: any) => e.status === 403);
  await assert.rejects(repo.shareAsset(owner, app.id, { visibility: "private" }), (e: any) => e.status === 403);
  await assert.rejects(repo.patchAsset(owner, app.id, { name: "改名" }), (e: any) => e.status === 403);
});

test("I6（已被 §9.4 取代）：Agent 级记忆按用户隔离——归写入者、私有，别人改不了", async () => {
  const m = await repo.createAsset(alice, "memory", "偏好", { scope: "agent", agentId: agent.id, content: "x", enabled: true });
  assert.equal(m.visibility, "private");
  await assert.rejects(repo.updateAsset(bob, m.id, { data: { scope: "agent", agentId: agent.id, content: "y", enabled: true } }), (e: any) => e.status === 404);
});

test("I3：存同样内容的正文时刷新修改时间（保留期回收不会删掉刚被再次引用的正文）", async () => {
  const { storeAssetBytes } = await import("../server/engine/assets");
  const { dataDir } = await import("../server/store");
  const { stat, utimes } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const bytes = new TextEncoder().encode("same-bytes-" + Date.now());
  const hash = await storeAssetBytes(alice, bytes);
  const file = join(dataDir, "artifacts", ws, hash);
  const old = new Date(Date.now() - 30 * 86_400_000);
  await utimes(file, old, old);
  // 测试直接把时间改旧：先忘掉本进程「刚写过」（真实情况下几分钟内不会老过 1 天）
  (await import("../server/blobs/store.ts"))._forgetRecentPutsForTests();
  await storeAssetBytes(alice, bytes);
  assert.ok((await stat(file)).mtimeMs > Date.now() - 60_000);
});

test("I7（资产多时加载慢）：bootstrap 与 GET /resources 只带配置类，页面、文件、应用不全量下发；会话的产出按会话读，按权限过滤、不带正文", async () => {
  const s = await createSession(alice, agent.id, "有产出的会话");
  const mine = await repo.createAsset(alice, "page", "会话里的页面", { content: "<p>正文</p>", agentId: agent.id, sessionId: s.id });
  await page(alice, "别处的页面");
  const boot = await call(ALICE, "/bootstrap");
  assert.ok(boot.body.resources.every((x: any) => x.kind !== "artifact"), "bootstrap 不带页面、文件、应用");
  assert.ok(boot.body.resources.some((x: any) => x.kind === "agent"), "配置类照常在");
  assert.ok((await call(ALICE, "/resources")).body.every((x: any) => x.kind !== "artifact"));
  const list = await call(ALICE, `/sessions/${s.id}/artifacts`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((x: any) => x.id), [mine.id], "只有这个会话的产出");
  assert.equal(list.body[0].data.content, "", "不带正文（卡片按需取）");
  // 看不到的会话回 403（走查 K-27：说明没有权限，不再当成不存在）
  assert.equal((await call(BOB_COOKIE, `/sessions/${s.id}/artifacts`)).status, 403, "看不到会话就看不到它的产出");
  assert.equal((await call(ALICE, `/resources/${mine.id}`)).body.data.content, "<p>正文</p>", "详情按需取完整的一份");
});

test("I8：上次删除中途失败留下的删除锁可以接手，会话不会永远删不掉", async () => {
  const s = await createSession(alice, agent.id, "删一半");
  const { repo: r } = await import("../server/db/data-source.ts");
  const { Sessions } = await import("../server/db/entities.ts");
  await r(Sessions).update({ id: s.id }, { activeRun: `deleting:${s.id}` });
  await repo.purgeAsset(alice, s.id);
  assert.equal(await countRows("sessions", { id: s.id }), 0);
});

test("M3：在资产库改会话名，会话列表里的名字跟着变；M2：移出空间时撤掉授权", async () => {
  const s = await createSession(alice, agent.id, "旧名字");
  assert.equal((await call(ALICE, `/assets/${s.id}`, "PATCH", { name: "新名字" })).status, 200);
  assert.equal((await findRow<any>("sessions", { id: s.id })).name, "新名字");
  const p = await page(alice, "给 bob 看");
  await repo.shareAsset(alice, p.id, { grants: [{ userId: "u_rv_bob", permission: "view" }] });
  assert.equal(await countRows("asset_grants", { userId: "u_rv_bob" }), 1);
  await repo.dropMemberGrants(ws, "u_rv_bob");
  assert.equal(await countRows("asset_grants", { userId: "u_rv_bob" }), 0);
});

test("资产库分页带总数：按当前用户的权限算，只在第一页给；只有一页时就是条数", async () => {
  for (let i = 0; i < 55; i++) await page(alice, `总数测试 ${i}`);
  const first = await call(ALICE, "/assets?kind=page&q=" + encodeURIComponent("总数测试") + "&limit=50");
  assert.equal(first.body.items.length, 50);
  assert.equal(first.body.total, 55);
  const second = await call(ALICE, "/assets?kind=page&q=" + encodeURIComponent("总数测试") + `&limit=50&cursor=${encodeURIComponent(first.body.nextCursor)}`);
  assert.equal(second.body.items.length, 5);
  assert.equal(second.body.total, undefined, "翻页时不重算");
  const bob = await call(BOB_COOKIE, "/assets?kind=page&q=" + encodeURIComponent("总数测试") + "&limit=50");
  assert.equal(bob.body.total, 0, "别人的私有页面不算进总数");
});
