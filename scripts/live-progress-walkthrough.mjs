// 长时间取数的分步进度走查（feat/live-progress）：生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1 + 假 Shopify / Meta（故意放慢、限流、
// 嫌数据量大）+ 脚本化假模型，演示空间 v9 公共本体（准备沿用 scripts/trust-explain-setup.ts）。
//   A. 分段取数「9 月每天的花费」：Meta 每次请求 3 秒、30 天切成 8 段 → 工作卡片这一步下面「正在从 Meta 取数 · 已取 N/8 段 · N 秒」；
//      运行中刷新页面，进度照样接着显示（最近一次）；结束后进度消失，这一步照常显示结果；
//   B. 限流「8 月每天的花费」：Meta 第一次回限流码 → 「Meta 限流，等 1 秒后继续」；
//   C. 拆小再取「双 11 每天的 ROAS」：Meta 第一次嫌数据量大 → 「数据量大，拆小了再取（第 1 次）」；
//   D. 读库存「boots-reginapro-black 现在库存多少」：Shopify 慢 → 「从 Shopify 读 1 件商品的库存」；
//   每个状态在 1280×800 与 420×860 下截图并量几何（页面 / 正文列不横向滚动、进度这一行在正文列里、不被裁）；
//   读屏：进度旁边有 aria-live="polite" 的一句；英文、日文各走一遍 A。
// 用法：npm run build && node --import tsx scripts/live-progress-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、PROGRESS_WALK_OUT（默认 /tmp/kumi-progress-walk/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.PROGRESS_WALK_OUT || join("/tmp/kumi-progress-walk", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假平台：Meta 8–11 月每天 5 个活动；Shopify 一件主推商品 + 别的商品 --------------------------------------
const REGINA = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
const fake = await startFakePlatforms();
const products = [
  { id: "9101", handle: "boots-reginapro-black", title: REGINA, status: "ACTIVE", qty: [1000, 1000, 583] },
  ...Array.from({ length: 40 }, (_, i) => ({ id: String(20000 + i), handle: `item-${i}`, title: `商品 ${i}`, status: "ACTIVE", qty: [i % 5, 3] })),
];
fake.shopify.products.splice(0, Infinity, ...products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", vendor: "K", createdAt: "2026-08-01T00:00:00Z", updatedAt: "2026-08-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...products.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `${22 + i}cm`, displayName: `${p.title} - ${22 + i}cm`, sku: `${p.handle}-${i}`, price: "9900", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);
const CAMPAIGNS = ["秋冬新品种草", "品牌词搜索", "直播引流", "老客召回", "相似人群拓展"];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((name, i) => ({ id: `2385000000${i + 1}`, name, status: "ACTIVE" })));
fake.meta.insights.splice(0, Infinity);
for (let d = new Date("2026-08-01T00:00:00Z"); d <= new Date("2026-11-30T00:00:00Z"); d = new Date(d.getTime() + 86_400_000)) {
  const date = d.toISOString().slice(0, 10);
  CAMPAIGNS.forEach((name, i) => {
    const spend = 1200 + ((d.getUTCDate() * 37 + i * 131) % 900);
    fake.meta.insights.push({ campaign_id: `2385000000${i + 1}`, campaign_name: name, date_start: date, spend: String(spend), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: String(Math.round(spend * 2.3 * 100) / 100) }] });
  });
}
/** 每个场景前：清掉上一个场景注入的慢、失败 */
const slow = (o = {}) => {
  fake.reset();
  if (o.meta) fake.delayFn.meta = (c) => (c.path.includes("insights") ? o.meta : 0);
  if (o.shopify) fake.delayMs.shopify = o.shopify;
  if (o.fail) fake.fail.meta = { ...o.fail, match: (c) => c.path.includes("insights") };
};

// ---- 脚本化模型 ---------------------------------------------------------------------------------------
const model = await startScriptedModel();
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
const SEP = { from: "2026-09-01", to: "2026-09-30" };
const AUG = { from: "2026-08-01", to: "2026-08-30" };
const NOV = { from: "2026-11-01", to: "2026-11-11" };
model.setScript("trust-walk", (i) => {
  if (!i.tools.includes("compute_metric")) return { text: "投放进度" };
  const q = i.lastUser;
  const n = i.toolResults.length;
  if (n > 0) return { text: "算好了：数字见上面这一步的结果。" };
  if (/库存/.test(q)) return call("c_stock", "compute_metric", { metric: "stock_units", period: "today", filters: { product_handle: "boots-reginapro-black" } });
  if (/ROAS/.test(q)) return call("c_roas", "compute_metric", { metric: "platform_roas", period: NOV, groupBy: ["date"], grain: "day" });
  return call("c_spend", "compute_metric", { metric: "spend", period: /8 月|August|8月/.test(q) ? AUG : SEP, groupBy: ["date"], grain: "day" });
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-progresswalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "progress-walk-pass-1";
// 不缓存（同一个问题在两种宽度下各问一次，都要现取）；按并发切块（30 天 = 8 段）
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0", ONTOLOGY_LIVE_PAGE_CHUNKS: "0", ONTOLOGY_LIVE_CONCURRENCY: "4" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/trust-explain-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount, WALK_REGINA: REGINA } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const last = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !last.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-3000));
const setup = JSON.parse(last);
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-80000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-80000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const [cookieName, cookieValue] = login.headers.get("set-cookie").split(";")[0].split("=");
const api = async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: `${cookieName}=${cookieValue}`, "x-workspace-id": setup.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
/** 发出去、不等结束（要在运行中看进度） */
const start = async (input) => {
  const s = await api("POST", "/sessions", { agentId: setup.agentId });
  await api("POST", `/sessions/${s.id}/runs`, { input });
  return s.id;
};

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
  const page = await ctx.newPage();
  let where = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${where}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (401|404)/.test(m.text()) && errors.push(`[console ${where}] ${m.text().split("\n")[0]}`));
  await page.goto(base);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  const setLang = async (l) => {
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
    await api("PATCH", "/auth/locale", { locale: l });
    await page.reload();
  };
  const open = async (sid, w, h = w === 420 ? 860 : 800) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${base}/#/c/${sid}`);
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
  };
  const shot = async (name) => {
    const file = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  /** 等进度这一行写成某句话（轮询，拿到就返回那一刻的文字） */
  const progressMatching = async (re, ms = 30000) => {
    const el = page.locator("[data-work-progress]").first();
    for (let k = 0; k < ms / 50; k++) {
      // 日文里数字与单位之间的不换行空格当普通空格比
      const t = ((await el.count()) ? ((await el.textContent().catch(() => "")) ?? "") : "").replace(/[\u00a0\u2060\u202f]/g, " ").replace(/ +/g, " ");
      if (re.test(t)) return t;
      await sleep(50);
    }
    throw new Error(`进度没写成 ${re}：${(await page.locator("[data-work-card]").first().textContent().catch(() => "")) ?? ""}`.slice(0, 400));
  };
  /** 几何：通用（页面、正文列）+ 进度这一行在正文列里、在这一步那一行里、没有横向溢出；读屏的那一句是 polite */
  const geom = async (label) => {
    const bad = await page.evaluate(geometry);
    const mine = await page.evaluate(() => {
      const out = [];
      const col = document.querySelector("[data-transcript]").getBoundingClientRect();
      for (const el of document.querySelectorAll("[data-work-progress]")) {
        const r = el.getBoundingClientRect();
        if (r.left < col.left - 1 || r.right > col.right + 1) out.push(`进度这一行出了正文列（${Math.round(r.left)}–${Math.round(r.right)} / ${Math.round(col.left)}–${Math.round(col.right)}）`);
        if (el.scrollWidth > el.clientWidth + 1) out.push(`进度这一行横向溢出 ${el.scrollWidth}>${el.clientWidth}`);
        const li = el.closest("li").getBoundingClientRect();
        if (r.bottom > li.bottom + 1 || r.right > li.right + 1) out.push("进度这一行出了这一步");
        const live = el.closest("li").querySelector("[data-work-progress-live]");
        if (!live || live.getAttribute("aria-live") !== "polite") out.push("进度旁边没有 aria-live=polite 的读屏句");
      }
      return out;
    });
    for (const x of [...bad, ...mine]) errors.push(`[${label}] ${x}`);
  };
  /** 页面上这一轮做完了（工作卡片收成「完成」） */
  const waitDone = async () => {
    await page.locator('[data-work-card][data-work-state="done"]').first().waitFor({ timeout: 90000 });
    await sleep(300);
  };
  const step = async (name, fn) => {
    where = name;
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message ?? e).split("\n")[0]}`);
      await page.screenshot({ path: join(out, `fail-${name.replace(/\s+/g, "-")}.png`) }).catch(() => {});
    }
  };

  for (const w of [1280, 420]) {
    await step(`A 分段 ${w}`, async () => {
      slow({ meta: 3000 });
      const sid = await start("9 月每天的花费");
      await open(sid, w);
      const t1 = await progressMatching(/正在从 Meta 取数 · 已取 [1-7]\/8 段 · \d+ 秒/);
      notes.push(`A ${w}：${t1}`);
      await geom(`A 分段 ${w}`);
      await shot(`A-分段取数-${w}`);
      if (w === 1280) {
        // 运行中刷新：从头重放事件，显示最近一次进度
        await page.reload();
        await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
        const t2 = await progressMatching(/已取 \d\/8 段/, 15000);
        notes.push(`A 刷新后：${t2}`);
        await shot(`A-刷新后接着显示-${w}`);
      }
      await waitDone();
      if (await page.locator("[data-work-progress]").count()) throw new Error("结束后进度还在");
      const cardText = await page.locator("[data-work-card]").first().innerText();
      if (/已取 \d+\/\d+ 段/.test(cardText)) throw new Error("结束后卡片里还有进度：" + cardText);
      // 展开过程：这一步照常显示结果（用时）
      const toggle = page.locator("[data-work-toggle]").first();
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await sleep(300);
      const expanded = await page.locator("[data-work-card]").first().innerText();
      if (/正在从 Meta 取数/.test(expanded)) throw new Error("展开后还有进度文字");
      await geom(`A 结束 ${w}`);
      await shot(`A-结束后照常显示结果-${w}`);
    });

    await step(`B 限流 ${w}`, async () => {
      slow({ meta: 2500, fail: { status: 400, times: 3, body: { error: { message: "User request limit reached", type: "OAuthException", code: 17 } } } });
      const sid = await start("8 月每天的花费");
      await open(sid, w);
      const t = await progressMatching(/Meta 限流，等 \d+ 秒后继续/);
      await shot(`B-限流等待-${w}`);
      notes.push(`B ${w}：${t}`);
      await geom(`B 限流 ${w}`);
      await waitDone();
    });

    await step(`C 拆小再取 ${w}`, async () => {
      slow({ meta: 2500, fail: { status: 400, times: 1, body: { error: { message: "Please reduce the amount of data you're asking for, then retry your request", code: 1, error_subcode: 1487534 } } } });
      const sid = await start("双 11 每天的 ROAS");
      await open(sid, w);
      const t = await progressMatching(/数据量大，拆小了再取（第 1 次）/);
      await shot(`C-拆小再取-${w}`);
      notes.push(`C ${w}：${t}`);
      await geom(`C 拆小 ${w}`);
      await waitDone();
    });

    await step(`D 读库存 ${w}`, async () => {
      slow({ shopify: 4000 });
      const sid = await start("boots-reginapro-black 现在库存多少");
      await open(sid, w);
      const t = await progressMatching(/从 Shopify 读 1 件商品的库存/);
      await shot(`D-读库存-${w}`);
      notes.push(`D ${w}：${t}`);
      await geom(`D 读库存 ${w}`);
      await waitDone();
    });
  }

  for (const [lang, re] of [
    ["en", /Fetching data from Meta · [1-7] of 8 parts done · \d+s/],
    ["ja", /Meta からデータを取得中 · [1-7]\/8 区間取得済み · \d+ ?秒/],
  ]) {
    await step(`A ${lang}`, async () => {
      await setLang(lang);
      for (const w of [1280, 420]) {
        slow({ meta: 3000 });
        const sid = await start(lang === "en" ? "Daily spend in September" : "9月の日別の広告費");
        await open(sid, w);
        const t = await progressMatching(re);
        notes.push(`A ${lang} ${w}：${t}`);
        if (/[一-鿿]/.test(t) && lang === "en") throw new Error("英文进度里有中文：" + t);
        await geom(`A ${lang} ${w}`);
        await shot(`A-${lang}-分段取数-${w}`);
        await waitDone();
      }
    });
  }
  await setLang("zh");
} finally {
  await browser?.close();
  server.kill();
  await model.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(join(out, "result.json"), JSON.stringify({ errors, notes, shots }, null, 2));
console.log(`截图 ${shots.length} 张：${out}`);
for (const n of notes) console.log("· " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  ✗ " + e);
  process.exit(1);
}
console.log("没有问题");
