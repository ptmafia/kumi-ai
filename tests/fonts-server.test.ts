/**
 * 字体（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7）里走数据库的部分：
 * - 上传字体成 file 资产（解析家族名 / 字重、同一份字节复用、非字体拒收、字体库列表、读接口与页面引用）；
 * - 发布带子集字体：版本记清单、托管页地址改写成 fonts/<子集>.woff2、字体文件带 CORS、只含页面用到的字；子集失败回退整字体；ZIP 带字体；
 * - 新建落地页套带字体的设计规范（字体库字体 + Google 字体），不打开编辑器直接发布，字体生效；
 * - Agent：module_read part fonts、module_edit { fonts }（加字体、补上缺的字体、没变化时说清）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { unzipSync } from "fflate";
import { setupTestDb, teardownTestDb, findRow } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import type { Context } from "../server/store";

await setupTestDb("fonts-server");
await import("../server/assets/hooks");
const app = await startApp();
const { handlePublicModules } = await import("../server/modules/public-router.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
const { declaredOf, setFontFamiliesOn } = await import("../shared/fonts/declaration.ts");
const { _setSubsetTimeoutForTests } = await import("../server/fonts/subset.ts");
const { decompress } = await import("woff2-encoder");
const { _setAutoDescribeForTests } = await import("../server/images/service.ts");
_setAutoDescribeForTests(false);

const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;

after(async () => {
  _setSubsetTimeoutForTests(null);
  await app.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const owner: Context = { workspaceId: ws, userId: boot.user.id, role: "owner" };

const require = createRequire(import.meta.url);
const LIB = join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts");
const TTF = new Uint8Array(readFileSync(join(LIB, "LiberationSans-Regular.ttf")));
const TTF_BOLD = new Uint8Array(readFileSync(join(LIB, "LiberationSans-Bold.ttf")));

async function upload(bytes: Uint8Array, q: Record<string, string> = {}) {
  const r = await fetch(`${app.base}/api/fonts?${new URLSearchParams({ name: "LiberationSans.ttf", ...q })}`, { method: "POST", headers: { "content-type": "application/octet-stream", origin: app.base, cookie: app.cookie, "x-workspace-id": ws }, body: new Uint8Array(bytes) as unknown as BodyInit });
  return { status: r.status, body: (await r.json()) as any };
}
const pathOf = (url: string) => new URL(url).pathname;

/** sfnt 的 cmap 是否覆盖某个字（格式 4，测试用） */
function covers(sfnt: Uint8Array, ch: string): boolean {
  const v = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  let cmap = -1;
  for (let i = 0; i < v.getUint16(4); i++) if (String.fromCharCode(...sfnt.subarray(12 + i * 16, 16 + i * 16)) === "cmap") cmap = v.getUint32(12 + i * 16 + 8);
  const cp = ch.codePointAt(0)!;
  for (let i = 0; i < v.getUint16(cmap + 2); i++) {
    const sub = cmap + v.getUint32(cmap + 4 + i * 8 + 4);
    if (v.getUint16(sub) !== 4) continue;
    const segX2 = v.getUint16(sub + 6);
    for (let s = 0; s < segX2; s += 2) {
      const end = v.getUint16(sub + 14 + s);
      const start = v.getUint16(sub + 16 + segX2 + s);
      if (cp < start || cp > end) continue;
      const delta = v.getInt16(sub + 16 + segX2 * 2 + s);
      const roOff = sub + 16 + segX2 * 3 + s;
      const ro = v.getUint16(roOff);
      const g = ro ? v.getUint16(roOff + ro + (cp - start) * 2) : (cp + delta) & 0xffff;
      return g !== 0;
    }
  }
  return false;
}

test("upload parses family / weight and stores a font asset", async () => {
  const a = await upload(TTF);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.family, "Liberation Sans");
  assert.equal(a.body.weight, 400);
  assert.equal(a.body.style, "normal");
  assert.equal(a.body.kind, "ttf");
  assert.ok(a.body.glyphs > 500);
  assert.match(a.body.url, /\/api\/files\/artifact_[a-f0-9]{32}\/[a-f0-9]{64}\.ttf$/);
  // 同一个人同一份字节：复用
  const again = await upload(TTF);
  assert.equal(again.status, 200);
  assert.equal(again.body.reused, true);
  assert.equal(again.body.assetId, a.body.assetId);
  // 上传对话框里改的元信息为准
  const bold = await upload(TTF_BOLD, { family: "Liberation Sans", weight: "700" });
  assert.equal(bold.status, 201);
  assert.equal(bold.body.weight, 700);
  // 不是字体 / 坏字体
  assert.equal((await upload(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).status, 415);
  assert.equal((await upload(new Uint8Array([0, 1, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 1, 2, 3]))).status, 400);
  assert.equal((await upload(TTF, { weight: "450" })).status, 400);
  // 字体库列表；读接口按存下的类型回
  const list = (await app.request("/fonts")).body.items as any[];
  assert.deepEqual(list.map((f) => f.weight).sort(), [400, 700]);
  assert.ok(list.every((f) => f.family === "Liberation Sans" && f.mine));
  const file = await fetch(app.base + pathOf(a.body.url), { headers: { cookie: app.cookie, "x-workspace-id": ws } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "font/ttf");
  assert.equal((await fetch(app.base + pathOf(a.body.url), { headers: { "x-workspace-id": ws } })).status, 401);
  // 资产库里是 file 资产（能删、能分享，与其它资产一样），列表冗余带字体元信息
  const asset = await findRow("assets", { id: a.body.assetId });
  assert.equal(asset.kind, "file");
  assert.equal(JSON.parse(asset.summary).font.family, "Liberation Sans");
});

/** 新建一页，主题里声明一款字体库字体，标题用它；返回页面与 token */
async function pageWithLibraryFont(text: string) {
  const fonts = (await app.request("/fonts")).body.items as any[];
  const r = (await app.request("/landing-pages", "POST", { name: "字体页", designSpecId: "none" })).body;
  const doc = core.parse(r.draft);
  const out = setFontFamiliesOn(doc, [{ source: "library", family: "Liberation Sans", faces: fonts.map((f) => ({ assetId: f.assetId, weight: f.weight, style: f.style, format: f.kind, url: f.url })) }], { httpsOnly: false });
  assert.ok(out.ok);
  const token = declaredOf(doc)![0]!.token;
  const container = doc.querySelector('[data-pt-type="container"]')!;
  container.innerHTML = `<h1 data-pt-type="text" data-pt-id="pt-title001" class="font-${token} font-bold">${text}</h1><p data-pt-type="text" data-pt-id="pt-body0001">Zzz other text</p>`;
  const s = await app.request(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: core.serialize(doc) });
  assert.equal(s.status, 200, s.text);
  return { id: r.id as string, slug: r.slug as string, token };
}

test("publish includes subset font and hosted page loads it", async () => {
  const p = await pageWithLibraryFont("Hello");
  const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const v = await findRow("landing_page_versions", { pageId: p.id, version: 1 });
  const fonts = JSON.parse(v.fonts) as { src: string; file: string; subset: boolean; bytes: number }[];
  assert.equal(fonts.length, 2, "两个字重各一个子集");
  assert.ok(fonts.every((f) => f.subset && /^[a-f0-9]{64}\.woff2$/.test(f.file)));
  const page = await fetch(`${pagesBase}/s/${p.slug}/`);
  const html = await page.text();
  assert.equal(page.status, 200);
  for (const f of fonts) assert.ok(html.includes(`url('fonts/${f.file}') format('woff2')`), "地址改写成子集、格式 woff2");
  assert.ok(!html.includes("/api/files/"), "不留登录才能看的地址");
  assert.match(page.headers.get("content-security-policy") ?? "", /font-src/);
  // 字体文件：跨源可读（页面在不透明源里）、长缓存、只含用到的字
  const res = await fetch(`${pagesBase}/s/${p.slug}/fonts/${fonts[0]!.file}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "font/woff2");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("cache-control") ?? "", /immutable/);
  const sfnt = await decompress(new Uint8Array(await res.arrayBuffer()));
  for (const c of "Helo") assert.ok(covers(sfnt, c), c);
  // ascii 语言包整段在（访客输入的字母数字不缺字），页面里没有的汉字不在
  assert.ok(covers(sfnt, "Z"));
  assert.ok(!covers(sfnt, "é"), "没有拉丁扩展的文字时不带");
  assert.ok(fonts[0]!.bytes < TTF.byteLength / 3, `子集应远小于原字体：${fonts[0]!.bytes}`);
  // 清单外的文件不出
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/fonts/${"0".repeat(64)}.woff2`)).status, 404);
  // ZIP 带上字体
  const zip = await fetch(`${app.base}/api/landing-pages/${p.id}/zip?version=1`, { headers: { cookie: app.cookie, "x-workspace-id": ws } });
  assert.equal(zip.status, 200);
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.ok(files[`fonts/${fonts[0]!.file}`], Object.keys(files).join(","));
  // 重新发布同一版不重算（清单记在版本行）
  const again = await app.request(`/landing-pages/${p.id}/publish`, "POST", { version: 1 });
  assert.equal(again.status, 200, again.text);
  assert.equal((await findRow("landing_page_versions", { pageId: p.id, version: 1 })).fonts, v.fonts);
});

test("subset failure falls back to the whole font", async () => {
  const p = await pageWithLibraryFont("Fallback");
  _setSubsetTimeoutForTests(1);
  try {
    const pub = await app.request(`/landing-pages/${p.id}/publish`, "POST", {});
    assert.equal(pub.status, 200, pub.text);
  } finally {
    _setSubsetTimeoutForTests(null);
  }
  const fonts = JSON.parse((await findRow("landing_page_versions", { pageId: p.id, version: 1 })).fonts) as { src: string; file: string; subset: boolean }[];
  assert.ok(fonts.every((f) => !f.subset && f.file === `${f.src}.ttf`), JSON.stringify(fonts));
  const html = await (await fetch(`${pagesBase}/s/${p.slug}/`)).text();
  assert.ok(html.includes(`url('fonts/${fonts[0]!.file}') format('truetype')`));
  const res = await fetch(`${pagesBase}/s/${p.slug}/fonts/${fonts[0]!.file}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "font/ttf");
});

test("new page with a spec using library + google fonts publishes without opening the editor", async () => {
  const c = await app.request("/design-specs", "POST", { mode: "blank", name: "品牌" });
  const saved = await app.request(`/design-specs/${c.body.id}`, "PUT", { name: "品牌", data: { brandName: "B", colors: [{ hex: "#0A3A8C", percentage: 100 }], fonts: [{ role: "标题", family: "Liberation Sans" }, { role: "正文", family: "Noto Sans JP" }, { role: "装饰", family: "Not A Real Font" }], logoRules: { donts: [] } }, expectedVersion: c.body.version });
  assert.equal(saved.status, 200, saved.text);
  const r = await app.request("/landing-pages", "POST", { name: "规范字体", designSpecId: c.body.id });
  assert.equal(r.status, 200, r.text);
  const doc = core.parse(r.body.draft);
  const declared = declaredOf(doc)!;
  assert.deepEqual(declared.map((d) => [d.family, d.source]), [["Liberation Sans", "library"], ["Noto Sans JP", "google"]]);
  assert.equal(declared[0]!.faces.length, 2, "字体库整族绑定");
  assert.match(r.body.draft, /family=Noto\+Sans\+JP:wght@400;700/);
  assert.doesNotMatch(r.body.draft, /Not A Real Font/, "都没有的字体不写");
  // 搭建会话里 module_create 建页：结果告诉 AI 哪些规范字体没找到
  const viaAgent = await landingPageAdapter.create(owner, { name: "Agent 建", designSpecId: c.body.id } as never);
  assert.deepEqual((viaAgent as any).designSpec.fontsMissed, ["Not A Real Font"]);
  // 用上字体：正文类
  const container = doc.querySelector('[data-pt-type="container"]')!;
  container.innerHTML = `<h1 data-pt-type="text" data-pt-id="pt-title002" class="font-${declared[0]!.token}">Brand</h1>`;
  assert.equal((await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: core.serialize(doc) })).status, 200);
  const pub = await app.request(`/landing-pages/${r.body.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const html = await (await fetch(`${pagesBase}/s/${r.body.slug}/`)).text();
  assert.match(html, /<link href="https:\/\/fonts\.googleapis\.com\/css2\?family=Noto\+Sans\+JP:wght@400;700&amp;display=swap" rel="stylesheet">/);
  assert.match(html, /url\('fonts\/[a-f0-9]{64}\.woff2'\) format\('woff2'\)/);
  assert.match(html, /--font-liberation-sans: 'Liberation Sans'/);
});

test("agent reads and declares fonts through module_edit", async () => {
  const r = (await app.request("/landing-pages", "POST", { name: "Agent 字体", designSpecId: "none" })).body;
  // AI 在主题里自己写了一个 Google 字体 token（没加载）
  const src = r.draft.replace("@theme {", "@theme { --font-heading: 'Zen Kaku Gothic New', sans-serif;");
  const w = await app.request(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: src });
  assert.equal(w.status, 200);
  const read = await landingPageAdapter.read(owner, r.id, { part: "fonts" });
  const fonts = (read.content as any).fonts;
  assert.deepEqual(fonts.missing.map((m: any) => m.family), ["Zen Kaku Gothic New"]);
  assert.equal(fonts.library[0].family, "Liberation Sans");
  // 加一款 Google 字体 + 字体库字体
  const e1 = await landingPageAdapter.applyChange(owner, r.id, read.rev, { fonts: { add: [{ family: "Inter", weights: [400, 600] }, { family: "liberation sans" }] } }, "加字体");
  assert.ok(e1.summary.some((s) => /Inter/.test(s)) && e1.summary.some((s) => /Liberation Sans/.test(s)), JSON.stringify(e1.summary));
  assert.match(String((e1.event as any).source), /family=Inter:wght@400;600/);
  // 补上缺的
  const e2 = await landingPageAdapter.applyChange(owner, r.id, e1.rev, { fonts: { resolveMissing: true } }, "补字体");
  assert.match(String((e2.event as any).source), /family=Inter:wght@400;600&amp;family=Zen\+Kaku\+Gothic\+New:wght@400;700/);
  const after = await landingPageAdapter.read(owner, r.id, { part: "fonts" });
  assert.deepEqual((after.content as any).fonts.missing, []);
  assert.deepEqual((after.content as any).fonts.declared.map((d: any) => d.class), ["font-inter", "font-liberation-sans", "font-zen-kaku-gothic-new"]);
  // 都已声明 / 找不到：不记一笔改动，说清楚
  await assert.rejects(landingPageAdapter.applyChange(owner, r.id, e2.rev, { fonts: { add: [{ family: "Nope Nope Font" }] } }, "x"), (e: any) => e.code === "fonts_unchanged" && /Nope Nope Font/.test(e.message));
  // 用 op 在主题里新写了一个没加载的字体：结果提示用 fonts.resolveMissing 补
  const cur = await landingPageAdapter.read(owner, r.id, { part: "theme" });
  const theme = (cur.content as any).theme as string;
  const e3 = await landingPageAdapter.applyChange(owner, r.id, cur.rev, [{ op: "set", id: "theme", text: theme + "\n@theme { --font-deco: 'Klee One', serif; }" }], "加装饰字体");
  assert.ok(e3.summary.some((s) => /Klee One/.test(s) && /resolveMissing/.test(s)), JSON.stringify(e3.summary));
  const e4 = await landingPageAdapter.applyChange(owner, r.id, e3.rev, [{ op: "set", id: "theme", text: theme + "\n@theme { --font-deco: 'Klee One', serif; --color-x: #123456; }" }], "改颜色");
  assert.ok(!e4.summary.some((s) => /resolveMissing/.test(s)), "已经缺着的不重复提示");
});

test("draft outlets rebase font urls to the current address; missing font files warn", async () => {
  const fonts = (await app.request("/fonts")).body.items as any[];
  const f = fonts[0];
  const r = (await app.request("/landing-pages", "POST", { name: "换地址", designSpecId: "none" })).body;
  const old = `https://old-kumi.example/api/files/${f.assetId}/${f.sha}.${f.kind}`;
  const doc = core.parse(r.draft);
  setFontFamiliesOn(doc, [{ source: "library", family: "Liberation Sans", faces: [{ assetId: f.assetId, weight: f.weight, style: f.style, format: f.kind, url: old }] }]);
  assert.equal((await app.request(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: r.draftRev, source: core.serialize(doc) })).status, 200);
  // 库里还是旧地址
  const row = await findRow("landing_pages", { id: r.id });
  assert.ok((await (await import("../server/blobs/store.ts")).getBlobText(ws, row.draftSha)).includes("old-kumi.example"));
  // 编辑器拿到的草稿：主机换成当前访问地址，路径不变
  const got = (await app.request(`/landing-pages/${r.id}`)).body.draft as string;
  const origin = (process.env.KUMI_PUBLIC_URL || app.base).replace(/\/+$/, "");
  assert.ok(!got.includes("old-kumi.example"));
  assert.ok(got.includes(`${origin}/api/files/${f.assetId}/${f.sha}.${f.kind}`), got.slice(0, 400));
  // Agent 读主题、读结构摘要：同样换
  const { publicBaseUrl } = await import("../server/oauth.ts");
  const th = (await landingPageAdapter.read(owner, r.id, { part: "theme" })).content as any;
  assert.ok(!th.theme.includes("old-kumi.example") && th.theme.includes(`${publicBaseUrl()}/api/files/`));
  assert.ok(!JSON.stringify((await landingPageAdapter.read(owner, r.id)).content).includes("old-kumi.example"));
  // 推给编辑器的整份源（module_edit 字体改动、撤回）也按当前地址
  const rr = (await app.request(`/landing-pages/${r.id}`)).body;
  const ev = await landingPageAdapter.applyChange(owner, r.id, rr.draftRev, { fonts: { add: [{ family: "Inter" }] } }, "加 Inter");
  assert.ok(!String((ev.event as any).source).includes("old-kumi.example") && String((ev.event as any).source).includes(`${publicBaseUrl()}/api/files/`));
  const oldSrc = await (await import("../server/blobs/store.ts")).getBlobText(ws, row.draftSha);
  const rs = await landingPageAdapter.restore(owner, r.id, oldSrc, ev.rev);
  assert.ok(!String((rs.event as any).source).includes("old-kumi.example"));
  // 页面检查：没登记成引用的字体文件 → 提醒（不挡发布）
  const bogus = `https://x.example/api/files/${f.assetId}/${"b".repeat(64)}.woff2`;
  const d2 = core.parse(got);
  setFontFamiliesOn(d2, [{ source: "library", family: "Ghost", faces: [{ assetId: f.assetId, weight: 400, style: "normal", format: "woff2", url: bogus }] }]);
  const cur = (await app.request(`/landing-pages/${r.id}`)).body;
  assert.equal((await app.request(`/landing-pages/${r.id}/draft`, "PUT", { baseRev: cur.draftRev, source: core.serialize(d2) })).status, 200);
  const check = (await app.request(`/landing-pages/${r.id}/check`)).body;
  const warn = check.issues.find((i: any) => i.rule === "FONT_FILE_MISSING");
  assert.ok(warn && !warn.blocking, JSON.stringify(check.issues));
  assert.ok(!check.blocking.some((b: any) => b.rule === "FONT_FILE_MISSING"));
});

test("font migration can run twice", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { FontAssets1758000081800 } = await import("../server/db/migrations/1758000081800-FontAssets.ts");
  const q = getDataSource().createQueryRunner();
  try {
    const m = new FontAssets1758000081800();
    // 列已在（启动时迁移过）：再跑两次都跳过、不报错
    await m.up(q);
    await m.up(q);
  } finally {
    await q.release();
  }
  // 已有数据不受影响
  const fonts = (await app.request("/fonts")).body.items as any[];
  assert.ok(fonts.length >= 1);
});

test("导入网页带来的字体不挤占资产库「所有类型」：同自动入库的图片，按「文件」筛、字体库照常有；人再传一次同一份字节就列出来", async () => {
  const { storeFont } = await import("../server/fonts/service.ts");
  const ITALIC = new Uint8Array(readFileSync(join(LIB, "LiberationSans-BoldItalic.ttf")));
  const st = await storeFont(owner, { bytes: ITALIC, name: "Imported-BoldItalic.ttf", origin: "import" });
  assert.equal(st.reused, false);
  assert.equal(JSON.parse((await findRow("assets", { id: st.assetId })).summary).font.origin, "import");
  const ids = async (path: string) => ((await app.request(path)).body.items as any[]).map((i) => i.id);
  // 资产库界面的「所有类型」（各类型连起来传 + hideAuto=1）与不带类型的列表：不列
  assert.ok(!(await ids("/assets?flat=1&kind=page,file,form,landing_page,design_spec&hideAuto=1&limit=200")).includes(st.assetId));
  assert.ok(!(await ids("/assets?flat=1&limit=200")).includes(st.assetId));
  // 人传的字体照常列
  const mine = ((await app.request("/fonts")).body.items as any[]).find((f) => f.weight === 400 && f.style === "normal")!;
  assert.ok((await ids("/assets?flat=1&kind=page,file,form,landing_page,design_spec&hideAuto=1&limit=200")).includes(mine.assetId));
  // 按「文件」筛、字体库：照常有
  assert.ok((await ids("/assets?flat=1&kind=file&limit=200")).includes(st.assetId));
  assert.ok(((await app.request("/fonts")).body.items as any[]).some((f) => f.assetId === st.assetId));
  // 导入再碰上同一份：还是自动入库；人自己再传一次：算人传的，列出来
  assert.equal((await storeFont(owner, { bytes: ITALIC, origin: "import" })).assetId, st.assetId);
  assert.ok(!(await ids("/assets?flat=1&limit=200")).includes(st.assetId));
  const again = await upload(ITALIC);
  assert.equal(again.body.assetId, st.assetId);
  assert.ok((await ids("/assets?flat=1&limit=200")).includes(st.assetId));
  assert.equal(JSON.parse((await findRow("assets", { id: st.assetId })).summary).font.origin, undefined);
});
