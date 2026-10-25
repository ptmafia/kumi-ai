// 覆盖检查（帮助站第二版蓝图 §5.5，和死链检查同级）：对照 src/generated/coverage.json（help/coverage.yaml 经主项目 npm run gen:help-ref 生成）
// 与构建出的 dist/agent/pages.json（每页的 frontmatter），检查：
//   1. 每个能力（excluded 除外）至少有一篇页面；
//   2. coverage.yaml 列出的每个页面都在 nav.mjs 里（中文有这一页）；
//   3. 这些页面 frontmatter 的 capabilities 里有这个能力 ID；
//   4. 页面 frontmatter 里写的能力 ID 都在 coverage.yaml 里（防止写错 ID）。
// 还在「待写」的页面只提示、不算失败；验收时加 --strict（或 HELP_COVERAGE_STRICT=1），有待写页面就失败。
// 用法：npm run build（会自动跑）或 node scripts/check-coverage.mjs [--strict]
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ALL_SLUGS } from "../src/nav.mjs";

const strict = process.argv.includes("--strict") || process.env.HELP_COVERAGE_STRICT === "1";
const pagesFile = fileURLToPath(new URL("../dist/agent/pages.json", import.meta.url));
if (!existsSync(pagesFile)) {
  console.error("找不到 dist/agent/pages.json：先 astro build");
  process.exit(1);
}
const cov = JSON.parse(readFileSync(fileURLToPath(new URL("../src/generated/coverage.json", import.meta.url)), "utf8"));
const zh = new Map(JSON.parse(readFileSync(pagesFile, "utf8")).pages.filter((p) => p.lang === "zh").map((p) => [p.slug, p]));
const nav = new Set(ALL_SLUGS);

const errors = [];
const ids = new Set();
for (const c of cov.capabilities) {
  ids.add(c.id);
  if (c.excluded) continue;
  const pages = [...new Set([...(c.concept ?? []), ...(c.how_to ?? []), ...(c.reference ?? []), ...(c.troubleshooting ?? [])])];
  if (!pages.length) errors.push(`${c.id}「${c.name}」没有任何页面`);
  for (const slug of pages) {
    if (!nav.has(slug)) errors.push(`${c.id}：页面 ${slug} 不在 nav.mjs 里`);
    const p = zh.get(slug);
    if (!p) errors.push(`${c.id}：页面 ${slug} 不存在（help/src/content/docs/zh/${slug}.md）`);
    else if (!p.capabilities.includes(c.id)) errors.push(`${c.id}：页面 ${slug} 的 frontmatter capabilities 里没有 ${c.id}`);
  }
}
for (const p of zh.values()) for (const id of p.capabilities) if (!ids.has(id)) errors.push(`页面 ${p.slug || "首页"} 的 capabilities 里有 coverage.yaml 没有的 ${id}`);

const placeholders = [...zh.values()].filter((p) => p.placeholder).map((p) => p.slug);
if (placeholders.length) {
  const msg = `还有 ${placeholders.length} 篇待写页面`;
  if (strict) errors.push(`${msg}：${placeholders.join("、")}`);
  else console.warn(`覆盖检查提示：${msg}（验收时用 --strict）`);
}
if (errors.length) {
  console.error(`覆盖检查没通过（${errors.length} 处）：\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
const active = cov.capabilities.filter((c) => !c.excluded).length;
console.log(`覆盖检查通过：${active} 个能力，${zh.size} 篇中文页面`);
