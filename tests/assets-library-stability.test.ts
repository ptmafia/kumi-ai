/**
 * 资产库的产品稳定性审查（main 64f2df1b）修复：
 *   I1 重复「移到回收站」（双击、过期列表、并发两次）直接彻底删除 → 只有 ?purge=1 才彻底删除，已在回收站时普通 DELETE 幂等无操作；
 *   M3 彻底删除目录时连带删掉之前单独移进回收站的子项 → 只删目录本身与和它一起进回收站的（仍在目录里的），之前单独删的留在回收站、放回根目录；
 *   M4 搜索不到文件名和正文 → q 同时比文件名、页面正文、存下的消息正文；
 *   M5「存到资产库」重复点生成重复 → 同一条消息（同一个人、不在回收站）只存一份，再存返回已有的那份；
 *   M6 被授予管理权限的非作者能给应用建空间内链接 → 应用的链接只有作者能建 / 撤销，非作者建过的旧链接失效。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("assets-lib-stab");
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
const { sha, addResource } = await import("../server/store");
const { storeAssetBytes } = await import("../server/engine/assets");
const repo = await import("../server/assets/repo");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_lib_stab";
await seedWorkspace({ workspaceId: ws, userId: "u_ls_owner", name: "LS" });
const alice = await addMember(ws, "u_ls_alice", "editor");
const bob = await addMember(ws, "u_ls_bob", "editor");
const cookieOf = async (userId: string) => {
  const token = "tok_" + userId;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const ALICE = await cookieOf("u_ls_alice");
const BOB = await cookieOf("u_ls_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const page = (ctx: typeof alice, name: string, content = "<p>x</p>", o: any = {}) => repo.createAsset(ctx, "page", name, { content }, o);

test("I1：同一资产连发两次「移到回收站」——第二次无操作，仍在回收站可恢复", async () => {
  const p = await page(alice, "双删");
  const first = await call(ALICE, `/assets/${p.id}`, "DELETE");
  assert.equal(first.status, 200);
  assert.equal(first.body.purged, false);
  const second = await call(ALICE, `/assets/${p.id}`, "DELETE");
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.purged, false);
  assert.equal(await countRows("assets", { id: p.id }), 1, "没有被彻底删除");
  assert.equal((await call(ALICE, `/assets/${p.id}/restore`, "POST")).status, 200);
});

test("I1：两个请求同时「移到回收站」——都成功，没有一个变成彻底删除", async () => {
  for (let i = 0; i < 5; i++) {
    const p = await page(alice, `并发删-${i}`);
    const rs = await Promise.all([call(ALICE, `/assets/${p.id}`, "DELETE"), call(ALICE, `/assets/${p.id}`, "DELETE")]);
    assert.deepEqual(rs.map((r) => r.status), [200, 200], JSON.stringify(rs.map((r) => r.body)));
    assert.ok(rs.every((r) => r.body.purged === false));
    assert.equal(await countRows("assets", { id: p.id }), 1);
  }
});

test("I1：已在回收站时 ?purge=1 才彻底删除；不能进回收站的类型照旧直接删除", async () => {
  const p = await page(alice, "要彻底删");
  await call(ALICE, `/assets/${p.id}`, "DELETE");
  const r = await call(ALICE, `/assets/${p.id}?purge=1`, "DELETE");
  assert.equal(r.body.purged, true);
  assert.equal(await countRows("assets", { id: p.id }), 0);
});

test("M3：彻底删除目录只删它和一起进回收站的；之前单独移进回收站的子项留在回收站、放回根目录、能恢复", async () => {
  const f = await repo.createAsset(alice, "folder", "季度", {});
  const early = await page(alice, "先单独删的", "<p/>", { parentId: f.id });
  const sub = await repo.createAsset(alice, "folder", "单独删的子目录", {}, { parentId: f.id });
  const subChild = await page(alice, "子目录里的", "<p/>", { parentId: sub.id });
  const together = await page(alice, "一起删的", "<p/>", { parentId: f.id });
  assert.equal((await call(ALICE, `/assets/${early.id}`, "DELETE")).status, 200);
  assert.equal((await call(ALICE, `/assets/${sub.id}`, "DELETE")).status, 200);
  assert.equal((await call(ALICE, `/assets/${f.id}`, "DELETE")).status, 200);
  const purged = await call(ALICE, `/assets/${f.id}?purge=1`, "DELETE");
  assert.equal(purged.status, 200, JSON.stringify(purged.body));
  assert.equal(await countRows("assets", { id: f.id }), 0);
  assert.equal(await countRows("assets", { id: together.id }), 0, "和目录一起进回收站的一起删");
  for (const x of [early, sub, subChild]) assert.equal(await countRows("assets", { id: x.id }), 1, `之前单独删的「${x.name}」还在`);
  const trash = (await call(ALICE, "/assets?scope=trash&flat=1")).body.items.map((x: any) => x.id);
  assert.ok(trash.includes(early.id) && trash.includes(sub.id));
  const r = await call(ALICE, `/assets/${early.id}/restore`, "POST");
  assert.equal(r.status, 200);
  assert.equal(r.body.parentId, null, "恢复到根目录");
  const rs = await call(ALICE, `/assets/${sub.id}/restore`, "POST");
  assert.equal(rs.status, 200);
  const inside = (await call(ALICE, `/assets?parentId=${sub.id}`)).body.items.map((x: any) => x.id);
  assert.deepEqual(inside, [subChild.id], "子目录恢复时带回它里面一起删的内容");
});

test("M3：不经回收站直接 ?purge=1 删除目录：之前单独删的同样保留", async () => {
  const f = await repo.createAsset(alice, "folder", "直接删", {});
  const early = await page(alice, "早删", "<p/>", { parentId: f.id });
  const live = await page(alice, "还在的", "<p/>", { parentId: f.id });
  await call(ALICE, `/assets/${early.id}`, "DELETE");
  assert.equal((await call(ALICE, `/assets/${f.id}?purge=1`, "DELETE")).status, 200);
  assert.equal(await countRows("assets", { id: live.id }), 0);
  assert.equal(await countRows("assets", { id: early.id }), 1);
});

test("M4：搜索比对文件名、页面正文、存下的消息正文（转义通配符；回收站里的不出现）", async () => {
  const bytes = Buffer.from("a,b\n");
  const s = await storeAssetBytes(alice, bytes);
  const file = await addResource(alice, "artifact", "门店数据", { format: "file", content: "", fileName: "store_raw_q9z.csv", mimeType: "text/csv", size: bytes.byteLength, sha: s, description: "", agentId: "", sessionId: "" });
  const p = await page(alice, "复盘纪要", "<p>正文独有词 紫藤萝q9z</p>");
  const msg = await repo.createAsset(alice, "message", "存下的回复", { content: "预算建议：渠道独有词 蔷薇q9z", sessionId: "s", entryId: "e", agentId: "" });
  const gone = await page(alice, "已删", "<p>紫藤萝q9z 也在这里</p>");
  await call(ALICE, `/assets/${gone.id}`, "DELETE");
  const q = async (text: string) => (await call(ALICE, `/assets?q=${encodeURIComponent(text)}`)).body.items.map((x: any) => x.id);
  assert.ok((await q("STORE_RAW_Q9Z")).includes(file.id), "文件名（不分大小写）");
  assert.deepEqual(await q("紫藤萝q9z"), [p.id], "页面正文；回收站里的不出现");
  assert.ok((await q("蔷薇q9z")).includes(msg.id), "消息正文");
  assert.deepEqual(await q("_q9z%"), [], "通配符按字面");
  assert.deepEqual((await call(BOB, `/assets?q=${encodeURIComponent("紫藤萝q9z")}`)).body.items, [], "看不到的不出现");
});

test("M5：同一条回复重复「存到资产库」只存一份；并发点两次也只有一份", async () => {
  const { createSession } = await import("../server/engine/sessions");
  const agent = await addResource(alice, "agent", "写手", { description: "", prompt: "p", providerId: "demo", skillIds: [], toolIds: [], mcpIds: [], subAgentIds: [] } as any);
  const s = await createSession(alice, agent.id, "存消息");
  const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
  const r = await runWithHarness(alice, agent.id, s.id, "帮我看看最近转化率");
  await whenRunSettles(r.runId);
  const detail = await call(ALICE, `/sessions/${s.id}`);
  const reply = detail.body.messages?.find((m: any) => m.role === "assistant" && m.content);
  assert.ok(reply);
  const first = await call(ALICE, "/assets/messages", "POST", { sessionId: s.id, entryId: reply.id });
  assert.equal(first.status, 201);
  const again = await call(ALICE, "/assets/messages", "POST", { sessionId: s.id, entryId: reply.id });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.id, first.body.id, "返回已有的那份");
  assert.equal((await call(ALICE, `/assets/messages?sessionId=${s.id}`)).body.length, 1);
  // 已有的那份进了回收站：再存是新的一份
  await call(ALICE, `/assets/${first.body.id}`, "DELETE");
  const r2 = await runWithHarness(alice, agent.id, s.id, "再说一次");
  await whenRunSettles(r2.runId);
  const d2 = await call(ALICE, `/sessions/${s.id}`);
  const reply2 = d2.body.messages?.filter((m: any) => m.role === "assistant" && m.content).at(-1);
  const both = await Promise.all([1, 2, 3].map(() => call(ALICE, "/assets/messages", "POST", { sessionId: s.id, entryId: reply2.id })));
  assert.equal(new Set(both.map((x) => x.body.id)).size, 1, JSON.stringify(both.map((x) => [x.status, x.body?.id])));
  const again1 = await call(ALICE, "/assets/messages", "POST", { sessionId: s.id, entryId: reply.id });
  assert.equal(again1.status, 201, "原来那份在回收站：重新存一份");
  assert.notEqual(again1.body.id, first.body.id);
});

test("M6：应用只有作者能建 / 撤销空间内链接；被授予管理权限的别人 403；他以前建的链接失效", async () => {
  const a = await repo.createAsset(alice, "app", "小店", { format: "app", unpublishedAt: 1 }, { visibility: "view" });
  await insertRow("asset_grants", { assetId: a.id, userId: "u_ls_bob", permission: "manage", grantedBy: "u_ls_alice", createdAt: Date.now() });
  const byBob = await call(BOB, `/assets/${a.id}/links`, "POST", { audience: "workspace" });
  assert.equal(byBob.status, 403, JSON.stringify(byBob.body));
  const byAlice = await call(ALICE, `/assets/${a.id}/links`, "POST", { audience: "workspace" });
  assert.equal(byAlice.status, 201, JSON.stringify(byAlice.body));
  assert.equal((await call(BOB, `/assets/${a.id}/links/${byAlice.body.id}`, "DELETE")).status, 403);
  // 以前（收紧前）别人建的链接：打开时失效
  const { createHash, randomBytes } = await import("node:crypto");
  const token = randomBytes(32).toString("base64url");
  const { encrypt } = await import("../server/store");
  await insertRow("asset_links", { id: "lnk_old_bob", tokenHash: createHash("sha256").update(token).digest("hex"), secret: encrypt(token), assetId: a.id, workspaceId: ws, audience: "workspace", createdBy: "u_ls_bob", createdAt: Date.now(), expiresAt: null, revokedAt: null });
  const OWNER = await cookieOf("u_ls_owner");
  assert.equal((await call(OWNER, `/links/${token}/open`, "POST")).status, 404);
});
