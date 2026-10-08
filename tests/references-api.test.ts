/**
 * 会话里 @ 资产的接口：POST /sessions/:id/runs 带 references（资产 id）；GET /sessions/:id/references（页头「本会话引用」）；
 * DELETE /sessions/:id/references/:assetId（从范围移除）；GET /assets?ids=（引用标签检查哪些还看得到）；彻底删除会话时清掉范围。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("references-api");
await import("../server/assets/hooks");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha } = await import("../server/store");
const { createAsset } = await import("../server/assets/repo");
const { whenRunSettles } = await import("../server/engine/wiring");
import type { Context } from "../server/store";

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const ws = "ws_refapi";
await seedWorkspace({ workspaceId: ws, userId: "u_ra_alice", name: "RA" });
const alice: Context = { workspaceId: ws, userId: "u_ra_alice", role: "owner" };
await addMember(ws, "u_ra_bob", "editor");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const ALICE = await cookieOf("u_ra_alice");
const BOB = await cookieOf("u_ra_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};
const agentId = await addAgent(alice, "引用助手");
const newSession = async (cookie: string) => {
  const r = await call(cookie, "/sessions", "POST", { agentId });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};

test("发送带 references 的消息：运行照常发起，引用写进会话范围；GET /sessions/:id/references 列出（名字、类型、是否可用）", async () => {
  const p = await createAsset(alice, "page", "Q3 投放复盘", { content: "<h1>Q3</h1>" });
  const dir = await createAsset(alice, "folder", "资料", {});
  const sid = await newSession(ALICE);
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { input: "总结一下", references: [p.id, dir.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  const list = await call(ALICE, `/sessions/${sid}/references`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((x: any) => [x.id, x.kind, x.name, x.available]), [
    [p.id, "page", "Q3 投放复盘", true],
    [dir.id, "folder", "资料", true],
  ]);
  // 历史消息里有引用块（刷新后前端据此显示引用标签）
  const detail = await call(ALICE, `/sessions/${sid}`);
  const user = detail.body.messages.find((m: any) => m.role === "user");
  assert.match(user.content, /^总结一下\n\n<references>\n[\s\S]*<ref id="[^"]+" kind="page" name="Q3 投放复盘"/);

  // 移除一项：之后不再在范围里；再移除同一项 404
  const del = await call(ALICE, `/sessions/${sid}/references/${p.id}`, "DELETE");
  assert.equal(del.status, 200);
  assert.deepEqual((await call(ALICE, `/sessions/${sid}/references`)).body.map((x: any) => x.id), [dir.id]);
  assert.equal((await call(ALICE, `/sessions/${sid}/references/${p.id}`, "DELETE")).status, 404);
});

test("引用自己看不到的资产：发送被拒绝（404，可读的错误与 reference_unavailable 代码），不发起运行", async () => {
  const p = await createAsset(alice, "page", "Alice 的私有页面", { content: "<p>机密</p>" });
  const sid = await newSession(BOB);
  const r = await call(BOB, `/sessions/${sid}/runs`, "POST", { input: "看看", references: [p.id] });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, "reference_unavailable");
  assert.match(r.body.error, /引用的内容不存在，或你没有查看权限/);
  assert.doesNotMatch(r.body.error, /Alice/);
  assert.equal(await countRows("runs", { sessionId: sid }), 0);
});

test("references 只能配合普通消息（input）；格式与数量在接口层校验", async () => {
  const sid = await newSession(ALICE);
  assert.equal((await call(ALICE, `/sessions/${sid}/runs`, "POST", { skill: "x", references: ["artifact_x"] })).status, 400);
  assert.equal((await call(ALICE, `/sessions/${sid}/runs`, "POST", { input: "a", references: Array.from({ length: 11 }, (_, i) => "artifact_" + i) })).status, 400);
  assert.equal((await call(ALICE, `/sessions/${sid}/runs`, "POST", { input: "a", references: ["../etc"] })).status, 400);
});

test("GET /assets?ids=：只返回当前用户看得到的那几项（引用标签据此显示灰色）", async () => {
  const mine = await createAsset(alice, "page", "只有 Alice 能看", { content: "x" });
  const shared = await createAsset(alice, "page", "大家都能看", { content: "x" }, { visibility: "view" });
  const asBob = await call(BOB, `/assets?ids=${mine.id},${shared.id}`);
  assert.equal(asBob.status, 200);
  assert.deepEqual(asBob.body.items.map((i: any) => i.id), [shared.id]);
  const asAlice = await call(ALICE, `/assets?ids=${mine.id},${shared.id}`);
  assert.deepEqual(asAlice.body.items.map((i: any) => i.id).sort(), [mine.id, shared.id].sort());
});

test("彻底删除会话时清掉它的引用范围", async () => {
  const p = await createAsset(alice, "page", "随会话删除", { content: "x" });
  const sid = await newSession(ALICE);
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { input: "hi", references: [p.id] });
  await whenRunSettles(r.body.runId);
  assert.equal(await countRows("session_references", { sessionId: sid }), 1);
  assert.equal((await call(ALICE, `/sessions/${sid}?purge=1`, "DELETE")).status, 200);
  assert.equal(await countRows("session_references", { sessionId: sid }), 0);
});
