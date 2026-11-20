/**
 * 图片 = file 资产（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3、§10-2）：按人复用、读权限（图片或任一引用它的资产）、
 * 自动入库的归属与来源、服务端转 WebP、旧 module_media 迁移与地址改写、发布补 alt、AI 写替代文字（completeOnce 带图片）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser } from "./helpers/db.ts";
import type { Context } from "../server/store";

await setupTestDb("images-assets");
await import("../server/assets/hooks");
const { repo, getDataSource } = await import("../server/db/data-source.ts");
const { Assets, AssetFiles, Memberships, ModuleMedia, LandingPages, LandingPageVersions, ModuleRevisions } = await import("../server/db/entities.ts");

// 落地页 / 表单的草稿在对象存储里（迁移 1758000080700）：测试读写时经这几个小助手
const { getBlobText, putBlob } = await import("../server/blobs/store.ts");
const lpRow = async (where: { id: string }) => {
  const r = await repo(LandingPages).findOneByOrFail(where);
  return { ...r, draft: await getBlobText(r.workspaceId, r.draftSha) };
};
const contentCols = async (ws: string, col: string, text: string) => {
  const ref = await putBlob(ws, text);
  return { [`${col}Sha`]: ref.sha, [`${col}Size`]: ref.size };
};
const S = await import("../server/images/service.ts");
const { sendImage } = await import("../server/images/api.ts");
const { describeImage, setImageMeta } = await import("../server/images/describe.ts");
const { toWebp, fitLongEdge, _setConvertTimeoutForTests } = await import("../server/images/convert.ts");
const LP = await import("../server/landing-pages/service.ts");
const { storeMedia } = await import("../server/landing-pages/media.ts");
const { finalizeHtml, pageIssues, mediaShasOf } = await import("../server/landing-pages/compile.ts");
const { migrateLegacyMedia } = await import("../server/db/migrations/1758000080600-ImageAssets.ts");
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
const { dataDir } = await import("../server/store.ts");
const net = await import("../server/network.ts");
const { imageUrl, imageSize, fillImageAlts } = await import("../shared/images.ts");

S._setAutoDescribeForTests(false);
after(async () => {
  await S._waitImageTasks();
  await teardownTestDb();
});

const WS = "ws_img";
const { ctx: A } = await seedWorkspace({ workspaceId: WS, userId: "u_img_a" });
await seedUser("u_img_b");
await seedUser("u_img_c");
await repo(Memberships).insert({ workspaceId: WS, userId: "u_img_b", role: "editor" });
await repo(Memberships).insert({ workspaceId: WS, userId: "u_img_c", role: "editor" });
const B: Context = { workspaceId: WS, userId: "u_img_b", role: "editor" };
const C: Context = { workspaceId: WS, userId: "u_img_c", role: "editor" };

// 2×1 的 PNG（RGBA）
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQg0AD3oDfnfpf5cAAAAASUVORK5CYII=", "base64");
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const summaryOf = async (id: string) => JSON.parse((await repo(Assets).findOneByOrFail({ id })).summary) as Record<string, any>;
const setVisibility = (id: string, visibility: string) => repo(Assets).update({ id }, { visibility });

/** 假 ServerResponse：收状态与正文 */
function fakeRes() {
  const out = { status: 0, headers: {} as Record<string, string>, body: Buffer.alloc(0) };
  return { out, res: { writeHead: (s: number, h: Record<string, string>) => ((out.status = s), (out.headers = h)), end: (b?: Uint8Array) => (out.body = Buffer.from(b ?? [])) } as any };
}
async function read(ctx: Context, url: string): Promise<number> {
  const m = /^\/api\/files\/([^/]+)\/(.+)$/.exec(url)!;
  const { out, res } = fakeRes();
  try {
    await sendImage(res, ctx, m[1]!, m[2]!);
    return out.status;
  } catch (e) {
    return (e as { status?: number }).status ?? 500;
  }
}

async function page(ctx: Context, name: string) {
  const r = await LP.createPage(ctx, { name }, "zh");
  const row = await lpRow({ id: r.id });
  return { id: r.id, draft: row.draft, rev: row.draftRev };
}
const withImg = (draft: string, url: string, alt = "") => draft.replace("</section>", `<picture data-pt-type="media"><img src="${url}" alt="${alt}" class="w-full"></picture></section>`);

test("same user same sha reuses asset, other user gets own", async () => {
  const a1 = await S.storeImage(A, { bytes: PNG, origin: "upload", name: "hero.png" });
  const a2 = await S.storeImage(A, { bytes: PNG, origin: "upload" });
  const b1 = await S.storeImage(B, { bytes: PNG, origin: "upload" });
  assert.equal(a1.reused, false);
  assert.equal(a2.assetId, a1.assetId, "同一个人同一张图复用");
  assert.equal(a2.reused, true);
  assert.notEqual(b1.assetId, a1.assetId, "别人传同一张图得到自己的资产");
  assert.equal(b1.sha, a1.sha, "字节只存一份");
  assert.equal(a1.url, imageUrl(a1.assetId, a1.sha, "png"));
  const s = await summaryOf(a1.assetId);
  assert.deepEqual([s.mimeType, s.width, s.height, s.origin, s.fileName], ["image/png", 2, 1, "upload", "hero.png"]);
  assert.equal((await repo(Assets).findOneByOrFail({ id: b1.assetId })).ownerId, "u_img_b");
  // 并发存同一张图：只建一个资产
  const many = await Promise.all(Array.from({ length: 5 }, () => S.storeImage(C, { bytes: PNG1, origin: "upload" })));
  assert.equal(new Set(many.map((m) => m.assetId)).size, 1);
  // SVG 不收
  await assert.rejects(S.storeImage(A, { bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), origin: "upload" }), (e: any) => e.status === 415);
});

test("image readable via referencing asset only", async () => {
  const img = await S.storeImage(A, { bytes: PNG1, origin: "upload" });
  assert.equal(await read(A, img.url), 200);
  assert.equal(await read(C, img.url), 404, "私有图片：别人看不到");
  assert.equal(await read(A, img.url.replace(".png", ".jpg")), 404, "扩展名要和类型一致");
  const p = await page(A, "带图的页");
  const saved = await LP.saveDraft(A, p.id, p.rev, withImg(p.draft, img.url), "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: p.id, sha256: img.sha, fileAssetId: img.assetId }), 1, "保存草稿登记引用");
  assert.equal(await read(C, img.url), 404, "页面也是私有的：还是看不到");
  await setVisibility(p.id, "view");
  assert.equal(await read(C, img.url), 200, "能看引用它的页面就能看这张图");
  await setVisibility(p.id, "private");
  assert.equal(await read(C, img.url), 404);
  // 别人把看不到的图写进自己的页面：不登记引用，页面检查报找不到，也借不到读权限
  const q = await page(C, "借图");
  await setVisibility(q.id, "view");
  await LP.saveDraft(C, q.id, q.rev, withImg(q.draft, img.url), "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: q.id }), 0);
  assert.ok(pageIssues(withImg(q.draft, img.url), await mediaShasOf(WS, q.id)).some((i) => i.rule === "MEDIA_MISSING"));
  assert.equal(await read(B, img.url), 404);
  // 不再出现的引用：一天内留着（上传了还没插进页面），之后删；版本里用到的留着
  const row = (await LP.loadPage(A, p.id)).row;
  await LP.saveDraft(A, p.id, row.draftRev, p.draft, "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: p.id }), 1);
  // 第一次登记早于一天、但最近还在源里出现过：不删（余地按最后一次出现算）
  await repo(ModuleMedia).update({ ownerAssetId: p.id }, { createdAt: Date.now() - 2 * 86_400_000 });
  const row2 = (await LP.loadPage(A, p.id)).row;
  await LP.saveDraft(A, p.id, row2.draftRev, p.draft + " ", "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: p.id }), 1);
  // 修订快照里还用着（撤销 / 恢复要用）：不删
  await repo(ModuleMedia).update({ ownerAssetId: p.id }, { seenAt: Date.now() - 2 * 86_400_000 });
  const row3 = (await LP.loadPage(A, p.id)).row;
  await LP.saveDraft(A, p.id, row3.draftRev, p.draft + "  ", "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: p.id }), 1, "修订里还有");
  // 修订也淘汰了、版本里没有：删
  await repo(ModuleRevisions).delete({ assetId: p.id });
  const row4 = (await LP.loadPage(A, p.id)).row;
  await repo(ModuleRevisions).delete({ assetId: p.id });
  await LP.saveDraft(A, p.id, row4.draftRev, p.draft + "   ", "zh");
  await repo(ModuleRevisions).delete({ assetId: p.id });
  await LP.saveDraft(A, p.id, row4.draftRev + 1, p.draft + "    ", "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: p.id }), 0, "过了余地期删掉");
  void saved;
});

test("collaborator undo keeps and re-registers someone else's private image", async () => {
  const img = await S.storeImage(A, { bytes: new Uint8Array(PNG), origin: "upload", name: "collab" });
  const p = await page(A, "共同编辑");
  await setVisibility(p.id, "edit");
  const r1 = await LP.saveDraft(A, p.id, p.rev, withImg(p.draft, img.url), "zh");
  assert.equal(await read(B, img.url), 200, "B 经页面能读");
  // B 删掉图、保存；过了余地期再保存：修订快照里还有，引用留着
  const r2 = await LP.saveDraft(B, p.id, r1.rev, p.draft, "zh");
  await repo(ModuleMedia).update({ ownerAssetId: p.id }, { createdAt: 0, seenAt: 0 });
  const r3 = await LP.saveDraft(B, p.id, r2.rev, p.draft + " ", "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: p.id, sha256: img.sha }), 1);
  // B 撤销回带图的草稿：照常能读、页面检查不报找不到
  await LP.saveDraft(B, p.id, r3.rev, withImg(p.draft, img.url), "zh");
  assert.equal(await read(B, img.url), 200);
  assert.ok(!pageIssues(withImg(p.draft, img.url), await mediaShasOf(WS, p.id)).some((i) => i.rule === "MEDIA_MISSING"));
  // B 把这张图复制进自己的页面（B 经 A 的页面读得到这份字节）：登记得上
  const q = await page(B, "B 的副本");
  await LP.saveDraft(B, q.id, q.rev, withImg(q.draft, img.url), "zh");
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: q.id, fileAssetId: img.assetId }), 1);
});

test("external and figma images become image assets with origin", async () => {
  const srv = createServer((req, res) => {
    if (req.url === "/a.png") res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
  net._setUrlRewriteForTests((u) => u.replace("https://img.example.test/", `http://127.0.0.1:${(srv.address() as any).port}/`));
  try {
    const p = await page(A, "外链与 Figma");
    await setVisibility(p.id, "edit");
    // 编辑者 B 保存了带外链图的草稿：图归页面所有者 A，来源 url，转成 WebP
    const r = await LP.saveDraft(B, p.id, p.rev, withImg(p.draft, "https://img.example.test/a.png"), "zh");
    const ref = /\/api\/files\/([^/]+)\/([a-f0-9]{64})\.webp/.exec(r.source ?? "");
    assert.ok(ref, r.source);
    const ext = await repo(Assets).findOneByOrFail({ id: ref![1]! });
    assert.equal(ext.ownerId, "u_img_a");
    assert.equal(ext.visibility, "private");
    const s = await summaryOf(ext.id);
    assert.deepEqual([s.origin, s.mimeType, s.width, s.height], ["url", "image/webp", 2, 1]);
    assert.equal(await read(B, `/api/files/${ref![1]}/${ref![2]}.webp`), 200, "可见性跟随页面");
    // Figma 导出
    const fig = await storeMedia(B, p.id, new Uint8Array(PNG1), "figma");
    const f = await repo(Assets).findOneByOrFail({ id: fig.assetId });
    assert.equal(f.ownerId, "u_img_a");
    assert.equal((await summaryOf(f.id)).origin, "figma");
    assert.equal(fig.mime, "image/webp");
    assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: p.id, fileAssetId: f.id }), 1);
  } finally {
    net._setUrlRewriteForTests(undefined);
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test("server-side conversion keeps gif and shrinks long edge", async () => {
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const g = await toWebp(new Uint8Array(gif), "image/gif");
  assert.equal(g.converted, false);
  assert.equal(g.mime, "image/gif");
  const w = await toWebp(new Uint8Array(PNG), "image/png");
  assert.equal(w.mime, "image/webp");
  assert.deepEqual(imageSize(w.bytes), { width: 2, height: 1 });
  assert.deepEqual(fitLongEdge(8000, 2000), { width: 4096, height: 1024 });
  // worker 里并发转（池子最多 2 个，其余排队）
  const many = await Promise.all(Array.from({ length: 5 }, () => toWebp(new Uint8Array(PNG), "image/png")));
  assert.ok(many.every((m) => m.converted && m.mime === "image/webp"));
  // 超时：保留原图（一张 1500×1500 的图转不完 5 毫秒）
  const { deflateSync, crc32 } = await import("node:zlib");
  const chunk = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(d.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(t), d])));
    return Buffer.concat([len, Buffer.from(t), d, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1500, 0);
  ihdr.writeUInt32BE(1500, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Buffer.alloc(1500 * (1 + 1500 * 3));
  for (let i = 0; i < rows.length; i++) rows[i] = (i * 2654435761) >>> 24;
  for (let y = 0; y < 1500; y++) rows[y * (1 + 1500 * 3)] = 0;
  const big = Buffer.concat([PNG.subarray(0, 8), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
  _setConvertTimeoutForTests(5);
  try {
    const t = await toWebp(new Uint8Array(big), "image/png");
    assert.deepEqual([t.converted, t.mime, t.width], [false, "image/png", 1500]);
  } finally {
    _setConvertTimeoutForTests(null);
  }
  assert.equal((await toWebp(new Uint8Array(PNG), "image/png")).converted, true, "超时结束的 worker 之后还能接着转");
  assert.deepEqual(fitLongEdge(100, 50), { width: 100, height: 50 });
});

test("migration rewrites old media urls", async () => {
  const p = await page(A, "旧页面");
  const sha = (await import("node:crypto")).createHash("sha256").update(PNG).digest("hex");
  await mkdir(join(dataDir, "artifacts", WS), { recursive: true });
  if (!existsSync(join(dataDir, "artifacts", WS, sha))) await writeFile(join(dataDir, "artifacts", WS, sha), PNG);
  const old = `/api/landing-pages/${p.id}/media/${sha}.png`;
  const draft = withImg(p.draft, `http://localhost:3008${old}`);
  await repo(LandingPages).update({ id: p.id }, await contentCols(WS, "draft", draft));
  await repo(LandingPageVersions).insert({ pageId: p.id, version: 1, workspaceId: WS, ...(await contentCols(WS, "source", draft)), ...(await contentCols(WS, "compiled", `<img src="${old}">`)), compilerVersion: "x", issues: "[]", trackKeys: null, note: null, createdBy: "u_img_a", createdAt: Date.now(), published: 0 });
  await repo(ModuleRevisions).insert({ assetId: p.id, rev: 1, workspaceId: WS, label: "x", source: "user", ...(await contentCols(WS, "snapshot", JSON.stringify({ html: old }))), sessionId: null, createdAt: Date.now() });
  await repo(ModuleMedia).insert({ id: "mm_legacy", workspaceId: WS, ownerAssetId: p.id, sha256: sha, mime: "image/png", bytes: PNG.byteLength, fileAssetId: null, createdAt: Date.now() });
  // 引用它的资产已经没了的孤儿行：不建资产
  await repo(ModuleMedia).insert({ id: "mm_orphan", workspaceId: WS, ownerAssetId: "landing_page_gone", sha256: sha, mime: "image/png", bytes: 1, fileAssetId: null, createdAt: Date.now() });
  const q = getDataSource().createQueryRunner();
  try {
    assert.ok((await migrateLegacyMedia(q)) >= 0);
    assert.equal(await migrateLegacyMedia(q), 0, "可重复执行");
  } finally {
    await q.release();
  }
  const mm = await repo(ModuleMedia).findOneByOrFail({ id: "mm_legacy" });
  assert.ok(mm.fileAssetId);
  assert.equal((await repo(ModuleMedia).findOneByOrFail({ id: "mm_orphan" })).fileAssetId, null);
  const a = await repo(Assets).findOneByOrFail({ id: mm.fileAssetId! });
  assert.equal(a.ownerId, "u_img_a");
  const s = JSON.parse(a.summary);
  // A 之前已经上传过同一张图（第一个测试）：复用那份，不另建；来源保持原样
  assert.ok(["upload", "migrated"].includes(s.origin));
  const url = `/api/files/${a.id}/${sha}.png`;
  const row = await lpRow({ id: p.id });
  assert.ok(row.draft.includes(`src="${url}"`), row.draft);
  assert.ok(!row.draft.includes("/api/landing-pages/"));
  const v = await repo(LandingPageVersions).findOneByOrFail({ pageId: p.id, version: 1 });
  assert.ok((await getBlobText(WS, v.sourceSha)).includes(url) && (await getBlobText(WS, v.compiledSha!)).includes(url));
  assert.ok((await getBlobText(WS, (await repo(ModuleRevisions).findOneByOrFail({ assetId: p.id, rev: 1 })).snapshotSha)).includes(url));
  assert.equal(await read(A, url), 200);
});

test("migration creates a migrated asset for a fresh owner", async () => {
  const { ctx: D } = await seedWorkspace({ workspaceId: "ws_img_mig", userId: "u_img_d" });
  const p = await page(D, "迁移新建");
  const sha = (await import("node:crypto")).createHash("sha256").update(PNG1).digest("hex");
  await mkdir(join(dataDir, "artifacts", D.workspaceId), { recursive: true });
  await writeFile(join(dataDir, "artifacts", D.workspaceId, sha), PNG1);
  await repo(LandingPages).update({ id: p.id }, await contentCols(D.workspaceId, "draft", withImg(p.draft, `/api/landing-pages/${p.id}/media/${sha}.png`)));
  await repo(ModuleMedia).insert({ id: "mm_fresh", workspaceId: D.workspaceId, ownerAssetId: p.id, sha256: sha, mime: "image/png", bytes: PNG1.byteLength, fileAssetId: null, createdAt: Date.now() });
  const q = getDataSource().createQueryRunner();
  try {
    assert.equal(await migrateLegacyMedia(q), 1);
  } finally {
    await q.release();
  }
  const mm = await repo(ModuleMedia).findOneByOrFail({ id: "mm_fresh" });
  const a = await repo(Assets).findOneByOrFail({ id: mm.fileAssetId! });
  const s = JSON.parse(a.summary);
  assert.deepEqual([a.ownerId, a.visibility, s.origin, s.width, s.height], ["u_img_d", "private", "migrated", 1, 1]);
  const f = await repo(AssetFiles).findOneByOrFail({ id: a.locatorId! });
  assert.equal(JSON.parse(f.image!).origin, "migrated");
  assert.equal(await read(D, `/api/files/${a.id}/${sha}.png`), 200);
  // 引用跟着一起来：页面检查不报找不到
  const row = await lpRow({ id: p.id });
  assert.ok(!pageIssues(row.draft, await mediaShasOf(D.workspaceId, p.id)).some((i) => i.rule === "MEDIA_MISSING"));
});

test("alt filled on publish", async () => {
  const img = await S.storeImage(A, { bytes: new Uint8Array(PNG1), origin: "upload", name: "bottle" });
  assert.ok(await setImageMeta(WS, img.assetId, { alt: "红色的瓶子 \"限定\"" }));
  const p = await page(A, "补 alt");
  const r = (await LP.loadPage(A, p.id)).row;
  const doc = `<html><head></head><body><img src="${img.url}" alt=""><img src="${img.url}" alt="已写好的"><img class="x" src="http://h.test${img.url}"></body></html>`;
  await LP.saveDraft(A, p.id, r.draftRev, withImg(p.draft, img.url), "zh");
  const html = finalizeHtml(doc, p.id, "https://kumi.test", await S.altsOf(WS, p.id));
  assert.match(html, /<img src="img\/[a-f0-9]{64}\.png" alt="红色的瓶子 &quot;限定&quot;">/, "空 alt 用资产的替代文字补上");
  assert.match(html, /alt="已写好的"/, "写了 alt 的不覆盖");
  assert.match(html, /<img alt="红色的瓶子 &quot;限定&quot;" class="x" src="img\//, "没有 alt 属性的补上");
  assert.ok(!html.includes("/api/files/"), "不留登录才能看的地址");
  assert.equal(fillImageAlts(doc, new Map()), doc);
});

test("describeImage writes alt via completeOnce with image parts", async () => {
  const img = await S.storeImage(B, { bytes: new Uint8Array(PNG), origin: "upload", name: "desc" });
  let seen: any = null;
  _setCompleteOnceForTests(async (_ctx, p) => ((seen = p), { text: "“A tiny red pixel”", imagesDropped: false }));
  try {
    assert.equal(await describeImage(B, img.assetId), "A tiny red pixel");
    assert.equal(seen.user[1].type, "image");
    assert.equal(seen.user[1].mimeType, "image/png");
    assert.equal((await summaryOf(img.assetId)).alt, "A tiny red pixel");
    // 已有替代文字（人改过的）不覆盖
    _setCompleteOnceForTests(async () => ({ text: "other", imagesDropped: false }));
    assert.equal(await describeImage(B, img.assetId), null);
    // 模型看不了图：不写
    await setImageMeta(WS, img.assetId, { alt: "" });
    _setCompleteOnceForTests(async () => ({ text: "guess", imagesDropped: true }));
    assert.equal(await describeImage(B, img.assetId), null);
    assert.equal((await summaryOf(img.assetId)).alt, "");
    // 只回文字的替身当作图片没被去掉；字符串调用保持返回字符串
    _setCompleteOnceForTests(async () => "plain");
    const { completeOnce } = await import("../server/engine/complete.ts");
    assert.deepEqual(await completeOnce(B, { system: "s", user: [{ type: "text", text: "x" }] }, { source: "image_alt", sourceRef: null }), { text: "plain", imagesDropped: false });
    assert.equal(await completeOnce(B, { system: "s", user: "x" }, { source: "image_alt", sourceRef: null }), "plain");
  } finally {
    _setCompleteOnceForTests(null);
  }
});
