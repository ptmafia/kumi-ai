// ui 组（⌘K / 侧栏 / 深链、个性化与记忆、模型连接、设置各页）的浏览器公用：
// 用 plib 的 Client 登录后把 cookie 注进 Playwright；收集 console error / pageerror / 4xx-5xx 作为失败信号；420 宽量几何。
import { chromium } from "playwright-core";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { WS, sleep, PROOT } from "./plib.mjs";

export const SHOTS = `${PROOT}/shots/ui`;
mkdirSync(SHOTS, { recursive: true });
export const JSONL = process.env.UI_JSONL || `${PROOT}/runs-ui.jsonl`;
export const W_DESK = { width: 1280, height: 800 };
export const W_NARROW = { width: 420, height: 860 };

function chromePath() {
  const c = join(homedir(), "Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
  if (existsSync(c)) return c;
  const c2 = join(homedir(), "Library/Caches/ms-playwright/chromium-1234/chrome-mac/Chromium.app/Contents/MacOS/Chromium");
  if (existsSync(c2)) return c2;
  return undefined;
}

let browser = null;
export async function getBrowser() {
  if (!browser) browser = await chromium.launch({ headless: true, executablePath: chromePath() });
  return browser;
}
export async function closeBrowser() { if (browser) { await browser.close().catch(() => {}); browser = null; } }

/** 一个已登录的页面：client 是 plib 的 Client（已 login）；viewport；返回 { page, ctx, errs, reset() } */
export async function openPage(client, viewport = W_DESK, { locale = "zh-CN" } = {}) {
  const b = await getBrowser();
  const ctx = await b.newContext({ viewport, locale, acceptDownloads: true });
  const [name, ...rest] = client.cookie.split("=");
  await ctx.addCookies([{ name, value: rest.join("="), url: client.base }]);
  await ctx.addInitScript((ws) => { try { localStorage.setItem("kumi-workspace", ws); localStorage.setItem("kumi-locale", "zh"); } catch {} }, client.workspace || WS);
  const page = await ctx.newPage();
  const errs = [];
  page.on("console", (m) => { if (m.type() === "error") errs.push(`console: ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (e) => errs.push(`pageerror: ${String(e?.message ?? e).slice(0, 300)}`));
  page.on("response", (r) => { const s = r.status(); if (s >= 400) errs.push(`http ${s} ${r.request().method()} ${r.url().replace(client.base, "")}`); });
  page.on("requestfailed", (r) => { const f = r.failure()?.errorText ?? ""; if (!/ERR_ABORTED/.test(f)) errs.push(`reqfail ${r.method()} ${r.url().replace(client.base, "")} ${f}`); });
  return { page, ctx, errs, reset: () => errs.splice(0), close: () => ctx.close().catch(() => {}) };
}

/** 等页面稳定：网络空闲 + 没有「正在加载」转圈（尽量） */
export async function settle(page, ms = 400) {
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => !!document.querySelector('[role="status"][aria-label*="加载"], [aria-busy="true"]')).catch(() => false);
    if (!busy) break;
    await sleep(150);
  }
  await sleep(ms);
}

/** 页面状态：主区文字、是否错误边界、是否白屏、是否有 404 样的文案、横向溢出 */
export async function pageState(page) {
  return page.evaluate(() => {
    const main = document.querySelector("main") || document.querySelector("#root");
    const text = (main?.innerText || "").trim();
    const body = (document.body.innerText || "").trim();
    const se = document.scrollingElement;
    const overflow = se.scrollWidth > se.clientWidth + 1 ? `页面横向滚动 ${se.scrollWidth}>${se.clientWidth}` : "";
    // 被窗口裁掉的可交互元素（可见、宽高>0、右边超出窗口、且不在可横向滚动容器里）
    const cut = [];
    for (const el of document.querySelectorAll("button, a, input, [role=tab], [role=switch], h1, h2")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      if (r.right <= innerWidth + 1 && r.left >= -1) continue;
      let p = el.parentElement, scrollable = false;
      while (p) { const o = getComputedStyle(p).overflowX; if ((o === "auto" || o === "scroll") && p.scrollWidth > p.clientWidth + 1) { scrollable = true; break; } p = p.parentElement; }
      // 侧栏抽屉关着时在屏外：跳过 aria-hidden / inert 区域
      if (el.closest('[aria-hidden="true"],[inert],[data-state="closed"]')) continue;
      cut.push(`${el.tagName.toLowerCase()}「${(el.innerText || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").trim().slice(0, 20)}」${Math.round(r.left)}–${Math.round(r.right)}${scrollable ? "(可滑动)" : ""}`);
    }
    return {
      iframes: document.querySelectorAll("main iframe").length, hash: location.hash, title: document.title, mainLen: text.length, bodyLen: body.length,
      errorBoundary: body.includes("页面出错了"), notFoundish: /不存在|找不到|没有权限|无权|已删除|没有访问权限|看不到|无效|不可用|失效|只有[^。]*(可以|才能)/.test(text),
      overflow, cut: cut.slice(0, 8), h1: [...document.querySelectorAll("h1,h2")].map((h) => h.innerText.trim()).filter(Boolean).slice(0, 4).join(" | "),
      snippet: body.replace(/\s+/g, " ").slice(0, 200),
    };
  });
}

export async function shot(page, name) {
  const f = join(SHOTS, name.replace(/[^\w一-龥.-]+/g, "_") + ".png");
  await page.screenshot({ path: f, fullPage: false }).catch(() => {});
  return f;
}

/** 过滤掉已知、期望内的错误（按正则） */
export const unexpected = (errs, allow = []) => errs.filter((e) => !allow.some((re) => re.test(e)));

/** 等 toast（sonner）出现并返回文字 */
export async function toastText(page, timeout = 30000) {
  const loc = page.locator("[data-sonner-toast]").last();
  await loc.waitFor({ state: "visible", timeout }).catch(() => {});
  return ((await loc.innerText().catch(() => "")) || "").trim();
}
export async function allToasts(page) {
  return page.$$eval("[data-sonner-toast]", (els) => els.map((e) => e.innerText.trim())).catch(() => []);
}

import { DatabaseSync } from "node:sqlite";
/** 测试夹具：直接往副本库写（只用在自己的副本上，例如插入几条记忆用来删） */
export function dbRun(dbFile, sql, ...args) {
  const db = new DatabaseSync(dbFile);
  try { db.exec("PRAGMA busy_timeout = 5000"); return db.prepare(sql).run(...args); } finally { db.close(); }
}
