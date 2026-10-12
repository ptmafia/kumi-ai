// 录首页动画的逐帧截图（首屏演示、四件事时间轴、闭环图、三个场景、对比），并在每一帧检查有没有横向溢出。
// 用法：node site/src/record.mjs [输出目录，默认 /tmp/kumi-landing-v3/rec]
// 帧存成 <页>-<宽>-<块>/0001.png…；拼 GIF：python3 site/src/frames2gif.py <目录>
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.argv[2] || "/tmp/kumi-landing-v3/rec";
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "") || "index.html";
  try {
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }).end(await readFile(join(SITE, path)));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: CHROME, headless: true });

const BLOCKS = [
  ["hero", ".demo", 15000],
  ["duty", ".track", 10000],
  ["loop", ".loopfig", 12500],
  ["cases", ".case-list", 6000],
  ["vs", ".vs", 5000],
];
const RUNS = [
  ["index.html", "zh", [1440, 420]],
  ["en.html", "en", [420]],
  ["ja.html", "ja", [420]],
];
let bad = 0;
for (const [file, lang, widths] of RUNS) {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
    await page.goto(`${base}/${file}`, { waitUntil: "networkidle" });
    for (const [name, sel, ms] of BLOCKS) {
      if (lang !== "zh" && name !== "hero" && name !== "loop") continue;
      const dir = join(OUT, `${lang}-${width}-${name}`);
      await mkdir(dir, { recursive: true });
      const el = page.locator(sel).first();
      await el.scrollIntoViewIfNeeded();
      await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: "center" }), sel);
      const t0 = Date.now();
      let i = 0;
      let maxOverflow = 0;
      while (Date.now() - t0 < ms) {
        i++;
        await el.screenshot({ path: join(dir, String(i).padStart(4, "0") + ".png") });
        maxOverflow = Math.max(maxOverflow, await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
        await page.waitForTimeout(250);
      }
      if (maxOverflow > 0) bad++;
      console.log(`${maxOverflow > 0 ? "有问题" : "通过"}  ${lang}-${width}-${name}  ${i} 帧  横向溢出最大 ${maxOverflow}`);
    }
    await page.close();
  }
}
// 减少动态：应该停在最后一帧
for (const width of [1440, 420]) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await page.goto(`${base}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  const running = await page.evaluate(() => document.querySelectorAll(".run").length);
  await page.locator(".hero").screenshot({ path: join(OUT, `reduced-${width}-hero.png`) });
  console.log(`${running ? "有问题" : "通过"}  减少动态 ${width}：播放中的动画 ${running} 个`);
  if (running) bad++;
  await page.close();
}
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
