// 按需同步走查（S，设计 docs/superpowers/specs/2026-10-25-s-design.md §4「首次使用旅程」§5「全部状态」）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 假平台（tests/helpers/fake-ad-platforms.ts，13 个月订单与花费）+ 脚本模型。
//   1. 英文、日文各问一次「过去 12 个月扣退款后的销售额对花费」→ 算不了 → 同步确认卡（截图后拒绝）；
//   2. 中文：同样的问题 → 确认卡（1440 / 390、减少动态效果）→ 键盘确认 → 这一步显示回填进度 → 先给部分答案（写明只含哪天以后、预计多久）
//      → 回填完自动在原对话里接着回答完整结果；
//   3. 按订单归因到广告活动（ROAS 自有口径）；
//   4. 本体页「同步到 Kumi 的数据」：回填中 / 已同步 / 正在更新 / 出错（授权失效 → 去连接 → 重试）、停止并删除的二次确认，中英日，两宽；
//      成员只能看；抽屉的 Tab 顺序与 Esc 后焦点回到「查看」；通知点开去原对话。
// 用法：先 npm run build，再 node --import tsx scripts/sync-walkthrough.mjs；截图放 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/s）。
import { spawn } from "node:child_process";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, metaCampaignId } from "../tests/helpers/fake-ad-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/s");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[sync] ${s}\n`);
const check = (cond, msg) => (cond ? notes.push("OK " + msg) : errors.push(msg));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const ymd = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ---- 假平台：13 个月的订单（每天 3 张，约每 9 张退一部分款）与 3 个 Meta 活动的每日花费
const fake = await startFakePlatforms();
const today = ymd(Date.now());
const DAYS = 400;
const CAMPAIGNS = [
  { id: metaCampaignId("m1"), name: "spring_sale", spend: 260 },
  { id: metaCampaignId("m2"), name: "summer_promo", spend: 180 },
  { id: metaCampaignId("m3"), name: "brand_search", spend: 90 },
];
const money = (n) => ({ shopMoney: { amount: n.toFixed(2), currencyCode: "CNY" } });
fake.shopify.orders.splice(0, Infinity);
for (let d = 0; d < DAYS; d++) {
  const day = addDays(today, -d);
  for (let k = 0; k < 3; k++) {
    const n = d * 3 + k;
    const subtotal = 180 + ((n * 53) % 320) + (d < 120 ? 40 : 0);
    const utm = n % 5 === 4 ? null : CAMPAIGNS[n % 3].name;
    fake.shopify.orders.push({
      id: `gid://shopify/Order/${70000 + n}`,
      legacyResourceId: String(70000 + n),
      name: `#${2001 + n}`,
      createdAt: `${day}T${String(9 + k * 4).padStart(2, "0")}:00:00+08:00`,
      test: false,
      cancelledAt: null,
      currencyCode: "CNY",
      sourceName: "web",
      totalPriceSet: money(subtotal + 15),
      subtotalPriceSet: money(subtotal),
      totalRefundedSet: money(n % 9 === 0 ? Math.round(subtotal * 0.6) : 0),
      customer: { id: `gid://shopify/Customer/${9000 + (n % 400)}` },
      customerJourneySummary: utm ? { lastVisit: { utmParameters: { campaign: utm } } } : null,
    });
  }
}
fake.shopify.customers.splice(0, Infinity, ...Array.from({ length: 400 }, (_, i) => ({ id: `gid://shopify/Customer/${9000 + i}`, legacyResourceId: String(9000 + i), createdAt: `${addDays(today, -i)}T08:00:00+08:00`, numberOfOrders: String(1 + (i % 4)), amountSpent: { amount: "900.00", currencyCode: "CNY" } })));
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((c) => ({ id: c.id, name: c.name, status: "ACTIVE" })));
fake.meta.insights.splice(0, Infinity);
for (let d = 1; d < DAYS; d++) for (const c of CAMPAIGNS) fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: addDays(today, -d), spend: String(c.spend + (d % 7) * 10), account_currency: "CNY" });
fake.google.rows.splice(0, Infinity);
// 回填要看得见：Shopify 每次调用慢一点（一段约几秒），整个回填约 1–2 分钟
fake.delayMs.shopify = 2500;

// ---- 数据目录：服务起来之前在本进程里写好（所有者、模型连接、假平台集成、发布 DTC 公共本体 + 订单与花费的指标）
const model = await startScriptedModel();
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-sync-walk-"));
const EMAIL = "linxia@kumi-sync.test";
const PASSWORD = "sync-walk-pass-1";
Object.assign(process.env, { KUMI_SKIP_DOTENV: "1", DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false", KUMI_ANSWER_FIRST: "off" });
delete process.env.DATABASE_URL;
const prep = await (async () => {
  const { initDb, closeDb } = await import("../server/db/data-source.ts");
  await initDb();
  await import("../server/assets/hooks");
  await import("../server/ontology/instance-hooks.ts");
  const { handleApi } = await import("../server/api");
  const { authorize } = await import("../server/store.ts");
  const { addFakeIntegrations, publishDtcCore, withStoreMetrics } = await import("../tests/helpers/ontology-live.ts");
  const app = http.createServer((req, res) => void handleApi(req, res));
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const b = `http://127.0.0.1:${app.address().port}`;
  const setup = await fetch(b + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: b }, body: JSON.stringify({ name: "林夏", email: EMAIL, password: PASSWORD }) });
  if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
  const ck = setup.headers.get("set-cookie").split(";")[0];
  const boot = await (await fetch(b + "/api/bootstrap", { headers: { cookie: ck, origin: b } })).json();
  const ws = boot.workspace.id;
  const r = await fetch(b + "/api/resources", { method: "POST", headers: { "content-type": "application/json", origin: b, cookie: ck, "x-workspace-id": ws }, body: JSON.stringify({ kind: "provider", name: "演示模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" }) });
  if (r.status >= 400) throw new Error("建模型连接失败：" + (await r.text()));
  const ctx = await authorize(boot.user.id, ws);
  await addFakeIntegrations(ctx, fake);
  await publishDtcCore(ctx, (d) => {
    withStoreMetrics(d);
    const roas = d.metrics.find((m) => m.name === "roas");
    Object.assign(roas, { title: "ROAS（自有口径）", dimensions: ["date", "platform", "campaign", "marketing_initiative"] });
    const goods = d.metrics.find((m) => m.name === "goods");
    goods.title = "净销售额";
  });
  await new Promise((r2) => app.close(r2));
  await closeDb();
  return { workspaceId: ws, userId: boot.user.id };
})();
log(`数据就绪：${dataDir}`);

const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_SYNC_WAIT_MS: "20000", ONTOLOGY_LIVE_CACHE_TTL_MS: "0" });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-120000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-120000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const api = async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
const poll = async (what, fn, ms = 240000) => {
  for (let k = 0; k < ms / 1000; k++) {
    const v = await fn();
    if (v) return v;
    await sleep(1000);
  }
  throw new Error(`等不到：${what}`);
};

// ---- 脚本模型（照真实模型的调用顺序）
const FROM = addDays(today, -365);
const TO = addDays(today, -1);
const MER = { metric: "mer", period: { from: FROM, to: TO }, grain: "month" };
const Q = {
  zh: "过去 12 个月，扣掉退款后的销售额和广告花费比，每月怎么样？",
  en: "Over the last 12 months, how has sales after refunds compared with ad spend, month by month?",
  ja: "過去 12 か月、返金を差し引いた売上と広告費の比率は毎月どうでしたか？",
};
const SAY = {
  zh: { need: "这个要先把订单和每日广告花费同步到 Kumi 才能算——实时取数只能稳拿最近一段，一年的按月对比要历史数据。", partial: (w) => `先给你已同步部分的结果：${w}。回填完我会在这里按完整 12 个月接着回答。`, full: "完整 12 个月的结果在上面的折线里：每个月扣掉退款后的销售额除以当月广告花费；数据来自同步到 Kumi 的订单和花费。" },
  en: { need: "This needs orders and daily ad spend synced to Kumi first — live fetching only reliably covers a recent window, and a 12-month monthly comparison needs history." },
  ja: { need: "これには注文と日別広告費を先に Kumi に同期する必要があります。リアルタイム取得で確実に取れるのは直近の期間だけで、12 か月の月別比較には履歴が必要です。" },
};
const langOf = (u) => (u.includes("Over the last 12 months") ? "en" : u.includes("過去 12 か月") ? "ja" : "zh");
const ids = { n: 0 };
model.setScript("kumi-walk", (i) => {
  if (/标题|title/i.test(i.system.slice(0, 200)) && !i.tools.length) return { text: "会话" };
  const u = i.lastUser;
  const n = i.toolResults.length;
  const last = String(i.toolResults.at(-1)?.content ?? "");
  const continued = /数据同步完成了/.test(u);
  if (Object.values(Q).some((q) => u.includes(q)) || continued) {
    const L = continued ? "zh" : langOf(u);
    // 上一步是哪个工具（按 tool_call_id 找回调用）
    const lastId = i.toolResults.at(-1)?.id;
    const lastTool = lastId ? i.messages.flatMap((m) => m.tool_calls ?? []).find((c) => c.id === lastId)?.function?.name : null;
    if (n === 0) return { calls: [{ id: `m${++ids.n}`, name: "compute_metric", args: MER }] };
    if (lastTool === "compute_metric" && (/暂不可算/.test(last) || /can't be calculated/.test(last) || /まだ計算できません/.test(last))) return { text: SAY[L].need, calls: [{ id: `s${++ids.n}`, name: "sync_data", args: { metric: "mer", since: FROM, question: Q[L] } }] };
    if (lastTool === "sync_data") return /"status"/.test(last) ? { calls: [{ id: `m${++ids.n}`, name: "compute_metric", args: MER }] } : { text: L === "zh" ? "好，先不同步。" : L === "en" ? "OK, no sync for now." : "わかりました。今は同期しません。" };
    if (lastTool === "compute_metric") {
      // 按月的折线（问的是「每月怎么样」）：回填中只算了已同步的那几个月，卡片下面写明这次算了哪一段
      return {
        calls: [
          {
            id: `c${++ids.n}`,
            name: "show_card",
            args: { type: "chart", title: "MER（扣退款）· 按月", data: { kind: "line", x: { key: "month", label: "月份", type: "category" }, series: [{ key: "mer", label: "MER（扣退款）" }], rows: { $ref: `${lastId}#/rows`, map: { month: "/group/date", mer: "/value" } } } },
          },
        ],
      };
    }
    const metricRes = i.toolResults.map((r) => String(r.content)).reverse().find((c) => /"metric"/.test(c) && /"total"/.test(c)) ?? "";
    const m = /"coveredFrom":\s*"(\d{4}-\d{2}-\d{2})"/.exec(metricRes);
    return { text: /"sync":\s*\{\s*"status":\s*"backfilling"/.test(metricRes) && m ? SAY.zh.partial(`订单还在回填，这次只算了 ${m[1]} 起的部分（MER 按这段的销售额和花费算），更早的月份还没算`) : SAY.zh.full };
  }
  if (u.includes("按订单归因")) {
    if (n === 0) return { calls: [{ id: "r1", name: "compute_metric", args: { metric: "roas", groupBy: ["campaign"], period: "last_30_days" } }] };
    if (n === 1)
      return {
        calls: [
          {
            id: "r2",
            name: "show_card",
            args: {
              type: "table",
              title: "ROAS（自有口径）· 最近 30 天 · 按广告活动",
              data: {
                columns: [
                  { key: "name", label: "广告活动", type: "text" },
                  { key: "sales", label: "归因的净销售额", type: "currency", unit: "currency:CNY" },
                  { key: "spend", label: "花费", type: "currency", unit: "currency:CNY" },
                  { key: "roas", label: "ROAS（自有口径）", type: "number", priority: 1 },
                ],
                rows: { $ref: "r1#/rows", map: { name: "/group/campaign/title", sales: "/numerator", spend: "/denominator", roas: "/value" } },
              },
            },
          },
        ],
      };
    return { text: "按订单的活动参数归到广告活动后算的，每个活动一行在上面的表里。没带活动参数、或对不上广告活动的订单没算进任何一个活动，卡片下面写了有几笔、多少钱、占多少。" };
  }
  if (u.includes("把客户也同步下来")) {
    if (n === 0) return { calls: [{ id: `k${++ids.n}`, name: "describe_ontology", args: {} }] };
    if (n === 1) return { calls: [{ id: `k${++ids.n}`, name: "sync_data", args: { types: ["客户"], since: addDays(today, -90), question: "上季度新客的复购怎么样？" } }] };
    return { text: "客户开始同步了。" };
  }
  return { text: "好的。" };
});

// ---- 浏览器
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const contextFor = async (lang, o = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: lang === "en" ? "en-US" : lang === "ja" ? "ja-JP" : "zh-CN", ...(o.reduce ? { reducedMotion: "reduce" } : {}) });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  await ctx.addInitScript(([w, l]) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", l);
    // 当作登录页亲手选的语言：写回账号，不被账号上的旧选择盖掉（否则切语言时整页刷新会和这段脚本互相打架）
    localStorage.setItem("kumi-locale-explicit", "1");
  }, [prep.workspaceId, lang]);
  return ctx;
};
let ctx;
let page;
const open = async (lang, o) => {
  if (ctx) await ctx.close();
  ctx = await contextFor(lang, o);
  page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`页面错误（${lang}）：${e}`));
  if (process.env.WALK_DEBUG) {
    page.on("console", (m) => log(`console.${m.type()}: ${m.text().slice(0, 300)}`));
    page.on("framenavigated", (f) => f === page.mainFrame() && log(`nav ${f.url()}`));
  }
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|favicon/.test(m.text()) && errors.push(`控制台错误（${lang}）：${m.text().slice(0, 300)}`));
};

/** 量几何：横向溢出、按钮出界、确认卡与抽屉里的文字被截断 */
const geometry = async (name) =>
  page
    .evaluate(() => {
      const vw = window.innerWidth;
      const bad = [];
      const scrollers = [document.scrollingElement, ...document.querySelectorAll("main, main *, [role=dialog], [role=dialog] *")].filter((el) => {
        const s = getComputedStyle(el);
        return el === document.scrollingElement || s.overflowX === "auto" || s.overflowX === "scroll";
      });
      for (const el of scrollers) if (el.scrollWidth > el.clientWidth + 1 && !el.closest("table") && !el.closest("pre")) bad.push(`横向溢出：${el.tagName}.${String(el.className).slice(0, 60)}`);
      for (const el of document.querySelectorAll("button, [data-slot=badge]")) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
        if (r.right > vw + 1 || r.left < -1) bad.push(`出界：${(el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30)}（${Math.round(r.left)}–${Math.round(r.right)} / ${vw}）`);
      }
      for (const el of document.querySelectorAll("[data-sync-preview] dd, [data-sync-item] *")) {
        if (el.children.length) continue;
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible") bad.push(`截断：${(el.textContent || "").trim().slice(0, 30)}`);
      }
      return bad;
    })
    .then((bad) => bad.forEach((b) => errors.push(`${name}：${b}`)));
const shots = async (name, locator) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(500);
    if (locator) await page.locator(locator).last().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);
    const file = join(out, `${name}-${width}.png`);
    await page.screenshot({ path: file });
    notes.push(file);
    await geometry(`${name} @${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
};
const send = async (sid, text) => {
  await page.goto(base + `/#/c/${sid}`);
  await page.locator("[data-composer]").waitFor();
  await page.locator("[data-composer]").fill(text);
  await page.keyboard.press("Enter");
};
const waitIdle = async (sid, ms = 180000) => poll("运行结束", async () => !(await api("GET", `/sessions/${sid}`)).activeRun, ms);
const syncs = async () => (await api("GET", "/ontology/sync")).syncs;

const BUTTON = { zh: /^开始同步/, en: /^Start syncing/, ja: /^同期を開始/ };
const REJECT = { zh: /^拒绝/, en: /^Deny/, ja: /^拒否/ };
try {
  // ================= 1. 英文、日文：确认卡（截图后拒绝）
  for (const L of ["en", "ja"]) {
    await open(L, { reduce: true });
    const s = await api("POST", "/sessions", {});
    await send(s.id, Q[L]);
    await page.locator("[data-sync-preview]").waitFor({ timeout: 60000 });
    const card = await page.locator("[data-approval]").last().innerText();
    check(L === "en" ? /Sync .*to Kumi/.test(card) && /Backfill/.test(card) : /Kumi に同期/.test(card) && /取り込み/.test(card), `${L} 确认卡：标题与回填行是界面语言`);
    await shots(`1-confirm-card-${L}`, "[data-approval]");
    const reject = page.locator("[data-approval]").last().getByRole("button", { name: REJECT[L] }).first();
    if (await reject.count()) await reject.click();
    else errors.push(`${L}：确认卡上找不到拒绝按钮`);
    await waitIdle(s.id).catch(() => {});
    if (L === "en") {
      await page.waitForTimeout(800);
      await shots("1b-declined-en", "[data-approval]");
    }
  }
  check((await syncs()).length === 0, "拒绝后没有开始同步");

  // ================= 2. 中文主线（减少动态效果）
  await open("zh", { reduce: true });
  const s1 = await api("POST", "/sessions", {});
  await send(s1.id, Q.zh);
  await page.locator("[data-sync-preview]").waitFor({ timeout: 60000 });
  const card = await page.locator("[data-approval]").last().innerText();
  check(/需要你确认：同步数据到 Kumi/.test(card) && /订单（Shopify）/.test(card), "确认卡标题与同步什么");
  check(/要算「MER（扣退款）」/.test(card), "确认卡写了为了算哪个指标");
  check(/从 \d{4}\/\d{1,2}\/\d{1,2} 起（约 12 个月）；从最近的日期往前补/.test(card), "确认卡写了回填范围（日期按界面语言）");
  check(/约 [\d,]+ 条，占套餐存储额度的/.test(card) && !/本体对象/.test(card), "确认卡写了预计条数与占套餐存储额度（不说「本体对象」）");
  check(/用谁的连接/.test(card) && /谁能用/.test(card), "确认卡把「用谁的连接」「谁能用」分两行");
  check(/开始同步后，在本体页「同步到 Kumi 的数据」里随时暂停/.test(card) && (await page.locator("[data-approval] a[href*='open=sync']").count()) === 0, "「随时停」只说明去哪停，不放离开对话的链接");
  check(/每小时更新最近 3 天/.test(card), "确认卡写了之后怎么更新");
  check(/邮箱、手机这类个人信息不存/.test(card), "确认卡写了不存个人信息");
  check(!/以后自动允许/.test(card), "确认卡没有「以后自动允许」（一律要人确认）");
  await shots("2-confirm-card-zh", "[data-approval]");
  // 键盘确认：焦点放到「开始同步」上按 Enter
  const confirm = page.locator("[data-approval]").last().getByRole("button", { name: BUTTON.zh }).first();
  await confirm.focus();
  check(await confirm.evaluate((el) => el === document.activeElement), "「开始同步」能用键盘聚焦");
  await page.keyboard.press("Enter");
  // 回填进度（这一步）
  const progress = await poll("回填进度出现", async () => ((await page.locator("body").innerText()).match(/正在同步[^\n·]+ · 已回填 \d+ \/ \d+ 天[^\n]*已用/) ?? [null])[0], 60000).catch(() => null);
  check(!!progress, `这一步显示回填进度（${progress}）`);
  await shots("3-progress-zh");
  await waitIdle(s1.id);
  const body1 = await poll("回答出现", async () => {
    const t = await page.locator("body").innerText();
    return /先给你已同步部分的结果|完整 12 个月的结果/.test(t) ? t : null;
  }, 30000).catch(() => "");
  check(/先给你已同步部分的结果/.test(body1) || /完整 12 个月/.test(body1), "确认后接着回答（部分或完整）");
  const partial = /先给你已同步部分的结果/.test(body1);
  check(partial, "回填没完时先给部分答案，写明只含哪天以后");
  if (partial) {
    check(/回填中 · /.test(body1) && /还在同步历史数据：这次只算了 [^\n]+–[^\n]+/.test(body1), "卡片提醒写「回填中」与这次只算了哪一段（不写「没取全」）");
    check(!/没取全/.test(body1), "部分答案不说「没取全」");
    check(/要先同步数据/.test(body1) && !/没成功，换了做法/.test(body1), "要先同步的那一步写「要先同步数据」，不写失败");
    check((await page.locator("[data-sync-follow]").count()) === 1 && /回填中 · 已回填 \d+ \/ \d+ 天/.test(await page.locator("[data-sync-follow]").innerText()), "回答下面挂着回填状态条");
    check((await page.locator("[data-sync-follow][role=status]").count()) === 0, "状态条的文字不进读屏播报（只在阶段变化时播一句）");
    // 「查看」就在对话上打开同步抽屉，不离开这个对话
    await page.locator("[data-sync-follow-open]").click();
    await page.locator("[data-sync-drawer]").waitFor({ timeout: 10000 });
    check(page.url().includes(`/c/${s1.id}`), "状态条「查看」在对话上打开抽屉，不离开对话");
    await shots("4b-follow-drawer-zh", "[data-sync-drawer]");
    await page.keyboard.press("Escape");
    check((await page.locator("[data-card] svg path").count()) > 0, "按月的折线画出来了");
  }
  await shots("4-partial-answer-zh", "[data-card]");
  // 本体页：回填中
  await page.goto(base + "/#/ontology/core");
  await page.locator("[data-ontology-sync]").waitFor({ timeout: 30000 });
  await shots("5-ontology-row-backfilling-zh", "[data-ontology-sync]");
  await page.locator("[data-ontology-sync-open]").focus();
  await page.keyboard.press("Enter");
  await page.locator("[data-sync-drawer]").waitFor();
  await page.waitForTimeout(600);
  const drawer1 = await page.locator("[data-sync-drawer]").innerText();
  check(/回填中/.test(drawer1) && /已回填 \d+ \/ \d+ 天/.test(drawer1), "抽屉：回填中、已回填几天");
  check((await page.locator('[role="progressbar"]').count()) > 0, "抽屉：进度条（有 aria 值）");
  const fill = await page.locator("[data-sync-progress-fill]").first().evaluate((el) => el.getBoundingClientRect().width).catch(() => 0);
  check(fill > 0, `抽屉：进度条填充了（${Math.round(fill)}px）`);
  await shots("5-drawer-backfilling-zh", "[data-sync-drawer]");
  // Tab 走一遍：焦点留在抽屉里
  const tabbed = [];
  for (let k = 0; k < 6; k++) {
    await page.keyboard.press("Tab");
    tabbed.push(await page.evaluate(() => ({ inDrawer: !!document.activeElement?.closest("[role=dialog]"), text: (document.activeElement?.textContent || document.activeElement?.getAttribute("aria-label") || "").trim().slice(0, 20) })));
  }
  check(tabbed.every((x) => x.inDrawer), `Tab 焦点留在抽屉里（${tabbed.map((x) => x.text).join(" → ")}）`);
  await page.keyboard.press("Escape");
  check((await page.locator("[data-sync-drawer]").count()) === 0, "Esc 关掉抽屉");
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.activeElement?.hasAttribute("data-ontology-sync-open")), "Esc 后焦点回到「查看」");

  // 回填完 → 原对话里自动接着回答
  await poll("回填完", async () => (await syncs()).every((v) => v.status === "ready"), 300000);
  const followed = await poll("自动接着回答", async () => {
    const m = await api("GET", `/sessions/${s1.id}`);
    const text = JSON.stringify(m);
    return /数据同步完成了/.test(text) && !m.activeRun ? m : null;
  }, 180000).catch(() => null);
  check(!!followed, "回填完在原对话里自动接着回答");
  await page.goto(base + `/#/c/${s1.id}`);
  await page.waitForTimeout(1500);
  const full = await page.locator("body").innerText();
  check(/完整 12 个月的结果/.test(full), "接着回答给了完整结果");
  check((await page.locator("[data-sync-done]").count()) === 1 && /已同步完 · Kumi 按完整数据接着回答/.test(full), "接着回答的那条显示成居中系统提示");
  check(!/数据同步完成了/.test(full), "给模型的那句话不显示成用户气泡");
  check((await page.locator("[data-sync-follow]").count()) === 0, "回填完：回填状态条消失");
  check(/早先的部分结果/.test(full) && /这是回填中途先给的部分结果/.test(full) && !/预计还要约/.test(full), "回填完以后，前面的部分答案卡改成「早先的部分结果」，不再写回填中、预计");
  await shots("6-full-answer-zh", "[data-sync-done]");
  await shots("6b-full-chart-zh", "[data-card]");
  // 通知
  const notices = (await api("GET", "/notifications")).items;
  check(notices.some((n) => n.kind === "ontology_sync" && n.data.status === "done" && n.data.continued && n.data.sessionId === s1.id), "收到「已在原对话接着回答」的通知（带会话）");
  await page.locator('button[aria-label^="通知"]:visible').first().click().catch(() => {});
  await page.waitForTimeout(700);
  check(/已同步完，Kumi 已在原来的对话里接着回答/.test(await page.locator("body").innerText()), "通知写明已在原对话接着回答");
  await page.screenshot({ path: join(out, "7-notification-zh-1440.png") });
  await page.getByText(/已同步完，Kumi 已在原来的对话里接着回答/).first().click().catch(() => {});
  await page.waitForTimeout(800);
  check(page.url().includes(`/c/${s1.id}`), "点通知去原对话");

  // ================= 3. 按订单归因
  const s2 = await api("POST", "/sessions", {});
  await send(s2.id, "按订单归因，最近 30 天各广告活动的 ROAS 怎么样？");
  await waitIdle(s2.id);
  const body2 = await poll("归因回答出现", async () => {
    const t = await page.locator("body").innerText();
    return /按订单的活动参数归到广告活动后算的/.test(t) ? t : null;
  }, 30000).catch(() => "");
  check(/ROAS（自有口径）/.test(body2) && /spring_sale/.test(body2), "归因 ROAS 按广告活动算出来了");
  check(/已同步[ ·：:]/.test(body2) && /Shopify/.test(body2) && /Meta/.test(body2), "卡片出处写「已同步」和两边各自的来源");
  check(/另有 \d+ 笔订单（¥[\d,]+，约占 \d+%）对不上广告活动，没算进任何一个广告活动/.test(body2) && !/分子/.test(body2.split("按订单的活动参数")[0]), "卡片下面写了没对上广告活动的订单笔数、金额与占比（不说「分子」）");
  await shots("8-attribution-zh", "[data-card]");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  check(/ROAS/.test(await page.locator("[data-card] thead").last().innerText().catch(() => "")), "390 宽：表格里留着 ROAS 列");
  await page.setViewportSize({ width: 1440, height: 900 });

  // ================= 4. 本体页：已同步 + 出错（授权失效）
  const s3 = await api("POST", "/sessions", {});
  await send(s3.id, "把客户也同步下来");
  await page.locator("[data-sync-preview]").waitFor({ timeout: 60000 });
  await page.locator("[data-approval]").last().getByRole("button", { name: BUTTON.zh }).first().click();
  // 客户开始同步后再让 Shopify 授权失效（模拟同步途中连接被撤销）
  await poll("客户开始同步", async () => (await syncs()).some((v) => v.type === "customer"), 60000);
  fake.fail.shopify = { status: 401 };
  await poll("客户同步出错", async () => (await syncs()).some((v) => v.type === "customer" && v.status === "error"), 180000);
  await waitIdle(s3.id).catch(() => {});
  // 回填途中出错：对话里的状态条不消失，提醒色写原因与「修好后会在这里接着回答」
  await page.goto(base + `/#/c/${s3.id}`);
  const followErr = await poll("状态条出错", async () => ((await page.locator('[data-sync-follow="error"]').count()) ? await page.locator('[data-sync-follow="error"]').innerText() : null), 30000).catch(() => "");
  check(/客户同步出错：.+修好后会在这里接着回答/.test(followErr), "回填途中出错：状态条写原因、修好后会在这里接着回答");
  await shots("9b-follow-error-zh", "[data-sync-follow]");
  for (const L of ["zh", "en", "ja"]) {
    await open(L, { reduce: L === "zh" });
    await page.goto(base + "/#/ontology/core?open=sync");
    await page.locator("[data-sync-drawer]").waitFor({ timeout: 30000 });
    await page.waitForTimeout(800);
    const d = await page.locator("[data-sync-drawer]").innerText();
    if (L === "zh") {
      check(/已同步/.test(d) && /数据截至/.test(d), "抽屉：已同步、数据截至");
      check(/出错/.test(d) && /连接失效或还没连接/.test(d), "抽屉：出错并写明原因");
      check((await page.locator('[data-sync-item="customer"] [data-sync-action="connect"]').count()) === 1, "出错时主按钮「去连接」");
    }
    await shots(`9-drawer-ready-error-${L}`, "[data-sync-drawer]");
  }
  // 订单「立即更新」：正在更新（授权还失效着，更新完也会出错——同一个连接，和客户一致）
  await open("zh");
  await page.goto(base + "/#/ontology/core?open=sync");
  await page.locator("[data-sync-drawer]").waitFor({ timeout: 30000 });
  await page.locator('[data-sync-item="order"] [data-sync-action="refresh"]').click();
  await page.waitForTimeout(400);
  check(/正在更新/.test(await page.locator('[data-sync-item="order"]').innerText()), "点「立即更新」后马上显示「正在更新」");
  check(await page.locator('[data-sync-item="order"] [data-sync-action="refresh"]').evaluate((el) => el.disabled && /更新中/.test(el.textContent)), "「立即更新」留在原位、变成禁用的「更新中…」");
  await shots("10-drawer-updating-zh", "[data-sync-drawer]");
  await poll("订单更新出错", async () => (await syncs()).some((v) => v.type === "order" && v.status === "error"), 120000);
  await page.waitForTimeout(5500);
  check(/重新连好后会自动接着同步/.test(await page.locator('[data-sync-item="order"]').innerText()), "订单也出错，写明重新连好后会自动接着同步");
  // 重新连好 → 点「重试」马上接着同步
  fake.reset();
  await page.locator('[data-sync-item="customer"] [data-sync-action="resume"]').click();
  await poll("客户恢复", async () => (await syncs()).some((v) => v.type === "customer" && v.status === "ready"), 400000);
  await page.locator('[data-sync-item="order"] [data-sync-action="resume"]').click();
  await poll("订单恢复", async () => (await syncs()).every((v) => v.status === "ready"), 400000);
  await page.waitForTimeout(5500);
  await shots("11-drawer-recovered-zh", "[data-sync-drawer]");
  // 停止并删除：二次确认（Esc 取消，焦点回到按钮）
  const stop = page.locator('[data-sync-item="customer"] [data-sync-action="stop"]');
  await stop.focus();
  await page.keyboard.press("Enter");
  await page.locator('[role="alertdialog"], [role="dialog"] >> text=停止并删除').last().waitFor({ timeout: 5000 }).catch(() => {});
  check(/会删掉已同步的 [\d,]+ 条数据，不影响平台里的数据/.test(await page.locator("body").innerText()), "停止并删除有二次确认，写明删多少、不影响平台");
  await shots("12-stop-confirm-zh");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check((await syncs()).some((v) => v.type === "customer"), "取消后没有停止");
  // 成员：只能看状态，没有按钮
  const inv = await api("POST", "/members", { email: `member-${Date.now()}@kumi-sync.test`, role: "member" });
  const token = String(inv.inviteUrl).split("/#/invite/")[1];
  const acc = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "周岚", password: "sync-walk-member-1" }) });
  const memberCookie = acc.headers.get("set-cookie").split(";")[0];
  if (ctx) await ctx.close();
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await ctx.addCookies([{ name: memberCookie.split("=")[0], value: memberCookie.split("=").slice(1).join("="), url: base }]);
  await ctx.addInitScript(([w]) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", "zh");
    localStorage.setItem("kumi-locale-explicit", "1");
  }, [prep.workspaceId]);
  page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`页面错误（成员）：${e}`));
  await page.goto(base + "/#/ontology/core?open=sync");
  await page.locator("[data-sync-drawer]").waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  check(/要同步新的数据，请所有者或编辑者在对话里跟 Kumi 说一句/.test(await page.locator('[role="dialog"]').last().innerText()) && (await page.locator("[data-sync-action]").count()) === 0, "成员：只能看状态，没有按钮，说明请所有者或编辑者同步");
  await shots("13-drawer-member-zh", "[data-sync-drawer]");
} catch (e) {
  errors.push(`走查中断：${e instanceof Error ? e.stack : e}`);
  try {
    await page.screenshot({ path: join(out, "zz-failure.png") });
  } catch {}
} finally {
  writeFileSync(join(out, "walkthrough.json"), JSON.stringify({ ok: errors.length === 0, errors, notes }, null, 2));
  await browser.close().catch(() => {});
  server.kill("SIGTERM");
  await model.close();
  await fake.close();
  if (errors.length) writeFileSync(join(out, "server.log"), logs);
  console.log(JSON.stringify({ ok: errors.length === 0, errors, notes: notes.length }, null, 2));
  process.exit(errors.length ? 1 : 0);
}
