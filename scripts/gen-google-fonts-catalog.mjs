#!/usr/bin/env node
// 重新生成 Google 字体目录快照 shared/fonts/googleFontsCatalog.json（设计 2026-11-19 §7「Google Fonts 目录快照（构建期生成）」；
// 编辑器的字体选择器、服务端写字体声明都读它，运行时不调 webfonts API）。
//
// 用法：GOOGLE_FONTS_API_KEY=… node scripts/gen-google-fonts-catalog.mjs
// 产物格式与 Ptengine frontend-base 的快照一致（shared/fonts/google.ts parseCatalog 读）：
//   { v: 2, generatedAt, source, fonts: [{ f: 家族名, c: 分类, w: 静态字重（升序）, i?: 1 有斜体, j?: 1 含日文子集, v?: [min, max] 字重轴 }] }
// 只收静态字重与 wght 轴区间（其余轴不收）。没有 key 时退出，不改快照。
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const key = process.env.GOOGLE_FONTS_API_KEY;
if (!key) {
  console.error("需要 GOOGLE_FONTS_API_KEY（Google Cloud 里启用 Web Fonts Developer API 后建的 key）；快照没有改");
  process.exit(1);
}
const res = await fetch(`https://www.googleapis.com/webfonts/v1/webfonts?key=${encodeURIComponent(key)}&capability=VF&sort=alpha`);
if (!res.ok) {
  console.error(`webfonts API 返回 ${res.status}：${(await res.text()).slice(0, 300)}`);
  process.exit(1);
}
const { items } = await res.json();
const fonts = items.map((it) => {
  const weights = [...new Set(it.variants.map((v) => (v === "regular" || v === "italic" ? 400 : Number.parseInt(v, 10))).filter((w) => w >= 100 && w <= 900 && w % 100 === 0))].sort((a, b) => a - b);
  const axis = (it.axes ?? []).find((a) => a.tag === "wght");
  return {
    f: it.family,
    c: it.category,
    w: weights.length ? weights : [400],
    ...(it.variants.some((v) => v.includes("italic")) ? { i: 1 } : {}),
    ...(it.subsets?.includes("japanese") ? { j: 1 } : {}),
    ...(axis ? { v: [axis.start, axis.end] } : {}),
  };
});
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "shared", "fonts", "googleFontsCatalog.json");
writeFileSync(out, JSON.stringify({ v: 2, generatedAt: new Date().toISOString().slice(0, 10), source: "Google Web Fonts Developer API", fonts }));
console.log(`已生成 ${out}（${fonts.length} 个家族）`);
