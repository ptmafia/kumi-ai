/**
 * 落地页的 SEO 与分享 + 页面体检（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2）：
 * 标题缺失阻止发布、SEO 随版本走、head 注入的转义与 og:image 绝对化、页面体检按主机归组、AI 体检按草稿哈希判过时（替身模型）、
 * AI 写 / 一键优化是可撤回的改动、Agent 经 module_edit 的 settings 改设置、网站图标两档。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { setupTestDb, teardownTestDb, findRow } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

const require = createRequire(import.meta.url);
await setupTestDb("landing-pages-seo");
await import("../server/assets/hooks");
const app = await startApp();
const { handlePublicModules } = await import("../server/modules/public-router.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
const { injectSeo, applyAltFixes, SETTINGS_SNAPSHOT } = await import("../server/landing-pages/seo.ts");
const { auditHtml, groupByHost } = await import("../server/landing-pages/audit.ts");
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
const { releaseBlob } = await import("../server/engine/retention.ts");
const { normalizeSeo, preflightOf, mergeKeywords, emptySeo } = await import("../shared/landing-pages/seo.ts");
import type { Context } from "../server/store";

const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;

after(async () => {
  _setCompleteOnceForTests(null);
  await app.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const owner: Context = { workspaceId: ws, userId: boot.user.id, role: "owner" };
/** 一张 w×h 的纯色 PNG（RGB 8 位） */
function pngOf(w: number, h: number): Buffer {
  const { deflateSync, crc32 } = require("node:zlib") as typeof import("node:zlib");
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w * 3 + 1) + 1 + x * 3] = 220;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// 64×40 的图（网站图标要居中裁成正方形再缩放）
const PNG = pngOf(64, 40);

async function newPage(name = "测试落地页") {
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const doc = core.parse(r.body.draft);
  const container = doc.querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  return { id: r.body.id as string, draft: r.body.draft as string, rev: r.body.draftRev as number, slug: r.body.slug as string, container, record: r.body };
}

async function uploadPng(id: string) {
  const r = await fetch(`${app.base}/api/landing-pages/${id}/media`, { method: "POST", headers: { "content-type": "image/png", origin: app.base, cookie: app.cookie, "x-workspace-id": ws }, body: new Uint8Array(PNG) });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()) as { url: string; sha: string; assetId: string };
}

/** 写一段正文（标题、一段长文字、一张图） */
async function withContent(p: Awaited<ReturnType<typeof newPage>>, imgUrl?: string) {
  const long = "敏感肌也能安心用的积雪草修护精华，七天看见泛红与干痒的变化，首单试用装只要九十九元，三十天无理由退款，适合换季时皮肤不稳定、容易发红发痒的人群日常使用。早晚洁面后取两滴，轻拍至吸收，可叠加日常保湿霜，孕期与哺乳期也可使用。";
  const ops = [
    { op: "insert", parentId: p.container, index: 0, html: '<h1 data-pt-type="text" class="text-2xl font-bold">CICA 7 日修护精华</h1>' },
    { op: "insert", parentId: p.container, index: 1, html: `<p data-pt-type="text" class="text-base">${long}</p>` },
    ...(imgUrl ? [{ op: "insert", parentId: p.container, index: 2, html: `<picture data-pt-type="media"><img src="${imgUrl}" class="w-full"></picture>` }] : []),
  ];
  const r = applyOps(p.draft, ops);
  assert.ok(r.ok, JSON.stringify(r));
  const s = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: p.rev, source: (r as any).source });
  assert.equal(s.status, 200, s.text);
  return { rev: s.body.rev as number, source: (s.body.source ?? (r as any).source) as string };
}

const putSeo = (id: string, seo: Record<string, unknown>) => app.request(`/landing-pages/${id}/settings`, "PUT", { settings: { seo } });

test("seo fields normalize and preflight score", () => {
  const s = normalizeSeo({ title: "  a\n b ", description: "x".repeat(300), keywords: ["春节大促，限时折扣", "SEO", "seo", "SEO"], faviconUrl: "https://evil.test/x.png", og: { imageUrl: "/api/files/f1/" + "a".repeat(64) + ".png" }, canonical: "javascript:alert(1)" });
  assert.equal(s.title, "a b");
  assert.equal(s.description.length, 160);
  assert.deepEqual(s.keywords, ["春节大促", "限时折扣", "SEO", "seo"], "中英文逗号分隔、原样去重保序");
  assert.equal(s.faviconUrl, "", "只收图片资产地址");
  assert.match(s.og.imageUrl, /^\/api\/files\//);
  assert.equal(s.canonical, "");
  assert.deepEqual(mergeKeywords(["a"], "b, a，c"), ["a", "b", "c"]);
  const empty = preflightOf(emptySeo());
  assert.equal(empty.blocked, true);
  assert.equal(empty.score, 100 - 20 - 5 * 4);
  const skipped = preflightOf({ ...emptySeo(), title: "t" }, { skipped: new Set(["description", "keywords"]), defaultFavicon: true });
  assert.equal(skipped.blocked, false);
  assert.equal(skipped.score, 95, "跳过的不扣分；设计规范 Logo 兜底的网站图标算过");
});

test("title missing blocks publish", async () => {
  const p = await newPage("春季试用装");
  assert.equal(p.record.settings.seo.title, "春季试用装", "新建页面的标题默认是页面名称（不挡人）");
  await withContent(p);
  const cleared = await putSeo(p.id, { title: "" });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.body.settings.seo.title, "");
  const check = await app.request(`/landing-pages/${p.id}/check`);
  assert.ok(check.body.blocking.some((b: any) => b.rule === "SEO_TITLE_MISSING"), JSON.stringify(check.body.blocking));
  assert.equal(check.body.suggestedTitle, "CICA 7 日修护精华", "建议用草稿里第一个标题");
  const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 409, pub.text);
  assert.equal(pub.body.code, "lp_publish_blocked");
  assert.ok(pub.body.details.blocking.some((b: any) => b.rule === "SEO_TITLE_MISSING"));
  // Agent 的发布确认卡也拦
  const pv = await landingPageAdapter.publishPreview(owner, p.id, "publish");
  assert.equal(pv.blocking.length, 1);
  // 填上就能发
  // 先存一个没标题的版本（存为版本不拦），之后发它要拦
  const noTitle = await app.request(`/landing-pages/${p.id}/versions`, "POST", {});
  assert.equal(noTitle.status, 200, noTitle.text);
  assert.ok(noTitle.body.blocking.includes("SEO_TITLE_MISSING"));
  assert.equal((await putSeo(p.id, { title: check.body.suggestedTitle })).status, 200);
  const ok = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(ok.status, 200, ok.text);
  // 版本的 SEO 快照在对象存储里（列里只有 sha）
  const v = await findRow("landing_page_versions", { pageId: p.id, version: ok.body.version });
  assert.match(await (await import("../server/blobs/store.ts")).getBlobText(ws, v.settingsSha), /CICA 7/);
  assert.equal(await releaseBlob(ws, v.settingsSha), false, "保留期认得版本快照");
  // 老版本没标题：发那一版也拦
  const old = await app.request(`/landing-pages/${p.id}/publish`, "POST", { version: noTitle.body.version });
  assert.equal(old.status, 409, old.text);
  assert.ok(old.body.details.blocking.some((b: any) => b.rule === "SEO_TITLE_MISSING"));
});

test("seo snapshot follows version", async () => {
  const p = await newPage("快照页");
  await withContent(p);
  assert.equal((await putSeo(p.id, { title: "第一版标题", description: "第一版描述" })).status, 200);
  const v1 = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(v1.status, 200, v1.text);
  let html = await (await fetch(`${pagesBase}/s/${p.slug}/`)).text();
  assert.match(html, /<title>第一版标题<\/title>/);
  assert.match(html, /<meta name="description" content="第一版描述">/);
  // 只改 SEO：草稿算「有没发布的修改」，线上不变
  const changed = await putSeo(p.id, { title: "第二版标题" });
  assert.equal(changed.body.hasUnpublishedChanges, true, "SEO 改了也算没发布的修改");
  html = await (await fetch(`${pagesBase}/s/${p.slug}/`)).text();
  assert.match(html, /<title>第一版标题<\/title>/, "线上仍是第 1 版的 SEO");
  // 发布草稿：源没变但 SEO 变了 → 存新版本
  const v2 = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(v2.body.version, 2, "SEO 变了要存新版本");
  html = await (await fetch(`${pagesBase}/s/${p.slug}/`)).text();
  assert.match(html, /<title>第二版标题<\/title>/);
  assert.equal((await app.request(`/landing-pages/${p.id}`)).body.hasUnpublishedChanges, false);
  // 发回第 1 版：它的 SEO 跟着回来
  const back = await app.request(`/landing-pages/${p.id}/publish`, "POST", { version: 1 });
  assert.equal(back.status, 200, back.text);
  html = await (await fetch(`${pagesBase}/s/${p.slug}/`)).text();
  assert.match(html, /<title>第一版标题<\/title>/);
  // 什么都没改再发：复用最新一版
  const again = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(again.body.version, 2);
  // 关闭收录：托管页带 X-Robots-Tag 与 robots meta；打开收录后不带
  assert.equal((await putSeo(p.id, { noIndex: true })).status, 200);
  assert.equal((await app.request(`/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  const hidden = await fetch(`${pagesBase}/s/${p.slug}/`);
  assert.equal(hidden.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.match(await hidden.text(), /<meta name="robots" content="noindex, nofollow">/);
  assert.equal((await putSeo(p.id, { noIndex: false })).status, 200);
  assert.equal((await app.request(`/landing-pages/${p.id}/publish`, "POST", {})).status, 200);
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).headers.get("x-robots-tag"), null);
});

test("head injection escapes and absolutizes og image", async () => {
  const sha = "b".repeat(64);
  const seo = normalizeSeo({
    title: `A </title><script>alert(1)</script> & "B"`,
    description: `说明 "引号" <b>`,
    keywords: ["k1", 'k"2'],
    og: { imageUrl: `/api/files/artifact_x/${sha}.webp` },
    canonical: "https://brand.example/trial",
  });
  const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>旧</title><meta content="old" name="description"></head><body><img data-pt-id="pt-aaaaaaaa" src="x.png"><img data-pt-id="pt-bbbbbbbb" alt="人写的" src="y.png"></body></html>`;
  const out = injectSeo(doc, { seo, seoFixes: { altFixes: [{ ptId: "pt-aaaaaaaa", alt: 'AI "写" 的' }, { ptId: "pt-bbbbbbbb", alt: "不该覆盖" }], jsonLd: [{ "@type": "Product", name: "x</script><script>alert(2)</script>" }], addViewport: true, htmlLang: "ja", generatedAt: 1 }, favicon: null }, { pageUrl: "https://kumi.example/s/trial/", icons: null });
  assert.equal((out.match(/<title>/g) ?? []).length, 1, "旧标题换掉");
  assert.ok(out.includes("<title>A &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; \"B\"</title>"), out);
  assert.ok(!out.includes('content="old"'), "旧描述换掉");
  assert.ok(out.includes('<meta name="description" content="说明 &quot;引号&quot; &lt;b&gt;">'));
  assert.ok(out.includes('<meta name="keywords" content="k1, k&quot;2">'));
  assert.ok(out.includes(`<meta property="og:image" content="https://kumi.example/s/trial/img/${sha}.webp">`), "og:image 是绝对地址");
  assert.ok(out.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(out.includes('<link rel="canonical" href="https://brand.example/trial">'));
  assert.ok(out.includes('<meta property="og:title" content="A &lt;/title&gt;'), "分享标题留空用页面标题");
  assert.ok(!out.includes("x</script>"), "JSON-LD 里的 </script> 截不断");
  assert.ok(out.includes("\\u003c/script>"));
  assert.ok(out.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'));
  assert.ok(out.includes('<html lang="ja">'));
  assert.ok(out.includes('alt="AI &quot;写&quot; 的"'), "缺 alt 的补上");
  assert.ok(out.includes('alt="人写的"') && !out.includes("不该覆盖"), "人写的 alt 优先");
  // 关闭收录：robots noindex，不注入 JSON-LD
  const noindex = injectSeo(doc, { seo: { ...seo, noIndex: true }, seoFixes: { altFixes: [], jsonLd: [{ "@type": "Product" }], addViewport: false, htmlLang: null, generatedAt: 1 }, favicon: null }, { pageUrl: null, icons: null });
  assert.ok(noindex.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(!noindex.includes("application/ld+json"));
  assert.ok(!noindex.includes("og:image"), "没有页面地址时不写相对的 og:image");
  assert.equal(applyAltFixes('<img src="a" data-pt-id="pt-1">', [{ ptId: "pt-1", alt: "x" }]), '<img alt="x" src="a" data-pt-id="pt-1">');
  // 含 $ 的文字原样写进去（不被当成替换模式 $& $' $\`）
  assert.equal(applyAltFixes('<img src="a" data-pt-id="pt-1" alt="">', [{ ptId: "pt-1", alt: "省 $& 与 $' 元" }]), '<img alt="省 $&amp; 与 $\' 元" src="a" data-pt-id="pt-1">');
  const dollar = injectSeo(doc, { seo: normalizeSeo({ title: "价格 $& $' $1" }), seoFixes: { altFixes: [], jsonLd: [], addViewport: false, htmlLang: "ja$&", generatedAt: 1 }, favicon: null }, { pageUrl: null, icons: null });
  assert.ok(dollar.includes("<title>价格 $&amp; $' $1</title>"));
  // 端到端：分享图经托管页出现在 og:image（绝对地址），图片随页面发出
  const p = await newPage("分享图页");
  const img = await uploadPng(p.id);
  await withContent(p);
  assert.equal((await putSeo(p.id, { og: { imageUrl: img.url }, faviconUrl: img.url })).status, 200);
  const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const html = await (await fetch(`${pagesBase}/s/${p.slug}/`)).text();
  const og = /<meta property="og:image" content="([^"]+)">/.exec(html)?.[1];
  assert.ok(og && og.startsWith("http") && og.endsWith(`/s/${p.slug}/img/${img.sha}.png`), og);
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/img/${img.sha}.png`)).status, 200, "分享图随页面可读");
  // 网站图标两档：32 / 180 的 PNG（64×40 原图居中裁成正方形）
  const v1 = await findRow("landing_page_versions", { pageId: p.id, version: pub.body.version });
  assert.ok(html.includes(`<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png?v=${v1.icon32Sha.slice(0, 8)}">`), "图标地址带版本参数");
  const ico = await fetch(`${pagesBase}/s/${p.slug}/favicon-32.png`);
  assert.equal(ico.status, 200);
  const { imageSize } = await import("../shared/images.ts");
  assert.deepEqual(imageSize(new Uint8Array(await ico.arrayBuffer())), { width: 32, height: 32 });
  const big = await fetch(`${pagesBase}/s/${p.slug}/apple-touch-icon.png`);
  assert.deepEqual(imageSize(new Uint8Array(await big.arrayBuffer())), { width: 180, height: 180 });
  // ZIP 里也带上
  const zip = await fetch(`${app.base}/api/landing-pages/${p.id}/zip?version=${pub.body.version}`, { headers: { cookie: app.cookie, "x-workspace-id": ws } });
  const { unzipSync } = await import("fflate");
  assert.deepEqual(Object.keys(unzipSync(new Uint8Array(await zip.arrayBuffer()))).sort(), ["apple-touch-icon.png", "favicon-32.png", `img/${img.sha}.png`, "index.html"].sort());
});

test("audit groups external requests", async () => {
  const html = `<!DOCTYPE html><html><head>
    <link rel="preconnect" href="https://fonts.gstatic.com">
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700;900">
    <script src="https://cdn.jsdelivr.net/npm/swiper@11.1.0/swiper-bundle.min.js"></script>
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>
    <script>gtag('config', 'G-ABC123'); fetch("https://api.example.com/x")</script>
  </head><body class="font-bold">
    <img src="img/${"c".repeat(64)}.webp">
    <img src="https://cdn.shop.test/a.jpg"><img src="https://cdn.shop.test/b.png"><img srcset="https://cdn.shop.test/s1.webp 1x, https://cdn.shop.test/s2.webp 2x">
    <img src="https://www.facebook.com/tr?id=1&ev=PageView&noscript=1">
    <img src="https://placehold.co/600x400">
    <iframe src="https://kumi.example/f/abc"></iframe>
    <noscript><img src="https://ad.tracker.test/p.gif?tid=1"></noscript>
  </body></html>`;
  const probed: string[] = [];
  const a = await auditHtml({
    html,
    localSizes: new Map([[`img/${"c".repeat(64)}.webp`, 1234]]),
    ownHosts: new Set(["kumi.example"]),
    noIndex: false,
    probe: async (urls) => {
      probed.push(...urls);
      const m = new Map();
      for (const u of urls) {
        if (u.includes("a.jpg")) m.set(u, { ok: true, status: 200, contentLength: 5000 });
        else if (u.includes("b.png")) m.set(u, { ok: false, status: 404 });
        else if (u.includes("s2.webp")) m.set(u, { ok: true, status: 200, contentLength: 900 });
        else if (u.includes("s1.webp")) m.set(u, { ok: true, status: 200, contentLength: 300 });
        else if (u.includes("swiper")) m.set(u, { ok: true, status: 200 });
      }
      return m;
    },
  });
  assert.equal(a.requests.verdict, "has-third-party");
  // 按主机归组：同一主机的多张图一行
  const shop = a.hosts.assets.find((h) => h.host === "cdn.shop.test");
  assert.equal(shop?.count, 4);
  assert.deepEqual(shop?.kinds, ["img"]);
  assert.ok(a.hosts.thirdParty.some((h) => h.host === "www.facebook.com"), "追踪像素算第三方");
  assert.ok(a.hosts.thirdParty.some((h) => h.host === "ad.tracker.test" && h.wheres.some((w) => w.startsWith("noscript>"))), "noscript 里的也算、标出来");
  assert.ok(a.hosts.thirdParty.some((h) => h.host === "api.example.com"), "脚本里的网址字面量");
  assert.deepEqual(a.hosts.kumi.map((h) => h.host), ["kumi.example"], "Kumi 自己的地址单列");
  assert.deepEqual(a.requests.inlineVendors, [{ vendor: "google_analytics", id: "G-ABC123" }]);
  assert.deepEqual(a.requests.preconnect.map((p) => p.host), ["fonts.gstatic.com"]);
  assert.deepEqual(a.libraries.external.find((l) => l.host === "cdn.jsdelivr.net"), { url: "https://cdn.jsdelivr.net/npm/swiper@11.1.0/swiper-bundle.min.js", host: "cdn.jsdelivr.net", name: "swiper", version: "11.1.0" });
  // 阻塞：jsdelivr 的脚本没 async（阻塞），gtag async（不阻塞）
  assert.equal(a.scripts.filter((s) => s.src && s.blocking).length, 1);
  // 体积：随页面发出的图精确、探测到的、测不到的带原因；srcset 一组只算一张（取大的）
  const bd = a.weight.payload.breakdown;
  assert.ok(bd.some((b) => b.precision === "exact" && b.bytes === 1234));
  assert.ok(bd.some((b) => b.precision === "probed" && b.bytes === 5000));
  assert.ok(bd.some((b) => b.precision === "unknown" && b.unknownReason === "probeFailed" && b.unknownStatus === 404));
  assert.ok(bd.some((b) => b.precision === "unknown" && b.unknownReason === "noContentLength"));
  assert.equal(bd.filter((b) => b.host === "cdn.shop.test").length, 3, "srcset 两张候选只算一张");
  assert.ok(bd.some((b) => b.precision === "probed" && b.bytes === 900));
  assert.equal(probed.indexOf(probed.find((u) => u.includes("swiper"))!) > probed.indexOf(probed.find((u) => u.includes("a.jpg"))!), true, "先探测图片");
  const keys = a.diagnostics.map((d) => d.key);
  for (const k of ["blocking-script", "blocking-stylesheet", "unknown-size-resource", "non-webp-external-image", "placeholder-remaining", "font-weight-narrowable"]) assert.ok(keys.includes(k as never), k);
  assert.deepEqual(a.diagnostics.find((d) => d.key === "font-weight-narrowable")?.families, ["Noto Sans JP"]);
  assert.deepEqual(groupByHost([{ kind: "img", url: "u1", host: "h", where: "a" }, { kind: "css-url", url: "u2", host: "h", where: "b" }]), [{ host: "h", count: 2, kinds: ["img", "css-url"], wheres: ["a", "b"] }]);
  // 接口：草稿现编的发布产物（不探测外网：页面里没有外链）
  const p = await newPage("体检页");
  await withContent(p);
  const r = await app.request(`/landing-pages/${p.id}/audit`);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.hosts.kumi.length === 0 || r.body.hosts.kumi.every((h: any) => h.host));
  assert.ok(r.body.weight.payload.totalBytes > 0);
});

/** 替身模型：按系统提示词回 SEO / GEO / 修补 / TDK；before 在回答之前跑（模拟 AI 跑的时候有人改了东西） */
const calls: string[] = [];
let beforeAnswer: ((kind: string) => Promise<void>) | null = null;
const double: Parameters<typeof _setCompleteOnceForTests>[0] = async (_ctx, p) => {
  const sys = p.system;
  const kind = sys.includes("technical SEO auditor") ? "seo" : sys.includes("GEO") ? "geo" : sys.includes("machine-applicable fixes") ? "fix" : "tdk";
  calls.push(kind);
  if (beforeAnswer) await beforeAnswer(kind);
  if (kind === "seo") return JSON.stringify({ score: 62, issues: [{ severity: "high", category: "headings", message: "首屏标题在图片里", suggestion: "改成文字" }] });
  if (kind === "geo")
    return "```json\n" + JSON.stringify({ score: 45, pageSummary: "敏感肌修护精华", faq: [{ question: "多久见效？", answer: "七天。" }, { question: "能退吗？", answer: "三十天无理由。" }], jsonLd: [{ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [] }], recommendations: [] }) + "\n```";
  if (kind === "fix") return JSON.stringify({ altFixes: [], jsonLd: { "@context": "https://schema.org", "@type": "Product", name: "CICA" }, htmlLang: null });
  return JSON.stringify({ title: "CICA 7 日修护精华 | 敏感肌试用装", description: "七天看见变化，首单试用装 ¥99。", keywords: ["积雪草", "敏感肌", "积雪草"] });
};
_setCompleteOnceForTests(double);
const { registerSeoAiJob } = await import("../server/landing-pages/seo-ai.ts");
await registerSeoAiJob();
const { _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");

/** 发起一个 AI 后台任务（202），让 worker 跑一轮，返回 GET …/ai-check 的状态 */
async function runTask(pageId: string, path: string, body: unknown, op: "write" | "check" | "optimize") {
  const r = await app.request(`/landing-pages/${pageId}${path}`, "POST", body);
  assert.equal(r.status, 202, r.text);
  assert.equal(r.body.task.status, "running");
  const running = await app.request(`/landing-pages/${pageId}/ai-check`);
  assert.equal(running.body.tasks[op].status, "running", "发起后先是进行中");
  await _tickSchedulerOnce();
  const st = await app.request(`/landing-pages/${pageId}/ai-check`);
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.tasks[op].id, r.body.task.id);
  return st.body;
}

test("ai check stale by html hash", async () => {
  calls.length = 0;
  const p = await newPage("体检");
  const c = await withContent(p);
  const first = await runTask(p.id, "/ai-check", {}, "check");
  assert.equal(first.tasks.check.status, "done", JSON.stringify(first.tasks));
  assert.deepEqual(calls.sort(), ["geo", "seo"]);
  const row = await findRow("landing_pages", { id: p.id });
  assert.equal(first.draftHash, row.draftSha);
  assert.equal(first.results.seo.score, 62);
  assert.equal(first.results.seo.contentHash, row.draftSha);
  assert.deepEqual(first.stale, { seo: false, geo: false });
  // 结果正文在对象存储：settings 里只有指针（sha、分数、草稿哈希）
  const st = JSON.parse(row.settings);
  assert.deepEqual(Object.keys(st.aiCheck.seo).sort(), ["contentHash", "generatedAt", "score", "sha"]);
  assert.equal(await releaseBlob(ws, st.aiCheck.geo.sha), false, "保留期认得这份结果");
  // 草稿改了：两项都过时；只重跑 seo，geo 仍过时
  const doc = core.parse(c.source);
  const h1 = doc.querySelector("h1")!.getAttribute("data-pt-id")!;
  const r = applyOps(c.source, [{ op: "set", id: h1, text: "新标题" } as never]);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: c.rev, source: (r as any).source })).status, 200);
  const state = await app.request(`/landing-pages/${p.id}/ai-check`);
  assert.deepEqual(state.body.stale, { seo: true, geo: true });
  calls.length = 0;
  const only = await runTask(p.id, "/ai-check", { kinds: ["seo"] }, "check");
  assert.deepEqual(calls, ["seo"]);
  assert.deepEqual(only.stale, { seo: false, geo: true });
  assert.equal(only.results.geo.score, 45, "没重跑的保留旧结果");
  // 不给 kinds：只跑过时的 geo
  calls.length = 0;
  await runTask(p.id, "/ai-check", {}, "check");
  assert.deepEqual(calls, ["geo"]);
  // 关闭收录：不做体检
  assert.equal((await putSeo(p.id, { noIndex: true })).status, 200);
  const off = await app.request(`/landing-pages/${p.id}/ai-check`, "POST", {});
  assert.equal(off.status, 400);
  assert.equal(off.body.code, "lp_noindex");
  assert.equal((await putSeo(p.id, { noIndex: false })).status, 200);
  // 模型出错：任务记失败、写清原因，不留在进行中
  _setCompleteOnceForTests(async () => {
    throw Object.assign(new Error("demo model"), { skip: true });
  });
  try {
    const bad = await runTask(p.id, "/ai-check", { kinds: ["seo"] }, "check");
    assert.equal(bad.tasks.check.status, "failed");
    assert.match(bad.tasks.check.error, /模型/);
  } finally {
    _setCompleteOnceForTests(double);
  }
});

test("ai write and optimize are undoable revisions", async () => {
  const p = await newPage("AI 写");
  // 内容不够：提示，不调模型
  const thin = await app.request(`/landing-pages/${p.id}/seo/ai-write`, "POST", {});
  assert.equal(thin.status, 400);
  assert.equal(thin.body.code, "lp_seo_thin");
  await withContent(p);
  const before = (await app.request(`/landing-pages/${p.id}`)).body;
  const w = await runTask(p.id, "/seo/ai-write", {}, "write");
  assert.equal(w.tasks.write.status, "done", JSON.stringify(w.tasks.write));
  const rec = (await app.request(`/landing-pages/${p.id}`)).body;
  assert.equal(rec.settings.seo.title, "CICA 7 日修护精华 | 敏感肌试用装");
  assert.deepEqual(rec.settings.seo.keywords, ["积雪草", "敏感肌"]);
  const wrev = w.tasks.write.revisions[0].rev;
  assert.equal(wrev, before.draftRev + 1, "设置改动修订号 +1");
  const rv = await findRow("module_revisions", { assetId: p.id, rev: wrev });
  assert.equal(rv.source, "ai");
  const snap = await (await import("../server/blobs/store.ts")).getBlobText(ws, rv.snapshotSha);
  assert.ok(snap.startsWith(SETTINGS_SNAPSHOT), "快照只记改之前的设置");
  // 撤回：标题回到原来的；任务标上已撤回
  const u = await app.request(`/landing-pages/${p.id}/revisions/${wrev}/undo`, "POST", {});
  assert.equal(u.status, 200, u.text);
  assert.equal(u.body.settings.seo.title, "AI 写");
  assert.equal(u.body.settings.aiTasks.write.undone, true);
  assert.equal((await app.request(`/landing-pages/${p.id}/revisions/${wrev}/undo`, "POST", {})).status, 409, "撤回过的不能再撤");
  // AI 写完后有人手改：不能撤回
  const w2 = await runTask(p.id, "/seo/ai-write", {}, "write");
  assert.equal((await putSeo(p.id, { description: "人改的" })).status, 200);
  const blocked = await app.request(`/landing-pages/${p.id}/revisions/${w2.tasks.write.revisions[0].rev}/undo`, "POST", {});
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "undo_blocked");
  // 一键优化 + 插入常见问题（GEO 有 FAQ）：两笔改动
  await runTask(p.id, "/ai-check", { kinds: ["geo"] }, "check");
  const o = await runTask(p.id, "/ai-check/optimize", { faq: true }, "optimize");
  const revs = o.tasks.optimize.revisions;
  assert.equal(revs.length, 2, JSON.stringify(o.tasks.optimize));
  const rec2 = (await app.request(`/landing-pages/${p.id}`)).body;
  assert.deepEqual(rec2.settings.seoFixes.jsonLd.map((x: any) => x["@type"]).sort(), ["FAQPage", "Product"], "GEO 的 FAQPage + 主实体，类型不重复");
  assert.equal(rec2.settings.seoFixes.addViewport, false, "成品已有 viewport");
  assert.match(rec2.draft, /多久见效？/);
  // 只撤修补那一笔：之后还有插入常见问题那一笔，撤不了
  assert.equal((await app.request(`/landing-pages/${p.id}/revisions/${revs[0].rev}/undo`, "POST", {})).status, 409);
  // 两笔一起撤（提示里的「撤回」）：常见问题没了、修补也没了
  const both = await app.request(`/landing-pages/${p.id}/revisions/undo`, "POST", { revs: revs.map((r: any) => r.rev) });
  assert.equal(both.status, 200, both.text);
  assert.doesNotMatch(both.body.draft, /多久见效？/);
  assert.equal(both.body.settings.seoFixes, null);
  assert.equal(both.body.draftRev, rec2.draftRev + 2, "每撤一笔记一条修订");
  assert.equal(both.body.settings.aiTasks.optimize.undone, true);
  // 撤回过的不能再撤（之后有撤回那两笔）
  assert.equal((await app.request(`/landing-pages/${p.id}/revisions/undo`, "POST", { revs: [revs[1].rev] })).status, 409);
});

test("ai write keeps fields the user changed while it ran", async () => {
  const p = await newPage("边跑边改");
  await withContent(p);
  // 模型回答之前，用户把描述改了（修订号也跟着变）
  beforeAnswer = async (kind) => {
    if (kind === "tdk") assert.equal((await putSeo(p.id, { description: "人在 AI 跑的时候写的描述" })).status, 200);
  };
  try {
    const w = await runTask(p.id, "/seo/ai-write", {}, "write");
    assert.equal(w.tasks.write.status, "done", JSON.stringify(w.tasks.write));
    assert.equal(w.tasks.write.revisions.length, 1, "修订号变了仍写进去了（写时重读修订号）");
    assert.match(w.tasks.write.notes[0], /描述/);
  } finally {
    beforeAnswer = null;
  }
  const rec = (await app.request(`/landing-pages/${p.id}`)).body;
  assert.equal(rec.settings.seo.title, "CICA 7 日修护精华 | 敏感肌试用装", "没被人改过的标题照写");
  assert.equal(rec.settings.seo.description, "人在 AI 跑的时候写的描述", "人改的描述不覆盖");
  // 一键优化：跑的时候草稿内容变了 → 修补照写，常见问题不插并说明
  await runTask(p.id, "/ai-check", { kinds: ["geo"] }, "check");
  const cur = (await app.request(`/landing-pages/${p.id}`)).body;
  beforeAnswer = async (kind) => {
    if (kind !== "fix") return;
    const latest = (await app.request(`/landing-pages/${p.id}`)).body;
    const r = applyOps(latest.draft, [{ op: "set", id: core.parse(latest.draft).querySelector("h1")!.getAttribute("data-pt-id")!, text: "改过的首屏" } as never]);
    assert.equal((await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: latest.draftRev, source: (r as any).source })).status, 200);
  };
  try {
    const o = await runTask(p.id, "/ai-check/optimize", { faq: true }, "optimize");
    assert.equal(o.tasks.optimize.status, "done", JSON.stringify(o.tasks.optimize));
    assert.equal(o.tasks.optimize.revisions.length, 1, "修补照写");
    assert.match(o.tasks.optimize.notes[0], /常见问题/);
  } finally {
    beforeAnswer = null;
  }
  const after = (await app.request(`/landing-pages/${p.id}`)).body;
  assert.doesNotMatch(after.draft, /多久见效？/, "内容变了不插常见问题");
  assert.match(after.draft, /改过的首屏/);
  assert.ok(after.settings.seoFixes, "修补写上了");
  void cur;
});

test("undo reports partial when a concurrent write lands mid-way", async () => {
  const p = await newPage("并发撤回");
  await withContent(p);
  await runTask(p.id, "/ai-check", { kinds: ["geo"] }, "check");
  const o = await runTask(p.id, "/ai-check/optimize", { faq: true }, "optimize");
  const revs = o.tasks.optimize.revisions.map((r: any) => r.rev);
  // 撤第一笔（常见问题）之后、第二笔之前，有人改了设置：第二笔撤不成，如实说撤了几笔
  const { landingPageAdapter: A } = await import("../server/landing-pages/adapter.ts");
  const orig = A.restore;
  let n = 0;
  A.restore = async (ctx, id, snap, baseRev) => {
    const r = await orig.call(A, ctx, id, snap, baseRev);
    if (++n === 1) await putSeo(p.id, { description: "撤回中途别人改的" });
    return r;
  };
  try {
    const res = await app.request(`/landing-pages/${p.id}/revisions/undo`, "POST", { revs });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.code, "undo_partial");
    assert.equal(res.body.details.undone, 1);
  } finally {
    A.restore = orig;
  }
  const rec = (await app.request(`/landing-pages/${p.id}`)).body;
  assert.doesNotMatch(rec.draft, /多久见效？/, "已撤的那笔生效");
  assert.ok(rec.settings.seoFixes, "没撤成的修补还在");
  assert.equal(rec.settings.seo.description, "撤回中途别人改的");
});

test("agent reads and writes seo via module settings channel", async () => {
  const p = await newPage("Agent SEO");
  const r = await landingPageAdapter.read(owner, p.id, { part: "settings" });
  assert.equal((r.content as any).settings.title, "Agent SEO");
  assert.equal((r.content as any).preflight.blocked, false);
  assert.deepEqual((r.content as any).preflight.missing.sort(), ["description", "favicon", "keywords", "ogImage"].sort());
  const change = { settings: { description: "Agent 写的描述", keywords: "a,b" } };
  const snap = await landingPageAdapter.snapshot(owner, p.id, change);
  assert.ok(snap.snapshot.startsWith(SETTINGS_SNAPSHOT));
  const e = await landingPageAdapter.applyChange(owner, p.id, r.rev, change, "写描述");
  assert.equal(e.rev, r.rev + 1);
  assert.deepEqual(e.event, { settingsOnly: true });
  assert.ok(e.summary.some((s) => s.includes("Agent 写的描述")));
  // 旧 baseRev 拒收
  await assert.rejects(landingPageAdapter.applyChange(owner, p.id, r.rev, change, "x"), (err: any) => err.code === "stale_rev");
  // 撤回 = 换回设置
  const back = await landingPageAdapter.restore(owner, p.id, snap.snapshot, e.rev);
  assert.equal(back.rev, e.rev + 1);
  const after = (await app.request(`/landing-pages/${p.id}`)).body;
  assert.equal(after.settings.seo.description, "");
  assert.equal(after.draft, p.draft, "撤回设置不动草稿");
});

test("migration backfills page title from name and is idempotent", async () => {
  const p = await newPage("老页面");
  const { updateRows } = await import("./helpers/db.ts");
  await updateRows("landing_pages", { id: p.id }, { settings: JSON.stringify({ goal: "领取试用装" }) });
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { LandingPageSeo1758000081300 } = await import("../server/db/migrations/1758000081300-LandingPageSeo.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new LandingPageSeo1758000081300().up(q);
    await new LandingPageSeo1758000081300().up(q);
  } finally {
    await q.release();
  }
  const s = JSON.parse((await findRow("landing_pages", { id: p.id })).settings);
  assert.equal(s.seo.title, "老页面");
  assert.equal(s.goal, "领取试用装", "别的设置不动");
  // 已有标题的不改
  assert.equal((await putSeo(p.id, { title: "改过的标题" })).status, 200);
  const q2 = getDataSource().createQueryRunner();
  try {
    await new LandingPageSeo1758000081300().up(q2);
  } finally {
    await q2.release();
  }
  assert.equal(JSON.parse((await findRow("landing_pages", { id: p.id })).settings).seo.title, "改过的标题");
});

test("migration moves version snapshots to blobs and backfills published ones", async () => {
  const p = await newPage("老版本");
  await withContent(p);
  const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { LandingPageSeoBlobs1758000081400 } = await import("../server/db/migrations/1758000081400-LandingPageSeoBlobs.ts");
  const { updateRows } = await import("./helpers/db.ts");
  // 模拟 1758000081300 之后、1758000081400 之前的库：快照在 settings 列里；另一种老版本：发布过但没有快照
  const q = getDataSource().createQueryRunner();
  try {
    await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "settings" TEXT NULL`);
    const snapText = JSON.stringify({ seo: { title: "列里的快照" }, seoFixes: null, favicon: null });
    const pg = getDataSource().options.type === "postgres";
    await q.query(`UPDATE "landing_page_versions" SET "settings" = ${pg ? "$1" : "?"}, "settingsSha" = NULL WHERE "pageId" = ${pg ? "$2" : "?"}`, [snapText, p.id]);
    await new LandingPageSeoBlobs1758000081400().up(q);
    let v = await findRow("landing_page_versions", { pageId: p.id, version: pub.body.version });
    assert.match(await (await import("../server/blobs/store.ts")).getBlobText(ws, v.settingsSha), /列里的快照/);
    assert.ok(!("settings" in v), "旧列删掉了");
    // 发布过、没快照：补一份 legacy 快照（标题优先取成品里原有的 <title>，没有用页面标题），补完不算「有没发布的修改」
    await updateRows("landing_page_versions", { pageId: p.id }, { settingsSha: null, settingsSize: null });
    await new LandingPageSeoBlobs1758000081400().up(q);
    v = await findRow("landing_page_versions", { pageId: p.id, version: pub.body.version });
    const legacy = JSON.parse(await (await import("../server/blobs/store.ts")).getBlobText(ws, v.settingsSha));
    assert.equal(legacy.legacy, true);
    assert.equal(legacy.seo.title, "老版本");
    assert.equal((await app.request(`/landing-pages/${p.id}`)).body.hasUnpublishedChanges, false);
    // 线上 head 不变：成品没有标题时只补标题，不注入分享卡片、canonical 等
    const { forgetHosted } = await import("../server/landing-pages/hosting.ts");
    await forgetHosted(p.id);
    const html = await (await fetch(`${pagesBase}/s/${p.slug}/`)).text();
    assert.match(html, /<title>老版本<\/title>/);
    assert.doesNotMatch(html, /og:type|rel="canonical"|twitter:card/);
  } finally {
    await q.release();
  }
});

test("page audit is cached by draft and rate limited per workspace", async () => {
  const p = await newPage("体检缓存");
  await withContent(p);
  const { pageAudit, AUDIT_RATE } = await import("../server/landing-pages/audit.ts");
  let probes = 0;
  const probe = async () => (probes++, new Map());
  const a = await pageAudit(owner, p.id, { probe });
  const b = await pageAudit(owner, p.id, { probe });
  assert.deepEqual(b, a, "同一份草稿几分钟内用缓存");
  const row = await findRow("landing_pages", { id: p.id });
  const ref = JSON.parse(row.settings).auditCache;
  assert.ok(ref?.sha, "缓存正文在对象存储，settings 里只有指针");
  assert.equal(await releaseBlob(ws, ref.sha), false);
  // fresh：不用缓存；按工作空间限流
  const { _setRateClockForTests } = await import("../server/cluster/ratelimit.ts");
  let t = Date.now() + 3_600_000;
  _setRateClockForTests(() => t);
  try {
    for (let i = 0; i < AUDIT_RATE.limit; i++) await pageAudit(owner, p.id, { probe, fresh: true });
    await assert.rejects(pageAudit(owner, p.id, { probe, fresh: true }), (e: any) => e.status === 429 && e.code === "rate_limited");
    t += AUDIT_RATE.windowMs + 1000;
    await pageAudit(owner, p.id, { probe, fresh: true });
  } finally {
    _setRateClockForTests(undefined);
  }
});

test("editor save after settings-only changes is not a conflict", async () => {
  const p = await newPage("编辑器与设置");
  const c = await withContent(p);
  // 别处（发布页）改了两次 SEO：修订号 +2，草稿没变
  assert.equal((await putSeo(p.id, { description: "发布页改的" })).status, 200);
  assert.equal((await putSeo(p.id, { keywords: ["a"] })).status, 200);
  const doc = core.parse(c.source);
  const r = applyOps(c.source, [{ op: "set", id: doc.querySelector("h1")!.getAttribute("data-pt-id")!, text: "编辑器改的" } as never]);
  const save = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: c.rev, source: (r as any).source });
  assert.equal(save.status, 200, save.text);
  assert.equal(save.body.rev, c.rev + 3);
  // 期间草稿本身被改过：仍是冲突
  const r2 = applyOps((r as any).source, [{ op: "set", id: doc.querySelector("h1")!.getAttribute("data-pt-id")!, text: "再改" } as never]);
  assert.equal((await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: c.rev, source: (r2 as any).source })).status, 409);
});

test("ai task rerun after a crash does not write twice; stuck tasks show as interrupted", async () => {
  const p = await newPage("重跑");
  await withContent(p);
  const first = await runTask(p.id, "/seo/ai-write", {}, "write");
  const revs = first.tasks.write.revisions;
  assert.equal(revs.length, 1);
  // 模拟节点在写完修订、收尾之前挂了：任务还标着进行中，定时任务又被认领
  const row = await findRow("landing_pages", { id: p.id });
  const st = JSON.parse(row.settings);
  st.aiTasks.write.status = "running";
  delete st.aiTasks.write.finishedAt;
  const { updateRows } = await import("./helpers/db.ts");
  await updateRows("landing_pages", { id: p.id }, { settings: JSON.stringify(st) });
  const { ensureJob, schedulerNow } = await import("../server/engine/scheduler.ts");
  await ensureJob(ws, "lp_seo_ai", `${p.id}:write`, schedulerNow(), { taskId: st.aiTasks.write.id, op: "write", userId: owner.userId, ui: "zh" });
  calls.length = 0;
  await _tickSchedulerOnce();
  assert.deepEqual(calls, [], "已经写过：不再调模型");
  const after = await app.request(`/landing-pages/${p.id}/ai-check`);
  assert.equal(after.body.tasks.write.status, "done");
  assert.deepEqual(after.body.tasks.write.revisions, revs, "不多记一笔");
  assert.equal(after.body.draftRev, revs[0].rev, "修订号没再加");
  // 标着进行中太久（远超一次任务的时限）：报中断，按请求的界面语言
  const st2 = JSON.parse((await findRow("landing_pages", { id: p.id })).settings);
  st2.aiTasks.check = { id: "t-old", status: "running", startedAt: Date.now() - 3_600_000 };
  await updateRows("landing_pages", { id: p.id }, { settings: JSON.stringify(st2) });
  await ensureJob(ws, "lp_seo_ai", `${p.id}:check`, schedulerNow() + 3_600_000, { taskId: "t-old", op: "check", userId: owner.userId, ui: "zh" });
  const stuck = await app.request(`/landing-pages/${p.id}/ai-check`, "GET", undefined, { headers: { "x-locale": "en" } });
  assert.equal(stuck.body.tasks.check.status, "failed");
  assert.match(stuck.body.tasks.check.error, /interrupted/i);
  const { removeJob } = await import("../server/engine/scheduler.ts");
  await removeJob(ws, "lp_seo_ai", `${p.id}:check`);
});
