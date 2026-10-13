// 落地页自查：起一个临时静态服务（随机端口），用 Playwright 按宽度截全页图，并量几何。
// 用法：node site/src/shoot.mjs [输出目录，默认 /tmp/kumi-landing/shots]
// 检查项：页面没有横向滚动；没有元素超出视口右边；图片都加载出来；标题与按钮的文字没有被裁掉。
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { extname, join, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.argv[2] || "/tmp/kumi-landing-v3/shots";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };
const RUNS = [
  ["index.html", "zh", [1440, 1024, 420]],
  ["en.html", "en", [1440, 420]],
  ["ja.html", "ja", [1440, 420]],
  ["how.html", "how-zh", [1440, 420]],
  ["how-en.html", "how-en", [1440, 420]],
  ["how-ja.html", "how-ja", [1440, 420]],
];

const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "") || "index.html";
  try {
    const body = await readFile(join(SITE, path));
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const report = [];
let failed = false;
for (const [file, lang, widths] of RUNS) {
  for (const width of widths) {
    // 静态截图用「减少动态」：动画停在最后一帧（录屏见 record.mjs）
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
    await page.goto(`${base}/${file}`, { waitUntil: "networkidle" });
    // 懒加载的图片：自查时改成立即加载，等全部解码完
    await page.evaluate(() => Promise.all([...document.images].map((i) => { i.loading = "eager"; return i.decode().catch(() => {}); })));
    await page.waitForLoadState("networkidle");
    const geo = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const overflowX = document.documentElement.scrollWidth - vw;
      const outside = [];
      for (const el of document.querySelectorAll("body *")) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > vw + 0.5 || r.left < -0.5) && !el.closest(".skip")) outside.push(`${el.tagName.toLowerCase()}.${el.className} ${Math.round(r.left)}–${Math.round(r.right)}`);
      }
      const brokenImages = [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src);
      const clipped = [...document.querySelectorAll("h1,h2,h3,.btn,.langs a,.price-num,.badge,.tk-btn,.chip,.opt,.pp")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent.trim().slice(0, 40));
      // 相邻的图文块不能重叠
      const blocks = [...document.querySelectorAll(".feature-text, .shot, .card, .plan, .case, .aido li, .human li, .demo, .hero-text, .tk")].map((el) => el.getBoundingClientRect());
      let overlaps = 0;
      for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
        const a = blocks[i], b = blocks[j];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps++;
      }
      return { vw, overflowX, outside: outside.slice(0, 10), brokenImages, clipped, overlaps, height: document.body.scrollHeight };
    });
    // Chrome 一次最多截 16384px 高；更长的页面分段截（-p1、-p2…），避免后半段重复成前面的内容
    const name = `${lang}-${width}.png`;
    const SEG = 12000;
    if (geo.height <= 16000) await page.screenshot({ path: join(OUT, name), fullPage: true });
    else
      for (let y = 0, i = 1; y < geo.height; y += SEG, i++)
        await page.screenshot({ path: join(OUT, name.replace(".png", `-p${i}.png`)), fullPage: true, clip: { x: 0, y, width, height: Math.min(SEG, geo.height - y) } });
    const ok = geo.overflowX <= 0 && !geo.outside.length && !geo.brokenImages.length && !geo.clipped.length && !geo.overlaps;
    if (!ok) failed = true;
    report.push({ file, lang, width, shot: join(OUT, name), ok, ...geo });
    console.log(`${ok ? "通过" : "有问题"}  ${name}  高 ${geo.height}  横向溢出 ${geo.overflowX}  超出 ${geo.outside.length}  坏图 ${geo.brokenImages.length}  裁字 ${geo.clipped.length}  重叠 ${geo.overlaps}`);
    await page.close();
  }
}
await writeFile(join(OUT, "report.json"), JSON.stringify(report, null, 2));
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
