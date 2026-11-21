/**
 * 导入网页（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「导入」、§8；server/landing-pages/import.ts、import-core.ts、shared/landing-pages/import.ts）：
 * ZIP 路径穿越 / 符号链接 / 压缩炸弹在读中央目录时就拒；HTML 嗅探；第三方脚本识别（GA / GTM / Meta Pixel / 外部表单 / 其他 / 页面脚本）；
 * 服务端转出的 v4 初稿能编辑、过结构规则；图片存成图片资产（origin import）；保留的脚本进页面代码（GTM 认出容器 ID）；
 * import_page 读精简结构（带截断）；网址导入拒内网与跳到内网；开场指令只兑付一次；权限与版权确认；失败重试、删除。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, findRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import type { Context } from "../server/store";

await setupTestDb("landing-pages-import");
await import("../server/assets/hooks");
const app = await startApp();
const I = await import("../server/landing-pages/import.ts");
const SI = await import("../shared/landing-pages/import.ts");
const sched = await import("../server/engine/scheduler.ts");
const net = await import("../server/network.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { applyOps, fatalIssues } = await import("../server/landing-pages/ops.ts");
const { containerDepth, MAX_CONTAINER_DEPTH } = await import("@ptengine/lp-editor-core");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
await I.registerImportJob();

const require = createRequire(import.meta.url);
const TTF = new Uint8Array(readFileSync(join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts", "LiberationSans-Regular.ttf")));
// 2×1 的 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQg0AD3oDfnfpf5cAAAAASUVORK5CYII=", "base64");
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" onclick="alert(1)"/><script>alert(2)</script></svg>`;

const PAGE = (assetBase = "") => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>CICA トライアル</title>
<link rel="stylesheet" href="${assetBase}css/site.css">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC1234"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-ABC1234');</script>
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-K7X2LM9');</script>
<script>!function(f,b,e,v,n,t,s){n=f.fbq=function(){};t=b.createElement(e);t.src=v;}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','123456789012');fbq('track','PageView');</script>
<script src="${assetBase}js/jquery.min.js"></script>
</head><body>
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-K7X2LM9" height="0" width="0" style="display:none"></iframe></noscript>
<noscript><img height="1" width="1" src="https://www.facebook.com/tr?id=123456789012&ev=PageView&noscript=1"></noscript>
<header class="top"><img src="${assetBase}img/logo.svg" alt="CICA" width="120"><nav><a href="#feat">特長</a> <a href="#faq">FAQ</a></nav></header>
<main>
<section class="hero"><h1>ゆらぐ肌に、<br>やさしい保湿を。</h1><p>敏感肌のための <strong>7日間</strong> トライアル</p><a class="btn" href="https://shop.example.com/buy">今すぐ試す</a></section>
<section id="feat"><div class="wrap"><h2>3つの特長</h2><div class="grid">
<div class="card"><img src="${assetBase}img/a.png" alt="低刺激"><div class="body"><h3>低刺激</h3><p>アルコールフリー</p></div></div>
<div class="card"><img src="${assetBase}img/b.png" alt="保湿"><div class="body"><h3>保湿</h3><p>セラミド配合</p></div></div>
<div class="card"><img src="${assetBase}img/missing.png" alt="香り"><div class="body"><h3>香り</h3><p>無香料</p></div></div>
</div></div></section>
<section class="apply"><div class="wrap"><h2>お申し込み</h2><form action="/x"><input name="a"><button>送信</button></form><iframe src="https://www.youtube.com/embed/xyz"></iframe></div></section>
<section class="swiper-container"><div class="swiper-wrapper"><div class="swiper-slide"><p>スライド1</p></div><div class="swiper-slide"><p>スライド2</p></div></div></section>
</main>
<footer>© 2026 CICA<br>会社概要</footer>
<script src="https://js.hsforms.net/forms/v2.js"></script>
<script>window.intercomSettings={app_id:"x"};(function(){var s=document.createElement('script');s.src='https://widget.intercom.io/widget/x';document.body.appendChild(s)})()</script>
<script>$(function(){ $('.btn').on('click', function(){}) })</script>
</body></html>`;
const CSS = (fontUrl: string, bgUrl: string) => `@font-face{font-family:"CICA Display";src:url(${fontUrl}) format("truetype");font-weight:700}
body{font-family:"Noto Sans JP",sans-serif;color:#333;margin:0}
.top{display:flex;justify-content:space-between;align-items:center;padding:16px 40px;background:#fff}
.hero{background:#f6efe8 url(${bgUrl}) center/cover;padding:80px 24px;text-align:center}
.hero h1{font-size:48px;font-weight:700;color:#2b2420;font-family:"CICA Display",serif}
.btn{background:#d6336c;color:#fff;padding:14px 32px;border-radius:8px;display:inline-block}
.wrap{max-width:1080px;margin:0 auto;padding:0 24px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}
.card{background:#fff;border:1px solid #e8ddd3;border-radius:12px;padding:24px}
footer{background:#222;color:#eee;padding:32px;text-align:center;font-size:12px}
@keyframes fade{from{opacity:0}to{opacity:1}}`;

function siteZip(extra: Record<string, Uint8Array> = {}): Uint8Array {
  return zipSync({
    "site/index.html": strToU8(PAGE()),
    "site/css/site.css": strToU8(CSS("../fonts/cica.ttf", "../img/hero.png")),
    "site/img/logo.svg": strToU8(SVG),
    "site/img/a.png": new Uint8Array(PNG),
    "site/img/b.png": new Uint8Array(PNG1),
    "site/img/hero.png": new Uint8Array(PNG),
    "site/fonts/cica.ttf": TTF,
    "site/js/jquery.min.js": strToU8("/*! jquery */ window.$=function(){}"),
    ...extra,
  });
}

// ── 假站点（网址导入）：shop.example.com → localhost；127.0.0.1 仍算内网 ──
const hits: string[] = [];
const site = createServer((req: IncomingMessage, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  hits.push(u.pathname);
  if (u.pathname === "/lp") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE("/"));
  if (u.pathname === "/css/site.css") return res.writeHead(200, { "content-type": "text/css" }).end(CSS("/fonts/cica.ttf", "/img/hero.png"));
  if (u.pathname === "/img/a.png" || u.pathname === "/img/hero.png") return res.writeHead(200, { "content-type": "image/png" }).end(PNG);
  if (u.pathname === "/img/b.png") return res.writeHead(302, { location: "/img/a.png" }).end();
  if (u.pathname === "/img/logo.svg") return res.writeHead(200, { "content-type": "image/svg+xml" }).end(SVG);
  if (u.pathname === "/fonts/cica.ttf") return res.writeHead(200, { "content-type": "font/ttf" }).end(Buffer.from(TTF));
  if (u.pathname === "/to-private") return res.writeHead(302, { location: `http://127.0.0.1:${port}/lp` }).end();
  if (u.pathname === "/hop") return res.writeHead(301, { location: "/lp" }).end();
  res.writeHead(404, { "content-type": "text/plain" }).end("nope");
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const port = (site.address() as { port: number }).port;
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost";
net._setUrlRewriteForTests((u) => u.replace("https://shop.example.com/", `http://localhost:${port}/`));

after(async () => {
  net._setUrlRewriteForTests(undefined);
  delete process.env.ALLOW_PRIVATE_INTEGRATIONS;
  delete process.env.PRIVATE_INTEGRATION_HOSTS;
  I._setConvertTimeoutForTests(null);
  site.closeAllConnections();
  await new Promise<void>((r) => site.close(() => r()));
  await app.close();
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const owner: Context = { workspaceId: ws, userId: boot.user.id, role: "owner" };

async function upload(bytes: Uint8Array, kind: "html" | "zip", name: string, as?: { cookie: string }) {
  const r = await fetch(`${app.base}/api/landing-pages/imports?${new URLSearchParams({ kind, name })}`, { method: "POST", headers: { "content-type": "application/octet-stream", origin: app.base, cookie: as?.cookie ?? app.cookie, "x-workspace-id": ws }, body: bytes as unknown as BodyInit });
  return { status: r.status, body: (await r.json()) as any };
}
/** 跑定时任务直到这次导入不再排队 / 处理中 */
async function settle(id: string): Promise<any> {
  for (let i = 0; i < 200; i++) {
    await sched._tickSchedulerOnce(Date.now());
    const r = await app.request(`/landing-pages/imports/${id}`);
    if (r.status !== 200) return r;
    if (r.body.status !== "queued" && r.body.status !== "running") return r.body;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error("导入没有跑完");
}

test("zip traversal and bomb rejected", async () => {
  const fail = async (zip: Uint8Array, code: string) => {
    await assert.rejects(I.unpackZip(zip), (e: any) => e.code === code, code);
  };
  await fail(zipSync({ "index.html": strToU8("<html></html>"), "../evil.html": strToU8("<html></html>") }), "zip_path");
  await fail(zipSync({ "/etc/passwd.html": strToU8("<html></html>") }), "zip_path");
  await fail(zipSync({ "a\\..\\b.html": strToU8("<html></html>") }), "zip_path");
  // 符号链接（Unix 外部属性 S_IFLNK）：连目录里的名字是安全的也拒
  await fail(zipSync({ "index.html": strToU8("<html></html>"), "link.css": [strToU8("/etc/passwd"), { os: 3, attrs: (0o120777 << 16) >>> 0 }] as any }), "zip_path");
  // 压缩炸弹：5MB 的零压成几 KB（压缩比远超 100）
  await fail(zipSync({ "index.html": strToU8("<html></html>"), "bomb.css": new Uint8Array(5 * 1024 * 1024) }, { level: 9 }), "zip_too_large");
  // 条目太多
  const many: Record<string, Uint8Array> = { "index.html": strToU8("<html></html>") };
  for (let i = 0; i < SI.IMPORT_LIMITS.zipEntries + 1; i++) many[`f/${i}.txt`] = strToU8("x");
  await fail(zipSync(many, { level: 0 }), "zip_too_large");
  // 没有 HTML、不是 ZIP
  await fail(zipSync({ "a.css": strToU8("a{}") }), "no_html_entry");
  await fail(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "zip_unsupported");
  // 正常的包：入口是最浅一层的 index.html，过滤 __MACOSX 与 ._ 文件
  const ok = await I.unpackZip(siteZip({ "__MACOSX/site/._index.html": strToU8("x"), "site/sub/index.html": strToU8("<html></html>") }));
  assert.equal(ok.entry, "site/index.html");
  assert.ok(!ok.files.has("__MACOSX/site/._index.html"));
  // 经接口：路径穿越的包解析失败、原因可读、可删
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(zipSync({ "index.html": strToU8("<html><body>x</body></html>"), "../x.html": strToU8("<html></html>") }), "zip", "evil.zip");
  assert.equal(up.status, 202, JSON.stringify(up.body));
  const v = await settle(up.body.id);
  assert.equal(v.status, "failed");
  assert.equal(v.error.code, "zip_path");
  assert.match(v.error.message, /不安全/);
  assert.equal((await app.request(`/landing-pages/imports/${up.body.id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/landing-pages/imports/${up.body.id}`)).status, 404);
});

test("html sniff", async () => {
  assert.equal(SI.looksLikeHtml("﻿  <!DOCTYPE html><html>"), true);
  assert.equal(SI.looksLikeHtml("<div>hi</div>"), false);
  assert.equal(SI.looksLikeHtml("%PDF-1.4 <html>"), false);
  assert.equal(SI.looksLikeHtml("<?xml version='1.0'?><html xmlns='x'>"), true);
  assert.equal(SI.isZipHead(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), true);
  assert.equal(SI.isZipHead(new Uint8Array([0x3c, 0x68])), false);
  await _resetRateLimitsForTests("lp_import");
  const bad = await upload(strToU8("just some text"), "html", "a.html");
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "not_html");
  const notZip = await upload(strToU8("<html></html>"), "zip", "a.zip");
  assert.equal(notZip.status, 400);
  // UTF-16（带 BOM）的 HTML 也认
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<!doctype html><html><body><h1>見出し</h1></body></html>", "utf16le")]);
  const ok = await upload(new Uint8Array(u16), "html", "u16.html");
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  const v = await settle(ok.body.id);
  assert.equal(v.status, "ready", JSON.stringify(v));
  assert.equal(v.result.sections, 1);
});

test("third-party scripts classified", () => {
  const raw = [
    { src: "https://www.googletagmanager.com/gtag/js?id=G-ABC1234", position: "head", attrs: { async: "" } },
    { code: "gtag('config','G-ABC1234')", position: "head", attrs: {} },
    { code: "(function(w,d,s,l,i){j.src='https://www.googletagmanager.com/gtm.js?id='+i})(window,document,'script','dataLayer','GTM-K7X2LM9');", position: "head", attrs: {} },
    { code: "fbq('init','123456789012');fbq('track','PageView');", position: "head", attrs: {} },
    { src: "https://js.hsforms.net/forms/v2.js", position: "bodyEnd", attrs: {} },
    { code: "var s=document.createElement('script');s.src='https://widget.intercom.io/widget/x';", position: "bodyEnd", attrs: {} },
    { src: "https://shop.example.com/js/app.js", position: "bodyEnd", attrs: {} },
    { code: "$(function(){})", position: "bodyEnd", attrs: {} },
  ] as const;
  const ns = ['<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-K7X2LM9"></iframe></noscript>', '<noscript><img src="https://www.facebook.com/tr?id=123456789012&ev=PageView"></noscript>'];
  const { scripts, groups } = SI.classifyScripts(raw as any, ns, "shop.example.com");
  const kinds = scripts.map((s) => `${s.kind}:${s.trackingId ?? s.host ?? ""}`);
  assert.deepEqual(kinds, ["ga:G-ABC1234", "gtm:GTM-K7X2LM9", "meta:123456789012", "form:js.hsforms.net", "other:widget.intercom.io", "page:", "page:"]);
  assert.equal(scripts.find((s) => s.kind === "ga")!.label, "Google Analytics · G-ABC1234");
  // 第三方默认保留，页面脚本默认不保留
  assert.ok(scripts.filter((s) => s.kind !== "page").every((s) => s.keepDefault));
  assert.ok(scripts.filter((s) => s.kind === "page").every((s) => !s.keepDefault));
  // GTM → gtm 类型（容器 ID）；Meta 的内联 + noscript 合成一条 custom
  const g = [...groups.values()];
  const gtm = SI.snippetOf(g.find((x) => x.item.kind === "gtm")!, () => "a");
  assert.deepEqual({ type: gtm.type, containerId: gtm.containerId }, { type: "gtm", containerId: "GTM-K7X2LM9" });
  const meta = SI.snippetOf(g.find((x) => x.item.kind === "meta")!, () => "b");
  assert.equal(meta.type, "custom");
  assert.equal(meta.position, "head");
  assert.match(meta.code!, /fbq\('init'/);
  assert.match(meta.code!, /facebook\.com\/tr/);
  const ga = SI.snippetOf(g.find((x) => x.item.kind === "ga")!, () => "c");
  assert.match(ga.code!, /<script src="https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-ABC1234" async><\/script>\n<script>gtag/);
  // 上传的页面（没有页面主机）：同站判断不成立，https 外链一律算第三方
  const up = SI.classifyScripts([{ src: "https://cdn.example.org/lib.js", position: "head", attrs: {} }] as any, [], null);
  assert.equal(up.scripts[0]!.kind, "other");
});

let committedPage = "";
let importId = "";
test("server-side v4 draft is editable and passes structure rules", async () => {
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(siteZip(), "zip", "cica-site.zip");
  assert.equal(up.status, 202, JSON.stringify(up.body));
  importId = up.body.id;
  const v = await settle(importId);
  assert.equal(v.status, "ready", JSON.stringify(v));
  const r = v.result;
  assert.equal(r.entry, "site/index.html");
  assert.ok(r.sections >= 5, JSON.stringify(r));
  assert.deepEqual({ stored: r.images.stored, failed: r.images.failed }, { stored: 3, failed: 1 });
  assert.ok(r.fonts.families.includes("CICA Display") && r.fonts.files === 1, JSON.stringify(r.fonts));
  assert.equal(r.pageScripts.count, 2);
  const kinds = new Set(r.risks.map((x: any) => x.kind));
  for (const k of ["iframe", "form", "carousel", "animation", "image_missing"]) assert.ok(kinds.has(k), `缺风险 ${k}：${[...kinds].join(",")}`);
  // 预览：脚本没了，图片内联成 data:
  const pv = await app.request(`/landing-pages/imports/${importId}/preview`);
  assert.equal(pv.status, 200);
  assert.ok(!/<script/i.test(pv.body.html));
  assert.ok(!/\son\w+=/i.test(pv.body.html));
  assert.match(pv.body.html, /src="data:image\/(?:webp|png);base64,/);
  assert.match(pv.body.html, /data:image\/svg\+xml;base64,/);
  // 没勾版权确认不让提交
  const noCopy = await app.request(`/landing-pages/imports/${importId}/commit`, "POST", { name: "CICA", copyright: false });
  assert.equal(noCopy.status, 400);
  assert.equal(noCopy.body.code, "copyright_required");
  const c = await app.request(`/landing-pages/imports/${importId}/commit`, "POST", { name: "CICA 導入", copyright: true });
  assert.equal(c.status, 200, c.text);
  committedPage = c.body.pageId;
  // 再提交一次（重复点）：同一页
  const again = await app.request(`/landing-pages/imports/${importId}/commit`, "POST", { name: "CICA 導入", copyright: true });
  assert.equal(again.body.pageId, committedPage);
  const page = (await app.request(`/landing-pages/${committedPage}`)).body;
  const doc = core.parse(page.draft);
  assert.deepEqual(fatalIssues(doc), []);
  assert.ok(!/<script|kumi-asset:|\sstyle=/i.test(page.draft), "初稿里不该有脚本、占位键、内联样式");
  for (const el of Array.from(doc.querySelectorAll("[data-pt-id]"))) assert.ok(containerDepth(el) <= MAX_CONTAINER_DEPTH, `容器太深：${el.outerHTML.slice(0, 80)}`);
  const sections = Array.from(doc.body.children);
  assert.ok(sections.every((s) => s.localName === "section"));
  // 文字、按钮、链接、网格都转过来了
  // 文字、按钮、链接、网格都转过来了（序列化后属性按字母排，按 DOM 查）
  const h1 = doc.querySelector('h1[data-pt-type="text"]')!;
  assert.equal(h1.innerHTML, "ゆらぐ肌に、<br>やさしい保湿を。");
  assert.match(h1.getAttribute("class")!, /md:text-\[48px\]/);
  const btn = doc.querySelector('a[data-pt-type="button"]')!;
  assert.equal(btn.getAttribute("href"), "https://shop.example.com/buy");
  assert.equal(btn.textContent, "今すぐ試す");
  assert.match(btn.getAttribute("class")!, /bg-brand/);
  assert.ok(doc.querySelector('[class~="md:grid-cols-3"]'));
  assert.match(page.draft, /--color-brand: #d6336c;/);
  assert.ok(doc.querySelector('svg[data-pt-type="media"]'));
  assert.ok(!/onclick|<script/.test(page.draft));
  const ph = doc.querySelector("img[data-pt-placeholder]")!;
  assert.equal(ph.getAttribute("data-pt-image-prompt"), "香り");
  assert.ok(doc.querySelector('section[id="feat"]'), "页内锚点目标保留 id");
  // 字体：上传的字体进了字体库并声明进页面
  assert.match(page.draft, /lpx-fonts:start[\s\S]*CICA Display[\s\S]*lpx-fonts:end/);
  // AI 编辑层能在初稿上接着改
  const sec = sections[1]!.getAttribute("data-pt-id")!;
  const a = applyOps(page.draft, [
    { op: "set", id: h1.getAttribute("data-pt-id")!, text: "新しい見出し" },
    { op: "insert", parentId: "root", index: 1, html: '<section data-pt-name="追加"><div class="flex flex-col"><p data-pt-type="text">追加</p></div></section>' },
    { op: "move", id: sec, parentId: "root", index: 0 },
  ]);
  assert.ok(a.ok, JSON.stringify(a));
  // 页面检查：导入风险是提醒（非阻止），占位图阻止发布
  const ck = (await app.request(`/landing-pages/${committedPage}/check`)).body;
  const risks = ck.issues.filter((i: any) => i.rule === "IMPORT_RISK");
  assert.ok(risks.length >= 4 && risks.every((i: any) => !i.blocking && i.severity === "warning"), JSON.stringify(risks));
  assert.ok(!ck.blocking.some((b: any) => b.rule === "IMPORT_RISK"));
  assert.ok(ck.blocking.some((b: any) => b.rule === "PLACEHOLDER_UNRESOLVED"));
  // 记录上的导入来源；「知道了」清掉风险
  assert.equal(page.import.source.kind, "zip");
  assert.equal(page.import.kickoffPending, true);
  const dis = await app.request(`/landing-pages/${committedPage}/import-risks/dismiss`, "POST");
  assert.equal(dis.status, 200);
  assert.equal(dis.body.import.risks.length, 0);
  assert.equal((await app.request(`/landing-pages/${committedPage}/check`)).body.issues.filter((i: any) => i.rule === "IMPORT_RISK").length, 0);
  // 导入列表里不再有它（已转成页面）
  assert.ok(!(await app.request("/landing-pages/imports")).body.imports.some((x: any) => x.id === importId));
});

test("images stored as assets with origin", async () => {
  const page = (await app.request(`/landing-pages/${committedPage}`)).body;
  const urls = [...new Set([...page.draft.matchAll(/\/api\/files\/([A-Za-z0-9_-]+)\/[a-f0-9]{64}\.(?:webp|png)/g)].map((m: RegExpMatchArray) => m[1]))];
  assert.equal(urls.length, 2, page.draft.slice(0, 200));
  const files = await findRows("asset_files", {});
  const imported = files.filter((f: any) => String(f.image ?? "").includes('"origin":"import"'));
  assert.ok(imported.length >= 2, JSON.stringify(files.map((f: any) => f.image)));
  // 资产库「图片」按来源筛：导入的算「来自页面」，并且登记成这页的引用
  const lib = await app.request("/images?source=page");
  assert.equal(lib.status, 200, lib.text);
  assert.ok(lib.body.items.some((x: any) => x.origin === "import"), JSON.stringify(lib.body.items.map((x: any) => x.origin)));
  const media = await findRows("module_media", { ownerAssetId: committedPage });
  assert.ok(media.length >= 2);
});

test("kept scripts land in page code (GTM recognized)", async () => {
  const code = (await app.request(`/landing-pages/${committedPage}/code`)).body;
  const own = code.own?.snippets ?? code.snippets ?? code.page?.snippets;
  assert.ok(Array.isArray(own), JSON.stringify(code).slice(0, 300));
  const gtm = own.find((s: any) => s.type === "gtm");
  assert.equal(gtm?.containerId, "GTM-K7X2LM9");
  assert.ok(own.some((s: any) => s.type === "custom" && /G-ABC1234/.test(s.code) && s.position === "head"));
  assert.ok(own.some((s: any) => /fbevents|fbq/.test(s.code ?? "")));
  assert.ok(own.some((s: any) => /hsforms/.test(s.code ?? "") && s.position === "bodyEnd"));
  // 页面脚本默认丢掉，风险里说明
  assert.ok(!own.some((s: any) => /jquery|\$\(function/.test(s.code ?? "")));
  const page = (await app.request(`/landing-pages/${committedPage}`)).body;
  void page;
  // 再导一次：丢掉 Meta、保留页面脚本（压缩包里的本地脚本内容带过来）
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(siteZip(), "zip", "again.zip");
  const v = await settle(up.body.id);
  const meta = v.result.scripts.find((s: any) => s.kind === "meta");
  const c = await app.request(`/landing-pages/imports/${up.body.id}/commit`, "POST", { name: "二回目", copyright: true, decisions: { [meta.id]: false }, keepPageScripts: true });
  assert.equal(c.status, 200, c.text);
  const own2 = (await app.request(`/landing-pages/${c.body.pageId}/code`)).body;
  const list2 = own2.own?.snippets ?? own2.snippets ?? own2.page?.snippets;
  assert.ok(!list2.some((s: any) => /fbq/.test(s.code ?? "")));
  assert.ok(list2.some((s: any) => /window\.\$=function/.test(s.code ?? "")), "压缩包里的本地脚本按内联带过来");
  assert.ok(!(await app.request(`/landing-pages/${c.body.pageId}`)).body.import.risks.some((r: any) => r.kind === "page_scripts"));
});

test("import_page returns trimmed structure", async () => {
  const ov = await I.readImportPage(owner, committedPage);
  assert.equal(ov.sectionCount as number >= 5, true);
  const secs = ov.sections as any[];
  assert.ok(secs.every((s) => typeof s.ptId === "string" && typeof s.inPage === "boolean" && s.text.length <= 160));
  assert.ok((ov.theme as any).colors.brand === "#d6336c");
  const feat = secs.find((s) => /特長/.test(s.name));
  const one = await I.readImportPage(owner, committedPage, feat.index);
  assert.equal((one.section as any).texts[0].text, "3つの特長");
  assert.ok((one.section as any).images.some((im: any) => /^\/api\/files\//.test(im.src)));
  assert.equal(JSON.stringify(one).includes("<script"), false);
  // 大页面：概览截断并标出来
  const many = `<!doctype html><html><body>${Array.from({ length: 58 }, (_, i) => `<section><h2>区块 ${i} ${"長い見出し".repeat(8)}</h2><p>${"本文".repeat(80)}</p><a style="background:#000;padding:12px" href="#x">ボタン ${i}</a></section>`).join("")}</body></html>`;
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(strToU8(many), "html", "long.html");
  const v = await settle(up.body.id);
  assert.equal(v.status, "ready", JSON.stringify(v));
  const c = await app.request(`/landing-pages/imports/${up.body.id}/commit`, "POST", { name: "長い", copyright: true });
  const big = await I.readImportPage(owner, c.body.pageId);
  assert.equal(big.truncated, true);
  assert.ok(JSON.stringify(big).length <= I.IMPORT_PAGE_MAX_CHARS + 2000);
  await assert.rejects(I.readImportPage(owner, c.body.pageId, 999), (e: any) => e.code === "import_section_missing");
  // 不是导入的页面
  const plain = await app.request("/landing-pages", "POST", { name: "普通" });
  await assert.rejects(I.readImportPage(owner, plain.body.id), (e: any) => e.code === "import_page_none");
});

test("url import blocks private and redirects", async () => {
  await _resetRateLimitsForTests("lp_import");
  const start = (url: string) => app.request("/landing-pages/imports", "POST", { url });
  // 内网地址：解析失败（不连）
  const priv = await start(`http://127.0.0.1:${port}/lp`);
  assert.equal(priv.status, 202, priv.text);
  hits.length = 0;
  const pv = await settle(priv.body.id);
  assert.equal(pv.status, "failed");
  assert.equal(pv.error.code, "fetch_refused");
  assert.equal(hits.length, 0);
  // 跳到内网：拒
  const jump = await settle((await start("https://shop.example.com/to-private")).body.id);
  assert.equal(jump.status, "failed");
  assert.equal(jump.error.code, "fetch_refused");
  assert.ok(!hits.includes("/lp"), hits.join(","));
  // 正常的网页（跟跳转）：样式表、图片（图片也跟跳转）、字体都经安全链路取到
  hits.length = 0;
  const ok = await settle((await start("shop.example.com/hop")).body.id);
  assert.equal(ok.status, "ready", JSON.stringify(ok));
  assert.equal(ok.source.url, "https://shop.example.com/hop");
  assert.ok(hits.includes("/css/site.css") && hits.includes("/img/b.png") && hits.includes("/fonts/cica.ttf"), hits.join(","));
  assert.ok(ok.result.images.stored >= 3);
  // 网址导入：同站的外链脚本算页面脚本
  assert.equal(ok.result.pageScripts.count, 2);
  // 坏网址
  const bad = await start("ftp://x");
  assert.equal(bad.status, 400);
  // 重试：失败的回到排队、再跑一遍
  const re = await app.request(`/landing-pages/imports/${priv.body.id}/retry`, "POST");
  assert.equal(re.status, 202);
  assert.equal(re.body.status, "queued");
  assert.equal((await settle(priv.body.id)).error.code, "fetch_refused");
});

test("kickoff taken once and permissions", async () => {
  const k1 = await app.request(`/landing-pages/${committedPage}/plan-kickoff`, "POST");
  assert.equal(k1.status, 200);
  assert.match(k1.body.text, /import_page/);
  assert.equal(k1.body.send, true);
  const k2 = await app.request(`/landing-pages/${committedPage}/plan-kickoff`, "POST");
  assert.equal(k2.body.text, null);
  // 别人看不到我的导入；查看者不能发起
  const editor = await app.addMember("editor");
  await _resetRateLimitsForTests("lp_import");
  const mine = await upload(strToU8("<!doctype html><html><body><p>x</p></body></html>"), "html", "x.html");
  assert.equal((await app.request(`/landing-pages/imports/${mine.body.id}`, "GET", undefined, editor)).status, 404);
  assert.equal((await app.request(`/landing-pages/imports/${mine.body.id}/commit`, "POST", { name: "x", copyright: true }, editor)).status, 404);
  const viewer = await app.addMember("viewer");
  assert.equal((await upload(strToU8("<html></html>"), "html", "x.html", viewer)).status, 403);
  // 列表只列我的
  const list = (await app.request("/landing-pages/imports", "GET", undefined, editor)).body.imports;
  assert.equal(list.length, 0);
  // 转换超时：按超时失败（退一步只按结构转也超时）
  I._setConvertTimeoutForTests(1);
  await _resetRateLimitsForTests("lp_import");
  const slow = await upload(siteZip(), "zip", "slow.zip");
  const sv = await settle(slow.body.id);
  I._setConvertTimeoutForTests(null);
  assert.equal(sv.status, "failed");
  assert.equal(sv.error.code, "timeout");
});
