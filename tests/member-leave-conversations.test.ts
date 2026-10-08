/**
 * K-26（方案 A）：移出成员时，对方的会话不转给接收人，归档并只留给离开的人（接收人、工作空间所有者与其他人都看不到）；
 * 产出与配置类资产照常转给接收人。移出对话框的交接统计单独给出会话数。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, findRow } from "./helpers/db.ts";

await setupTestDb("member-leave-conv");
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
const { sha } = await import("../server/store");
const repo = await import("../server/assets/repo");
const { handoverSummary } = await import("../server/assets/ownership");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const ws = "ws_leave";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_lv_owner", name: "Leave" });
const carol = await addMember(ws, "u_lv_carol", "editor");
await addMember(ws, "u_lv_bob", "editor");
await addMember(ws, "u_lv_alice", "editor");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_lv_owner");
const CAROL = await cookieOf("u_lv_carol");
const BOB = await cookieOf("u_lv_bob");
const ALICE = await cookieOf("u_lv_alice");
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

test("移出成员：会话归档、不转给接收人，谁都看不到；页面等产出照常转给接收人", async () => {
  const agentId = await addAgent(owner, "周报助手");
  const s1 = (await call(CAROL, "/sessions", "POST", { agentId })).body;
  const s2 = (await call(CAROL, "/sessions", "POST", { agentId })).body;
  const id1 = s1.id ?? s1.session?.id;
  const id2 = s2.id ?? s2.session?.id;
  // 一个分享给全员，一个放进分享给 alice 的目录
  await repo.shareAsset(carol, id1, { visibility: "view" } as any);
  const folder = await repo.createAsset(carol, "folder", "carol 的目录", {});
  await repo.shareAsset(carol, folder.id, { grants: [{ userId: "u_lv_alice", permission: "view" }] } as any);
  await repo.patchAsset(carol, id2, { parentId: folder.id });
  const page = await repo.createAsset(carol, "page", "carol 的报告", { content: "<p>x</p>" });
  assert.equal((await call(ALICE, `/sessions/${id1}`)).status, 200, "移出前 alice 看得到分享的会话");

  const sum = await handoverSummary(owner, "u_lv_carol");
  assert.equal(sum.conversations, 2);
  assert.equal(sum.assets.conversation, undefined, "按类型的交接统计不含会话");
  assert.equal(sum.transferable, 2, "页面 + 目录");

  const r = await call(OWNER, "/members/u_lv_carol?transferTo=u_lv_bob", "DELETE");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.transferred, 2);
  assert.equal(r.body.archivedConversations, 2);
  assert.equal((await findRow<any>("assets", { id: page.id })).ownerId, "u_lv_bob");
  assert.equal((await findRow<any>("assets", { id: folder.id })).ownerId, "u_lv_bob");
  for (const id of [id1, id2]) {
    const a = await findRow<any>("assets", { id });
    assert.equal(a.ownerId, "u_lv_carol", "会话不转给接收人");
    assert.equal(a.visibility, "private");
    assert.equal(a.parentId, null, "移出共享目录，不再继承目录的分享");
    assert.equal(await countRows("asset_grants", { assetId: id }), 0);
    assert.equal((await findRow<any>("sessions", { id })).archived, true);
    for (const who of [BOB, ALICE, OWNER]) assert.equal((await call(who, `/sessions/${id}`)).status, 404, "接收人、其他成员、所有者都看不到");
  }
  const bobList = (await call(BOB, "/assets?kind=conversation&flat=1")).body.items;
  assert.ok(!bobList.some((x: any) => x.id === id1 || x.id === id2));
});

test("只有会话、没有其他资产时：不需要接收人也能移出", async () => {
  const dave = await addMember(ws, "u_lv_dave", "editor");
  void dave;
  const DAVE = await cookieOf("u_lv_dave");
  const agentId = await addAgent(owner, "另一个助手");
  await call(DAVE, "/sessions", "POST", { agentId });
  const sum = await handoverSummary(owner, "u_lv_dave");
  assert.equal(sum.transferable, 0);
  assert.equal(sum.conversations, 1);
  const r = await call(OWNER, "/members/u_lv_dave", "DELETE");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.archivedConversations, 1);
});
