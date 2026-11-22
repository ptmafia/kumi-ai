/**
 * 落地页服务端（docs/superpowers/specs/2026-11-18-official-modules-design.md §5、§6.3、§8、§9、§14-2/4）：
 * AI 编辑事务（补 id、护栏、原子）、草稿乐观锁、服务端编译与阻止项、发布到 Kumi 托管 / 边缘、改地址、信标按天聚合、外链图片入库、本体、golden 自检。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, countRows, findRow, findRows, updateRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("landing-pages-server");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const { handlePublicModules } = await import("../server/modules/public-router.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core, goldenStatus, _setGoldenForTests } = await import("../server/landing-pages/core.ts");
const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
const { resetBeaconRateLimits } = await import("../server/landing-pages/beacon.ts");
const { flushDailySyncs, PAGE_TYPE, DAILY_TYPE } = await import("../server/landing-pages/ontology.ts");
const { releaseBlob } = await import("../server/engine/retention.ts");
const { purgeAsset } = await import("../server/assets/repo.ts");
const net = await import("../server/network.ts");
const { saveDraft: saveOntologyDraft, getOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { blankV4Html } = await import("../shared/landing-pages/source.ts");
/** 落地页草稿在对象存储里（迁移 1758000080700）：按库里的 sha 取回正文 */
const lpDraft = async (id: string): Promise<string> => {
  const row = await findRow("landing_pages", { id });
  return (await import("../server/blobs/store.ts")).getBlobText(row.workspaceId, row.draftSha);
};
import type { Context } from "../server/store";

// /s/* 页面（生产里由 server/index.ts 交给 public-router）
const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;

after(async () => {
  await app.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const owner: Context = { workspaceId: ws, userId: boot.user.id, role: "owner" };

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** 新建一页，返回 id、草稿、修订号、容器 id */
async function newPage(name = "测试落地页") {
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const doc = core.parse(r.body.draft);
  const container = doc.querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  return { id: r.body.id as string, draft: r.body.draft as string, rev: r.body.draftRev as number, slug: r.body.slug as string, container };
}

async function uploadPng(id: string, bytes: Buffer = PNG) {
  const r = await fetch(`${app.base}/api/landing-pages/${id}/media`, { method: "POST", headers: { "content-type": "image/png", origin: app.base, cookie: app.cookie, "x-workspace-id": ws }, body: new Uint8Array(bytes) });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()) as { url: string; sha: string };
}

/** 草稿里加一个标题、一张图 */
async function withContent(p: Awaited<ReturnType<typeof newPage>>, imgUrl?: string) {
  const ops = [
    { op: "insert", parentId: p.container, index: 0, html: '<h1 data-pt-type="text" class="text-2xl font-bold">春季新品</h1>' },
    ...(imgUrl ? [{ op: "insert", parentId: p.container, index: 1, html: `<picture data-pt-type="media"><img src="${imgUrl}" alt="商品" class="w-full"></picture>` }] : []),
    { op: "insert", parentId: p.container, index: imgUrl ? 2 : 1, html: '<a data-pt-type="button" data-pt-track="cta_hero" href="#order" class="rounded px-4 py-2">立即购买</a>' },
  ];
  const r = applyOps(p.draft, ops);
  assert.ok(r.ok, JSON.stringify(r));
  const s = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev, source: (r as any).source });
  assert.equal(s.status, 200, s.text);
  return { rev: s.body.rev as number, source: (s.body.source ?? (r as any).source) as string };
}

test("golden verify passes", async () => {
  const g = await goldenStatus();
  assert.equal(g.ok, true, g.output);
  assert.match(g.output, /一致/);
  // 自检不过：AI 编辑与编译报 503，不悄悄分叉
  const p = await newPage("自检");
  _setGoldenForTests({ ok: false, output: "mismatch" });
  try {
    await assert.rejects(landingPageAdapter.applyChange(owner, p.id, p.rev, [{ op: "delete", id: p.container }], "删"), (e: any) => e.status === 503 && e.code === "lp_core_mismatch");
    const v = await app.request(`/landing-pages/${p.id}/versions`, "POST", {});
    assert.equal(v.status, 503);
    assert.equal(v.body.code, "lp_core_mismatch");
  } finally {
    _setGoldenForTests(null);
  }
});

test("insert without ids gets ids", async () => {
  const p = await newPage("补 id");
  const r = await landingPageAdapter.applyChange(owner, p.id, p.rev, [{ op: "insert", parentId: "root", index: 1, html: '<section><div data-pt-type="container"><h2 data-pt-type="text">卖点</h2><p data-pt-type="text">说明</p></div></section>' }], "加卖点");
  assert.equal(r.rev, p.rev + 1);
  const ops = r.event.ops as any[];
  const frag = core.parseFragment(core.parse(p.draft), ops[0].html);
  const ids = Array.from(frag.querySelectorAll("*")).map((e) => e.getAttribute("data-pt-id"));
  assert.ok(ids.every(Boolean), `补好 id：${ops[0].html}`);
  // 推给编辑器的 op 在原草稿上应用，结果与服务端存下的逐字节相同
  const doc = core.parse(p.draft);
  assert.ok(core.apply(doc, ops).ok);
  const row = await findRow("landing_pages", { id: p.id });
  assert.equal(core.serialize(doc), await lpDraft(p.id));
  assert.equal(Number(row.draftRev), p.rev + 1);
  // 读：结构摘要带 id 与文字；按 id 取局部
  const read = (await landingPageAdapter.read(owner, p.id)) as any;
  assert.equal(read.content.sections.length, 2);
  assert.equal(read.content.sections[1].children[0].children[0].text, "卖点");
  const part = (await landingPageAdapter.read(owner, p.id, { part: ids[0]! })) as any;
  assert.match(part.content.html, /卖点/);
});

test("script fragment rejected atomically", async () => {
  const p = await newPage("护栏");
  const before = (await lpDraft(p.id));
  const cases = [
    [{ op: "insert", parentId: p.container, index: 0, html: '<h1 data-pt-type="text">好</h1>' }, { op: "insert", parentId: p.container, index: 1, html: "<script>alert(1)</script>" }],
    [{ op: "insert", parentId: p.container, index: 0, html: '<h1 data-pt-type="text" onclick="steal()">好</h1>' }],
    [{ op: "set", id: p.container, attrs: { onmouseover: "x()" } }],
    [{ op: "insert", parentId: p.container, index: 0, html: '<a data-pt-type="button" href="javascript:alert(1)">好</a>' }],
  ];
  for (const ops of cases) {
    await assert.rejects(landingPageAdapter.applyChange(owner, p.id, p.rev, ops, "坏"), (e: any) => e.status === 400 && e.code === "invalid_ops" && e.details.rule === "SCRIPT_FORBIDDEN", JSON.stringify(ops));
    const row = await findRow("landing_pages", { id: p.id });
    assert.equal(await lpDraft(p.id), before, "草稿字节不变");
    assert.equal(Number(row.draftRev), p.rev);
  }
  const r = applyOps(before, cases[0]);
  assert.deepEqual(r.ok ? null : { code: r.code, index: r.index }, { code: "SCRIPT_FORBIDDEN", index: 1 });
});

test("stale draft save 409", async () => {
  const p = await newPage("冲突");
  const a = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev, source: p.draft });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.body.rev, p.rev + 1);
  const b = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev, source: p.draft });
  assert.equal(b.status, 409);
  assert.equal(b.body.code, "stale_rev");
  assert.equal(b.body.details.currentRev, p.rev + 1);
  // 编辑器保存记一条 user 修订
  assert.equal(await countRows("module_revisions", { assetId: p.id, source: "user" }), 1);
  // 不是 v4 源 / 带脚本：400 invalid_source
  const bad = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev + 1, source: "<html><body><p>x</p></body></html>" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "invalid_source");
  const evil = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev + 1, source: p.draft.replace("</body>", "<script>alert(1)</script></body>") });
  assert.equal(evil.status, 400);
  assert.equal(evil.body.code, "invalid_source");
});

test("publish to kumi hosting serves page and images", async () => {
  await resetBeaconRateLimits();
  const p = await newPage("托管页");
  const img = await uploadPng(p.id);
  // 存成图片资产（上传的不在服务端转格式），地址与页面无关、登录可见
  assert.match(img.url, /^\/api\/files\/artifact_[a-f0-9]{32}\/[a-f0-9]{64}\.png$/);
  const own = await fetch(app.base + img.url, { headers: { cookie: app.cookie, "x-workspace-id": ws } });
  assert.equal(own.status, 200);
  assert.equal(own.headers.get("content-type"), "image/png");
  assert.equal((await fetch(app.base + img.url, { headers: { "x-workspace-id": ws } })).status, 401);
  // 正文还登记在用：保留期不回收
  assert.equal(await releaseBlob(ws, img.sha), false);
  await withContent(p, img.url);
  const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  assert.equal(pub.body.host, "kumi");
  assert.match(pub.body.url, new RegExp(`/s/${p.slug}/$`));
  assert.equal(pub.body.version, 1);
  const page = await fetch(`${pagesBase}/s/${p.slug}/`);
  const html = await page.text();
  assert.equal(page.status, 200, html);
  assert.ok(html.includes(`img/${img.sha}.png`), "图片改写成相对路径");
  assert.ok(!html.includes("/api/files/"), "不留登录才能看的地址");
  assert.ok(html.includes(`/api/public/landing-pages/${p.id}/events`), "注入了信标");
  assert.ok(html.includes("春季新品"));
  assert.equal(page.headers.get("x-robots-tag"), null, "发布的页面要被收录");
  assert.match(page.headers.get("content-security-policy") ?? "", /sandbox allow-scripts/);
  assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'sha256-/);
  const pic = await fetch(`${pagesBase}/s/${p.slug}/img/${img.sha}.png`);
  assert.equal(pic.status, 200);
  assert.deepEqual(Buffer.from(await pic.arrayBuffer()), PNG);
  // 不带斜杠跳到带斜杠的地址
  const redirect = await fetch(`${pagesBase}/s/${p.slug}`, { redirect: "manual" });
  assert.equal(redirect.status, 301);
  // 版本：发布时存了一版，标为发布过、线上
  const vs = await app.request(`/landing-pages/${p.id}/versions`);
  assert.equal(vs.body.versions.length, 1);
  assert.equal(vs.body.versions[0].live, true);
  const vh = await app.request(`/landing-pages/${p.id}/versions/1/html`);
  assert.match(vh.body.html, /春季新品/);
  // ZIP 与复制到资产库
  const zip = await fetch(`${app.base}/api/landing-pages/${p.id}/zip`, { headers: { cookie: app.cookie, "x-workspace-id": ws } });
  assert.equal(zip.status, 200);
  const { unzipSync } = await import("fflate");
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(Object.keys(files).sort(), ["img/" + img.sha + ".png", "index.html"].sort());
  const copy = await app.request(`/landing-pages/${p.id}/copy-to-assets`, "POST", {});
  assert.equal(copy.status, 200, copy.text);
  const { resource } = await import("../server/store");
  const pageAsset = await resource(owner, copy.body.id, "artifact");
  assert.match(String((pageAsset.data as any).content ?? ""), /data:image\/png;base64,/);
  assert.ok(!String((pageAsset.data as any).content).includes("/events"), "资产库里的副本不带信标");
  // 下线：立即 404
  const off = await app.request(`/landing-pages/${p.id}/unpublish`, "POST", {});
  assert.equal(off.status, 200, off.text);
  assert.equal(off.body.status, "draft");
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).status, 404);
});

test("publish blocked by issues", async () => {
  const p = await newPage("有内联样式");
  const r = applyOps(p.draft, [{ op: "insert", parentId: p.container, index: 0, html: '<p data-pt-type="text">x</p>' }]);
  assert.ok(r.ok);
  const styled = (r as any).source.replace('<p data-pt-id="', '<p style="color:red" data-pt-id="');
  const s = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev, source: styled });
  assert.equal(s.status, 200, "草稿里可以暂时有页面检查问题");
  const check = await app.request(`/landing-pages/${p.id}/check`);
  assert.equal(check.status, 200);
  assert.deepEqual(check.body.blocking.map((b: any) => b.rule), ["INLINE_STYLE"]);
  const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 409);
  assert.equal(pub.body.code, "lp_publish_blocked");
  assert.equal(pub.body.details.blocking[0].rule, "INLINE_STYLE");
  assert.equal((await findRow("landing_pages", { id: p.id })).publishedVersion, null);
  // Agent 的确认卡同样列出阻止项
  const pv = await landingPageAdapter.publishPreview(owner, p.id, "publish");
  assert.equal(pv.blocking.length, 1);
});

test("beacon aggregates by day", async () => {
  await resetBeaconRateLimits();
  const p = await newPage("信标");
  await withContent(p);
  assert.equal((await app.request(`/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  const url = `${app.base}/api/public/landing-pages/${p.id}/events`;
  const pre = await fetch(url, { method: "OPTIONS", headers: { origin: "https://shop.example.com", "access-control-request-method": "POST" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  for (let i = 0; i < 3; i++) {
    // 跨域、text/plain、带着 Kumi 的 Cookie 也不认人、不触发 CSRF
    const r = await fetch(url, { method: "POST", headers: { origin: "https://shop.example.com", "content-type": "text/plain", cookie: app.cookie }, body: JSON.stringify({ kind: "view" }) });
    assert.equal(r.status, 204, await r.text());
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
    assert.equal(r.headers.get("access-control-allow-credentials"), null);
    assert.equal(r.headers.get("set-cookie"), null);
  }
  await fetch(url, { method: "POST", headers: { origin: "https://shop.example.com", "content-type": "text/plain" }, body: JSON.stringify({ kind: "click", key: "cta_hero" }) });
  await fetch(url, { method: "POST", headers: { origin: "https://shop.example.com", "content-type": "text/plain" }, body: JSON.stringify({ kind: "submit", key: "abcde12345" }) });
  const views = await findRows("landing_page_stats", { pageId: p.id, kind: "view" });
  assert.equal(views.length, 1);
  assert.equal(Number(views[0].count), 3);
  assert.equal(views[0].key, "");
  const bad = await fetch(url, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ kind: "purchase" }) });
  assert.equal(bad.status, 400);
  const st = await app.request(`/landing-pages/${p.id}/stats`);
  assert.equal(st.status, 200, st.text);
  assert.deepEqual(st.body.totals, { views: 3, clicks: 1, submits: 1, submitRate: 1 / 3 });
  assert.deepEqual(st.body.clicksByKey, [{ key: "cta_hero", count: 1 }]);
  // 页面里没有这份表单（码不在这一版的白名单里）：提交照样算，但不按表单记
  assert.deepEqual(st.body.submitsByKey, []);
  assert.equal(st.body.days.length, 30);
  // 没发布的页面不收
  const draft = await newPage("没发布");
  assert.equal((await fetch(`${app.base}/api/public/landing-pages/${draft.id}/events`, { method: "POST", headers: { "content-type": "text/plain" }, body: '{"kind":"view"}' })).status, 404);
  // 列表带最近 7 天
  const list = await app.request("/landing-pages");
  assert.deepEqual(list.body.pages.find((x: any) => x.id === p.id).last7d, { views: 3, clicks: 1, submits: 1 });
});

test("address change unpublishes old", async () => {
  const p = await newPage("改地址");
  await withContent(p);
  assert.equal((await app.request(`/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).status, 200);
  const bad = await app.request(`/landing-pages/${p.id}/address`, "POST", { slug: "-Bad Slug" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "invalid_slug");
  const r = await app.request(`/landing-pages/${p.id}/address`, "POST", { slug: "spring-sale-2027" });
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.url, /\/s\/spring-sale-2027\/$/);
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).status, 404, "旧地址下线");
  assert.equal((await fetch(`${pagesBase}/s/spring-sale-2027/`)).status, 200);
  const other = await newPage("占用");
  const taken = await app.request(`/landing-pages/${other.id}/address`, "POST", { slug: "spring-sale-2027" });
  assert.equal(taken.status, 409);
  assert.equal(taken.body.code, "slug_taken");
});

test("publish to edge uses publishStaticSite", async () => {
  const { startAppsPlatform } = await import("./helpers/apps.ts");
  const platform = await startAppsPlatform();
  const keep = JSON.parse((await findRow("workspaces", { id: ws })).settings || "{}");
  await updateRows("workspaces", { id: ws }, { settings: JSON.stringify({ ...keep, publish: { enabled: true } }) });
  try {
    const p = await newPage("边缘页");
    const img = await uploadPng(p.id);
    await withContent(p, img.url);
    const rec = await app.request(`/landing-pages/${p.id}`);
    assert.equal(rec.body.planned.host, "edge");
    const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
    assert.equal(pub.status, 200, pub.text);
    assert.equal(pub.body.host, "edge");
    assert.equal(pub.body.url, `https://lp-${p.slug}.apps.example.com/`);
    const { pageScriptName } = await import("../shared/landing-pages/source.ts");
    const script = pageScriptName(p.id);
    const site = platform.fake.scripts.get(script);
    assert.ok(site, "发到了按页面 id 的脚本 lpp-<hex>");
    assert.ok(site.assets["/index.html"]);
    assert.ok(site.assets[`/img/${img.sha}.png`]);
    // 应用发布地址 lp-<slug> → 这个脚本（边缘 KV alias:<slug>）
    assert.deepEqual(JSON.parse(platform.fake.kvGet(`alias:${p.slug}`)!), { script });
    const index = platform.fake.fetchApp(script, "/")!;
    assert.equal(index.status, 200);
    assert.match(index.body, new RegExp(`img/${img.sha}\\.png`));
    assert.match(index.body, /\/api\/public\/landing-pages\//);
    // Kumi 托管不出边缘的页面
    assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).status, 404);
    // 改地址：同一个脚本按新地址重新部署，映射换成新 slug
    assert.equal((await app.request(`/landing-pages/${p.id}/address`, "POST", { slug: `edge-${p.slug}` })).status, 200);
    assert.equal(platform.fake.kvGet(`alias:${p.slug}`), undefined);
    assert.deepEqual(JSON.parse(platform.fake.kvGet(`alias:edge-${p.slug}`)!), { script });
    assert.ok(platform.fake.fetchApp(script, "/")!.body.includes(`https://lp-edge-${p.slug}.apps.example.com/`));
    // 彻底删除：先下线边缘站点，映射删掉
    await purgeAsset(owner, p.id);
    assert.equal(platform.fake.fetchApp(script, "/")!.status, 410);
    assert.equal(platform.fake.kvGet(`alias:edge-${p.slug}`), undefined);
    assert.equal(await countRows("landing_pages", { id: p.id }), 0);
    assert.equal(await countRows("module_media", { ownerAssetId: p.id }), 0);
  } finally {
    await updateRows("workspaces", { id: ws }, { settings: JSON.stringify(keep) });
    await platform.close();
  }
});

test("external images are stored and rewritten on save", async () => {
  const hits = new Map<string, number>();
  const img = createServer((req, res) => {
    hits.set(req.url!, (hits.get(req.url!) ?? 0) + 1);
    if (req.url === "/a.png") res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    else if (req.url === "/b.svg") res.writeHead(200, { "content-type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => img.listen(0, "127.0.0.1", r));
  const port = (img.address() as any).port;
  process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
  net._setUrlRewriteForTests((u) => u.replace("https://img.example.test/", `http://127.0.0.1:${port}/`));
  try {
    const p = await newPage("外链图");
    const saved = await withContent(p, "https://img.example.test/a.png");
    // 外链图存成图片资产（服务端转 WebP）
    assert.match(saved.source, /\/api\/files\/artifact_[a-f0-9]{32}\/[a-f0-9]{64}\.webp/);
    assert.ok(!saved.source.includes("img.example.test"));
    assert.equal(await countRows("module_media", { ownerAssetId: p.id }), 1);
    // 取不到的保持原样，页面检查里提醒（不阻止发布）
    const r = applyOps(saved.source, [{ op: "insert", parentId: p.container, index: 0, html: '<picture data-pt-type="media"><img src="https://img.example.test/missing.png" alt=""></picture>' }]);
    assert.ok(r.ok);
    const s2 = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: saved.rev, source: (r as any).source });
    assert.equal(s2.status, 200);
    const check = await app.request(`/landing-pages/${p.id}/check`);
    assert.ok(check.body.issues.some((i: any) => i.rule === "IMAGE_EXTERNAL" && !i.blocking));
    assert.deepEqual(check.body.blocking, []);
    // 再存一次（地址没变）：已经在草稿里的不重下，失败的 10 分钟内也不重试
    assert.equal(hits.get("/missing.png"), 1);
    const s3 = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: s2.body.rev, source: (r as any).source });
    assert.equal(s3.status, 200);
    assert.equal(hits.get("/missing.png"), 1, "不重复下载");
    // 外链 SVG 不收
    const r4 = applyOps((r as any).source, [{ op: "insert", parentId: p.container, index: 0, html: '<picture data-pt-type="media"><img src="https://img.example.test/b.svg" alt=""></picture>' }]);
    const s4 = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: s3.body.rev, source: (r4 as any).source });
    assert.equal(s4.status, 200);
    assert.ok(!s4.body.source, "SVG 没有入库、源没改");
    assert.equal(await countRows("module_media", { ownerAssetId: p.id }), 1);
    const s2body = { rev: s4.body.rev };
    // AI 改动里的外链图片：推给编辑器的 op 已经是同源地址
    const ai = await landingPageAdapter.applyChange(owner, p.id, s2body.rev, [{ op: "insert", parentId: p.container, index: 0, html: '<picture data-pt-type="media"><img src="https://img.example.test/a.png" alt=""></picture>' }], "加图");
    assert.match((ai.event.ops as any[])[0].html, /\/api\/files\/artifact_/);
    // 编辑器里贴图片地址：POST …/media { url } 先下载存进媒体库，回同源地址；SVG / 取不到 / 不是 https 拒收
    const byUrl = await app.request(`/landing-pages/${p.id}/media`, "POST", { url: "https://img.example.test/a.png" });
    assert.equal(byUrl.status, 201);
    assert.match(byUrl.body.url, /^\/api\/files\/artifact_[a-f0-9]{32}\/[a-f0-9]{64}\.webp$/);
    assert.equal((await app.request(`/landing-pages/${p.id}/media`, "POST", { url: "https://img.example.test/b.svg" })).status, 415);
    const miss = await app.request(`/landing-pages/${p.id}/media`, "POST", { url: "https://img.example.test/nope.png" });
    assert.equal(miss.status, 400);
    assert.equal(miss.body.code, "media_fetch_failed");
    assert.equal((await app.request(`/landing-pages/${p.id}/media`, "POST", { url: "http://img.example.test/a.png" })).status, 400);
  } finally {
    net._setUrlRewriteForTests(undefined);
    delete process.env.ALLOW_PRIVATE_INTEGRATIONS;
    await new Promise<void>((r) => img.close(() => r()));
  }
});

test("svg uploads are rejected and media is served by stored type", async () => {
  const p = await newPage("svg");
  for (const svg of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>']) {
    const r = await fetch(`${app.base}/api/landing-pages/${p.id}/media`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: app.base, cookie: app.cookie, "x-workspace-id": ws },
      body: JSON.stringify({ dataUrl: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64") }),
    });
    assert.equal(r.status, 415);
    assert.equal((await r.json()).code, "media_type");
  }
  const img = await uploadPng(p.id);
  // 扩展名和存下的类型对不上：404
  const wrong = await fetch(app.base + img.url.replace(/\.png$/, ".jpg"), { headers: { cookie: app.cookie, "x-workspace-id": ws } });
  assert.equal(wrong.status, 404);
  // 编辑器保存也拦可执行地址（夹了制表符、换行的也算）
  const r = applyOps(p.draft, [{ op: "insert", parentId: p.container, index: 0, html: '<a data-pt-type="button" href="#">x</a>' }]);
  const evil = (r as any).source.replace('href="#"', 'href="java&#9;script:alert(1)"');
  const s = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev, source: evil });
  assert.equal(s.status, 400);
  assert.equal(s.body.code, "invalid_source");
  assert.equal(applyOps(p.draft, [{ op: "insert", parentId: p.container, index: 0, html: '<a data-pt-type="button" href=" jav\nascript:x()">x</a>' }]).ok, false);
});

test("hosting serves stored output; trash takes the page down; beacon guards", async () => {
  await resetBeaconRateLimits();
  const p = await newPage("回收站");
  await withContent(p);
  assert.equal((await app.request(`/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  // 读的时候不重编：编译器版本对不上也照存下的成品出，不写回版本行
  const v1 = await findRow("landing_page_versions", { pageId: p.id, version: 1 });
  const { getBlobText, putBlob } = await import("../server/blobs/store.ts");
  const edited = await putBlob(v1.workspaceId, (await getBlobText(v1.workspaceId, v1.compiledSha)).replace("春季新品", "存下的成品"));
  await updateRows("landing_page_versions", { pageId: p.id, version: 1 }, { compilerVersion: "0", compiledSha: edited.sha, compiledSize: edited.size });
  const { forgetHosted } = await import("../server/landing-pages/hosting.ts");
  forgetHosted(p.id);
  const page = await fetch(`${pagesBase}/s/${p.slug}/`);
  assert.match(await page.text(), /存下的成品/);
  assert.match(page.headers.get("content-security-policy") ?? "", /sandbox allow-scripts allow-forms/);
  assert.ok(!/allow-same-origin/.test(page.headers.get("content-security-policy") ?? ""));
  assert.equal((await findRow("landing_page_versions", { pageId: p.id, version: 1 })).compilerVersion, "0");
  assert.match((await app.request(`/landing-pages/${p.id}/versions/1/html`)).body.html, /存下的成品/);
  const url = `${app.base}/api/public/landing-pages/${p.id}/events`;
  const post = (body: string, headers: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { "content-type": "text/plain", ...headers }, body });
  // 不在白名单里的 key 记成 ''，在的照记
  assert.equal((await post('{"kind":"click","key":"made_up_key"}')).status, 204);
  assert.equal((await post('{"kind":"click","key":"cta_hero"}')).status, 204);
  const clicks = (await findRows("landing_page_stats", { pageId: p.id, kind: "click" })).map((r: any) => r.key).sort();
  assert.deepEqual(clicks, ["", "cta_hero"]);
  // 413、坏编码 400、429
  assert.equal((await post(JSON.stringify({ kind: "view", key: "x".repeat(5000) }))).status, 413);
  assert.equal((await fetch(`${app.base}/api/public/landing-pages/%E0%A4%A/events`, { method: "POST", headers: { "content-type": "text/plain" }, body: '{"kind":"view"}' })).status, 400);
  let last = 0;
  for (let i = 0; i < 125; i++) last = (await post('{"kind":"view"}')).status;
  assert.equal(last, 429);
  // 进回收站 = 下线：托管与信标都 404；恢复后保持未发布
  const del = await app.request(`/assets/${p.id}`, "DELETE");
  assert.ok(del.status === 200 || del.status === 204, del.text);
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).status, 404);
  await resetBeaconRateLimits();
  assert.equal((await post('{"kind":"view"}')).status, 404);
  assert.equal((await findRow("landing_pages", { id: p.id })).publishedVersion, null);
});

test("published page and daily stats land in ontology", async () => {
  await resetBeaconRateLimits();
  await ensureCore(owner);
  const def0 = { types: [{ name: "store_note", title: "门店备注", description: "备注", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "编号", type: "identifier", required: true, description: "编号" }] }, { name: "ad_creative", title: "广告创意", description: "广告", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "编号", type: "identifier", required: true, description: "编号" }, { name: "landing_url", title: "落地页", type: "link", description: "落地页地址" }] }], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] };
  await saveOntologyDraft(owner, "core", { definition: def0 as never, expectedDraftHash: (await getOntology(owner, "core")).data.draftHash });
  await publishOntology(owner, "core", { kind: "auto_apply" } as never);
  const p = await newPage("进本体");
  await withContent(p);
  assert.equal((await app.request(`/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  const core0 = (await getOntology(owner, "core")).data as any;
  assert.ok(core0.published.types.some((t: any) => t.name === PAGE_TYPE));
  assert.ok(core0.published.types.some((t: any) => t.name === DAILY_TYPE));
  const objs = await findRows("onto_objects", { workspaceId: ws, type: PAGE_TYPE });
  const mine = objs.find((o: any) => JSON.parse(o.value).page_id === p.id);
  assert.ok(mine, "发布后写了「落地页」对象");
  assert.equal(JSON.parse(mine.value).online, true);
  await fetch(`${app.base}/api/public/landing-pages/${p.id}/events`, { method: "POST", headers: { "content-type": "text/plain" }, body: '{"kind":"view"}' });
  await flushDailySyncs();
  const daily = (await findRows("onto_objects", { workspaceId: ws, type: DAILY_TYPE })).map((o: any) => JSON.parse(o.value)).filter((v: any) => v.page_id === p.id);
  assert.equal(daily.length, 1);
  assert.equal(daily[0].views, 1);
  // 广告落地页匹配：没有带这个地址的对象时不返回；有广告对象的落地页地址同主机同路径（大小写、www、结尾斜杠、查询参数不论）时对上
  const rec = await app.request(`/landing-pages/${p.id}`);
  assert.equal(rec.body.adMatch, undefined);
  // 只认广告平台数据包的已存类型：自建的「广告创意」原生类型里有同地址也不算
  const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
  const { insertObject } = await import("../server/ontology/objects.ts");
  const { resetAdMatchCache, isAdType, sameLanding } = await import("../server/landing-pages/ontology.ts");
  const u = new URL(rec.body.url);
  await insertObject({ ...owner, system: true }, await loadInstanceRuntime(ws), "ad_creative", { code: "ad1", landing_url: rec.body.url });
  resetAdMatchCache();
  assert.equal((await app.request(`/landing-pages/${p.id}`)).body.adMatch, undefined);
  assert.equal(isAdType({ storage: "stored", sources: [{ pack: { platform: "meta", version: "1" } }] } as any), true);
  assert.equal(isAdType({ storage: "live", sources: [{ pack: { platform: "meta", version: "1" } }] } as any), false);
  assert.equal(isAdType({ storage: "stored", origin: "native" } as any), false);
  assert.ok(sameLanding(rec.body.url, `${u.protocol}//${u.host.toUpperCase()}${u.pathname.replace(/\/$/, "")}?utm_source=meta`));
  assert.ok(sameLanding("https://shop.example.com/lp/spring/", "https://WWW.shop.example.com/lp/spring?utm_source=meta"));
  assert.ok(!sameLanding(rec.body.url, `${u.protocol}//${u.host}/other/`));
});

test("blank page compiles and theme is preserved", async () => {
  const p = await newPage("空白");
  assert.ok(p.draft.includes('name="lpx-format"'));
  const v = await app.request(`/landing-pages/${p.id}/versions`, "POST", { note: "初稿" });
  assert.equal(v.status, 200, v.text);
  assert.equal(v.body.note, "初稿");
  assert.deepEqual(v.body.blocking, []);
  // 回到某一版
  await withContent({ ...p, rev: p.rev });
  const back = await app.request(`/landing-pages/${p.id}/versions/1/restore`, "POST", {});
  assert.equal(back.status, 200, back.text);
  assert.equal((await lpDraft(p.id)), p.draft);
  assert.ok(blankV4Html().includes('data-pt-id="root"'));
});
