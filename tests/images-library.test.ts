/**
 * 资产库「图片」视图的服务端（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3、§10-2；server/images/library.ts）：
 * 列表与来源筛选、「全部」默认不列自动入库的图、搜索（替代文字 / 标签 / 用着它的资产）、按引用分组、详情里的引用状态、改替代文字与标签、
 * 整体替换（影响清单、每份资产一笔可撤回的修订、已发布版本不动）、草稿里用着时不能进回收站；
 * 表单接入图片资产：保存时登记引用、匿名填写页 / 预览页经 /f/<码>/img/ 读图；/api/files 跨工作空间按图片所在空间认。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("images-library");
await import("../server/assets/hooks");
const app = await startApp();
const { repo } = await import("../server/db/data-source.ts");
const { Assets, LandingPages, ModuleMedia, ModuleRevisions, Forms, Memberships, Workspaces } = await import("../server/db/entities.ts");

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
const formRow = async (where: { id: string }) => {
  const r = await repo(Forms).findOneByOrFail(where);
  return { ...r, draft: await getBlobText(r.workspaceId, r.draftSha) };
};
const S = await import("../server/images/service.ts");
const { handlePublicModules } = await import("../server/modules/public-router.ts");
const { createBlankForm, createEnding, createQuestion, createStep } = await import("../shared/forms/form.ts");
const { imageUrl } = await import("../shared/images.ts");

S._setAutoDescribeForTests(false);
const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;
after(async () => {
  await S._waitImageTasks();
  await app.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await teardownTestDb();
});

// 不同的小 PNG（1×1，改一个字节换个哈希）
const PNG = (n: number) => {
  const b = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  return `data:image/png;base64,${Buffer.concat([b, Buffer.from([n])]).toString("base64")}`;
};
const upload = async (n: number, name = `img-${n}.png`, as?: { cookie: string }) => {
  const r = await app.request(`/images?name=${encodeURIComponent(name)}&originalBytes=999999`, "POST", { dataUrl: PNG(n) }, as);
  assert.ok(r.status === 201 || r.status === 200, r.text);
  return r.body as { assetId: string; url: string; sha: string };
};
const ctxOwner = async () => {
  const b = await app.request("/bootstrap");
  return { workspaceId: app.workspace, userId: b.body.user.id, role: "owner" as const };
};

async function newPage(name: string, imgUrl?: string) {
  const c = await app.request("/landing-pages", "POST", { name });
  assert.equal(c.status, 200, c.text);
  const row = await lpRow({ id: c.body.id });
  if (!imgUrl) return { id: c.body.id as string, rev: row.draftRev };
  const source = row.draft.replace("</section>", `<picture data-pt-type="media"><img src="${imgUrl}" alt="" class="w-full"></picture></section>`);
  const s = await app.request(`/landing-pages/${c.body.id}/draft`, "PUT", { baseRev: row.draftRev, source });
  assert.equal(s.status, 200, s.text);
  return { id: c.body.id as string, rev: s.body.rev as number };
}

function formDef(title: string, img: string) {
  const def = createBlankForm("zh-CN", title);
  const s1 = createStep(1);
  const q = createQuestion("image", "pick") as any;
  q.options[0].image = img;
  s1.items.push(q);
  def.steps = [s1];
  const end = createEnding();
  (end as any).image = img;
  def.endings = [end];
  return def;
}

test("list filters by source, unused, search on alt / tag / owner name; library hides auto images", async () => {
  const a = await upload(1, "hero.png");
  const b = await upload(2, "texture.png");
  const ctx = await ctxOwner();
  const auto = await S.storeImage(ctx, { bytes: Buffer.from(PNG(3).split(",")[1]!, "base64"), origin: "figma", name: "figma-frame" });
  await app.request(`/images/${a.assetId}`, "PATCH", { alt: "手持积雪草精华瓶", tags: ["首屏", "秋季", "首屏"] });
  const p = await newPage("CICA 试用装", a.url);

  const all = await app.request("/images");
  assert.equal(all.status, 200, all.text);
  const ids = all.body.items.map((i: any) => i.id);
  assert.ok(ids.includes(a.assetId) && ids.includes(b.assetId) && ids.includes(auto.assetId), "图片视图里自动入库的也在");
  assert.equal(all.body.counts.all, 3);
  assert.equal(all.body.counts.figma, 1);
  assert.equal(all.body.counts.upload, 2);
  assert.equal(all.body.counts.unused, 2);
  const ia = all.body.items.find((i: any) => i.id === a.assetId);
  assert.deepEqual(ia.tags, ["首屏", "秋季"], "标签去重");
  assert.equal(ia.originalBytes, 999999, "记了压缩前大小");
  assert.deepEqual(ia.uses.map((u: any) => u.id), [p.id]);

  const unused = await app.request("/images?source=unused");
  assert.deepEqual(unused.body.items.map((i: any) => i.id).sort(), [b.assetId, auto.assetId].sort());
  const fig = await app.request("/images?source=figma");
  assert.deepEqual(fig.body.items.map((i: any) => i.id), [auto.assetId]);
  for (const q of ["积雪草", "秋季", "cica 试用"]) {
    const r = await app.request(`/images?q=${encodeURIComponent(q)}`);
    assert.deepEqual(r.body.items.map((i: any) => i.id), [a.assetId], q);
  }
  // 反例：只比对替代文字与标签，搜 JSON 键名、来源、宽高不会命中所有图
  for (const q of ["upload", "width", "origin", "tags"]) {
    const r = await app.request(`/images?q=${encodeURIComponent(q)}`);
    assert.deepEqual(r.body.items.map((i: any) => i.id), [], q);
  }
  const used = await app.request(`/images?usedBy=${p.id}`);
  assert.deepEqual(used.body.items.map((i: any) => i.id), [a.assetId]);

  // 资产库「所有类型」默认不列自动入库的图；按类型选「文件」、回收站照常
  const lib = await app.request("/assets?flat=1&limit=200");
  const libIds = lib.body.items.map((i: any) => i.id);
  assert.ok(libIds.includes(a.assetId) && !libIds.includes(auto.assetId));
  // 资产库界面的「所有类型」把各类型连起来传并带 hideAuto=1：不列自动入库的图；别处（@ 引用、⌘K）多选类型不带它时照常列
  const allKinds = await app.request("/assets?flat=1&kind=page,file,form,landing_page,design_spec&hideAuto=1&limit=200");
  const allIds = allKinds.body.items.map((i: any) => i.id);
  assert.ok(allIds.includes(a.assetId) && !allIds.includes(auto.assetId), "资产库「所有类型」不列自动入库的图");
  const multi = await app.request("/assets?flat=1&kind=page,file&limit=200");
  assert.ok(multi.body.items.some((i: any) => i.id === auto.assetId), "不带 hideAuto 的多选照常列");
  const files = await app.request("/assets?flat=1&kind=file&limit=200");
  assert.ok(files.body.items.some((i: any) => i.id === auto.assetId));

  const groups = await app.request("/images/groups");
  assert.equal(groups.status, 200, groups.text);
  assert.equal(groups.body.groups[0].owner.id, p.id);
  assert.equal(groups.body.groups[0].count, 1);
  assert.equal(groups.body.groups.at(-1).owner, null, "未使用一组在最后");
  assert.equal(groups.body.groups.at(-1).count, 2);
});

test("detail lists uses with draft / published state; trash blocked while in a draft", async () => {
  const img = await upload(10, "bottle.png");
  const p1 = await newPage("页面一", img.url);
  const p2 = await newPage("页面二");
  await repo(LandingPages).update({ id: p1.id }, { publishedVersion: 1 });
  // p2 以前用过（只在历史里）：手工登记一条引用
  await repo(ModuleMedia).insert({ id: "mm_hist", workspaceId: app.workspace, ownerAssetId: p2.id, sha256: img.sha, mime: "image/png", bytes: 1, fileAssetId: img.assetId, createdAt: Date.now(), seenAt: Date.now() });
  await repo(LandingPages).update({ id: p2.id }, { publishedVersion: 1 });
  const d = await app.request(`/images/${img.assetId}`);
  assert.equal(d.status, 200, d.text);
  const byId = Object.fromEntries(d.body.refs.map((u: any) => [u.id, u]));
  assert.deepEqual([byId[p1.id].inDraft, byId[p1.id].published, byId[p1.id].canEdit], [true, true, true]);
  assert.deepEqual([byId[p2.id].inDraft, byId[p2.id].published], [false, true]);

  const del = await app.request(`/assets/${img.assetId}`, "DELETE");
  assert.equal(del.status, 409, del.text);
  assert.equal(del.body.code, "image_in_use");
  assert.deepEqual(del.body.details.uses.map((u: any) => u.id), [p1.id], "只列草稿里用着的");
  assert.equal((await repo(Assets).findOneByOrFail({ id: img.assetId })).deletedAt, null);

  // 草稿里去掉之后：只在已发布版本里用着，可以进回收站；已发布的托管图仍按 module_media 出
  const row = await lpRow({ id: p1.id });
  const s = await app.request(`/landing-pages/${p1.id}/draft`, "PUT", { baseRev: row.draftRev, source: row.draft.replace(/<picture[\s\S]*?<\/picture>/, "") });
  assert.equal(s.status, 200, s.text);
  assert.equal((await app.request(`/assets/${img.assetId}`, "DELETE")).status, 200);
  const trash = await app.request("/images?scope=trash");
  assert.ok(trash.body.items.some((i: any) => i.id === img.assetId));
  assert.equal((await app.request(`/assets/${img.assetId}/restore`, "POST")).status, 200);
});

test("alt / tags edit needs edit permission on the image", async () => {
  const img = await upload(20);
  const viewer = await app.addMember("viewer");
  const editor = await app.addMember("editor");
  assert.equal((await app.request(`/images/${img.assetId}`, "PATCH", { alt: "x" }, viewer)).status, 404, "私有图别人看不到");
  await repo(Assets).update({ id: img.assetId }, { visibility: "view" });
  assert.equal((await app.request(`/images/${img.assetId}`, "PATCH", { alt: "x" }, editor)).status, 403, "只能看不能改");
  const ok = await app.request(`/images/${img.assetId}`, "PATCH", { alt: "  一张   图 " });
  assert.equal(ok.body.alt, "一张 图");
  assert.equal((await app.request(`/images/${img.assetId}`, "PATCH", { bogus: 1 })).status, 400);
});

test("replace across landing pages and forms: impact list, one undoable revision per asset", async () => {
  const from = await upload(30, "old.png");
  const to = await upload(31, "new.png");
  const pA = await newPage("替换 A", from.url);
  const pB = await newPage("替换 B", from.url);
  const pOther = await newPage("没用到");
  const f = await app.request("/forms", "POST", { name: "带图的表单", def: formDef("带图的表单", from.url) });
  assert.equal(f.status, 200, f.text);
  // 别人的页面（看得到、不能改）
  const editor = await app.addMember("editor");
  const pC = await app.request("/landing-pages", "POST", { name: "别人的页" }, editor);
  const cRow = await lpRow({ id: pC.body.id });
  await repo(Assets).update({ id: from.assetId }, { visibility: "view" });
  const sc = await app.request(`/landing-pages/${pC.body.id}/draft`, "PUT", { baseRev: cRow.draftRev, source: cRow.draft.replace("</section>", `<img src="${from.url}" alt=""></section>`) }, editor);
  assert.equal(sc.status, 200, sc.text);
  await repo(Assets).update({ id: pC.body.id }, { visibility: "view" });

  // 编辑者试算：自己的页能改，所有者的页（成员可查看）只能看——不能改的列出来不动
  await repo(Assets).update({ id: pA.id }, { visibility: "view" });
  await repo(Assets).update({ id: to.assetId }, { visibility: "view" });
  const dryE = await app.request(`/images/${from.assetId}/replace`, "POST", { with: to.assetId, dryRun: true }, editor);
  assert.equal(dryE.status, 200, dryE.text);
  assert.deepEqual(dryE.body.plan.change.map((u: any) => u.id).sort(), [pC.body.id, f.body.id].sort(), "表单默认成员可编辑");
  assert.deepEqual(dryE.body.plan.noEdit.map((u: any) => u.id), [pA.id]);
  assert.equal(dryE.body.plan.hidden, 1, "所有者私有的页面 B：只给个数");

  const dry = await app.request(`/images/${from.assetId}/replace`, "POST", { with: to.assetId, dryRun: true });
  assert.equal(dry.status, 200, dry.text);
  assert.deepEqual(dry.body.plan.change.map((u: any) => u.id).sort(), [pA.id, pB.id, f.body.id, pC.body.id].sort(), "所有者能改成员可查看的页");
  assert.equal(dry.body.changed.length, 0);
  assert.ok((await lpRow({ id: pA.id })).draft.includes(from.url), "试算不改");

  const revsBefore = await repo(ModuleRevisions).countBy({ assetId: pA.id });
  const r = await app.request(`/images/${from.assetId}/replace`, "POST", { with: to.assetId });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.changed.length, 4);
  assert.equal(r.body.failed.length, 0);
  for (const id of [pA.id, pB.id, pC.body.id]) {
    const d = (await lpRow({ id })).draft;
    assert.ok(d.includes(to.url) && !d.includes(from.url), id);
  }
  const fd = (await formRow({ id: f.body.id })).draft;
  assert.ok(fd.includes(to.url) && !fd.includes(from.url));
  assert.equal(await repo(ModuleRevisions).countBy({ assetId: pA.id }), revsBefore + 1, "每份资产一笔修订");
  assert.ok((await lpRow({ id: pOther.id })).draft.indexOf("/api/files/") < 0);
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: pA.id, fileAssetId: to.assetId }), 1, "新图登记了引用");

  // 撤回：B 之后又改过的不撤
  const bRow = await lpRow({ id: pB.id });
  await app.request(`/landing-pages/${pB.id}/draft`, "PUT", { baseRev: bRow.draftRev, source: bRow.draft + " " });
  const u = await app.request("/images/replace/undo", "POST", { items: r.body.changed.map((c: any) => ({ id: c.id, rev: c.rev })) });
  assert.equal(u.status, 200, u.text);
  assert.deepEqual(u.body.undone.sort(), [pA.id, f.body.id, pC.body.id].sort());
  assert.deepEqual(u.body.skipped.map((s: any) => s.id), [pB.id]);
  assert.ok((await lpRow({ id: pA.id })).draft.includes(from.url));
  assert.ok((await formRow({ id: f.body.id })).draft.includes(from.url));
  assert.equal((await app.request(`/images/${from.assetId}/replace`, "POST", { with: from.assetId })).status, 400);
});

test("forms register images and serve them on public fill / preview pages", async () => {
  const img = await upload(40, "option.png");
  const other = await upload(41, "not-in-form.png");
  const c = await app.request("/forms", "POST", { name: "图片题", def: formDef("图片题", img.url) });
  assert.equal(c.status, 200, c.text);
  assert.equal(await repo(ModuleMedia).countBy({ ownerAssetId: c.body.id, fileAssetId: img.assetId }), 1, "新建时登记");
  const pub = await app.request(`/forms/${c.body.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const code = (await app.request(`/forms/${c.body.id}`)).body.code as string;
  const page = await fetch(`${pagesBase}/f/${code}`);
  const html = await page.text();
  const config = /<script id="kumi-form-config" type="application\/json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  assert.ok(config.includes('"image"') && !config.includes("/api/files/"), "下发给匿名访客的定义里没有登录才能读的地址");
  assert.ok(html.includes(`/f/${code}/img/${img.sha}.png`));
  assert.match(page.headers.get("content-security-policy") ?? "", /img-src 'self'/);
  const pic = await fetch(`${pagesBase}/f/${code}/img/${img.sha}.png`);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get("content-type"), "image/png");
  assert.equal((await fetch(`${pagesBase}/f/${code}/img/${other.sha}.png`)).status, 404, "表单里没有的图不出");
  assert.equal((await fetch(`${pagesBase}/f/${code}/img/${img.sha}.jpg`)).status, 404, "扩展名要一致");
  // 图片资产进了回收站：已发布的填写页照常有图（草稿里还用着时进不了回收站，这里直接标记模拟）
  await repo(Assets).update({ id: img.assetId }, { deletedAt: Date.now() });
  assert.equal((await fetch(`${pagesBase}/f/${code}/img/${img.sha}.png`)).status, 200);
  await repo(Assets).update({ id: img.assetId }, { deletedAt: null });
  // 预览页（最新草稿）
  const link = await app.request(`/forms/${c.body.id}/preview-link`, "POST", {});
  assert.equal(link.status, 200, link.text);
  const token = String(link.body.url).split("/f/p/")[1]!;
  const prev = await (await fetch(`${pagesBase}/f/p/${token}`)).text();
  assert.ok(prev.includes(`/f/p/${token}/img/${img.sha}.png`));
  assert.equal((await fetch(`${pagesBase}/f/p/${token}/img/${img.sha}.png`)).status, 200);
  // 发布检查认资产库图片地址
  const check = await app.request(`/forms/${c.body.id}`);
  assert.ok(!(check.body.issues ?? []).some((i: any) => i.code === "ENDING_IMAGE_INVALID"));
});

test("GET /api/files resolves the image's workspace for members of several workspaces", async () => {
  const img = await upload(50, "ws.png");
  // 所有者再加入另一个工作空间，并把它排在第一个（不带工作空间头时默认取第一个）
  const me = (await app.request("/bootstrap")).body.user.id;
  await repo(Workspaces).insert({ id: "ws_aaa_first", name: "另一个", ownerId: me, createdAt: 1, settings: "{}" } as any).catch(() => undefined);
  await repo(Memberships).insert({ workspaceId: "ws_aaa_first", userId: me, role: "owner" } as any).catch(() => undefined);
  const r = await fetch(`${app.base}/api/files/${img.assetId}/${img.sha}.png`, { headers: { cookie: app.cookie } });
  assert.equal(r.status, 200);
  const stranger = await fetch(`${app.base}${imageUrl(img.assetId, img.sha, "png")}`);
  assert.equal(stranger.status, 401, "没登录");
});

test("GET /api/files: logged in but not a member of the image's workspace -> 404", async () => {
  const { seedWorkspace } = await import("./helpers/db.ts");
  const other = await seedWorkspace({ workspaceId: "ws_img_other", userId: "u_img_other" });
  const theirs = await S.storeImage(other.ctx, { bytes: Buffer.from(PNG(60).split(",")[1]!, "base64"), origin: "upload", name: "theirs" });
  const r = await fetch(`${app.base}${theirs.url}`, { headers: { cookie: app.cookie } });
  assert.equal(r.status, 404, "别的工作空间的图：不是成员就当不存在");
  const r2 = await fetch(`${app.base}${theirs.url}`, { headers: { cookie: app.cookie, "x-workspace-id": "ws_img_other" } });
  assert.ok(r2.status === 403 || r2.status === 404, `带别人的工作空间头也读不到（${r2.status}）`);
});

test("form preview images: only images in the draft; trashed form -> 404", async () => {
  const img = await upload(70, "preview.png");
  const other = await upload(71, "not-in-draft.png");
  const c = await app.request("/forms", "POST", { name: "预览读图", def: formDef("预览读图", img.url) });
  const link = await app.request(`/forms/${c.body.id}/preview-link`, "POST", {});
  const token = String(link.body.url).split("/f/p/")[1]!;
  assert.equal((await fetch(`${pagesBase}/f/p/${token}/img/${img.sha}.png`)).status, 200);
  assert.equal((await fetch(`${pagesBase}/f/p/${token}/img/${other.sha}.png`)).status, 404, "草稿里没有的图不出");
  assert.equal((await app.request(`/assets/${c.body.id}`, "DELETE")).status, 200);
  assert.equal((await fetch(`${pagesBase}/f/p/${token}/img/${img.sha}.png`)).status, 404, "表单进了回收站：预览读不到图");
});

test("replace: an asset changed concurrently (staleRev) goes to failed and its draft is not overwritten", async () => {
  const from = await upload(80, "stale-old.png");
  const to = await upload(81, "stale-new.png");
  const p1 = await newPage("并发 1", from.url);
  const p2 = await newPage("并发 2", from.url);
  const { adapterFor } = await import("../server/modules/adapter.ts");
  await import("../server/modules/tools.ts");
  const lp = adapterFor("landing_page")!;
  const original = lp.restore;
  // 在替换写回之前，别人把 p2 改了（修订号 +1）
  lp.restore = async (ctx, id, snapshot, baseRev) => {
    if (id === p2.id) {
      const row = await lpRow({ id });
      await repo(LandingPages).update({ id }, { ...(await contentCols(row.workspaceId, "draft", row.draft + "<!-- 别人改的 -->")), draftRev: row.draftRev + 1 });
    }
    return original.call(lp, ctx, id, snapshot, baseRev);
  };
  try {
    const r = await app.request(`/images/${from.assetId}/replace`, "POST", { with: to.assetId });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.changed.map((c: any) => c.id), [p1.id]);
    assert.deepEqual(r.body.failed.map((f: any) => f.id), [p2.id]);
    const d2 = (await lpRow({ id: p2.id })).draft;
    assert.ok(d2.includes(from.url) && d2.includes("别人改的") && !d2.includes(to.url), "并发改过的草稿原样留着");
  } finally {
    lp.restore = original;
  }
});
