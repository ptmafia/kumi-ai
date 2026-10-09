#!/usr/bin/env node
// 生成 Kumi 的标志素材（docs/brand.md「文件清单」）。几何在 ./geometry.mjs，字标轮廓在 ./wordmark.json，颜色取自 src/styles/tokens.css。
//   npm run gen:brand           重新生成全部 SVG、PNG、favicon.ico、site.webmanifest 与组件用的几何模块
//   npm run gen:brand -- --check 只检查 SVG / 几何模块 / manifest 是否与源一致（tests/brand.test.ts 也会检查）
// 栅格图（PNG、ICO）用本机 Chrome（playwright-core，开发依赖）渲染；CHROME_PATH 可指定浏览器。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { placeSymbol, SYMBOL } from "./geometry.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const at = (p) => join(ROOT, p);
const WORD = JSON.parse(
  readFileSync(new URL("./wordmark.json", import.meta.url), "utf8"),
);

/** tokens.css 里的颜色（--brand-*、--logo-*、--canvas），var() 引用就地展开 */
export function readTokens(
  css = readFileSync(at("src/styles/tokens.css"), "utf8"),
) {
  const raw = Object.fromEntries(
    [...css.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map(([, n, v]) => [
      n.slice(2),
      v.trim(),
    ]),
  );
  const resolve = (v) =>
    v.replace(/var\(--([\w-]+)\)/g, (_, n) => resolve(raw[n]));
  return new Proxy(raw, {
    get: (o, k) => (k in o ? resolve(o[k]) : undefined),
  });
}
const T = readTokens();
const C = {
  dot: [T["logo-dot-from"], T["logo-dot-to"]],
  dotLight: [T["logo-dot-light-from"], T["logo-dot-light-to"]],
  arcs: [1, 2, 3].map((i) => [T[`logo-arc-${i}-from`], T[`logo-arc-${i}-to`]]),
  wDot: [T["logo-white-dot-from"], T["logo-white-dot-to"]],
  wDotLight: [T["logo-white-dot-light-from"], T["logo-white-dot-light-to"]],
  wArc: [T["logo-white-arc-from"], T["logo-white-arc-to"]],
  tile: [T["logo-tile-from"], T["logo-tile-to"]],
  ink: T["brand-ink"],
  canvas: T["canvas"],
  neutralBg: T["neutral-bg"],
  neutralFg: T["neutral-fg"],
  brand600: T["brand-600"],
  brand100: T["brand-100"],
};

/** 标志放在 240×240 的正方形里（外框居中、长边贴边） */
export const S = placeSymbol(240, 0);
/** 小尺寸（favicon）：空隙加宽，16px 下也看得出三个圆点和三段弧 */
const SF = placeSymbol(240, 0, { ...SYMBOL, gap: 17 });

// 组合版式（按品牌图量出来的比例，单位 = 标志的墨迹高度 H）
export const LOCKUP = {
  /** 横版：字标 K 的高度（含衬线）/ H、标志与字标的间距 / H；K 的竖向中心与标志中心对齐 */
  horizontal: { capRatio: 0.652, gapRatio: 0.262 },
  /** 竖版（单色）：字标 K 高 / H、上下间距 / H，水平居中。品牌图里竖版字标 K 高约 0.44H，但那里的字形更窄；按字标总宽（≈ 1.4H）对齐取 0.41 */
  stacked: { capRatio: 0.41, gapRatio: 0.074 },
};
const K_HEIGHT = 1380; // 字标里 K 的高度（字体单位，含衬线）
const r2 = (v) => Math.round(v * 100) / 100;

// ---------- SVG 片段 ----------
const lin = (
  id,
  [a, b],
  { x1 = 0.35, y1 = 0, x2 = 0.65, y2 = 1, user = false } = {},
) =>
  `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"${user ? ' gradientUnits="userSpaceOnUse"' : ""}><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;

/** 标志本体；variant：color | mono | white | flat-white（favicon：无渐变）。tx/ty/scale 把 240 方框放到目标位置 */
function symbolMarkup(
  variant,
  { tx = 0, ty = 0, scale = 1, geom = S, prefix = "k" } = {},
) {
  const defs = [];
  let dotFill;
  let arcFill;
  if (variant === "color" || variant === "white") {
    const w = variant === "white";
    defs.push(
      lin(`${prefix}-d`, w ? C.wDot : C.dot),
      lin(`${prefix}-dl`, w ? C.wDotLight : C.dotLight),
    );
    geom.arcs.forEach((a, i) =>
      defs.push(
        lin(`${prefix}-a${i}`, w ? C.wArc : C.arcs[i], {
          ...(w ? { x1: 0, y1: 0, x2: 0, y2: 240 } : a.grad),
          user: true,
        }),
      ),
    );
    dotFill = (i) => `url(#${prefix}-${i === 1 ? "dl" : "d"})`;
    arcFill = (i) => `url(#${prefix}-a${i})`;
  } else if (variant === "flat-white") {
    dotFill = () => C.wDot[0];
    arcFill = () => C.wArc[0];
  } else {
    dotFill = () => "currentColor";
    arcFill = () => "currentColor";
  }
  const body =
    geom.dots
      .map(
        (d, i) =>
          `<circle cx="${d.cx}" cy="${d.cy}" r="${d.r}" fill="${dotFill(i)}"/>`,
      )
      .join("") +
    geom.arcs.map((a, i) => `<path d="${a.d}" fill="${arcFill(i)}"/>`).join("");
  const tf =
    tx || ty || scale !== 1
      ? ` transform="translate(${r2(tx)} ${r2(ty)})${scale !== 1 ? ` scale(${r2(scale * 10000) / 10000})` : ""}"`
      : "";
  return { defs: defs.join(""), body: `<g${tf}>${body}</g>` };
}

function wordMarkup(fill, { x, baseline, kHeight }) {
  const s = kHeight / K_HEIGHT;
  return `<path transform="translate(${r2(x - WORD.bbox[0] * s)} ${r2(baseline)}) scale(${r2(s * 1e5) / 1e5})" fill="${fill}" d="${WORD.d}"/>`;
}

const svg = (vb, inner, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${extra}>${inner}</svg>\n`;
const withDefs = (parts, rest) =>
  (parts.defs ? `<defs>${parts.defs}</defs>` : "") + rest;

function symbolSvg(variant) {
  const m = symbolMarkup(variant);
  return svg("0 0 240 240", withDefs(m, m.body), ' fill="none"');
}

/** 应用图标：圆角方块（iOS 比例：圆角 = 边长 × 22.5%）+ 浅色标志；fullBleed 时不切圆角（apple-touch / maskable 由系统加遮罩） */
function appIconSvg({
  size = 512,
  symbolRatio = 0.64,
  fullBleed = false,
  flat = false,
  geom = S,
} = {}) {
  const k = (size * symbolRatio) / 240;
  const off = (size - 240 * k) / 2;
  const m = symbolMarkup(flat ? "flat-white" : "white", {
    tx: off,
    ty: off,
    scale: k,
    geom,
    prefix: "w",
  });
  const tile = `<rect width="${size}" height="${size}"${fullBleed ? "" : ` rx="${r2(size * 0.225)}"`} fill="url(#tile)"/>`;
  const defs = lin("tile", C.tile, { x1: 0, y1: 0, x2: 1, y2: 1 }) + m.defs;
  return svg(`0 0 ${size} ${size}`, `<defs>${defs}</defs>${tile}${m.body}`);
}

/** 应用模板的中性占位图标：米灰圆角方块 + 窗口线框（lucide app-window 的形） */
function placeholderIconSvg() {
  return svg(
    "0 0 64 64",
    `<rect width="64" height="64" rx="14" fill="${C.neutralBg}"/>` +
      `<g fill="none" stroke="${C.neutralFg}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">` +
      `<rect x="15" y="18" width="34" height="28" rx="4"/><path d="M15 26h34"/><path d="M21 22h.01M26 22h.01"/></g>`,
    ' data-kumi-placeholder="true"',
  );
}

/** 横版：标志 + 字标 */
function logoSvg(variant) {
  const H = S.inkHeight;
  const symInkX = (240 - S.inkWidth) / 2; // 标志在 240 方框里的墨迹左边
  const kH = LOCKUP.horizontal.capRatio * H;
  const s = kH / K_HEIGHT;
  const wordW = (WORD.bbox[2] - WORD.bbox[0]) * s;
  const x = S.inkWidth + LOCKUP.horizontal.gapRatio * H;
  const baseline = 120 + kH / 2; // K 的竖向中心对齐标志中心
  const m = symbolMarkup(variant, { tx: -symInkX });
  const fill =
    variant === "color"
      ? C.ink
      : variant === "white"
        ? C.wDot[0]
        : "currentColor";
  return svg(
    `0 0 ${r2(x + wordW)} 240`,
    withDefs(m, m.body + wordMarkup(fill, { x, baseline, kHeight: kH })),
    ' fill="none"',
  );
}

/** 竖版：标志在上、字标在下，水平居中 */
function logoStackedSvg(variant) {
  const H = S.inkHeight;
  const kH = LOCKUP.stacked.capRatio * H;
  const s = kH / K_HEIGHT;
  const wordW = (WORD.bbox[2] - WORD.bbox[0]) * s;
  const W = Math.max(wordW, S.inkWidth);
  const baseline = 240 + LOCKUP.stacked.gapRatio * H + kH;
  const m = symbolMarkup(variant, { tx: (W - 240) / 2 });
  const fill =
    variant === "color"
      ? C.ink
      : variant === "white"
        ? C.wDot[0]
        : "currentColor";
  const height = baseline + WORD.bbox[3] * s;
  return svg(
    `0 0 ${r2(W)} ${r2(height)}`,
    withDefs(
      m,
      m.body + wordMarkup(fill, { x: (W - wordW) / 2, baseline, kHeight: kH }),
    ),
    ' fill="none"',
  );
}

/** 1200×630 分享卡片：纸色底 + 居中横版标志 */
function ogSvg() {
  const logo = logoSvg("color");
  const [, , w, h] = logo
    .match(/viewBox="([^"]+)"/)[1]
    .split(" ")
    .map(Number);
  const scale = 150 / h;
  const inner = logo.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\n$/, "");
  return svg(
    "0 0 1200 630",
    `<rect width="1200" height="630" fill="${C.canvas}"/><g transform="translate(${r2((1200 - w * scale) / 2)} ${r2((630 - h * scale) / 2)}) scale(${r2(scale * 1e4) / 1e4})">${inner}</g>`,
  );
}

// ---------- 组件用的几何（src 里不能有色值：颜色由组件从 tokens 的 CSS 变量取） ----------
function geometryModule() {
  const H = S.inkHeight;
  const geo = {
    viewBox: 240,
    inkWidth: r2(S.inkWidth),
    inkHeight: r2(H),
    dots: S.dots.map((d) => ({ cx: +d.cx, cy: +d.cy, r: +d.r })),
    arcs: S.arcs.map((a) => ({
      d: a.d,
      grad: { x1: +a.grad.x1, y1: +a.grad.y1, x2: +a.grad.x2, y2: +a.grad.y2 },
    })),
  };
  const word = { d: WORD.d, bbox: WORD.bbox, kHeight: K_HEIGHT };
  return (
    "// 由 scripts/brand/gen-brand.mjs 生成，不要手改（npm run gen:brand）。几何见 scripts/brand/geometry.mjs，字标轮廓见 scripts/brand/wordmark.json。\n" +
    `export const SYMBOL_GEOMETRY = ${JSON.stringify(geo, null, 2)} as const;\n\n` +
    `/** 字标「Kumi」的轮廓（${WORD.font}，SIL OFL 1.1），字体单位，基线 y = 0 */\n` +
    `export const WORDMARK = ${JSON.stringify(word, null, 2)} as const;\n\n` +
    `export const LOCKUP = ${JSON.stringify(LOCKUP, null, 2)} as const;\n`
  );
}

function manifest() {
  return (
    JSON.stringify(
      {
        name: "Kumi",
        short_name: "Kumi",
        start_url: "/",
        display: "standalone",
        // 暖纸色（用户决定 2026-10-09）：工具栏、安装后的标题栏与启动画面和界面一致
        theme_color: C.canvas,
        background_color: C.canvas,
        icons: [
          {
            src: "/brand/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/brand/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/brand/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/brand/app-icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
        ],
      },
      null,
      2,
    ) + "\n"
  );
}

export const TEXT_OUTPUTS = {
  "public/brand/symbol.svg": () => symbolSvg("color"),
  "public/brand/symbol-mono.svg": () => symbolSvg("mono"),
  "public/brand/symbol-white.svg": () => symbolSvg("white"),
  "public/brand/app-icon.svg": () => appIconSvg(),
  "public/brand/logo.svg": () => logoSvg("color"),
  "public/brand/logo-white.svg": () => logoSvg("white"),
  "public/brand/logo-mono.svg": () => logoStackedSvg("mono"),
  "public/brand/logo-stacked.svg": () => logoStackedSvg("color"),
  "public/brand/favicon.svg": () =>
    appIconSvg({ size: 64, symbolRatio: 0.74, flat: true, geom: SF }),
  "public/favicon.svg": () =>
    appIconSvg({ size: 64, symbolRatio: 0.74, flat: true, geom: SF }),
  "public/site.webmanifest": manifest,
  // 应用模板的默认图标：中性占位（不是 Kumi 标志，用户决定 2026-10-09）。发布时认出 data-kumi-placeholder 就不当成应用图标，
  // Kumi 画「名字首字 + 底色」（shared/app-icon.ts）；应用单独打开时浏览器标签页显示这个占位
  "server/engine/builtin-skills/app-creator/templates/vite-ts/public/icon.svg":
    placeholderIconSvg,
  "src/components/brand/kumi-logo.generated.ts": geometryModule,
};

// 栅格图：[输出路径, SVG, 宽, 高]
const RASTER = () => [
  [
    "public/apple-touch-icon.png",
    appIconSvg({ size: 180, symbolRatio: 0.62, fullBleed: true }),
    180,
    180,
  ],
  ["public/brand/icon-192.png", appIconSvg({ size: 192 }), 192, 192],
  ["public/brand/icon-512.png", appIconSvg({ size: 512 }), 512, 512],
  [
    "public/brand/icon-maskable-512.png",
    appIconSvg({ size: 512, symbolRatio: 0.5, fullBleed: true }),
    512,
    512,
  ],
  ["public/brand/og-image.png", ogSvg(), 1200, 630],
];
const ICO_SIZES = [16, 32, 48];

/** 多尺寸 PNG 拼成 .ico（PNG 内嵌格式，Vista 起的 Windows 与所有现代浏览器都认） */
export function buildIco(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

async function rasterize(jobs) {
  const { chromium } = await import("playwright-core");
  const exe =
    process.env.CHROME_PATH ||
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(exe))
    throw new Error(`找不到浏览器：${exe}（用 CHROME_PATH 指定）`);
  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
  });
  try {
    const out = [];
    for (const [file, src, w, h] of jobs) {
      const page = await browser.newPage({
        viewport: { width: w, height: h },
        deviceScaleFactor: 1,
      });
      const url =
        "data:image/svg+xml;base64," + Buffer.from(src).toString("base64");
      await page.setContent(
        `<html><body style="margin:0;background:transparent"><img src="${url}" width="${w}" height="${h}" style="display:block"></body></html>`,
      );
      await page.waitForFunction(() => document.images[0]?.complete);
      out.push([
        file,
        await page.screenshot({
          omitBackground: true,
          clip: { x: 0, y: 0, width: w, height: h },
        }),
      ]);
      await page.close();
    }
    return out;
  } finally {
    await browser.close();
  }
}

const isMain =
  process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isMain) {
  const check = process.argv.includes("--check");
  const stale = [];
  for (const [p, make] of Object.entries(TEXT_OUTPUTS)) {
    const content = make();
    if (check) {
      if (!existsSync(at(p)) || readFileSync(at(p), "utf8") !== content)
        stale.push(p);
    } else {
      mkdirSync(dirname(at(p)), { recursive: true });
      writeFileSync(at(p), content);
    }
  }
  if (check) {
    if (stale.length) {
      console.error(
        "品牌素材与源不一致，请运行 npm run gen:brand：\n  " +
          stale.join("\n  "),
      );
      process.exit(1);
    }
  } else {
    const favicon = TEXT_OUTPUTS["public/favicon.svg"]();
    const shots = await rasterize([
      ...RASTER(),
      ...ICO_SIZES.map((n) => [`ico-${n}`, favicon, n, n]),
    ]);
    const ico = [];
    for (const [file, data] of shots) {
      if (file.startsWith("ico-"))
        ico.push({ size: Number(file.slice(4)), data });
      else writeFileSync(at(file), data);
    }
    writeFileSync(at("public/favicon.ico"), buildIco(ico));
    console.log(
      "已生成：",
      [
        ...Object.keys(TEXT_OUTPUTS),
        ...RASTER().map((r) => r[0]),
        "public/favicon.ico",
      ].join("\n  "),
    );
  }
}
