// 运行中过程与卡片的先后走查（feat/process-order，静态稿 kumi-mockups/process-order.html）：生产构建 + 随机端口 + 临时数据目录 +
// KUMI_SKIP_DOTENV=1 + 假 Meta（第二段取数故意放慢、切 8 段）+ 脚本化假模型，演示空间 v9 公共本体（准备沿用 scripts/trust-explain-setup.ts）。
// 问「上周 ROAS 最差的活动为什么差」：先取数 → 出一张卡 → 写一句过程话、接着取数（慢）→ 回答。
//   运行中：卡片下面另起第二段，第一段收成一行（aria-expanded=false）；在底部时没有「正在做」细条；往上翻到顶，细条出现在输入框上方
//   （内容是在做什么 + 取数进度），与输入框、「回到最新」不重叠，没有横向溢出；读屏的进度只有一处 aria-live；Tab 到细条、Enter 跳到那一步，
//   焦点落在那一行、细条消失。
//   结束后：两段都收成一行，最终回答在最后一段之后，细条不在；键盘展开 / 收起第一段（aria-expanded 跟着变）；刷新（历史）后同样的先后。
//   1280×800 与 420×860 各走一遍；英文、日文各看一次细条与摘要的文案。
// 用法：npm run build && node --import tsx scripts/process-order-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、ORDER_WALK_OUT（默认 /tmp/kumi-process-order/<时间戳>）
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
const out = process.env.ORDER_WALK_OUT || join("/tmp/kumi-process-order", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假平台：Meta 8–10 月每天 5 个活动 ---------------------------------------------------------------
const REGINA = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
const fake = await startFakePlatforms();
const CAMPAIGNS = ["秋冬新品种草", "品牌词搜索", "直播引流", "老客召回", "相似人群拓展"];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((name, i) => ({ id: `2385000000${i + 1}`, name, status: "ACTIVE" })));
fake.meta.insights.splice(0, Infinity);
for (let d = new Date("2026-08-01T00:00:00Z"); d <= new Date("2026-10-31T00:00:00Z"); d = new Date(d.getTime() + 86_400_000)) {
  const date = d.toISOString().slice(0, 10);
  CAMPAIGNS.forEach((name, i) => {
    const spend = 1200 + ((d.getUTCDate() * 37 + i * 131) % 900);
    fake.meta.insights.push({ campaign_id: `2385000000${i + 1}`, campaign_name: name, date_start: date, spend: String(spend), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: String(Math.round(spend * 2.3 * 100) / 100) }] });
  });
}

// ---- 脚本化模型 ---------------------------------------------------------------------------------------
const model = await startScriptedModel();
const call = (id, name, args, text, callsDelayMs) => ({ calls: [{ id, name, args }], ...(text ? { text } : {}), ...(callsDelayMs ? { callsDelayMs } : {}) });
const SEP = { from: "2026-09-01", to: "2026-09-30" };
const WEEK = { from: "2026-10-05", to: "2026-10-11" };
const LINES = {
  zh: { lead: "先按天算上周的 ROAS。", title: "ROAS（平台口径）· 上周", next: "接着看原因：按天取 9 月的花费。", answer: "上周 ROAS 低主要是花费集中在月初；9 月每天的花费见上面这一步。" },
  en: { lead: "First, daily ROAS for last week.", title: "ROAS (platform) · last week", next: "Next, daily spend for September to find the cause.", answer: "Last week's ROAS was low mainly because spend was front-loaded." },
  ja: { lead: "まず先週の日別 ROAS を計算します。", title: "ROAS（プラットフォーム）· 先週", next: "続いて原因を見るため 9 月の日別広告費を取得します。", answer: "先週の ROAS が低いのは主に月初に広告費が集中したためです。" },
};
const langOf = (q) => (/^Why/.test(q) ? "en" : /なぜ/.test(q) ? "ja" : "zh");
model.setScript("trust-walk", (i) => {
  if (!i.tools.includes("compute_metric")) return { text: "投放原因" };
  const L = LINES[langOf(i.lastUser)];
  const n = i.toolResults.length;
  if (n === 0) return call("c_roas", "compute_metric", { metric: "platform_roas", period: WEEK, groupBy: ["date"], grain: "day" }, L.lead);
  if (n === 1)
    return call("c_card", "show_card", {
      type: "chart",
      title: L.title,
      data: { kind: "bar", x: { key: "date", label: "date", type: "time" }, series: [{ key: "roas", label: "ROAS" }], rows: { $ref: "c_roas#/rows", map: { date: "/group/date", roas: "/value" } } },
      sources: [{ stepId: "c_roas" }],
    });
  // 卡片出来后写一句过程话、停一下再取数（运行中「正在写的短句」在第二段里；走查趁这时把 Meta 放慢）
  if (n === 2) return call("c_spend", "compute_metric", { metric: "spend", period: SEP, groupBy: ["date"], grain: "day" }, L.next, 2500);
  return { text: L.answer };
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-orderwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "order-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0", ONTOLOGY_LIVE_PAGE_CHUNKS: "0", ONTOLOGY_LIVE_CONCURRENCY: "2" });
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
  const scroller = () => page.locator("[data-transcript]").locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");
  const scrollTo = async (where) => {
    // 改完 scrollTop 立刻同步发一次 scroll：浏览器的 scroll 事件要到下一帧才发，这期间要是来了一次渲染（进度每秒在走），
    // 贴底跟随（useStickToBottom）还当你在底部、又拉回底部（英文 1280 那次细条等不到就是这个：页面其实没离开底部）
    await scroller().evaluate((el, w) => {
      el.scrollTop = w === "top" ? 0 : el.scrollHeight;
      el.dispatchEvent(new Event("scroll"));
    }, where);
    await sleep(400);
  };
  /** 排列：每一轮正文里工作卡片 / 卡片 / 回答的先后 */
  const order = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("[data-transcript] [data-work-card], [data-transcript] [data-card], [data-transcript] [data-superseded], [data-transcript] .prose-chat")].map((el) =>
        el.matches("[data-work-card]") ? `work:${el.getAttribute("data-work-state")}` : el.matches("[data-superseded]") ? "superseded" : el.matches(".prose-chat") ? "text" : "card",
      ),
    );
  /** 几何：通用 + 细条在输入框上方、与输入框 / 「回到最新」不重叠、不横向溢出、在窗口里 */
  const geom = async (label) => {
    const bad = await page.evaluate(geometry);
    const mine = await page.evaluate(() => {
      const outs = [];
      const strip = document.querySelector("[data-live-strip]");
      if (!strip) return outs;
      const s = strip.getBoundingClientRect();
      const overlap = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      const composer = document.querySelector("[data-composer-root]");
      if (composer && overlap(s, composer.getBoundingClientRect())) outs.push("细条和输入框重叠");
      const jump = document.querySelector('[data-slot="jump-to-latest"]');
      if (jump && overlap(s, jump.getBoundingClientRect())) outs.push("细条和「回到最新」重叠");
      if (!jump) outs.push("往上翻了却没有「回到最新」（走查前提不成立）");
      if (strip.scrollWidth > strip.clientWidth + 1) outs.push(`细条横向溢出 ${strip.scrollWidth}>${strip.clientWidth}`);
      if (s.left < 0 || s.right > innerWidth + 1 || s.bottom > innerHeight + 1) outs.push("细条出了窗口");
      const ta = document.querySelector("textarea")?.getBoundingClientRect();
      if (ta && s.bottom > ta.top + 1) outs.push("细条不在输入框上方");
      return outs;
    });
    for (const x of [...bad, ...mine]) errors.push(`[${label}] ${x}`);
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
  const expanded = (loc) => loc.getAttribute("aria-expanded");
  /** 一次完整的走查：运行中（底部 / 往上翻 / 跳回）与结束后（键盘展开收起、刷新） */
  const walk = async (lang, w, question, full) => {
    fake.reset();
    const sid = await start(question);
    await open(sid, w);
    // 卡片出来、第二句过程话开始写：把 Meta 放慢（9 月按天切 8 段，每段 5 秒、并发 2）
    await page.locator("[data-transcript] [data-card]").first().waitFor({ timeout: 60000 });
    fake.delayFn.meta = (c) => (c.path.includes("insights") ? 5000 : 0);
    await page.locator('[data-work-card][data-work-state="running"]').waitFor({ timeout: 20000 });
    const o1 = await order();
    notes.push(`${lang} ${w} 运行中排列：${o1.join(" / ")}`);
    if (o1.join(" ") !== "work:done card work:running") throw new Error("运行中的排列不对：" + o1.join(" "));
    const toggles = page.locator("[data-work-toggle]");
    if ((await expanded(toggles.nth(0))) !== "false") throw new Error("前一段没收成一行");
    if ((await expanded(toggles.nth(1))) !== "true") throw new Error("在做的一段没展开");
    // 等到第二段在取数（有进度）
    await page.locator("[data-work-card]").nth(1).locator("[data-work-progress]").waitFor({ timeout: 30000 });
    await scrollTo("bottom");
    if (await page.locator("[data-live-strip]").count()) throw new Error("在底部、看得到当前这一步时细条也出现了");
    if (full) await shot(`${lang}-运行中-在底部-${w}`);
    await scrollTo("top");
    // 卡片很矮时整页都看得见、当前这一步也在视野里：把窗口压矮到看不见为止
    if (!(await page.locator("[data-live-strip]").count())) {
      await page.setViewportSize({ width: w, height: 520 });
      await scrollTo("top");
    }
    await page.locator("[data-live-strip]").waitFor({ timeout: 5000 });
    const stripText = (await page.locator("[data-live-strip]").innerText()).replace(/\s+/g, " ");
    notes.push(`${lang} ${w} 细条：${stripText}`);
    const want = { zh: /正在从 Meta 取数/, en: /Fetching data from Meta/, ja: /Meta からデータを取得中/ }[lang];
    if (!want.test(stripText)) throw new Error("细条里没有分步进度：" + stripText);
    if (lang === "en" && /[一-鿿]/.test(stripText)) throw new Error("英文细条里有中文：" + stripText);
    const lives = await page.evaluate(() => [...document.querySelectorAll('[aria-live="polite"]')].filter((el) => /Meta/.test(el.textContent ?? "")).length);
    if (lives !== 1) throw new Error(`读屏的取数进度有 ${lives} 处（应只有细条那一处）`);
    await geom(`${lang} 运行中往上翻 ${w}`);
    await shot(`${lang}-运行中-往上翻-细条-${w}`);
    if (full) {
      // 键盘：焦点到细条、Enter 跳过去；焦点落在那一行（或这一段的标题行），细条消失
      await page.locator("[data-live-strip]").focus();
      await page.keyboard.press("Enter");
      await sleep(900);
      const focus = await page.evaluate(() => {
        const a = document.activeElement;
        return a ? `${a.tagName}${a.closest("[data-work-current]") ? " 当前行" : a.matches("[data-work-toggle]") ? " 标题行" : ""}` : "无";
      });
      notes.push(`${lang} ${w} 跳过去后焦点：${focus}`);
      if (!/当前行|标题行/.test(focus)) throw new Error("跳过去后焦点没落到那一步：" + focus);
      if (await page.locator("[data-live-strip]").count()) throw new Error("跳到那一步后细条还在");
      await shot(`${lang}-跳到这一步后-${w}`);
    }
    await page.setViewportSize({ width: w, height: w === 420 ? 860 : 800 });
    // 结束后
    await page.locator('[data-work-card][data-work-state="running"]').waitFor({ state: "detached", timeout: 90000 });
    await sleep(800);
    if (await page.locator("[data-live-strip]").count()) throw new Error("运行结束后细条还在");
    const o2 = await order();
    notes.push(`${lang} ${w} 结束后排列：${o2.join(" / ")}`);
    if (o2.join(" ") !== "work:done card work:done text") throw new Error("结束后的排列不对：" + o2.join(" "));
    const metas = await page.locator("[data-work-meta]").allInnerTexts();
    const titles = await page.locator("[data-work-title]").allInnerTexts();
    notes.push(`${lang} ${w} 两段摘要：${titles.map((t, k) => `${t} ${metas[k]}`).join(" ｜ ")}`);
    await scrollTo("top");
    await geom(`${lang} 结束后 ${w}`);
    await shot(`${lang}-结束后-${w}`);
    if (full) {
      // 键盘展开 / 收起第一段
      const t0 = page.locator("[data-work-toggle]").first();
      await t0.focus();
      await page.keyboard.press("Enter");
      await sleep(300);
      if ((await expanded(t0)) !== "true") throw new Error("Enter 没展开第一段");
      await geom(`${lang} 结束后展开第一段 ${w}`);
      await shot(`${lang}-结束后-展开第一段-${w}`);
      await page.keyboard.press(" ");
      await sleep(300);
      if ((await expanded(t0)) !== "false") throw new Error("空格没收起第一段");
      // 历史：刷新后同样的先后
      await page.reload();
      await page.locator("[data-transcript] [data-work-card]").first().waitFor({ timeout: 20000 });
      await sleep(500);
      const o3 = await order();
      if (o3.join(" ") !== o2.join(" ")) throw new Error(`刷新（历史）后排列变了：${o3.join(" ")}`);
      await scrollTo("top");
      await shot(`${lang}-历史会话-${w}`);
    }
  };

  for (const w of [1280, 420]) await step(`zh ${w}`, () => walk("zh", w, "上周 ROAS 最差的活动为什么差？", true));
  await step("en", async () => {
    await setLang("en");
    for (const w of [1280, 420]) await walk("en", w, "Why was last week's ROAS so poor?", false);
  });
  await step("ja", async () => {
    await setLang("ja");
    for (const w of [1280, 420]) await walk("ja", w, "先週の ROAS はなぜ悪かった？", false);
  });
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
