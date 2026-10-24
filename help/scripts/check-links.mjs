// 死链检查：扫 dist/ 里所有 HTML 的站内链接（href / src）和 Markdown 版里的站内链接，确认目标文件存在；
// 页内锚点（#xxx）也检查目标页里有没有这个 id。外部链接不检查。有死链时退出码 1。
// 用法：npm run build（会自动跑）或 node scripts/check-links.mjs [dist 目录]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = resolve(process.argv[2] || fileURLToPath(new URL("../dist", import.meta.url)));
if (!existsSync(DIST)) {
  console.error(`找不到 ${DIST}：先 astro build`);
  process.exit(1);
}
const SITE = (process.env.HELP_SITE_URL || "https://help.kumi.example.com").replace(/\/+$/, "");

const files = [];
const walk = (d) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(DIST);

/** 站内路径 → dist 里的文件；找不到返回 null */
function target(pathname) {
  let p = decodeURIComponent(pathname);
  if (p.endsWith("/")) p += "index.html";
  const f = join(DIST, p);
  if (existsSync(f) && statSync(f).isFile()) return f;
  if (existsSync(join(f, "index.html"))) return join(f, "index.html");
  return null;
}

const idsCache = new Map();
function idsOf(file) {
  if (!idsCache.has(file)) idsCache.set(file, new Set([...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  return idsCache.get(file);
}

const broken = [];
let checked = 0;
for (const file of files) {
  const isHtml = file.endsWith(".html");
  const isMd = file.endsWith(".md") || file.endsWith(".txt");
  // 404 页由托管平台在任意地址上返回，它头部的 canonical / hreflang 指向不存在的 /404/，不算死链
  if ((!isHtml && !isMd) || relative(DIST, file) === "404.html") continue;
  const text = readFileSync(file, "utf8");
  const refs = isHtml
    ? [...text.matchAll(/\s(?:href|src)="([^"]+)"/g)].map((m) => m[1])
    : [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
  const from = "/" + relative(DIST, file);
  for (const raw of refs) {
    let ref = raw.replaceAll("&amp;", "&");
    if (ref.startsWith(SITE)) ref = ref.slice(SITE.length) || "/";
    if (/^(https?:|mailto:|tel:|data:|javascript:|\/\/)/.test(ref)) continue;
    if (ref.startsWith("#") && isHtml) {
      if (ref.length > 1 && ref !== "#_top" && !idsOf(file).has(decodeURIComponent(ref.slice(1)))) broken.push(`${from} → ${raw}（页内锚点不存在）`);
      checked++;
      continue;
    }
    const url = new URL(ref, "https://x" + from);
    const t = target(url.pathname);
    checked++;
    if (!t) broken.push(`${from} → ${raw}`);
    else if (url.hash.length > 1 && t.endsWith(".html") && !idsOf(t).has(decodeURIComponent(url.hash.slice(1)))) broken.push(`${from} → ${raw}（锚点不存在）`);
  }
}

if (broken.length) {
  console.error(`死链 ${broken.length} 个：\n  ${[...new Set(broken)].join("\n  ")}`);
  process.exit(1);
}
console.log(`链接检查通过：${files.filter((f) => f.endsWith(".html")).length} 个页面，${checked} 个站内链接`);
