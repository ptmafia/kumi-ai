// 三种语言的界面走查：每种语言用新的数据目录启动生产构建，用对应语言的浏览器注册、走一遍主要页面并截图；
// 英文界面里不应残留中文（汉字）。用法：npm run build && node scripts/i18n-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、I18N_WALK_OUT（默认 /tmp/kumi-i18n-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.I18N_WALK_OUT || join("/tmp/kumi-i18n-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const PAGES = [
  ["home", "/#/"],
  ["agents", "/#/agents"],
  ["connections-tools", "/#/connections/tools"],
  ["connections-skills", "/#/connections/skills"],
  ["connections-memory", "/#/connections/memory"],
  ["assets", "/#/assets"],
  ["ontology", "/#/ontology"],
  ["ontology-core", "/#/ontology/core"],
  ["apps", "/#/apps"],
  ["settings-models", "/#/settings/models"],
  ["settings-members", "/#/settings/members"],
  ["settings-api-keys", "/#/settings/api-keys"],
  ["settings-sandbox", "/#/settings/sandbox"],
  ["settings-audit", "/#/settings/audit"],
  ["settings-data", "/#/settings/data"],
];
// 用户自己的内容（工作空间名、会话里 Agent 的回复）不在检查范围：只看界面外壳
const HAN = /[一-鿿]/;

const freePort = async () => {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
};

const problems = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  for (const [lang, tag] of [["en", "en-US"], ["ja", "ja-JP"], ["zh", "zh-CN"]]) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dataDir = mkdtempSync(join(tmpdir(), `kumi-i18n-${lang}-`));
    const server = spawn(process.execPath, ["dist/server.js", "--production"], {
      env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0" }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    server.stdout.on("data", (d) => (logs += d));
    server.stderr.on("data", (d) => (logs += d));
    for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: tag });
    page.on("pageerror", (e) => problems.push(`[${lang}] 页面错误：${e}`));
    try {
      await page.goto(base);
      await page.screenshot({ path: join(out, `${lang}-00-setup.png`) });
      await page.locator("input").first().fill(lang === "zh" ? "走查员" : lang === "ja" ? "テスター" : "Tester");
      await page.locator('input[type="email"]').fill(`walk-${lang}@example.com`);
      await page.locator('input[type="password"]').fill("walkthrough-pass-1");
      await page.locator('button[type="submit"]').click();
      await page.waitForURL(/#\//, { timeout: 15000 });
      await page.waitForTimeout(1500);
      for (const [name, path] of PAGES) {
        await page.goto(base + path);
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(out, `${lang}-${name}.png`) });
        if (lang === "ja") {
          // 日文按词组断行要覆盖所有说明文字（div、span 里的也算），否则会断成「バージョンと / して」；显式 break-all 的除外
          const loose = await page.evaluate(() => {
            const found = [];
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const el = n.parentElement;
              if (!el || !el.offsetParent || !/[ぁ-ヿ]/.test(n.textContent)) continue;
              const wb = getComputedStyle(el).wordBreak;
              if (wb !== "auto-phrase" && wb !== "break-all") found.push(`${el.tagName.toLowerCase()}「${n.textContent.trim().slice(0, 20)}」word-break=${wb}`);
            }
            return found;
          });
          for (const s of loose.slice(0, 5)) problems.push(`[ja ${name}] ${s}`);
        }
        if (lang === "en") {
          // 侧栏里的会话名、工作空间名是用户内容；其余可见文字里不能有汉字
          const leftovers = await page.evaluate((re) => {
            const rx = new RegExp(re);
            const skip = (el) => el.closest("[data-user-content], nav[aria-label='最近会话'], [aria-label='Recent conversations']");
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            const found = [];
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const el = n.parentElement;
              if (!el || skip(el) || !el.offsetParent) continue;
              const s = n.textContent.trim();
              if (s && rx.test(s)) found.push(s.slice(0, 60));
            }
            for (const el of document.querySelectorAll("[placeholder],[aria-label],[title]"))
              for (const a of ["placeholder", "aria-label", "title"]) {
                const v = el.getAttribute(a);
                if (v && rx.test(v) && !skip(el)) found.push(`${a}=${v.slice(0, 60)}`);
              }
            return [...new Set(found)];
          }, HAN.source);
          for (const s of leftovers) problems.push(`[en ${name}] ${s}`);
        }
      }
      // 会话页：发一条消息（演示模式），看会话界面
      await page.goto(base + "/#/");
      const composer = page.locator("textarea").first();
      await composer.fill(lang === "ja" ? "こんにちは" : lang === "en" ? "Hello" : "你好");
      await composer.press("Enter");
      await page.waitForURL(/#\/c\//, { timeout: 15000 });
      await page.waitForTimeout(4000);
      await page.screenshot({ path: join(out, `${lang}-chat.png`) });
      // 错误信息按语言：访问不存在的会话
      const err = await page.evaluate(async () => {
        const r = await fetch("/api/sessions/none", { headers: { "x-workspace-id": localStorage.getItem("kumi-workspace") || "", "x-locale": document.documentElement.lang.slice(0, 2) } });
        return (await r.json()).error;
      });
      if (lang === "en" && HAN.test(err)) problems.push(`[en] 接口错误仍是中文：${err}`);
      console.log(`[${lang}] 接口错误：${err}`);
    } catch (e) {
      problems.push(`[${lang}] ${e.message}`);
      await page.screenshot({ path: join(out, `${lang}-failed.png`) }).catch(() => {});
    } finally {
      await page.close();
      server.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
console.log("截图：" + out);
if (problems.length) {
  console.log("问题：\n" + problems.map((p) => " - " + p).join("\n"));
  process.exitCode = 1;
} else console.log("三种语言走查通过");
