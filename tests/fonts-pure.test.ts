/**
 * 字体（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7）里不碰数据库的部分：
 * - 服务端写的字体声明与编辑器包往返一致：在测试里加载 @ptengine/lp-editor 发布产物 dist/index.js 里「src/editor/fonts.ts」整段与 createEditor 里的 googleLinkPatch，
 *   用上游自己的解析读 Kumi 写出的声明、再用上游的写法写回，逐字节相同（上游一改格式这里就红）；
 * - 缺字体检测（三处来源并集、排除 generic）、解析级联、批量替换（落点字重按 CSS Fonts L4、单趟、改三处）；
 * - 子集化保留用到的字形（harfbuzz wasm + woff2）；上传解析家族名 / 字重 / 样式 / 字形数（ttf、woff、woff2）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { zlibSync } from "fflate";
import * as D from "../shared/fonts/declaration.ts";
import * as U from "../shared/fonts/usage.ts";
import { fontMeta, sniffFont } from "../shared/fonts/sfnt.ts";

const require = createRequire(import.meta.url);

// ── 上游 dist 里的字体代码 ───────────────────────────────────────────
type Upstream = {
  splitSegment: typeof D.splitSegment;
  readDeclared: typeof D.readDeclared;
  nextDeclared: typeof D.nextDeclared;
  segmentText: typeof D.segmentText;
  googleHref: typeof D.googleHref;
  googleLinksOf: typeof D.googleLinksOf;
  inputProblem: (f: unknown) => string | null;
  viewOf: typeof D.viewOf;
  googleLinkPatch: (doc: Document, href: string | null) => { apply(): void; revert(): void } | undefined;
};
function loadUpstream(): Upstream {
  const dist = readFileSync(fileURLToPath(import.meta.resolve("@ptengine/lp-editor")), "utf8");
  const start = dist.indexOf("// src/editor/fonts.ts");
  const end = dist.indexOf("// src/", start + 10);
  assert.ok(start > 0 && end > start, "lp-editor dist 里找不到 src/editor/fonts.ts 段（上游改了打包结构，往返测试要跟着改）");
  const fonts = dist.slice(start, end);
  const patchAt = dist.indexOf("function googleLinkPatch(");
  const patchEnd = dist.indexOf("\nfunction ", patchAt + 10);
  assert.ok(patchAt > 0 && patchEnd > patchAt, "lp-editor dist 里找不到 googleLinkPatch");
  const patch = dist.slice(patchAt, patchEnd);
  // googleLinkPatch 用到的 themeElementOf / rules.themePtId 在别的段里：给同样的定义（主题块的 data-pt-id 是 theme）
  const shim = `var rules = { themePtId: "theme" }; function themeElementOf(doc) { return doc.querySelector('[data-pt-id="' + rules.themePtId + '"]'); }`;
  return new Function(`${shim}\n${fonts}\n${patch}\nreturn { splitSegment, readDeclared, nextDeclared, segmentText, googleHref, googleLinksOf, inputProblem, viewOf, googleLinkPatch };`)() as Upstream;
}
const up = loadUpstream();

/** 上游 setFontFamiliesNow 的写入部分（主题块 = segmentText(next) + rest，head 用 googleLinkPatch） */
function upstreamSet(doc: Document, families: D.FontFamilyInput[]): boolean {
  if (up.inputProblem(families)) return false;
  const theme = doc.querySelector('[data-pt-id="theme"]')!;
  const text = theme.textContent ?? "";
  const seg = up.splitSegment(text);
  const hrefs = up.googleLinksOf(doc).map((el) => el.getAttribute("href") ?? "");
  const current = seg.ok ? (up.readDeclared(text, hrefs) ?? []) : [];
  const next = up.nextDeclared(current, families, seg.rest);
  theme.textContent = up.segmentText(next) + seg.rest;
  up.googleLinkPatch(doc, up.googleHref(next))?.apply();
  return true;
}

const PAGE = (head = "", theme = "@theme { --color-primary: #0a3a8c; }", body = "") =>
  `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="lpx-format" content="4">${head}<style type="text/tailwindcss" data-pt-id="theme">${theme}</style></head><body data-pt-id="root"><section data-pt-id="pt-s1">${body}</section></body></html>`;
const doc = (html: string) => new JSDOM(html).window.document;
const SHA = "a".repeat(64);
const face = (assetId: string, weight: D.FontWeight, style: D.FontStyle = "normal"): D.FontFace => ({ assetId, weight, style, format: "woff2", url: `https://kumi.example/api/files/${assetId}/${SHA}.woff2` });

const FAMILIES: D.FontFamilyInput[][] = [
  [{ source: "google", family: "Noto Sans JP", weights: [700, 400] }],
  [
    { source: "upload", family: "CICA Display", faces: [face("f_b", 700), face("f_r", 400), face("f_i", 400, "italic")] },
    { source: "google", family: "Zen Kaku Gothic New", weights: [400] },
    { source: "library", family: "Brand Sans", faces: [face("f_x", 900)] },
  ],
  [{ source: "google", family: "Inter", weights: [100, 200, 300, 400, 500, 600, 700, 800, 900] }],
];

test("server font declaration round-trips with lp-editor", () => {
  for (const families of FAMILIES) {
    for (const head of ["", `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Old+Font:wght@400&display=swap">`]) {
      // 1. Kumi 写 vs 上游写：同一份起点、同一份入参，结果逐字节相同
      const a = doc(PAGE(head));
      const b = doc(PAGE(head));
      const r = D.setFontFamiliesOn(a, families);
      assert.ok(r.ok);
      assert.ok(upstreamSet(b, families));
      assert.equal(a.documentElement.outerHTML, b.documentElement.outerHTML, "Kumi 写出的声明与编辑器写出的不一致");
      // 2. 上游解析 Kumi 写出的声明：认得出每一款字体、来源、字重、faces
      const theme = a.querySelector('[data-pt-id="theme"]')!.textContent!;
      const hrefs = up.googleLinksOf(a).map((el) => el.getAttribute("href")!);
      const parsed = up.readDeclared(theme, hrefs)!;
      assert.deepEqual(up.viewOf(parsed), D.viewOf(r.ok ? r.declared : []));
      assert.deepEqual(parsed, D.readDeclared(theme, hrefs), "两边读回来的声明（含 faces）不一致");
      // 3. 编辑器按读回来的声明再写一次：不产生差异（打开页面不会因为字体改动页面）
      const again = up.nextDeclared(parsed, D.inputsOf(parsed), up.splitSegment(theme).rest);
      assert.equal(up.segmentText(again) + up.splitSegment(theme).rest, theme);
      const before = a.documentElement.outerHTML;
      upstreamSet(a, D.inputsOf(D.declaredOf(a)!));
      assert.equal(a.documentElement.outerHTML, before, "编辑器写回产生了差异");
      // 4. Kumi 在已有声明上加一款（token 不变、已有顺序不变）与上游一致
      const add: D.FontFamilyInput = { source: "google", family: "M PLUS Rounded 1c", weights: [400, 700] };
      const c = doc(a.documentElement.outerHTML);
      D.setFontFamiliesOn(a, D.declareWith(D.declaredOf(a)!, [add]));
      upstreamSet(c, [...D.inputsOf(D.declaredOf(c)!), add]);
      assert.equal(a.documentElement.outerHTML, c.documentElement.outerHTML);
    }
  }
  // 入参校验与上游一致（坏输入一样被拒）
  for (const bad of [[{ source: "google", family: "X;", weights: [400] }], [{ source: "upload", family: "Y", faces: [{ ...face("a", 400), url: "http://x/y.woff2" }] }], [{ source: "google", family: "Z", weights: [450] }]])
    assert.equal(D.inputProblem(bad), up.inputProblem(bad));
  // 本地开发（http 地址）只放宽服务端写入
  assert.equal(D.inputProblem([{ source: "upload", family: "Y", faces: [{ ...face("a", 400), url: "http://127.0.0.1:3000/api/files/a/x.woff2" }] }], { httpsOnly: false }), null);
});

test("missing detection union excludes generic", () => {
  const theme = `@theme { --font-heading: 'Noto Serif JP', serif; --font-body: system-ui, sans-serif; --font-brand: "Old Brand", sans-serif; }
@layer base { body { font-family: Arial, sans-serif; } h2 { font-family: var(--font-heading); } }
@font-face { font-family: 'Own Face'; src: url(https://x/y.woff2) format('woff2'); }
.x { font-family: 'Own Face', serif; }`;
  const body = `<h1 data-pt-id="pt-h" class="font-heading font-bold">見出し</h1><p data-pt-id="pt-p" class="font-['Zen_Kaku_Gothic_New'] font-[500]">本文</p><p data-pt-id="pt-q" class="md:font-['Missing_Face']">x</p><span data-pt-id="pt-r" class="font-[600]">w</span>`;
  const d = doc(PAGE(`<meta name="lpx-font-dependencies" content='[{"family":"Figma Font","weight":300},{"family":"sans-serif"}]'>`, theme, body));
  D.setFontFamiliesOn(d, [{ source: "google", family: "Old Brand", weights: [400] }]);
  const missing = U.missingFontsOf(d);
  const names = missing.map((m) => m.family).sort();
  // 三处：主题 token（Noto Serif JP）、元素 class（Zen Kaku Gothic New、Missing Face）、页面样式与清单（Arial、Figma Font）
  assert.deepEqual(names, ["Arial", "Figma Font", "Missing Face", "Noto Serif JP", "Zen Kaku Gothic New"]);
  // generic（system-ui、sans-serif、var()）、已声明（Old Brand）、页面自带 @font-face（Own Face）、纯数字字重 class 都不算
  for (const n of ["system-ui", "sans-serif", "Old Brand", "Own Face", "600", "500"]) assert.ok(!names.includes(n), n);
  const serif = missing.find((m) => m.family === "Noto Serif JP")!;
  assert.deepEqual(serif.sources, ["theme", "css"], "h2 的 font-family: var(--font-heading) 解到同一款");
  assert.deepEqual(serif.weights, [400, 700], "css 引用按 400 计");
  assert.equal(serif.elements, 1);
  assert.deepEqual(missing.find((m) => m.family === "Figma Font")!.weights, [300]);

  // 解析级联：字体库有 → 绑定；Google 有 → 声明（字重按常规 / 粗体 + 用到的就近）；都没有 → 真缺
  const res = U.resolveFonts(missing, {
    library: (f) => (f === "Missing Face" ? { family: "Missing Face", faces: [face("lib1", 400)] } : null),
    google: (f) => (f === "Noto Serif JP" ? { family: "Noto Serif JP", weights: [200, 300, 400, 500, 600, 700, 800, 900] } : f === "Zen Kaku Gothic New" ? { family: "Zen Kaku Gothic New", weights: [300, 400, 500, 700, 900] } : null),
  });
  assert.deepEqual(res.library, ["Missing Face"]);
  assert.deepEqual(res.google.sort(), ["Noto Serif JP", "Zen Kaku Gothic New"]);
  assert.deepEqual(res.unresolved.map((r) => r.family).sort(), ["Arial", "Figma Font"]);
  assert.deepEqual((res.inputs.find((i) => i.family === "Noto Serif JP") as { weights: number[] }).weights, [400, 700]);
  // 写进去之后这些不再算缺
  D.setFontFamiliesOn(d, D.declareWith(D.declaredOf(d)!, res.inputs));
  assert.deepEqual(U.missingFontsOf(d).map((m) => m.family).sort(), ["Arial", "Figma Font"]);
});

test("replace sets landing weight per L4", () => {
  // CSS Fonts L4 的匹配顺序（不对称）
  assert.equal(U.matchWeight([300, 700], 400), 300, "400 缺：先找 (400,500] 再往下");
  assert.equal(U.matchWeight([300, 500, 700], 400), 500);
  assert.equal(U.matchWeight([400, 700], 500), 400, "500 缺：往下找 400");
  assert.equal(U.matchWeight([400, 900], 600), 900, "> 500：先往上");
  assert.equal(U.matchWeight([400, 500], 300), 400, "< 400：没有更细的往上");
  assert.equal(U.matchWeight([100, 500], 300), 100);
  assert.equal(U.matchWeight([], 400), null);
  assert.deepEqual(U.landingWeights([300, 700, 900], [400, 700]), { 300: 400, 700: 700, 900: 700 });

  const theme = `@theme { --font-heading: 'Old Serif', serif; }
@layer base { h3 { font-family: 'Old Serif', serif !important; } }
@font-face { font-family: 'Old Serif'; src: url(https://x/old.woff2) format('woff2'); font-weight: 300; }`;
  const body = `<h1 data-pt-id="pt-a" class="font-heading font-light">A</h1><p data-pt-id="pt-b" class="font-['Old_Serif'] md:font-black">B<span class="font-['Old_Serif']">c</span></p><p data-pt-id="pt-c" class="font-['Other']">C</p>`;
  const d = doc(PAGE(`<meta name="lpx-font-dependencies" content='[{"family":"Old Serif","weight":300}]'>`, theme, body));
  D.setFontFamiliesOn(d, [{ source: "google", family: "Noto Serif JP", weights: [400, 900] }]);
  const token = D.declaredOf(d)!.find((x) => x.family === "Noto Serif JP")!.token;
  const used = [300, 400, 900];
  const n = U.replaceFonts(d, [{ from: "Old Serif", to: { family: "Noto Serif JP", token }, weights: U.landingWeights(used, [400, 900]) }]);
  assert.ok(n >= 5);
  const t = d.querySelector('[data-pt-id="theme"]')!.textContent!;
  // 1. 主题 token 换了家族、2. 样式里的 font-family 换了（!important 保留）、@font-face 不动
  assert.match(t, /--font-heading: 'Noto Serif JP', serif;/);
  assert.match(t, /h3 \{ font-family: 'Noto Serif JP', serif !important; \}/);
  assert.match(t, /@font-face \{ font-family: 'Old Serif'/);
  // 字体段原样在开头
  assert.ok(t.startsWith(D.SEGMENT_START));
  // 用 font-heading 的元素：300 → 400（L4 落点）
  assert.equal(d.querySelector('[data-pt-id="pt-a"]')!.getAttribute("class"), "font-heading font-normal");
  // 元素 class 换成新 token，md: 槽的 900 有就保留；没写字重的（按 400）落点 400 不写
  assert.equal(d.querySelector('[data-pt-id="pt-b"]')!.getAttribute("class"), `font-${token} md:font-black`);
  assert.equal(d.querySelector('[data-pt-id="pt-b"] span')!.getAttribute("class"), `font-${token}`);
  assert.equal(d.querySelector('[data-pt-id="pt-c"]')!.getAttribute("class"), "font-['Other']", "别的字体不动");
  // 3. 字体清单
  assert.deepEqual(JSON.parse(d.querySelector('meta[name="lpx-font-dependencies"]')!.getAttribute("content")!), [{ family: "Noto Serif JP", weight: 400 }]);
  // 替换完不再缺 Old Serif（但页面自带了它的 @font-face，本来就不算缺；这里看引用）
  assert.ok(!U.fontRefsOf(d).some((r) => r.family === "Old Serif"));
});

const LIB = join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts");
const ttf = new Uint8Array(readFileSync(join(LIB, "LiberationSans-Regular.ttf")));
const ttfBoldItalic = new Uint8Array(readFileSync(join(LIB, "LiberationSans-BoldItalic.ttf")));
const woff2Lib = () => import("woff2-encoder");

/** sfnt → WOFF 1（每张表 zlib 压缩；只给测试造夹具） */
function woffFromSfnt(sfnt: Uint8Array): Uint8Array {
  const v = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const num = v.getUint16(4);
  const tables = Array.from({ length: num }, (_, i) => {
    const o = 12 + i * 16;
    const off = v.getUint32(o + 8);
    const len = v.getUint32(o + 12);
    const data = sfnt.subarray(off, off + len);
    const z = zlibSync(data);
    return { tag: v.getUint32(o), checksum: v.getUint32(o + 4), orig: len, data: z.length < len ? z : data };
  });
  let size = 44 + num * 20;
  for (const t of tables) size += (t.data.length + 3) & ~3;
  const out = new Uint8Array(size);
  const w = new DataView(out.buffer);
  w.setUint32(0, 0x774f4646);
  w.setUint32(4, v.getUint32(0));
  w.setUint32(8, size);
  w.setUint16(12, num);
  w.setUint32(16, 12 + num * 16 + tables.reduce((n, t) => n + ((t.orig + 3) & ~3), 0));
  let off = 44 + num * 20;
  tables.forEach((t, i) => {
    const o = 44 + i * 20;
    w.setUint32(o, t.tag);
    w.setUint32(o + 4, off);
    w.setUint32(o + 8, t.data.length);
    w.setUint32(o + 12, t.orig);
    w.setUint32(o + 16, t.checksum);
    out.set(t.data, off);
    off += (t.data.length + 3) & ~3;
  });
  return out;
}

/** sfnt 的 cmap（格式 4 / 12）覆盖的码点 */
function coveredCodepoints(sfnt: Uint8Array): Set<number> {
  const v = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const out = new Set<number>();
  let cmap = -1;
  for (let i = 0; i < v.getUint16(4); i++) if (String.fromCharCode(...sfnt.subarray(12 + i * 16, 16 + i * 16)) === "cmap") cmap = v.getUint32(12 + i * 16 + 8);
  assert.ok(cmap >= 0);
  for (let i = 0; i < v.getUint16(cmap + 2); i++) {
    const sub = cmap + v.getUint32(cmap + 4 + i * 8 + 4);
    const fmt = v.getUint16(sub);
    if (fmt === 4) {
      const segX2 = v.getUint16(sub + 6);
      for (let s = 0; s < segX2; s += 2) {
        const end = v.getUint16(sub + 14 + s);
        const start = v.getUint16(sub + 16 + segX2 + s);
        const delta = v.getInt16(sub + 16 + segX2 * 2 + s);
        const roOff = sub + 16 + segX2 * 3 + s;
        const ro = v.getUint16(roOff);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          const g = ro ? v.getUint16(roOff + ro + (c - start) * 2) : (c + delta) & 0xffff;
          if (g) out.add(c);
        }
      }
    } else if (fmt === 12) {
      const n = v.getUint32(sub + 12);
      for (let k = 0; k < n; k++) for (let c = v.getUint32(sub + 16 + k * 12); c <= v.getUint32(sub + 20 + k * 12); c++) out.add(c);
    }
  }
  return out;
}

test("upload parses family / weight", async () => {
  const { compress, decompress } = await woff2Lib();
  assert.equal(sniffFont(ttf), "ttf");
  const m = await fontMeta(ttf, decompress);
  assert.deepEqual({ family: m.family, weight: m.weight, style: m.style, kind: m.kind }, { family: "Liberation Sans", weight: 400, style: "normal", kind: "ttf" });
  assert.ok(m.glyphs > 500);
  const bi = await fontMeta(ttfBoldItalic, decompress);
  assert.deepEqual({ family: bi.family, weight: bi.weight, style: bi.style }, { family: "Liberation Sans", weight: 700, style: "italic" });
  // woff2
  const w2 = await compress(ttf);
  assert.equal(sniffFont(w2), "woff2");
  const m2 = await fontMeta(w2, decompress);
  assert.equal(m2.family, "Liberation Sans");
  assert.equal(m2.kind, "woff2");
  assert.equal(m2.glyphs, m.glyphs);
  // woff 1（服务端子集产物以外的格式：自己拼一个 zlib 压缩的 woff）
  const w1 = woffFromSfnt(ttf);
  assert.equal(sniffFont(w1), "woff");
  assert.equal((await fontMeta(w1, decompress)).family, "Liberation Sans");
  // 不是字体
  await assert.rejects(fontMeta(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), decompress));
});

test("subset keeps used glyphs", async () => {
  const { subsetFont } = await import("../server/fonts/subset.ts");
  const { decompress } = await woff2Lib();
  const text = "Hello Kumi";
  const cps = U.subsetCodepoints(text);
  // 用字 + ascii 语言包（日文页还会带上假名段，见下）
  assert.ok(cps.includes("K".codePointAt(0)!) && cps.includes("~".codePointAt(0)!));
  const out = await subsetFont(ttf, [..."Hello"].map((c) => c.codePointAt(0)!));
  assert.ok(out, "子集化失败");
  assert.equal(sniffFont(out!), "woff2");
  assert.ok(out!.byteLength < ttf.byteLength / 10, `子集应远小于原字体：${out!.byteLength}`);
  // 解开看 cmap：用到的字都在，没用到的不在
  const covered = coveredCodepoints(await decompress(out!));
  for (const c of "Helo") assert.ok(covered.has(c.codePointAt(0)!), c);
  assert.ok(!covered.has("Z".codePointAt(0)!), "没用到的字形应被去掉");
  // 日文页：假名整段进子集，汉字只按实际用字
  const ja = U.subsetCodepoints("ゆらぐ季節");
  assert.ok(ja.includes("ア".codePointAt(0)!));
  assert.ok(ja.includes("季".codePointAt(0)!) && !ja.includes("春".codePointAt(0)!));
  // 坏字节：返回 null（发布时回退整字体）
  assert.equal(await subsetFont(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), [65]), null);
});

/** 手拼一个 WOFF 1：tables = [{ tag, data（已压缩或原样）, orig }]，total = 头部 totalSfntSize */
function rawWoff(tables: { data: Uint8Array; orig: number; off?: number }[], o: { total?: number; num?: number } = {}): Uint8Array {
  const num = o.num ?? tables.length;
  let size = 44 + tables.length * 20;
  for (const t of tables) size += (t.data.length + 3) & ~3;
  const out = new Uint8Array(size);
  const w = new DataView(out.buffer);
  w.setUint32(0, 0x774f4646);
  w.setUint32(4, 0x00010000);
  w.setUint32(8, size);
  w.setUint16(12, num);
  w.setUint32(16, o.total ?? 12 + tables.length * 16 + tables.reduce((n, t) => n + ((t.orig + 3) & ~3), 0));
  let off = 44 + tables.length * 20;
  tables.forEach((t, i) => {
    const at = 44 + i * 20;
    w.setUint32(at, 0x6e616d65 + i);
    w.setUint32(at + 4, t.off ?? off);
    w.setUint32(at + 8, t.data.length);
    w.setUint32(at + 12, t.orig);
    out.set(t.data, off);
    off += (t.data.length + 3) & ~3;
  });
  return out;
}

test("malicious woff is rejected without inflating (zlib bomb, table count, offsets)", async () => {
  const { woffToSfnt, checkWoff2, SFNT_MAX_BYTES } = await import("../shared/fonts/sfnt.ts");
  // zlib 炸弹：1MB 的零压成 ~1KB，声明解开 1GB → 按头部 / 上限直接拒，不解
  const bomb = zlibSync(new Uint8Array(1024 * 1024));
  const t0 = Date.now();
  assert.throws(() => woffToSfnt(rawWoff([{ data: bomb, orig: 1024 * 1024 * 1024 }])), /too large/);
  // 声明的解开大小骗人（头部说 1KB，表说 1MB）：也拒
  assert.throws(() => woffToSfnt(rawWoff([{ data: bomb, orig: 1024 * 1024 }], { total: 1024 })), /too large/);
  // 声明 2KB 但真实能解出 1MB：只解到 2KB（截断，不分配更多）
  const small = rawWoff([{ data: bomb, orig: 2048 }]);
  assert.equal(woffToSfnt(small).byteLength, 12 + 16 + 2048);
  assert.ok(Date.now() - t0 < 500);
  // 表数、偏移越界
  assert.throws(() => woffToSfnt(rawWoff([{ data: new Uint8Array(8), orig: 8 }], { num: 5000 })), /out of range/);
  assert.throws(() => woffToSfnt(rawWoff([{ data: new Uint8Array(8), orig: 8, off: 10_000 }])), /out of range/);
  // WOFF2：头部声明的解开大小超过上限 → 解压前就拒
  const w2 = new Uint8Array(64);
  new DataView(w2.buffer).setUint32(0, 0x774f4632);
  new DataView(w2.buffer).setUint32(16, SFNT_MAX_BYTES + 1);
  assert.throws(() => checkWoff2(w2), /too large/);
  // WOFF2 头部填小、表目录填大（解压器按表目录分配）：按表目录算，拒
  const liar = new Uint8Array(64);
  const lv = new DataView(liar.buffer);
  lv.setUint32(0, 0x774f4632);
  lv.setUint16(12, 2);
  lv.setUint32(16, 1000);
  lv.setUint32(20, 10);
  const b128 = (n: number) => { const out: number[] = []; do { out.unshift(n & 0x7f); n = Math.floor(n / 128); } while (n); return out.map((x, i, arr) => (i < arr.length - 1 ? x | 0x80 : x)); };
  liar.set([0x00, ...b128(80 * 1024 * 1024), 0x0a, ...b128(100), ...b128(100)], 48);
  assert.throws(() => checkWoff2(liar), /too large/);
  // glyf 带 transformLength 填大：也拒
  const liar2 = new Uint8Array(64);
  liar2.set(liar.subarray(0, 48));
  new DataView(liar2.buffer).setUint16(12, 1);
  liar2.set([0x0a, ...b128(100), ...b128(80 * 1024 * 1024)], 48);
  assert.throws(() => checkWoff2(liar2), /too large/);
  // totalCompressedSize 比文件还长：拒
  const liar3 = liar2.slice();
  new DataView(liar3.buffer).setUint32(20, 1_000_000);
  assert.throws(() => checkWoff2(liar3), /out of range/);
  // 表目录被截断：拒
  assert.throws(() => checkWoff2(liar.subarray(0, 50)), /out of range|too short/);
  // 真实 WOFF2 照常通过
  const { compress } = await woff2Lib();
  checkWoff2(await compress(ttf));
  assert.equal(await (await import("../server/fonts/subset.ts")).sfntInWorker(liar), null, "服务端不进 worker 就拒");
  // 服务端：解开在 worker 里，同样拒（不是字体 → null），子集化也拒
  const { sfntInWorker, subsetFont } = await import("../server/fonts/subset.ts");
  assert.equal(await sfntInWorker(rawWoff([{ data: bomb, orig: 1024 * 1024 * 1024 }])), null);
  assert.equal(await sfntInWorker(w2), null);
  assert.equal(await subsetFont(rawWoff([{ data: bomb, orig: 1024 * 1024 * 1024 }]), [65]), null);
  // 正常 WOFF 在 worker 里照常解开
  const ok = await sfntInWorker(woffFromSfnt(ttf));
  assert.equal(ok?.kind, "woff");
  assert.equal(ok?.sfnt.byteLength, ttf.byteLength);
});

test("text for font picks elements using the token or whole page when default", () => {
  const d = doc(PAGE("", "@theme { }", `<h1 data-pt-id="pt-a" class="font-cica">見出し<span>中</span></h1><p data-pt-id="pt-b">本文</p><input data-pt-id="pt-c" class="md:font-cica" placeholder="メール">`));
  const t = U.textForFont(d, "cica", "CICA");
  assert.ok(t.includes("見出し") && t.includes("中") && t.includes("メール") && !t.includes("本文"));
  const d2 = doc(PAGE("", "@theme { --font-sans: var(--font-cica); }", `<p data-pt-id="pt-b">本文</p>`));
  assert.ok(U.textForFont(d2, "cica", "CICA").includes("本文"));
  // 批量替换后：别的 token 的第一个家族就是它（--font-brand: 'CICA'）、任意值 font-['CICA']，用到的字也算
  const d3 = doc(PAGE("", "@theme { --font-brand: 'CICA', sans-serif; }", `<p data-pt-id="pt-b" class="font-brand">替换后</p><p data-pt-id="pt-c" class="font-['CICA']">任意值</p><p data-pt-id="pt-d">别的</p>`));
  const t3 = U.textForFont(d3, "cica", "CICA");
  assert.ok(t3.includes("替换后") && t3.includes("任意值") && !t3.includes("别的"));
  // 页面样式里 font-family 指向它：选择器对不上元素，取全页
  const d4 = doc(PAGE("", "@theme { } h2 { font-family: 'CICA'; }", `<p data-pt-id="pt-b">全页</p>`));
  assert.ok(U.textForFont(d4, "cica", "CICA").includes("全页"));
  // var 别名（两层）：--font-title: var(--font-brand2)、--font-brand2: var(--font-cica)；字体段里的 token 也认
  const seg = `${D.SEGMENT_START}\n@theme {\n--font-cica: 'CICA', sans-serif; /* library */\n}\n${D.SEGMENT_END}\n`;
  const d5 = doc(PAGE("", `${seg}@theme { --font-brand2: var(--font-cica); --font-title: var(--font-brand2); }`, `<h1 data-pt-id="pt-b" class="font-title">别名两层</h1><p data-pt-id="pt-c">别的</p>`));
  const t5 = U.textForFont(d5, "cica", "CICA");
  assert.ok(t5.includes("别名两层") && !t5.includes("别的"));
  assert.deepEqual(U.missingFontsOf(d5), [], "别名指向已声明的字体，不算缺");
  // @layer base 里的 font-family: var(--font-cica)：选择器对不上元素，取全页
  const d6 = doc(PAGE("", `${seg}@layer base { h3 { font-family: var(--font-cica); } }`, `<p data-pt-id="pt-b">基础层</p>`));
  assert.ok(U.textForFont(d6, "cica", "CICA").includes("基础层"));
  // 成品文档（库组件已展开）里的字也收；伪元素 content 任意值也收
  const src = doc(PAGE("", "@theme { }", `<div data-pt-id="pt-b" class="font-cica"></div>`));
  const compiled = doc(PAGE("", "@theme { }", `<div data-pt-id="pt-b" class="font-cica"><span class="before:content-['★新品_限定'] after:content-[&quot;終&quot;]">组件展开后的字</span></div>`));
  const t7 = U.textForFont(src, "cica", "CICA", compiled);
  assert.ok(t7.includes("组件展开后的字") && t7.includes("★新品 限定") && t7.includes("終"));
});
