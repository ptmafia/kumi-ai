/** 链接分享（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.1）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("asset-links");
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
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_links";
await seedWorkspace({ workspaceId: ws, userId: "u_lk_owner", name: "L" });
const alice = await addMember(ws, "u_lk_alice", "editor");
await addMember(ws, "u_lk_bob", "editor");
await seedWorkspace({ workspaceId: "ws_links_other", userId: "u_lk_outsider", name: "Other" });
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_lk_owner");
const ALICE = await cookieOf("u_lk_alice");
const BOB = await cookieOf("u_lk_bob");
const OUT = await cookieOf("u_lk_outsider");
const call = async (cookie: string | null, path: string, method = "GET", body?: unknown, wsId = ws) => {
  const headers: Record<string, string> = { "content-type": "application/json", origin: base, "x-workspace-id": wsId };
  if (cookie) headers.cookie = cookie;
  const r = await fetch(base + "/api" + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 文件下载 */
  }
  return { status: r.status, body: json, text, headers: r.headers };
};

test("空间内链接：本空间成员打开即获得查看权限；外人、撤销、过期一律 404", async () => {
  const p = await repo.createAsset(alice, "page", "方案", { content: "<p>方案</p>" });
  assert.equal((await call(BOB, `/assets/${p.id}`)).status, 404);
  const link = await call(ALICE, `/assets/${p.id}/links`, "POST", { audience: "workspace" });
  assert.equal(link.status, 201, JSON.stringify(link.body));
  const opened = await call(BOB, `/links/${link.body.token}/open`, "POST", {});
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.body, { workspaceId: ws, assetId: p.id, kind: "page" });
  assert.equal((await call(BOB, `/assets/${p.id}`)).body.asset.permission, "view");
  assert.equal((await call(OUT, `/links/${link.body.token}/open`, "POST", {}, "ws_links_other")).status, 404, "外人");
  assert.equal((await call(ALICE, `/assets/${p.id}/links`)).body.length, 1, "能再次复制");
  assert.equal((await call(ALICE, `/assets/${p.id}/links/${link.body.id}`, "DELETE")).status, 200);
  assert.equal((await call(BOB, `/links/${link.body.token}/open`, "POST", {})).status, 404, "撤销后失效");
  const short = await call(ALICE, `/assets/${p.id}/links`, "POST", { audience: "workspace", expiresInDays: 1 });
  const { repo: r } = await import("../server/db/data-source.ts");
  const { AssetLinks } = await import("../server/db/entities.ts");
  await r(AssetLinks).update({ id: short.body.id }, { expiresAt: Date.now() - 1 });
  assert.equal((await call(BOB, `/links/${short.body.token}/open`, "POST", {})).status, 404, "过期后失效");
  assert.equal((await call(BOB, `/links/garbage/open`, "POST", {})).status, 404);
  assert.equal((await call(BOB, `/assets/${p.id}/links`, "POST", { audience: "workspace" })).status, 403, "只有管理者能建链接");
});

test("公开链接：默认关闭；开启后页面可匿名只读打开；不支持的类型 400；关闭开关、进回收站即失效；彻底删除连链接一起删", async () => {
  const p = await repo.createAsset(alice, "page", "公开页", { content: "<h1>hello</h1>" });
  assert.equal((await call(ALICE, `/assets/${p.id}/links`, "POST", { audience: "public" })).status, 403);
  assert.equal((await call(ALICE, "/settings/sharing", "PATCH", { publicLinks: true })).status, 403, "只有所有者能开");
  assert.equal((await call(OWNER, "/settings/sharing", "PATCH", { publicLinks: true })).status, 200);
  const agent = await repo.createAsset(alice, "agent", "A", {});
  assert.equal((await call(ALICE, `/assets/${agent.id}/links`, "POST", { audience: "public" })).status, 400);
  const link = await call(ALICE, `/assets/${p.id}/links`, "POST", { audience: "public" });
  assert.equal(link.status, 201);
  const pub = await call(null, `/public/links/${link.body.token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.name, "公开页");
  assert.equal(pub.body.content, "<h1>hello</h1>");
  assert.equal((await call(null, `/links/${link.body.token}/open`, "POST", {})).status, 401, "空间内打开要登录");
  // 公开链接不能当作空间内链接用来获得权限
  assert.equal((await call(BOB, `/links/${link.body.token}/open`, "POST", {})).status, 404);
  await call(OWNER, "/settings/sharing", "PATCH", { publicLinks: false });
  assert.equal((await call(null, `/public/links/${link.body.token}`)).status, 404, "关闭开关后失效");
  await call(OWNER, "/settings/sharing", "PATCH", { publicLinks: true });
  assert.equal((await call(null, `/public/links/${link.body.token}`)).status, 200);
  await repo.trashAsset(alice, p.id);
  assert.equal((await call(null, `/public/links/${link.body.token}`)).status, 404, "进回收站后失效");
  await repo.purgeAsset(alice, p.id);
  assert.equal(await countRows("asset_links", { assetId: p.id }), 0);
});

test("公开文件：一律下载（attachment、沙箱 CSP、nosniff），不在本站源下内联", async () => {
  const { storeAssetBytes } = await import("../server/engine/assets");
  const bytes = new TextEncoder().encode("<script>alert(1)</script>");
  const shaHex = await storeAssetBytes(alice, bytes);
  const f = await repo.createAsset(alice, "file", "x.html", { fileName: "x.html", mimeType: "text/html", size: bytes.length, sha: shaHex });
  const link = await call(ALICE, `/assets/${f.id}/links`, "POST", { audience: "public" });
  const meta = await call(null, `/public/links/${link.body.token}`);
  assert.equal(meta.body.file.fileName, "x.html");
  const dl = await call(null, `/public/links/${link.body.token}/file`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get("content-disposition") ?? "", /^attachment/);
  assert.equal(dl.headers.get("content-security-policy"), "sandbox");
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  assert.equal(dl.text, "<script>alert(1)</script>");
});

test("API Key 不能建链接", async () => {
  const { createLink } = await import("../server/assets/links");
  const p = await repo.createAsset(alice, "page", "k", { content: "x" });
  await assert.rejects(createLink({ ...alice, apiKeyId: "k" }, p.id, { audience: "workspace" }), (e: any) => e.status === 403);
});
