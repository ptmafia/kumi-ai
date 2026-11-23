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
import { setupTestDb, teardownTestDb, findRows, updateRows } from "./helpers/db.ts";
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
  for (const k of ["iframe", "form", "animation", "image_missing"]) assert.ok(kinds.has(k), `缺风险 ${k}：${[...kinds].join(",")}`);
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
  // 以用户名义发出：只有人话，不写工具名；有表单风险才提表单
  assert.ok(!/import_page|module_read|module_edit/.test(k1.body.text), k1.body.text);
  assert.match(k1.body.text, /需要处理的区块：第 [\d, ]+ 个/);
  assert.ok(!/表单用哪份|问我/.test(k1.body.text), "表单不在运行中问");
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


// ── 评审修复 ─────────────────────────────────────────────────────────

const { JSDOM } = await import("jsdom");
const fflate = await import("fflate");
const { importCore } = await import("../server/landing-pages/import-core.ts");
const C = importCore(JSDOM, fflate, (await import("../server/landing-pages/wrapper.ts")).isPlainWrapperStyle);
const LABELS = { header: "页头", footer: "页脚", nav: "导航", section: "区块 {n}", hero: "首屏", imageFrom: "原图：{name}" };
const conv = (html: string, o: Partial<Parameters<typeof C.convert>[0]> = {}) => C.convert({ html, baseUrl: "https://upload.kumi-import.invalid/x.html", css: [], assets: {}, keepRemote: false, labels: LABELS, ...o });

test("font name and css cannot break out of style", async () => {
  const evil = `<!doctype html><html><head><style>body{font-family:"Evil</style><script>alert(1)</script>",sans-serif} h1{font-family:'A"><img src=x onerror=alert(2)>'}</style></head><body><h1>見出し</h1><p>本文</p></body></html>`;
  const out = conv(evil, { css: [{ href: "https://upload.kumi-import.invalid/a.css", text: "p{color:red}</style><script>alert(3)</script>", media: "" }] });
  assert.ok(!/<script|onerror|<img src=x/i.test(out.draft), out.draft.slice(0, 600));
  assert.equal((out.draft.match(/<style/g) ?? []).length, 1);
  const doc = core.parse(out.draft);
  core.normalize(doc);
  assert.deepEqual(fatalIssues(doc), []);
  assert.ok(!/<script/i.test(out.preview));
  // 经接口整条走一遍：能提交（不会因为字体名卡在结构校验）
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(strToU8(evil), "html", "evil.html");
  assert.equal((await settle(up.body.id)).status, "ready");
  const c = await app.request(`/landing-pages/imports/${up.body.id}/commit`, "POST", { name: "evil", copyright: true });
  assert.equal(c.status, 200, c.text);
});

test("svg sanitized by whitelist", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><desc><img src=x onerror=alert(2)>説明</desc><title>t</title><foreignObject><div>x</div></foreignObject><use href="https://evil.example/x.svg#a"/><use href="#ok"/><a href="javascript:alert(3)"><circle r="1"/></a><circle cx="5" cy="5" r="4" fill="url(https://evil.example/p)" style="x" class="c"/><rect width="2" height="2" fill="url(#g)"/><animate attributeName="href" to="javascript:alert(4)"/><script>alert(5)</script></svg>`;
  const out = conv(`<!doctype html><html><body><section>${svg}<p>x</p></section></body></html>`);
  const m = /<svg data-pt-type="media"[\s\S]*?<\/svg>/.exec(out.draft)![0];
  assert.ok(!/onload|onerror|<img|foreignObject|<a\b|javascript|<script|<animate|evil\.example|style=|class="c"/i.test(m), m);
  assert.match(m, /<desc>説明<\/desc>/);
  assert.match(m, /<use href="#ok"/);
  assert.match(m, /fill="url\(#g\)"/);
});

test("oklch and oklab colors map to theme", () => {
  const out = conv(`<!doctype html><html><head><style>body{color:oklch(62.8% 0.2577 29.23)} .b{background:oklab(0.452 -0.032 -0.312);padding:12px 20px}</style></head><body><section><p>赤い文字</p><a class="b" href="#x">ボタン</a></section></body></html>`);
  const ink = /--color-ink: (#[0-9a-f]{6});/.exec(out.draft)![1]!;
  const near = (hex: string, r: number, g: number, b: number) => Math.abs(parseInt(hex.slice(1, 3), 16) - r) <= 3 && Math.abs(parseInt(hex.slice(3, 5), 16) - g) <= 3 && Math.abs(parseInt(hex.slice(5, 7), 16) - b) <= 3;
  assert.ok(near(ink, 255, 0, 0), ink);
  const brand = /--color-brand: (#[0-9a-f]{6});/.exec(out.draft)?.[1];
  assert.ok(brand && near(brand, 0, 0, 255), String(brand));
});

test("overlay links, hidden helpers, skip links", () => {
  const html = `<!doctype html><html><head><style>.skip{position:absolute;transform:translateY(-120%)} .ov{position:absolute;inset:0} .off{position:fixed;transform:translateX(-100%)}</style></head><body>
<a class="skip" href="#main">本文へスキップ</a>
<nav aria-hidden="true"><a href="/m">隠しメニュー</a></nav>
<div inert><p>inert の中</p></div>
<div class="off"><p>画面外のドロワー</p></div>
<dialog><p>閉じたダイアログ</p></dialog>
<main id="main"><section><div class="card"><h3>カード</h3><p>説明</p><a class="ov" href="/detail" tabindex="-1" aria-label="詳細"></a></div></section></main></body></html>`;
  const out = conv(html);
  for (const t of ["本文へスキップ", "隠しメニュー", "inert の中", "画面外のドロワー", "閉じたダイアログ"]) assert.ok(!out.draft.includes(t), t);
  assert.ok(out.draft.includes("カード"));
  assert.ok(!/data-pt-type="button"/.test(out.draft), "覆盖链接不出空按钮");
});

test("galleries become carousel component or thumbnail grid", async () => {
  const slide = (i: number) => `<div class="swiper-slide"><img src="img/s${i}.png" alt="s${i}"><h3>スライド${i}</h3><p>説明${i}</p><a href="https://shop.example.com/p/${i}">見る</a></div>`;
  const thumb = (i: number) => `<figure class="thumb"><img src="img/t${i}.png" alt="t${i}"><figcaption>写真${i}</figcaption></figure>`;
  const html = `<!doctype html><html><body><section><div class="swiper"><div class="swiper-wrapper">${[1, 2, 3].map(slide).join("")}</div></div></section>
<section><h2>ギャラリー</h2><div class="photos">${[1, 2, 3, 4, 5].map(thumb).join("")}</div></section>
<section><div class="row" style="overflow-x:auto;display:flex">${[1, 2, 3].map((i) => `<div class="item"><img src="img/r${i}.png" alt="r${i}"></div>`).join("")}</div></section></body></html>`;
  const files: Record<string, Uint8Array> = { "site/index.html": strToU8(html) };
  for (const n of ["s1", "s2", "s3", "t1", "t2", "t3", "t4", "t5", "r1", "r2", "r3"]) files[`site/img/${n}.png`] = new Uint8Array(PNG);
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(zipSync(files), "zip", "gallery.zip");
  assert.equal((await settle(up.body.id)).status, "ready");
  const c = await app.request(`/landing-pages/imports/${up.body.id}/commit`, "POST", { name: "gallery", copyright: true });
  assert.equal(c.status, 200, c.text);
  const page = (await app.request(`/landing-pages/${c.body.pageId}`)).body;
  const doc = core.parse(page.draft);
  const carousels = Array.from(doc.querySelectorAll('[data-pt-component="carousel"]'));
  assert.equal(carousels.length, 2, "类名轮播与横向滚动各一个");
  const st = JSON.parse(carousels[0]!.getAttribute("data-pt-component-settings")!);
  assert.equal(st._blocks.length, 3);
  assert.match(st._blocks[0].settings.image, /^\/api\/files\//);
  assert.equal(st._blocks[0].settings.title, "スライド1");
  assert.equal(st._blocks[0].settings.buttonUrl, "https://shop.example.com/p/1");
  assert.ok(doc.querySelector('[class~="md:grid-cols-4"]'), "同类图块排成缩略网格");
  core.normalize(doc);
  assert.deepEqual(fatalIssues(doc), []);
  const ck = (await app.request(`/landing-pages/${c.body.pageId}/check`)).body;
  assert.ok(!ck.issues.some((i: any) => /COMPONENT/.test(i.rule)), JSON.stringify(ck.issues.filter((i: any) => /COMPONENT/.test(i.rule))));
});

test("zip central directory must match local headers and names are unique", async () => {
  // 本地头里的名字改掉（中央目录不变）：两处不一致
  const z = zipSync({ "index.html": strToU8("<html><body>x</body></html>"), "a.css": strToU8("a{}") }, { level: 0 });
  const local = Buffer.from(z);
  const at = local.indexOf(Buffer.from("a.css"));
  local.write("b", at); // 第一次出现在本地头
  await assert.rejects(I.unpackZip(new Uint8Array(local)), (e: any) => e.code === "zip_unsupported");
  // 中央目录里两个同名条目
  const z2 = Buffer.from(zipSync({ "index.html": strToU8("<html></html>"), "a.css": strToU8("a{}"), "b.css": strToU8("b{}") }, { level: 0 }));
  let i = -1;
  while ((i = z2.indexOf(Buffer.from("b.css"), i + 1)) >= 0) z2.write("a", i);
  await assert.rejects(I.unpackZip(new Uint8Array(z2)), (e: any) => e.code === "zip_path");
});

test("commit validates before creating assets, audits, retry respects committing", async () => {
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(siteZip(), "zip", "check.zip");
  assert.equal((await settle(up.body.id)).status, "ready");
  // 把结果里的初稿改坏（混进脚本）：结构校验不过，一个图片资产都不建
  const job = (await findRows("scheduled_jobs", { key: up.body.id }))[0] as any;
  const p = JSON.parse(job.payload);
  const { getBlobText, putBlob } = await import("../server/blobs/store.ts");
  const m = JSON.parse(await getBlobText(ws, p.resultSha));
  const bad = await putBlob(ws, JSON.stringify({ ...m, draft: m.draft.replace("</body>", "<section><script>x()</script></section></body>") }));
  await updateRows("scheduled_jobs", { id: job.id }, { payload: JSON.stringify({ ...p, resultSha: bad.sha }) });
  const before = (await findRows("asset_files", {})).length;
  const c = await app.request(`/landing-pages/imports/${up.body.id}/commit`, "POST", { name: "x", copyright: true });
  assert.equal(c.status, 409);
  assert.equal(c.body.code, "import_invalid");
  assert.equal((await findRows("asset_files", {})).length, before);
  // 正在提交（2 分钟内）：不让重试
  await updateRows("scheduled_jobs", { id: job.id }, { payload: JSON.stringify({ ...p, status: "failed", error: { code: "internal" }, committing: Date.now() }) });
  assert.equal((await app.request(`/landing-pages/imports/${up.body.id}/retry`, "POST")).status, 409);
  // 提交写审计
  const audits = await findRows("audit", { action: "landing_page.import" });
  assert.ok(audits.length >= 1);
  const d = JSON.parse((audits[0] as any).detail);
  assert.equal(d.copyright, true);
  assert.ok(d.source.kind);
});


// ── 复审修复 ─────────────────────────────────────────────────────────

test("centered overlays are kept, off-screen translate hidden", () => {
  const html = `<!doctype html><html><head><style>.hero{position:relative} .badge{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)} .cta{position:absolute;left:50%;transform:translateX(-50%)} .drawer{position:fixed;transform:translateX(-100%)} .far{position:absolute;transform:translate(calc(-100% - 10px), 0)}</style></head><body><main><section class="hero"><h1>見出し</h1><p class="badge">期間限定</p><a class="cta" style="background:#c00;padding:12px 24px" href="#buy">今すぐ購入</a><div class="drawer"><p>ドロワーメニュー</p></div><div class="far"><p>画面外</p></div></section></main></body></html>`;
  const out = conv(html);
  assert.ok(out.draft.includes("期間限定") && out.draft.includes("今すぐ購入"), "居中叠层保留");
  assert.ok(!out.draft.includes("ドロワーメニュー") && !out.draft.includes("画面外"), "移出视野的藏起来");
});

test("zip names without utf-8 flag decode like fflate", async () => {
  const html = `<!doctype html><html><body><section><h1>写真</h1><img src="img/写真.png" alt="写真"></section></body></html>`;
  const z = Buffer.from(zipSync({ "site/index.html": strToU8(html), "site/img/写真.png": new Uint8Array(PNG) }, { level: 0 }));
  // 去掉 UTF-8 标志（第 11 位），模仿 macOS / 旧工具打的包
  for (let i = 0; i + 4 <= z.length; i++) {
    const sig = z.readUInt32LE(i);
    if (sig === 0x04034b50) z.writeUInt16LE(z.readUInt16LE(i + 6) & ~0x800, i + 6);
    else if (sig === 0x02014b50) z.writeUInt16LE(z.readUInt16LE(i + 8) & ~0x800, i + 8);
  }
  const r = await I.unpackZip(new Uint8Array(z));
  assert.ok(r.files.has("site/img/写真.png"), [...r.files.keys()].join(","));
  await _resetRateLimitsForTests("lp_import");
  const up = await upload(new Uint8Array(z), "zip", "jp.zip");
  const v = await settle(up.body.id);
  assert.equal(v.status, "ready", JSON.stringify(v));
  assert.equal(v.result.images.stored, 1);
});

test("thumbnail grid does not override existing multi-column layouts", () => {
  const card = (i: number) => `<div class="card"><img src="https://upload.kumi-import.invalid/p${i}.png" alt="p${i}"><h3>商品${i}</h3><a class="btn" style="background:#000;padding:12px" href="/p/${i}">買う</a></div>`;
  const team = (i: number) => `<div class="m"><img src="https://upload.kumi-import.invalid/t${i}.png" alt="t${i}"><p>名前${i}</p></div>`;
  const html = `<!doctype html><html><head><style>.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px} .team{display:flex;gap:16px}</style></head><body><section><div class="grid">${[1, 2, 3, 4, 5, 6].map(card).join("")}</div></section><section><div class="team">${[1, 2, 3, 4].map(team).join("")}</div></section></body></html>`;
  const out = conv(html);
  assert.ok(out.draft.includes("md:grid-cols-3"), "原来的三列保留");
  assert.ok(!out.draft.includes("md:grid-cols-4"), "不套缩略网格");
  assert.ok(/md:flex-row|flex-row/.test(out.draft), "横排的团队卡保持横排");
});

test("stylesheet cap reported, horizontal lists, form block, svg fills", () => {
  const links = Array.from({ length: 90 }, (_, i) => `<link rel="stylesheet" href="https://cdn.example.com/s${i}.css">`).join("");
  const d = C.discover({ html: `<!doctype html><html><head>${links}</head><body><p>x</p></body></html>`, baseUrl: "https://shop.example.com/" });
  assert.equal(d.stylesheets.length, SI.IMPORT_LIMITS.stylesheets);
  assert.equal(d.stylesheetCount, 90);
  const out = conv(`<!doctype html><html><head><style>ul.nav{display:flex;gap:12px;justify-content:center;list-style:none} ul.inl li{display:inline-block;margin-right:20px}</style></head><body><section><ul class="nav"><li>メニュー</li><li>料金</li></ul><ul class="inl"><li>A</li><li>B</li></ul><form><h2>お問い合わせ</h2><input name=a><button>送信</button></form><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.cls-1{fill:#e60012}</style><path class="cls-1" d="M0 0h10v10z"/><circle style="fill:#00f;stroke:#0f0" r="2"/></svg></section></body></html>`);
  const doc = core.parse(out.draft);
  const uls = Array.from(doc.querySelectorAll('ul[data-pt-type="text"]'));
  assert.ok(uls.every((u) => /flex-row/.test(u.getAttribute("class") ?? "")), uls.map((u) => u.getAttribute("class")).join(" | "));
  assert.match(uls[0]!.getAttribute("class")!, /gap-3/);
  assert.match(uls[0]!.getAttribute("class")!, /justify-center/);
  assert.ok(doc.querySelector('[data-pt-component="lib"][data-pt-component-id="kumi-form"]'), "表单位置留了 Kumi 表单区块");
  assert.ok(out.draft.includes("お問い合わせ"));
  assert.match(out.draft, /<path[^>]*fill="#e60012"/);
  assert.match(out.draft, /<circle[^>]*fill="#00f"/);
  assert.ok(!/<style>\.cls-1|class="cls-1"/.test(out.draft.split("</head>")[1]!));
  core.normalize(doc);
  assert.deepEqual(fatalIssues(doc), []);
  // 区块与里面的元素不会同 id
  const ids = conv(`<!doctype html><html><body><a href="#a">a</a><section id="a"><div id="a2"><p id="a3">x</p></div></section><section><div id="b"><h2>b</h2></div></section><p><a href="#a2">x</a><a href="#a3">y</a><a href="#b">z</a></p></body></html>`).draft;
  const all = [...ids.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(all).size, all.length);
  assert.ok(all.includes("a") && all.includes("b"));
});
