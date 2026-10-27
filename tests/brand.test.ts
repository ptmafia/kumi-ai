/**
 * 品牌标志（docs/brand.md）：KumiMark / KumiLogo 组件的各个变体、index.html 引用的图标与 manifest 都在、
 * 生成的素材与源（几何、字标轮廓、tokens 颜色）一致、旧的「K」圆形占位与字体字标已经清干净。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KumiLogo, KumiMark } from "../src/components/brand/KumiLogo.tsx";
import { SYMBOL_GEOMETRY } from "../src/components/brand/kumi-logo.generated.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const attr = (html: string, name: string) =>
  html.match(new RegExp(`<svg[^>]*\\s${name}="([^"]*)"`))?.[1];

test("KumiMark：彩色版三个圆点三段弧，渐变色取自 tokens 的 --logo-*，不写色值", () => {
  const html = renderToStaticMarkup(h(KumiMark, { size: 22 }));
  assert.equal((html.match(/<circle/g) ?? []).length, 3);
  assert.equal((html.match(/<path/g) ?? []).length, 3);
  assert.match(html, /var\(--logo-dot-from\)/);
  assert.match(html, /var\(--logo-arc-1-from\)/);
  assert.doesNotMatch(html, /#[0-9a-f]{6}/i);
  assert.equal(attr(html, "width"), "22");
  assert.equal(attr(html, "height"), "22");
  assert.equal(attr(html, "viewBox"), "0 0 240 240");
  assert.equal(attr(html, "aria-hidden"), "true", "默认是装饰（旁边有文字）");
});

test("KumiMark：mono 全部 currentColor、没有渐变；white 用浅色渐变；app-icon 有圆角方块底", () => {
  const mono = renderToStaticMarkup(h(KumiMark, { variant: "mono" }));
  assert.doesNotMatch(mono, /linearGradient/);
  assert.equal((mono.match(/fill="currentColor"/g) ?? []).length, 6);
  const white = renderToStaticMarkup(h(KumiMark, { variant: "white" }));
  assert.match(white, /var\(--logo-white-dot-from\)/);
  assert.doesNotMatch(white, /var\(--logo-dot-from\)/);
  const icon = renderToStaticMarkup(
    h(KumiMark, { variant: "app-icon", size: 40 }),
  );
  assert.match(icon, /<rect[^>]*rx="54"/, "圆角 = 边长 × 22.5%");
  assert.match(icon, /var\(--logo-tile-from\)/);
  assert.match(icon, /var\(--logo-white-dot-from\)/);
});

test("KumiMark：给了 title 就是有名字的图片；同一页多个实例的渐变 id 不重复", () => {
  const html = renderToStaticMarkup(h(KumiMark, { title: "Kumi" }));
  assert.equal(attr(html, "role"), "img");
  assert.equal(attr(html, "aria-label"), "Kumi");
  assert.equal(attr(html, "aria-hidden"), undefined);
  const two = renderToStaticMarkup(h("div", null, h(KumiMark), h(KumiMark)));
  const ids = [...two.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
});

test("KumiLogo：横版 = 标志 + 字标轮廓，按高度等比缩放、不拉伸；读屏念 Kumi", () => {
  const html = renderToStaticMarkup(h(KumiLogo, { height: 20 }));
  assert.equal(attr(html, "role"), "img");
  assert.equal(attr(html, "aria-label"), "Kumi");
  assert.equal(attr(html, "height"), "20");
  const [, , w, vh] = attr(html, "viewBox")!.split(" ").map(Number);
  assert.equal(
    Number(attr(html, "width")),
    Math.round(((20 * w) / vh) * 100) / 100,
    "宽按 viewBox 比例算，保持纵横比",
  );
  assert.ok(w / vh > 3 && w / vh < 4, `横版宽高比 ${w / vh}`);
  assert.match(html, /fill="var\(--brand-ink\)"/, "字标用品牌墨色 #1F2937");
  assert.doesNotMatch(html, /<text/, "字标是轮廓，不靠字体");
  assert.doesNotMatch(attr(html, "preserveAspectRatio") ?? "", /none/);
});

test("KumiLogo：竖版与 mono / white 变体", () => {
  const stacked = renderToStaticMarkup(
    h(KumiLogo, { layout: "stacked", height: 60, variant: "mono" }),
  );
  const [, , w, vh] = attr(stacked, "viewBox")!.split(" ").map(Number);
  assert.ok(vh > w, "竖版高大于宽");
  assert.doesNotMatch(stacked, /linearGradient/);
  assert.match(stacked, /fill="currentColor"/);
  const white = renderToStaticMarkup(h(KumiLogo, { variant: "white" }));
  // 白色版字标放在深色底上：固定白色，不跟着 ink-inverse 在暗色外观下变黑（暗色主题代码复核 Minor 5）
  assert.match(white, /fill="var\(--logo-white-dot-from\)"/);
});

test("标志几何：三个圆点等大、互成 120°，墨迹贴满 240 方框", () => {
  const { dots, inkHeight, inkWidth } = SYMBOL_GEOMETRY;
  assert.equal(new Set(dots.map((d) => d.r)).size, 1);
  const cx = dots.reduce((s, d) => s + d.cx, 0) / 3;
  const cy = dots.reduce((s, d) => s + d.cy, 0) / 3;
  const ang = dots.map(
    (d) => (Math.atan2(d.cy - cy, d.cx - cx) * 180) / Math.PI,
  );
  for (let i = 0; i < 3; i++) {
    const diff = (((ang[(i + 1) % 3] - ang[i]) % 360) + 360) % 360;
    assert.ok(Math.abs(diff - 120) < 0.1, `第 ${i} 个间隔 ${diff}°`);
  }
  assert.equal(inkHeight, 240);
  assert.ok(inkWidth > 230 && inkWidth <= 240);
});

test("index.html：favicon、apple-touch-icon、manifest、theme-color 都在，引用的文件存在", () => {
  const html = read("index.html");
  const hrefs = [
    ...html.matchAll(
      /<link\s+[^>]*rel="(icon|apple-touch-icon|manifest)"[^>]*>/g,
    ),
  ].map((m) => ({ rel: m[1], href: m[0].match(/href="([^"]+)"/)![1] }));
  for (const rel of ["icon", "apple-touch-icon", "manifest"])
    assert.ok(
      hrefs.some((x) => x.rel === rel),
      rel,
    );
  for (const { href } of hrefs)
    assert.ok(existsSync(join(ROOT, "public", href)), href);
  assert.ok(
    hrefs.some((x) => x.href === "/favicon.ico"),
    "也给不认 SVG 图标的浏览器一个 .ico",
  );
  // theme-color 与 manifest 用暖纸色 canvas（用户决定 2026-10-09：浏览器工具栏、安装后的标题栏与界面一致，不是品牌蓝）
  const theme = html.match(/<meta name="theme-color" content="([^"]+)"/)?.[1];
  assert.equal(
    theme?.toLowerCase(),
    read("src/styles/tokens.css")
      .match(/--canvas:\s*(#[0-9a-f]+)/i)![1]
      .toLowerCase(),
  );
  const manifest = JSON.parse(read("public/site.webmanifest"));
  assert.equal(manifest.name, "Kumi");
  assert.equal(manifest.theme_color, theme);
  assert.equal(manifest.background_color, theme, "启动画面底色与 theme_color 一致");
  for (const icon of manifest.icons)
    assert.ok(existsSync(join(ROOT, "public", icon.src)), icon.src);
  assert.ok(
    manifest.icons.some((i: { purpose: string }) => i.purpose === "maskable"),
  );
});

test("栅格图：PNG 尺寸对、favicon.ico 含 16 / 32 / 48 三档", () => {
  const png = (p: string) => {
    const b = readFileSync(join(ROOT, p));
    assert.equal(b.subarray(1, 4).toString(), "PNG", p);
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  };
  assert.deepEqual(png("public/apple-touch-icon.png"), [180, 180]);
  assert.deepEqual(png("public/brand/icon-192.png"), [192, 192]);
  assert.deepEqual(png("public/brand/icon-512.png"), [512, 512]);
  assert.deepEqual(png("public/brand/icon-maskable-512.png"), [512, 512]);
  assert.deepEqual(png("public/brand/og-image.png"), [1200, 630]);
  const ico = readFileSync(join(ROOT, "public/favicon.ico"));
  assert.equal(ico.readUInt16LE(2), 1);
  const n = ico.readUInt16LE(4);
  assert.deepEqual(
    Array.from({ length: n }, (_, i) => ico.readUInt8(6 + 16 * i)),
    [16, 32, 48],
  );
});

test("生成的 SVG、几何模块、manifest、应用模板图标与源一致（改了几何 / 字标 / tokens 颜色后要 npm run gen:brand）", () => {
  execFileSync(
    process.execPath,
    [join(ROOT, "scripts/brand/gen-brand.mjs"), "--check"],
    { cwd: ROOT, stdio: "pipe" },
  );
});

test("旧占位清干净：没有 BrandMark、K 圆形标记、font-brand 字标；品牌标志只走 KumiMark / KumiLogo", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? walk(join(dir, e.name))
        : /\.(tsx?|css)$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  const bad: string[] = [];
  for (const f of walk(join(ROOT, "src"))) {
    const p = relative(ROOT, f);
    const s = readFileSync(f, "utf8");
    if (/\bBrandMark\b/.test(s)) bad.push(`${p}: BrandMark`);
    if (/font-brand/.test(s)) bad.push(`${p}: font-brand`);
    // 「Kumi」作为 JSX 文本的字标（以前是 <span className="font-brand …">Kumi</span>）
    if (/>\s*Kumi\s*</.test(s)) bad.push(`${p}: 文字字标 Kumi`);
    // 圆形里一个 K 字母的占位
    if (/>\s*K\s*</.test(s)) bad.push(`${p}: K 占位`);
  }
  assert.ok(
    !existsSync(join(ROOT, "src/app/Brand.tsx")),
    "src/app/Brand.tsx 已删除",
  );
  assert.deepEqual(bad, []);
  assert.doesNotMatch(read("src/styles/tokens.css"), /font-brand/);
  // 应用模板的默认图标是中性占位（用户决定 2026-10-09：不让每个应用都长成 Kumi），见 tests/app-icon.test.ts
  const icon = read(
    "server/engine/builtin-skills/app-creator/templates/vite-ts/public/icon.svg",
  );
  assert.match(icon, /data-kumi-placeholder/);
  assert.doesNotMatch(read("public/favicon.svg"), /#315ce8/i);
});
