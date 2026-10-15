/**
 * 新建应用「选素材」（规模化审查 S-48）：服务端按「我能编辑的 HTML 页面或项目包（zip）」过滤、分页、搜索，带总数。
 * 以前取前 100 个页面和文件再在前端筛，第 100 个以后的素材永远选不到。
 *   GET /assets?kind=page,file&flat=1&need=edit&publishable=1&q=
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("assets-publishable");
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
const { addMember } = await import("./helpers/apps.ts");
const repo = await import("../server/assets/repo.ts");
const ws = "ws_publishable";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_pb_owner", name: "PB" });
const sato = await addMember(ws, "u_pb_sato", "editor");
const viewer = await addMember(ws, "u_pb_viewer", "viewer");
for (const [tok, uid] of [["tok_pb_sato", sato.userId], ["tok_pb_viewer", viewer.userId]] as const)
  await insertRow("auth_sessions", { token: sha(tok), userId: uid, expiresAt: Date.now() + 3600_000 });
const get = async (tok: string, path: string) => {
  const r = await fetch(base + "/api" + path, { headers: { cookie: `kumi_session=${tok}`, "x-workspace-id": ws, origin: base } });
  return { status: r.status, body: (await r.json()) as any };
};
// 正文持有人（产品稳定性审查 C1）：文件资产只能引用写入者存过的正文，这里直接登记，模拟 storeAssetBytes
const { recordBlobHolder } = await import("../server/assets/blobs");
const file = async (ctx: any, name: string, mimeType: string) => {
  await recordBlobHolder(ctx, "0".repeat(64));
  return repo.createAsset(ctx, "file", name, { fileName: name, mimeType, size: 10, sha: "0".repeat(64) });
};
// 佐藤自己的：页面 2 个、zip 1 个、普通文件 1 个
const p1 = await repo.createAsset(sato, "page", "落地页 A", { content: "<p/>" });
const p2 = await repo.createAsset(sato, "page", "活动页 B", { content: "<p/>" });
const z1 = await file(sato, "官网.zip", "application/zip");
await file(sato, "说明.txt", "text/plain");
// 所有者的：一个对全员可编辑的页面、一个只读分享的页面、一个私有的 zip
const shared = await repo.createAsset(owner, "page", "全员可编辑的页面", { content: "<p/>" }, { visibility: "edit" });
await repo.createAsset(owner, "page", "只读的页面", { content: "<p/>" }, { visibility: "view" });
await file(owner, "私有.zip", "application/zip");

const path = (q = "", extra = "") => `/assets?kind=page,file&flat=1&need=edit&publishable=1&limit=2${q ? `&q=${encodeURIComponent(q)}` : ""}${extra}`;

test("只列我能编辑的 HTML 页面与 zip；分页、总数", async () => {
  const seen: string[] = [];
  let cursor: string | null = null;
  let first = true;
  do {
    const r: any = await get("tok_pb_sato", path("", cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    if (first) assert.equal(r.body.total, 4);
    first = false;
    seen.push(...r.body.items.map((x: any) => x.id));
    cursor = r.body.nextCursor;
  } while (cursor);
  assert.deepEqual(seen.sort(), [p1.id, p2.id, z1.id, shared.id].sort());
});

test("搜索：名称", async () => {
  const r = await get("tok_pb_sato", path("落地"));
  assert.deepEqual(r.body.items.map((x: any) => x.id), [p1.id]);
  assert.equal(r.body.total, 1);
});

test("查看者：能编辑的为空", async () => {
  const r = await get("tok_pb_viewer", path());
  assert.equal(r.body.total, 0);
});
