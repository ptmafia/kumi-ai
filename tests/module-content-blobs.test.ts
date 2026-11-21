/**
 * 官方模块的大内容放对象存储（设计 §11，迁移 1758000080700-ModuleContentBlobs）：
 * - 落地页草稿、版本源与成品、修订快照、表单草稿与版本定义、组件代码都以 sha 存，表里没有大文本列；读写经 API 照旧；
 * - 迁移把现有内容搬进对象存储并回填 sha，可重复执行（先 down 回到旧表结构、写入旧格式的行，再 up 两次）；
 * - 保留期回收不删这些仍被引用的内容；
 * - 历史内容读失败时，图片引用重算只登记新引用、不删旧引用（少算要保留的图会让线上页图片 404），保存 / 存版本照常成功。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRow, insertRow, countRows, deleteRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("module-blobs");
await import("../server/assets/hooks");
const app = await startApp();
const { getDataSource } = await import("../server/db/data-source.ts");
const { getBlobText, hasBlob } = await import("../server/blobs/store.ts");
const { ModuleContentBlobs1758000080700, MODULE_CONTENT_COLUMNS, moveModuleContent } = await import("../server/db/migrations/1758000080700-ModuleContentBlobs.ts");

after(async () => {
  await app.close();
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;

async function columns(table: string): Promise<string[]> {
  const q = getDataSource().createQueryRunner();
  try {
    return q.connection.options.type === "postgres"
      ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
      : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
  } finally {
    await q.release();
  }
}

const text = (sha: string) => getBlobText(ws, sha);

test("draft and versions stored as blobs not columns", async () => {
  for (const c of MODULE_CONTENT_COLUMNS) {
    const cols = await columns(c.table);
    assert.ok(!cols.includes(c.col), `${c.table}.${c.col} 不再是列`);
    assert.ok(cols.includes(`${c.col}Sha`) && cols.includes(`${c.col}Size`), `${c.table}.${c.col}Sha / Size`);
  }
  // 落地页：建、存草稿、存版本，读出与存下一致
  const p = await app.request("/landing-pages", "POST", { name: "对象存储页" });
  assert.equal(p.status, 200, p.text);
  const edited = String(p.body.draft).replace("</section>", '<h2 data-pt-type="text">放在对象存储里</h2></section>');
  const s = await app.request(`/landing-pages/${p.body.id}/draft`, "PUT", { baseRev: p.body.draftRev, source: edited });
  assert.equal(s.status, 200, s.text);
  const row = await findRow("landing_pages", { id: p.body.id });
  const saved = await text(row.draftSha);
  assert.match(saved, /放在对象存储里/);
  assert.equal(Number(row.draftSize), Buffer.byteLength(saved));
  assert.equal((await app.request(`/landing-pages/${p.body.id}`)).body.draft, saved, "API 读回的草稿就是对象存储里的");
  // 过期修订号照旧 409，内容不变
  const stale = await app.request(`/landing-pages/${p.body.id}/draft`, "PUT", { baseRev: p.body.draftRev, source: p.body.draft });
  assert.equal(stale.status, 409);
  assert.equal((await findRow("landing_pages", { id: p.body.id })).draftSha, row.draftSha);
  // 修订快照是改之前的草稿
  const rev = await findRow("module_revisions", { assetId: p.body.id });
  assert.equal(await text(rev.snapshotSha), p.body.draft);
  // 版本：源与成品
  const v = await app.request(`/landing-pages/${p.body.id}/versions`, "POST", { note: "v1" });
  assert.equal(v.status, 200, v.text);
  const vr = await findRow("landing_page_versions", { pageId: p.body.id, version: 1 });
  assert.equal(await text(vr.sourceSha), saved);
  assert.ok(vr.compiledSha, "有成品");
  const html = await app.request(`/landing-pages/${p.body.id}/versions/1/html`);
  assert.equal(html.body.html, await text(vr.compiledSha));

  // 表单：草稿与发布版本定义
  const f = await app.request("/forms", "POST", { name: "对象存储表单", template: "nps" });
  assert.equal(f.status, 200, f.text);
  const fr = await findRow("forms", { id: f.body.id });
  assert.deepEqual(JSON.parse(await text(fr.draftSha)).steps.length > 0, true);
  const pub = await app.request(`/forms/${f.body.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const fv = await findRow("form_versions", { formId: f.body.id, version: 1 });
  assert.ok(JSON.parse(await text(fv.defSha)).steps.length > 0);
  // 填写页用的对外定义：从对象存储里的版本定义来
  const { publishedDef } = await import("../server/forms/service.ts");
  const pd = await publishedDef((await findRow("forms", { id: f.body.id }))!);
  assert.equal(pd?.version, 1);
  assert.equal(pd?.def.steps.length, JSON.parse(await text(fv.defSha)).steps.length);

  // 组件：代码
  const COMPONENT = { name: "价格卡", html: '<div class="price-card"><strong>¥199</strong></div>', css: ".price-card{padding:16px}", js: "void 0", settings: [] };
  const c = await app.request("/lp-components", "POST", COMPONENT);
  assert.equal(c.status, 200, c.text);
  const cr = await findRow("lp_components", { id: c.body.id });
  assert.deepEqual([await text(cr.htmlSha), await text(cr.cssSha), await text(cr.jsSha)], [COMPONENT.html, COMPONENT.css, COMPONENT.js]);
  const got = await app.request(`/lp-components/${c.body.id}`);
  assert.equal(got.body.html ?? got.body.data?.html, COMPONENT.html, "读组件照旧带代码");
});

test("migration moves existing content idempotently", async () => {
  const ds = getDataSource();
  const pg = ds.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const q = ds.createQueryRunner();
  const m = new ModuleContentBlobs1758000080700();
  try {
    const page = await findRow("landing_pages", { workspaceId: ws });
    const before = await getBlobText(ws, page.draftSha);
    // 回到旧表结构（内容从对象存储写回列）
    await m.down(q);
    assert.ok((await columns("landing_pages")).includes("draft"));
    assert.ok(!(await columns("landing_pages")).includes("draftSha"));
    const old = ((await q.query(`SELECT "draft" FROM "landing_pages" WHERE "id" = ${p(1)}`, [page.id])) as { draft: string }[])[0]!;
    assert.equal(old.draft, before, "回退时内容原样写回列");
    // 旧格式写进一份新内容（还不在对象存储里）
    const legacy = before.replace("</section>", '<p data-pt-type="text">迁移前写进列里的</p></section>');
    await q.query(`UPDATE "landing_pages" SET "draft" = ${p(1)} WHERE "id" = ${p(2)}`, [legacy, page.id]);
    // 第一次：加列、搬、核对；只搬不删列时可以再跑一次，不再搬
    await moveModuleContent(q);
    assert.equal(await moveModuleContent(q), 0, "已经回填过的行不再处理");
    await m.up(q);
    await m.up(q); // 旧列已删：什么都不做
  } finally {
    await q.release();
  }
  for (const c of MODULE_CONTENT_COLUMNS) assert.ok(!(await columns(c.table)).includes(c.col), `${c.table}.${c.col} 已删`);
  const row = await findRow("landing_pages", { workspaceId: ws });
  assert.match(await getBlobText(ws, row.draftSha), /迁移前写进列里的/);
  assert.ok(await hasBlob(ws, row.draftSha));
  // 迁移后主线照常：读页面、存草稿
  const r = await app.request(`/landing-pages/${row.id}`);
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.draft, /迁移前写进列里的/);
  const s = await app.request(`/landing-pages/${row.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: r.body.draft });
  assert.equal(s.status, 200, s.text);
});

test("retention keeps module content blobs that are still referenced", async () => {
  const { utimes } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { dataDir } = await import("../server/store.ts");
  const { runRetention } = await import("../server/engine/retention.ts");
  const row = await findRow("landing_pages", { workspaceId: ws });
  const comp = await findRow("lp_components", { workspaceId: ws });
  const fv = await findRow("form_versions", { workspaceId: ws });
  const old = new Date(Date.now() - 30 * 86_400_000);
  for (const sha of [row.draftSha, comp.htmlSha, fv.defSha]) await utimes(join(dataDir, "artifacts", ws, sha), old, old);
  const { putBlob } = await import("../server/blobs/store.ts");
  const orphan = await putBlob(ws, "没人引用的旧草稿");
  await utimes(join(dataDir, "artifacts", ws, orphan.sha), old, old);
  await runRetention({ days: 90 });
  for (const sha of [row.draftSha, comp.htmlSha, fv.defSha]) assert.ok(await hasBlob(ws, sha), `仍被引用的 ${sha.slice(0, 8)} 保留`);
  assert.equal(await hasBlob(ws, orphan.sha), false, "无引用的删掉");
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const uploadImage = async (name: string) => {
  const r = await app.request(`/images?name=${encodeURIComponent(name)}&originalBytes=${PNG.byteLength}`, "POST", { dataUrl: `data:image/png;base64,${PNG.toString("base64")}` });
  assert.ok(r.status === 200 || r.status === 201, r.text);
  return r.body as { assetId: string; url: string; sha: string };
};
const withImg = (draft: string, url: string) => draft.replace("</section>", `<picture data-pt-type="media"><img src="${url}" alt="" class="w-full"></picture></section>`);
/** 给页面加一条快照在对象存储里读不到的修订（模拟读历史失败） */
const badRevision = (pageId: string) =>
  insertRow("module_revisions", { assetId: pageId, rev: 99, workspaceId: ws, label: "坏快照", source: "user", snapshotSha: "f".repeat(64), snapshotSize: 1, sessionId: null, createdAt: Date.now() });

test("history read failure keeps image references", async () => {
  const { syncPageImages } = await import("../server/landing-pages/compile.ts");
  const owner = { workspaceId: ws, userId: boot.user.id, role: "owner" as const };
  const p = await app.request("/landing-pages", "POST", { name: "引用保留" });
  assert.equal(p.status, 200, p.text);
  const pageId = p.body.id as string;
  // 一张早已不在草稿里、过了宽限期的图（只在历史里用到时才该保留）
  await insertRow("module_media", { id: "mm_keep_on_fail", workspaceId: ws, ownerAssetId: pageId, sha256: "e".repeat(64), mime: "image/png", bytes: 1, fileAssetId: null, createdAt: 0, seenAt: 0 });
  await badRevision(pageId);
  // 读历史失败：调用不报错，新引用照登记，旧引用不删
  const img = await uploadImage("新图.png");
  await syncPageImages(owner, pageId, withImg(p.body.draft, img.url));
  assert.equal(await countRows("module_media", { id: "mm_keep_on_fail" }), 1, "旧引用没被删");
  assert.equal(await countRows("module_media", { ownerAssetId: pageId, sha256: img.sha }), 1, "新引用照常登记");
  // 对照：历史都读得到、也没用到那张旧图时，过了宽限期的引用照常删
  await deleteRows("module_revisions", { assetId: pageId, rev: 99 });
  await syncPageImages(owner, pageId, withImg(p.body.draft, img.url));
  assert.equal(await countRows("module_media", { id: "mm_keep_on_fail" }), 0);
});

test("createVersion succeeds and registers new images when history read fails", async () => {
  const p = await app.request("/landing-pages", "POST", { name: "存版本读历史失败" });
  assert.equal(p.status, 200, p.text);
  const pageId = p.body.id as string;
  const img = await uploadImage("版本里的新图.png");
  // 草稿里的图直接写进库（不经保存，引用还没登记），再放一条读不到的修订
  const { putBlob } = await import("../server/blobs/store.ts");
  const ref = await putBlob(ws, withImg(p.body.draft, img.url));
  const { updateRows } = await import("./helpers/db.ts");
  await updateRows("landing_pages", { id: pageId }, { draftSha: ref.sha, draftSize: ref.size });
  await badRevision(pageId);
  assert.equal(await countRows("module_media", { ownerAssetId: pageId, sha256: img.sha }), 0);
  const v = await app.request(`/landing-pages/${pageId}/versions`, "POST", { note: "读历史失败也能存" });
  assert.equal(v.status, 200, v.text);
  assert.equal(await countRows("module_media", { ownerAssetId: pageId, sha256: img.sha }), 1, "新版本里的图登记上了（托管页能出图）");
  const vr = await findRow("landing_page_versions", { pageId, version: 1 });
  assert.match(await getBlobText(ws, vr.sourceSha), new RegExp(img.sha));
});
