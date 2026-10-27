// HO 托管授权走查（docs/superpowers/specs/2026-10-27-ho-design.md §3「首次使用旅程」、§4「全部状态」）：
// 生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 脚本化假模型 + 假平台与假授权服务（scripts/ho-walk-server.ts）。
// 浏览器里的「Google 同意页」「Shopify 安装页」被拦下，换成一张标明「走查用」的假页面（只有一个「允许 / 安装」按钮）——绝不打真实平台。
//   G0 说「接上 Google Ads」→ 卡片主按钮「授权 Google Ads」（中 / 英 / 日、浅 / 深）
//   G1 点授权 → 新窗口直接是同意页 → 允许；账号没有 Google Ads → 回调页写修法（不说「已连接」）
//   G2 回调页「重新连接」→ 换个账号允许 → 已连接 → 回到对话：自动发布、只有一个客户账号直接用 → 卡片上第一个数
//   D  抽屉托管视图（未连接 / 已连接）、展开「改用自己的 OAuth 应用」；改用后顶上「改回用 Kumi 的应用」
//   O  问 GA4 → 回答下面「连接 GA4」一点就到同意页 → 回来卡片上填媒体资源编号
//   S  「接上 Shopify，店铺是 acme-boots.myshopify.com」→ 卡片「在 Shopify 安装」→ 安装页点安装 → 已连接 → 第一个数；
//      店铺卸载了 Kumi（webhook）→ 卡片「重新安装」、抽屉写明、所有者收到通知
//   P  「连接 Shopify」没给店铺 → 抽屉第 1 步店铺地址，「在 Shopify 安装」等店铺填好
// 每张截图 1440 与 390；截图前量几何（不横向滚动、按钮没被裁掉）。键盘：卡片按钮能 Tab 到、有焦点环；减少动态效果。
// 用法：npm run build 后 node --import tsx scripts/ho-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/ho）。
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { HOSTED_ENV } from "../tests/helpers/fake-platform-oauth.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/ho");
mkdirSync(out, { recursive: true });
const TZ = "Asia/Shanghai";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[ho-walk] ${s}\n`);
const errors = [];
const passed = [];
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假模型（OpenAI 兼容流）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((b) => b?.text ?? "").join("") : "");
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return { text: "接上平台" };
  if (/接好了|connected|つながりました/.test(user)) return { text: "接好了，数也取到了：上面卡片里就是昨天的数。还想看哪个维度，直接问我。" };
  return { text: "这个数要先接上对应平台的数据才能算。" };
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    const step = decide(j);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    chunk({ content: step.text });
    chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录、托管授权配好
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-ho-walk-"));
const env = walkthroughEnv({ KUMI_ANSWER_FIRST: "on", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", TZ });
env.KUMI_CLIENT_DIR = join(process.cwd(), "dist/client/");
env.WALK_INTENTS = JSON.stringify({
  "接上 Google Ads": { "connect_platform:google_ads": 0.97 },
  "Connect Google Ads": { "connect_platform:google_ads": 0.97 },
  "Google Ads を接続して": { "connect_platform:google_ads": 0.97 },
  "接上 Shopify，店铺是 acme-boots.myshopify.com": { "connect_platform:shopify": 0.97 },
});
const server = spawn(process.execPath, ["--import", "tsx", "scripts/ho-walk-server.ts", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const ctrlBase = /WALK_CTRL=(\S+)/.exec(logs)?.[1];
if (!ctrlBase) throw new Error("没有控制口：" + logs.slice(-1000));
const ctrl = async (path, body) => (await fetch(ctrlBase + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json();
log(`服务：${base}，数据目录 ${dataDir}`);

const api = async (cookie, path, method = "GET", body, headers = {}) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 不是 JSON */
  }
  return { status: r.status, body: json, text, headers: r.headers };
};
const setup = await api("", "/auth/setup", "POST", { name: "林夏", email: "linxia@example.test", password: "walkthrough-pass-1" });
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const cookie = setup.headers.get("set-cookie").split(";")[0];
const ws = (await api(cookie, "/bootstrap")).body.workspace.id;
const owner = (path, method, body) => api(cookie, path, method, body, { "x-workspace-id": ws });
const prov = await owner("/resources", "POST", { kind: "provider", name: "团队模型", data: { protocol: "openai", baseUrl: modelBase, model: "ho-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);
await owner("/settings/timezone", "PUT", { timezone: TZ });
for (const step of ["role", "connect", "answer", "today", "invite"]) await owner("/onboarding/act", "POST", { step, choice: "skip" }).catch(() => {});
const boot = (await owner("/bootstrap")).body;
check(JSON.stringify(boot.settings.hostedOAuth) === JSON.stringify(["google_ads", "ga4", "shopify"]), "bootstrap 告诉界面三个平台都能用 Kumi 的应用");
check(!JSON.stringify(boot).includes(HOSTED_ENV.KUMI_GOOGLE_CLIENT_SECRET) && !JSON.stringify(boot).includes(HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET), "bootstrap 里没有托管 secret");

/** 「在平台页面点了取消」：平台带着 error=access_denied 回到回调地址 */
const cancelUrl = (callback) => {
  const u = new URL(callback);
  const state = u.searchParams.get("state");
  return `${u.origin}${u.pathname}?error=access_denied&state=${encodeURIComponent(state ?? "")}`;
};
/** 走查用的假同意页 / 安装页：标明是假的，一个「允许 / 安装」、一个「取消」 */
const fakePage = (title, action, callback) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><p style="color:#888;font-size:13px">走查用的假页面（不是真实平台）</p><h1 style="font-size:20px">${title}</h1><p>Kumi 想读取你的数据（只读）</p><a id="allow" href="${callback}" style="display:inline-block;padding:8px 20px;background:#1a73e8;color:#fff;border-radius:6px;text-decoration:none">${action}</a> <a id="cancel" href="${cancelUrl(callback)}">取消</a></div></body>`;

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: o.locale ?? "zh-CN", timezoneId: TZ, reducedMotion: o.reducedMotion ?? "no-preference", colorScheme: o.dark ? "dark" : "light" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      if (l) {
        localStorage.setItem("kumi-locale", l);
        localStorage.setItem("kumi-locale-explicit", "1");
      }
    }, [o.ws ?? ws, o.uiLocale ?? ""]);
    // 平台的同意页 / 安装页：换成走查用的假页面，回调地址问假授权服务要
    await ctx.route(/^https:\/\/accounts\.google\.com\//, async (route) => {
      const { callback } = await ctrl("/google/approve", { authorizeUrl: route.request().url() });
      await route.fulfill({ contentType: "text/html", body: fakePage("Google · 选择账号并授权", "允许", callback) });
    });
    await ctx.route(/^https:\/\/[a-z0-9-]+\.myshopify\.com\/admin\/oauth\/authorize/, async (route) => {
      const { callback } = await ctrl("/shopify/approve", { authorizeUrl: route.request().url() });
      await route.fulfill({ contentType: "text/html", body: fakePage("Shopify · 安装 Kumi", "安装", callback) });
    });
    // 回调页的「重新连接」（POST /api/oauth/restart → 303 到平台的同意页）：重定向的那一跳拦不到，这里自己跟一步，换成假页面
    await ctx.route(/\/api\/oauth\/restart$/, async (route) => {
      const r = await route.fetch({ maxRedirects: 0 });
      const loc = r.headers()["location"] ?? "";
      if (/^https:\/\/accounts\.google\.com\//.test(loc)) {
        const { callback } = await ctrl("/google/approve", { authorizeUrl: loc });
        return route.fulfill({ contentType: "text/html", headers: { "set-cookie": r.headers()["set-cookie"] ?? "" }, body: fakePage("Google · 选择账号并授权", "允许", callback) });
      }
      if (/^https:\/\/[a-z0-9-]+\.myshopify\.com\//.test(loc)) {
        const { callback } = await ctrl("/shopify/approve", { authorizeUrl: loc });
        return route.fulfill({ contentType: "text/html", headers: { "set-cookie": r.headers()["set-cookie"] ?? "" }, body: fakePage("Shopify · 安装 Kumi", "安装", callback) });
      }
      return route.fulfill({ response: r });
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  const shot = async (page, name, o = {}) => {
    // 上一步的提示（sonner 默认 4 秒自己消失）还在时等它走：脚本切页比人快，不让旧提示挡住这一张
    for (let i = 0; i < 30 && (await page.locator("[data-sonner-toast]").count().catch(() => 0)); i++) await sleep(250);
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      if (o.top) await page.locator(o.top).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
      if (o.center) await page.locator(o.center).first().evaluate((el) => el.scrollIntoView({ block: "center" })).catch(() => {});
      await page.waitForTimeout(150);
      const geo = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const over = doc ? doc.scrollWidth > doc.clientWidth + 1 : false;
        const sel = "[role=dialog] button, [role=dialog] input, [data-hosted-setup] *, [data-integration-first-answer], [data-connect-offer] button, [data-hosted-authorize], main [data-actions] button";
        const clipped = [...document.querySelectorAll(sel)].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        }).map((b) => (b.textContent || b.getAttribute("aria-label") || b.tagName).trim().slice(0, 30));
        return { over, clipped };
      });
      check(!geo.over, `${name} @${w}：页面不横向滚动`);
      check(geo.clipped.length === 0, `${name} @${w}：按钮、输入框没被左右裁掉${geo.clipped.length ? "：" + geo.clipped.join("｜") : ""}`);
      await page.screenshot({ path: join(out, `${name}-${w}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const until = async (fn, what, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn().catch(() => false)) return true;
      await sleep(250);
    }
    check(false, "没等到：" + what);
    return false;
  };
  const newSession = async (page, w = ws) => {
    const sid = (await api(cookie, "/sessions", "POST", {}, { "x-workspace-id": w })).body.id;
    await page.goto(`${base}/#/c/${sid}`);
    await page.locator("[data-composer-root] textarea").first().waitFor({ timeout: 20000 });
    return sid;
  };
  const ask = async (page, text) => {
    await page.locator("[data-composer-root] textarea").first().fill(text);
    await page.keyboard.press("Enter");
  };
  const integrationByName = async (name, w = ws) => ((await api(cookie, "/resources?kind=integration", "GET", undefined, { "x-workspace-id": w })).body ?? []).find((x) => x.name === name);
  /** 新工作空间（沿用模型）、跳过上手：语言 / 深色截图在里面从头接 Google Ads */
  const freshWs = async (name) => {
    const w = (await api(cookie, "/workspaces", "POST", { name }, { "x-workspace-id": ws })).body.id;
    for (const step of ["role", "connect", "answer", "today", "invite"]) await api(cookie, "/onboarding/act", "POST", { step, choice: "skip" }, { "x-workspace-id": w }).catch(() => {});
    return w;
  };
  /** 点按钮 → 新窗口（点击时就开了）→ 落到假同意页 → 点「允许 / 安装」→ Kumi 的回调页 */
  const consent = async (page, click, o = {}) => {
    const popupP = page.waitForEvent("popup", { timeout: 15000 });
    await click();
    const popup = await popupP;
    await popup.waitForSelector("#allow", { timeout: 15000 });
    check(/accounts\.google\.com|myshopify\.com/.test(popup.url()), `${o.label ?? ""}新窗口直接到了平台的同意页（${new URL(popup.url()).host}）`);
    await popup.click("#allow");
    await popup.waitForURL(/\/api\/integrations\/oauth\/callback/, { timeout: 15000 });
    await popup.waitForLoadState("domcontentloaded");
    return popup;
  };

  // =========================== G0 说「接上 Google Ads」：卡片主按钮就是「授权 Google Ads」 ===========================
  const { ctx: mainCtx, page } = await open();
  const gsid = await newSession(page);
  await ask(page, "接上 Google Ads");
  await until(() => page.getByText(/建好了，只差你来做一步/).first().isVisible(), "G0 当场建好、停在人要做的一步");
  const g0 = await page.locator("main").innerText();
  check(/「授权 Google Ads」/.test(g0) && /允许/.test(g0) && !/OAuth 客户端|developer token|Client ID/.test(g0), "G0 收尾话只叫人点「授权 Google Ads」、在 Google 点允许（不提 OAuth 客户端 / developer token）");
  const authBtn = page.locator("[data-hosted-authorize]").first();
  await until(() => authBtn.isVisible(), "G0 卡片上的「授权 Google Ads」");
  check((await authBtn.innerText()).includes("授权 Google Ads"), "G0 卡片主按钮写「授权 Google Ads」");
  // 键盘：Tab 能到这个按钮、有焦点环
  await authBtn.focus();
  const ring = await authBtn.evaluate((el) => el.matches(":focus-visible") || getComputedStyle(el).boxShadow !== "none" || getComputedStyle(el).outlineStyle !== "none");
  check(ring, "G0 键盘焦点在「授权 Google Ads」上可见");
  await shot(page, "G0-说接上GoogleAds-卡片授权按钮", { center: "[data-hosted-authorize]" });

  // ---- D1 抽屉托管视图（未连接）：不用建 OAuth 客户端、一步「授权」；没有「在 Google 上要做的事」
  await page.getByRole("button", { name: "打开集成" }).last().click();
  const drawer = page.getByRole("dialog");
  await until(() => drawer.locator("[data-hosted-setup]").isVisible(), "D1 抽屉托管视图");
  const dt = await drawer.innerText();
  check(/用 Kumi 的 Google 应用授权/.test(dt) && !/developer-token/.test(dt) && (await drawer.locator("[data-platform-guide]").count()) === 0, "D1 托管视图：不出平台步骤、不要 developer-token");
  check(!(await drawer.locator('input[id^="int-oauth-cid"]').first().isVisible()), "D1 没展开时看不到 Client ID 表单");
  await shot(page, "D1-抽屉-托管未连接", { top: "#int-auth-title" });
  await drawer.locator("[data-hosted-own] summary").click();
  await until(() => drawer.locator('input[id^="int-oauth-cid"]').isVisible(), "D2 展开「改用自己的 OAuth 应用」");
  await shot(page, "D2-抽屉-改用自己的OAuth应用", { center: "[data-hosted-own]" });
  await page.keyboard.press("Escape");
  await sleep(400);

  // ---- G1a 在 Google 页面点了「取消」：回调页说取消了、可以再来；卡片按钮恢复原样
  {
    const popupP = page.waitForEvent("popup", { timeout: 15000 });
    await page.locator("[data-hosted-authorize]").first().click();
    const popC = await popupP;
    await popC.waitForSelector("#cancel", { timeout: 15000 });
    await popC.click("#cancel");
    await popC.waitForURL(/\/api\/integrations\/oauth\/callback/);
    const ct = await popC.locator("body").innerText();
    check(/授权被取消了/.test(ct) && /重新连接/.test(ct), "G1a 在 Google 页面点了取消：回调页写「授权被取消了」，可以重新连接");
    await shot(popC, "G1a-回调页-取消了授权");
    await popC.close().catch(() => {});
    await page.bringToFront();
    await until(async () => (await page.locator("[data-hosted-authorize]").first().innerText()).includes("授权 Google Ads"), "G1a 卡片按钮恢复成「授权 Google Ads」");
  }
  // ---- G1 授权：账号没有 Google Ads → 回调页写修法
  await ctrl("/mode", { notAdsUser: true });
  const pop1 = await consent(page, () => page.locator("[data-hosted-authorize]").first().click(), { label: "G1 " });
  await until(async () => /没有关联任何 Google Ads 账号/.test(await pop1.locator("body").innerText()), "G1 回调页写「授权的 Google 账号没有关联任何 Google Ads 账号」");
  const g1 = await pop1.locator("body").innerText();
  check(/这个账号还用不了 Google Ads/.test(g1) && !/没有保存任何凭据/.test(g1) && !/已连接/.test(g1), "G1 授权了但用不了：标题照实写，不说「已连接」也不说「没有保存凭据」");
  await shot(pop1, "G1-回调页-账号没有GoogleAds");
  // ---- G2 换个账号：回调页「重新连接」→ 同意页 → 允许 → 已连接
  await ctrl("/mode", { notAdsUser: false });
  await pop1.getByRole("button", { name: /重新连接/ }).click();
  await pop1.waitForSelector("#allow", { timeout: 15000 });
  await pop1.click("#allow");
  await pop1.waitForURL(/\/api\/integrations\/oauth\/callback/);
  await until(async () => /已连接/.test(await pop1.locator("body").innerText()), "G2 回调页「已连接 Google Ads」");
  await shot(pop1, "G2-回调页-已连接");
  await pop1.close().catch(() => {});
  await page.bringToFront();
  // 回到对话：卡片自动发布、只有一个客户账号直接用 → 第一个数
  const first = page.locator("[data-integration-first-answer]");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await until(() => first.isVisible(), "G3 卡片上出第一个数", 40000);
  const ft = await first.innerText().catch(() => "");
  check(/花费/.test(ft) && /Google Ads/.test(ft), `G3 第一个数：${ft.replace(/\s+/g, " ")}`);
  await shot(page, "G3-第一个数", { center: "[data-integration-first-answer]" });
  const gi = await integrationByName("Google Ads");
  check(gi?.data?.status === "ready", "G3 接好就自动发布了");

  // ---- D3 已连接的托管抽屉；改用自己的应用后顶上「改回用 Kumi 的应用」
  await page.goto(`${base}/#/connections/integrations?id=${encodeURIComponent(gi.id)}`);
  const d3 = page.getByRole("dialog");
  await until(() => d3.locator("[data-hosted-setup]").isVisible(), "D3 已连接的托管抽屉");
  check(/重新授权/.test(await d3.locator("[data-hosted-setup]").innerText()), "D3 已连接时是「重新授权」「断开」");
  await d3.getByRole("button", { name: "断开" }).click();
  await until(() => page.getByText(/第三方应用/).first().isVisible(), "D3 断开确认里写彻底撤销去 Google 账号的第三方应用");
  await shot(page, "D3-断开确认-写明去哪撤销");
  await page.getByRole("button", { name: "取消" }).click();
  await sleep(300);

  // =========================== O 问 GA4 → 回答下面「连接 GA4」一点就到同意页 ===========================
  await newSession(page);
  await ask(page, "上周 GA4 的访问量怎么样？");
  const offer = page.locator('[data-connect-offer-platform="ga4"]');
  await until(() => offer.isVisible(), "O 回答下面的「连接 GA4」");
  await shot(page, "O0-回答下面连接GA4", { center: "[data-connect-offer]" });
  const popO = await consent(page, () => offer.click(), { label: "O 点「连接 GA4」" });
  await until(async () => /已连接/.test(await popO.locator("body").innerText()), "O 回调页「已连接」");
  await popO.close().catch(() => {});
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const manual = page.locator('[data-answer-first-manual="ga4_property_id"], [data-answer-first-manual]');
  await until(() => manual.first().isVisible(), "O 回来卡片上填 GA4 媒体资源编号", 40000);
  await shot(page, "O1-回来填媒体资源编号", { center: "[data-answer-first-manual]" });
  const ga = await integrationByName("Google Analytics 4");
  // 改用自己的应用（API 代填 Client ID），抽屉顶上出「改回用 Kumi 的应用」
  await owner(`/integrations/${ga.id}/oauth-app`, "PUT", { clientId: "mine.apps.googleusercontent.com", clientSecret: "own-secret-walk" });
  await page.goto(`${base}/#/connections/integrations?id=${encodeURIComponent(ga.id)}`);
  await until(() => page.locator("[data-hosted-available]").isVisible(), "D4 自带凭据时顶上「改回用 Kumi 的应用」");
  await shot(page, "D4-自带凭据-改回用Kumi的应用", { center: "[data-hosted-available]" });
  await page.locator("[data-hosted-available] button").click();
  await page.getByRole("button", { name: "改回", exact: true }).click();
  await until(() => page.getByRole("dialog").locator("[data-hosted-setup]").isVisible(), "D4 改回后变回托管视图");

  // =========================== S Shopify（店铺已知）：卡片「在 Shopify 安装」 ===========================
  await newSession(page);
  await ask(page, "接上 Shopify，店铺是 acme-boots.myshopify.com");
  const install = page.locator("[data-hosted-authorize]").first();
  await until(() => install.isVisible(), "S0 卡片上「在 Shopify 安装」");
  check((await install.innerText()).includes("在 Shopify 安装"), "S0 按钮写「在 Shopify 安装」");
  const s0 = await page.locator("main").innerText();
  check(/「在 Shopify 安装」/.test(s0) && !/Client ID|开发者后台/.test(s0), "S0 收尾话只叫人点「在 Shopify 安装」");
  await shot(page, "S0-接上Shopify-在Shopify安装", { center: "[data-hosted-authorize]" });
  const popS = await consent(page, () => install.click(), { label: "S1 " });
  await until(async () => /已连接/.test(await popS.locator("body").innerText()) && /acme-boots\.myshopify\.com/.test(await popS.locator("body").innerText()), "S1 回调页「已连接」、账号写店铺");
  await shot(popS, "S1-回调页-Shopify已连接");
  await popS.close().catch(() => {});
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await until(() => page.locator("[data-integration-first-answer]").last().isVisible(), "S2 卡片上出第一个数（订单）", 40000);
  await shot(page, "S2-Shopify第一个数", { center: "[data-integration-first-answer]" });
  // 店铺卸载了 Kumi（Shopify 发 app/uninstalled）→ 需要重新安装、所有者收到通知
  const body = JSON.stringify({ id: 1, myshopify_domain: "acme-boots.myshopify.com" });
  const hook = await fetch(base + "/api/integrations/shopify/webhooks", { method: "POST", headers: { "content-type": "application/json", "x-shopify-topic": "app/uninstalled", "x-shopify-shop-domain": "acme-boots.myshopify.com", "x-shopify-hmac-sha256": createHmac("sha256", HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET).update(body).digest("base64") }, body });
  check(hook.status === 200, "S3 卸载 webhook 验签通过");
  const si = await integrationByName("Shopify");
  await page.goto(`${base}/#/connections/integrations?id=${encodeURIComponent(si.id)}`);
  await until(() => page.getByText(/店铺卸载了 Kumi/).first().isVisible(), "S3 抽屉写明 Kumi 应用被卸载了、请重新安装");
  check(/重新安装/.test(await page.getByRole("dialog").locator("[data-hosted-setup]").innerText()), "S3 按钮是「重新安装」");
  await shot(page, "S3-卸载后-重新安装", { top: "#int-auth-title" });
  const notes = (await owner("/notifications")).body;
  check(JSON.stringify(notes).includes("shopify_privacy"), "S3 所有者收到「店铺卸载了 Kumi」的通知");

  // =========================== P 「连接 Shopify」没给店铺：先填店铺地址 ===========================
  // 已经有 Shopify 集成（上面那个）：这里看抽屉的店铺步骤，另建一个占位店铺的（内置模板原样）
  const sfull = (await owner(`/resources/${si.id}`)).body;
  const ph = await owner("/resources", "POST", { kind: "integration", name: "Shopify 新店", data: { ...sfull.data, slug: "shopify-new", baseUrl: "https://your-store.myshopify.com/admin/api/2026-10", auth: { ...si.data.auth, oauth: { ...si.data.auth.oauth, tokenUrl: "https://your-store.myshopify.com/admin/oauth/access_token" } }, status: "draft" } });
  check(ph.status === 201, "P 建一个还没填店铺的 Shopify 集成" + (ph.status === 201 ? "" : "：" + ph.text.slice(0, 200)));
  await page.goto(`${base}/#/connections/integrations?id=${encodeURIComponent(ph.body?.id)}`);
  await until(() => page.locator('input[id^="int-shop-"]').isVisible(), "P 托管 Shopify 第 1 步店铺地址");
  check(/先在第 1 步填店铺地址/.test(await page.getByRole("dialog").innerText()), "P 没填店铺时「在 Shopify 安装」等第 1 步");
  await shot(page, "P-Shopify先填店铺地址", { top: "#int-auth-title" });
  await mainCtx.close();

  // =========================== 三语、深色、减少动态效果：卡片与抽屉（各在一个新工作空间里，还没接 Google Ads） ===========================
  for (const [loc, ui, said] of [["en-US", "en", "Connect Google Ads"], ["ja-JP", "ja", "Google Ads を接続して"]]) {
    const lw = await freshWs(`Walk ${ui}`);
    const L = await open({ locale: loc, uiLocale: ui, reducedMotion: "reduce", ws: lw });
    await newSession(L.page, lw);
    await ask(L.page, said);
    const b = L.page.locator("[data-hosted-authorize]").first();
    await until(() => b.isVisible(), `L ${ui}：卡片上的授权按钮`);
    const bt = await b.innerText();
    check(ui === "en" ? /Authorize Google Ads/.test(bt) : /Google Ads を認証/.test(bt), `L ${ui}：按钮文字（${bt}）`);
    const tx = await L.page.locator("main").innerText();
    check(!/[们这个请]/.test(tx.replace(/接上|店铺/g, "")) || ui === "zh", `L ${ui}：收尾话不夹中文`);
    await shot(L.page, `L-${ui}-卡片授权按钮`, { center: "[data-hosted-authorize]" });
    const gaId = (await integrationByName("Google Ads", lw)).id;
    await L.page.goto(`${base}/#/connections/integrations?id=${encodeURIComponent(gaId)}`);
    await until(() => L.page.getByRole("dialog").locator("[data-hosted-setup]").isVisible(), `L ${ui}：托管抽屉`);
    await shot(L.page, `L-${ui}-托管抽屉`, { top: "#int-auth-title" });
    await L.ctx.close();
  }
  {
    const dw = await freshWs("Walk dark");
    const D = await open({ dark: true, ws: dw, uiLocale: "zh" });
    const sid = await newSession(D.page, dw);
    await ask(D.page, "接上 Google Ads");
    await until(() => D.page.locator("[data-integration-first-answer], [data-hosted-authorize]").first().isVisible(), "暗色：卡片");
    await shot(D.page, "K-暗色-卡片", { center: "[data-integration-first-answer], [data-hosted-authorize]" });
    const gaId = (await integrationByName("Google Ads", dw)).id;
    await D.page.goto(`${base}/#/connections/integrations?id=${encodeURIComponent(gaId)}`);
    await until(() => D.page.getByRole("dialog").locator("[data-hosted-setup]").isVisible(), "暗色：托管抽屉");
    await D.page.getByRole("dialog").locator("[data-hosted-own] summary").click();
    await shot(D.page, "K-暗色-托管抽屉", { top: "#int-auth-title" });
    void sid;
    await D.ctx.close();
  }
} finally {
  writeFileSync("/tmp/ho-walk-server.log", logs);
  await browser?.close().catch(() => {});
  server.kill();
  model.close();
}
writeFileSync(join(out, "walkthrough-result.json"), JSON.stringify({ passed, errors }, null, 2));
writeFileSync("/tmp/ho-walk-server.log", logs);
log(`通过 ${passed.length} 项，问题 ${errors.length} 项；截图在 ${out}`);
if (errors.length) {
  for (const e of errors) log("  ✖ " + e);
  process.exitCode = 1;
}
