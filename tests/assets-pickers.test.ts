/** 资产库：移动对话框的目录选项（带路径、同名可区分、只列能编辑的）与列表的服务端排序（名称 / 更新时间 / 大小，配合游标翻页）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("assets-pickers");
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
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_assets_pickers";
await seedWorkspace({ workspaceId: ws, userId: "u_ap_owner", name: "AP" });
const alice = await addMember(ws, "u_ap_alice", "editor");
await addMember(ws, "u_ap_bob", "editor");
let seq = 0;
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}_${++seq}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const ALICE = await cookieOf("u_ap_alice");
const BOB = await cookieOf("u_ap_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const folder = async (cookie: string, name: string, parentId?: string) => (await call(cookie, "/assets/folders", "POST", { name, ...(parentId ? { parentId } : {}) })).body.id as string;

test("GET /assets/folder-options：能编辑的目录都带路径（根 → 上级），同名的「草稿」能分清；只给看得到的上级写名字", async () => {
  const market = await folder(ALICE, "市场部");
  const q1 = await folder(ALICE, "2026 Q1", market);
  const d1 = await folder(ALICE, "草稿", q1);
  const sales = await folder(ALICE, "销售部");
  const d2 = await folder(ALICE, "草稿", sales);
  const r = await call(ALICE, "/assets/folder-options");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const byId = new Map(r.body.items.map((x: any) => [x.id, x]));
  assert.deepEqual((byId.get(d1) as any).path, ["市场部", "2026 Q1"]);
  assert.deepEqual((byId.get(d2) as any).path, ["销售部"]);
  assert.deepEqual((byId.get(market) as any).path, []);
  assert.equal(r.body.truncated, false);
  assert.equal(r.body.total, r.body.items.length);
  // 只能看、不能编辑的目录不列；私有上级只露「…」
  const priv = await folder(BOB, "Bob 私有");
  const inner = await folder(BOB, "共享子目录", priv);
  assert.equal((await call(BOB, `/assets/${inner}/sharing`, "PUT", { grants: [{ userId: "u_ap_alice", permission: "edit" }] })).status, 200);
  const viewOnly = await folder(BOB, "只读目录");
  await call(BOB, `/assets/${viewOnly}/sharing`, "PUT", { grants: [{ userId: "u_ap_alice", permission: "view" }] });
  const r2 = await call(ALICE, "/assets/folder-options");
  const ids = r2.body.items.map((x: any) => x.id);
  assert.ok(ids.includes(inner), "被授予可编辑的子目录在列表里");
  assert.ok(!ids.includes(viewOnly), "只读的目录不能作为移动目标");
  assert.ok(!ids.includes(priv));
  assert.deepEqual(r2.body.items.find((x: any) => x.id === inner).path, ["…"], "看不到的上级不写名字");
});

test("GET /assets?sort=name|size|updated：服务端排序，游标翻页不重不漏，目录仍在最前", async () => {
  const f = await folder(ALICE, "排序测试");
  const mk = async (name: string, content: string) => (await addResource(alice, "artifact", name, { format: "html", content, description: "", agentId: "", sessionId: "" }, "", { parentId: f })).id;
  const tick = () => new Promise((r) => setTimeout(r, 5));
  await mk("b 中等", "x".repeat(500));
  await tick();
  await mk("a 最小", "x");
  await tick();
  await mk("c 最大", "x".repeat(5000));
  await folder(ALICE, "z 子目录", f);
  const all = async (sort: string) => {
    const out: string[] = [];
    let cursor = "";
    for (let i = 0; i < 10; i++) {
      const r = await call(ALICE, `/assets?parentId=${f}&sort=${sort}&limit=2${cursor ? "&cursor=" + cursor : ""}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      out.push(...r.body.items.map((x: any) => x.name));
      if (!r.body.nextCursor) break;
      cursor = r.body.nextCursor;
    }
    return out;
  };
  assert.deepEqual(await all("name"), ["z 子目录", "a 最小", "b 中等", "c 最大"]);
  assert.deepEqual(await all("size"), ["z 子目录", "c 最大", "b 中等", "a 最小"]);
  assert.deepEqual(await all("updated"), ["z 子目录", "c 最大", "a 最小", "b 中等"]);
  assert.equal((await call(ALICE, `/assets?parentId=${f}&sort=bogus`)).status, 400);
});
