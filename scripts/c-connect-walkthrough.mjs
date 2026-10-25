// C 成熟连接走查（docs/superpowers/specs/2026-10-25-c-design.md §3「首次使用旅程」、§4「全部状态」）：
// 生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 脚本化假模型 + 假平台（tests/helpers/fake-ad-platforms.ts）。
//   G1 问「上周 Google Ads 花了多少」→ 回答下面「连接 Google Ads」→ 一点就建好内置模板、抽屉打开在「认证与连接」，「在 Google Ads 上要做的事」展开
//   G2 （假平台地址）填令牌、填 developer-token → 自动发布 → 回到对话 → 卡片上直接填客户编号（123-456-7890）
//   G3 developer token 只有测试权限：卡片写出修法（去 API 中心申请基本权限）
//   G4 修好后再填 → 卡片上出第一个数（花费 · 昨天 · Google Ads）→ Kumi 接着答
//   S1 Shopify：「连接 Shopify」→ 第 1 步店铺地址；填自定义域名给修法；填对了显示 xxx.myshopify.com、出现 Client ID 表单
//   A1 GA4 抽屉：中 / 英 / 日；键盘展开收起「在 X 上要做的事」；减少动态效果
// 每张截图 1440 与 390、浅色；截图前量几何（不横向滚动、抽屉里的步骤与按钮没被裁掉）。
// 用法：npm run build 后 node --import tsx scripts/c-connect-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/c）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/c");
mkdirSync(out, { recursive: true });
const TZ = "Asia/Shanghai";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[c-walk] ${s}\n`);
const errors = [];
const passed = [];
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};
const ymd = (offset) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86_400_000));

// ---------------------------------------------------------------- 假 Google Ads：三个活动、近 14 天每天都有花费（CNY）
const fake = await startFakePlatforms();
fake.google.campaigns.splice(0, Infinity, { campaign: { id: "9001", name: "品牌词搜索", status: "ENABLED" } }, { campaign: { id: "9002", name: "秋季新品购物", status: "ENABLED" } }, { campaign: { id: "9003", name: "再营销展示", status: "ENABLED" } });
for (let d = -14; d <= -1; d++)
  for (const [id, name, cost] of [["9001", "品牌词搜索", 820], ["9002", "秋季新品购物", 1460], ["9003", "再营销展示", 390]])
    fake.google.rows.push({ campaign: { id, name }, segments: { date: ymd(d) }, metrics: { costMicros: String(Math.round(cost * (d === -1 ? 1.12 : 1) * 1e6)), conversionsValue: cost * 3 }, customer: { currencyCode: "CNY", id: FAKE_IDS.googleCustomer } });
const GOOGLE = fake.integrations().google_ads;

// ---------------------------------------------------------------- 假模型（OpenAI 兼容流）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((b) => b?.text ?? "").join("") : "");
const jsonOf = (s) => {
  const t = String(s ?? "");
  const k = t.indexOf("{");
  for (let e = t.lastIndexOf("}"); k >= 0 && e > k; e = t.lastIndexOf("}", e - 1)) {
    try {
      return JSON.parse(t.slice(k, e + 1));
    } catch {
      /* 往前找 */
    }
  }
  return null;
};
let calls = 0;
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const called = after.flatMap((m) => m.tool_calls ?? []);
  const has = (name) => called.some((c) => c.function?.name === name);
  const resultOf = (name) => {
    const id = [...called].reverse().find((c) => c.function?.name === name)?.id;
    const r = after.find((m) => m.role === "tool" && m.tool_call_id === id);
    return r ? textOf(r) : null;
  };
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return { text: "Google Ads 上周花费" };
  if (/接好了/.test(user) && tools.includes("compute_metric")) {
    if (!has("compute_metric")) return { calls: [{ id: `c_m_${++calls}`, name: "compute_metric", args: { metric: "spend", period: "last_week", filters: { platform: "google_ads" } } }] };
    const r = jsonOf(resultOf("compute_metric"));
    const v = r?.total?.value;
    if (typeof v !== "number") return { text: "这次没算出来：" + String(resultOf("compute_metric")).slice(0, 160) };
    return { text: `上周（${r.period?.from} 至 ${r.period?.to}）Google Ads 一共花了 ¥${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(v)}，其中「秋季新品购物」花得最多。（花费 · 平台口径，默认口径）` };
  }
  if (/Google Ads|Shopify|GA4/.test(user)) return { text: "这个数要先接上对应平台的数据才能算。" };
  return { text: "好的。" };
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    let step;
    try {
      step = decide(j);
    } catch (e) {
      step = { text: "假模型出错：" + e.message };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.text) chunk({ content: step.text });
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-c-walk-"));
const env = walkthroughEnv({ KUMI_ANSWER_FIRST: "on", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", TZ });
// 服务带一个假的意图判断（scripts/c-walk-server.ts）：字面的「接上 Google Ads」走先接后答（设计复核 C2）
env.KUMI_CLIENT_DIR = join(process.cwd(), "dist/client/");
env.WALK_INTENTS = JSON.stringify({ "接上 Google Ads": { "connect_platform:google_ads": 0.97 } });
const server = spawn(process.execPath, ["--import", "tsx", "scripts/c-walk-server.ts", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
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
const prov = await owner("/resources", "POST", { kind: "provider", name: "团队模型", data: { protocol: "openai", baseUrl: modelBase, model: "c-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);
await owner("/settings/timezone", "PUT", { timezone: TZ });
// 跳过「开始使用 Kumi」（这条走查只看接平台）
for (const step of ["role", "connect", "answer", "today", "invite"]) await owner("/onboarding/act", "POST", { step, choice: "skip" }).catch(() => {});

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: o.locale ?? "zh-CN", timezoneId: TZ, reducedMotion: o.reducedMotion ?? "no-preference" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      if (l) {
        localStorage.setItem("kumi-locale", l);
        localStorage.setItem("kumi-locale-explicit", "1");
      }
    }, [ws, o.uiLocale ?? ""]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  /** 两宽、浅色；先量：页面不横向滚动、看得到的抽屉 / 卡片里的按钮和步骤没被裁掉 */
  const shot = async (page, name, o = {}) => {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      if (o.top) await page.locator(o.top).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
      if (o.center) await page.locator(o.center).first().evaluate((el) => el.scrollIntoView({ block: "center" })).catch(() => {});
      await page.waitForTimeout(150);
      const geo = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const over = doc.scrollWidth > doc.clientWidth + 1;
        const sel = "[role=dialog] button, [role=dialog] input, [data-platform-guide] li, [data-platform-guide] a, [data-integration-first-answer], [data-answer-first-manual] button, [data-answer-first-manual] input, [data-connect-offer] button";
        const clipped = [...document.querySelectorAll(sel)].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        }).map((b) => (b.textContent || b.getAttribute("aria-label") || b.tagName).trim().slice(0, 30));
        return { over, clipped };
      });
      check(!geo.over, `${name} @${w}：页面不横向滚动`);
      check(geo.clipped.length === 0, `${name} @${w}：按钮、输入框、步骤没被左右裁掉${geo.clipped.length ? "：" + geo.clipped.join("｜") : ""}`);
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
  const newSession = async (page) => {
    const sid = (await owner("/sessions", "POST", {})).body.id;
    await page.goto(`${base}/#/c/${sid}`);
    await page.locator("[data-composer-root] textarea").first().waitFor({ timeout: 20000 });
    return sid;
  };
  const ask = async (page, text) => {
    await page.locator("[data-composer-root] textarea").first().fill(text);
    await page.keyboard.press("Enter");
  };
  const integrationByName = async (name) => ((await owner("/resources?kind=integration")).body ?? []).find((x) => x.name === name);

  // =========================== G0 字面的「接上 Google Ads」（设计复核 C2） ===========================
  const { page } = await open();
  const g0 = await newSession(page);
  const tz0 = Date.now();
  await ask(page, "接上 Google Ads");
  await until(() => page.getByText(/建好了，只差你来做一步/).first().isVisible(), "G0 说「接上 Google Ads」：当场建好、停在人要做的一步");
  const g0text = await page.locator("main").innerText();
  check(/developer token/.test(g0text) && /Google Cloud/.test(g0text) && !/系统用户令牌/.test(g0text), "G0 收尾话按 Google Ads 写（Google Cloud 授权 + developer token）");
  check((await page.locator("[data-approval-allow]").count()) === 0, "G0 没有「保存集成」确认卡");
  check((await page.getByRole("button", { name: "去连接" }).count()) > 0, "G0 卡片上有「去连接」");
  check(Date.now() - tz0 < 15000, `G0 从发送到卡片出来 ${Math.round((Date.now() - tz0) / 100) / 10} 秒（不等模型写定义）`);
  await shot(page, "G0-说接上GoogleAds", { center: "text=建好了，只差你来做一步" });

  // =========================== G 问数时回答下面的「连接 Google Ads」 ===========================
  const gsid = await newSession(page);
  await ask(page, "上周 Google Ads 花了多少？");
  const offer = page.locator('[data-connect-offer-platform="google_ads"]');
  await until(() => offer.isVisible(), "回答下面的「连接 Google Ads」");
  await shot(page, "G1a-回答下面连接GoogleAds", { center: "[data-connect-offer]" });
  const t0 = Date.now();
  await offer.click();
  const drawer = page.getByRole("dialog");
  await until(() => drawer.locator('[data-platform-guide="google_ads"]').isVisible(), "抽屉里「在 Google 上要做的事」");
  check(Date.now() - t0 < 5000, `G1 点「连接 Google Ads」到抽屉打开 ${Date.now() - t0} ms（不等模型写定义）`);
  check(new URL(page.url()).hash.startsWith(`#/c/${gsid}`), "G1 抽屉盖在这条对话上打开，没有跳到「连接与能力」（设计复核 C1）");
  check((await page.locator("[data-approval-allow]").count()) === 0, "G1 没有「保存集成」确认卡");
  const order = await drawer.evaluate((d) => {
    const auth = d.querySelector("#int-auth-title");
    const name = d.querySelector("#int-name");
    return !!auth && !!name && !!(auth.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  check(order, "G1 没连上时「认证与连接」排在名称、说明前面");
  const guideText = await drawer.locator('[data-platform-guide="google_ads"]').innerText();
  check(/developer token/.test(guideText) && /回调地址/.test(guideText) && /Google Ads API/.test(guideText) && /正式版/.test(guideText) && /需要：/.test(guideText), "G1 平台步骤写到需要什么、启用 API、发布成正式版、回调地址、developer token");
  check((await drawer.locator('[data-platform-guide="google_ads"]').getAttribute("open")) !== null, "G1 没连上时步骤是展开的");
  check((await drawer.getByRole("button", { name: "发布", exact: true }).count()) === 0, "G1 没连上时不显示「发布」（设计复核 I3）");
  const dtext = await drawer.innerText();
  check(/developer-token/.test(dtext) && /login-customer-id/.test(dtext), "G1 额外请求头里有 developer-token（必填）与 login-customer-id（可选）");
  await shot(page, "G1b-抽屉-在Google上要做的事");
  await shot(page, "G1c-抽屉-OAuth三步", { center: "text=填写 Client ID 与 Client Secret" });
  await shot(page, "G1d-抽屉-额外请求头", { center: 'section[aria-labelledby^="int-headers-"]' });

  // ---- G2：假平台地址（模拟所有者在 Google 那边做完、授权回来）：令牌与 developer-token 在对话里的抽屉里填
  const gi = await integrationByName("Google Ads");
  check(!!gi, "G2 建好了「Google Ads」集成（内置模板，「接上」与「连接」复用同一个）");
  const full = (await owner(`/resources/${gi.id}`)).body;
  const put = await owner(`/resources/${gi.id}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: GOOGLE.data.baseUrl, auth: { type: "bearer" } } });
  check(put.status < 300, "G2 换成假平台地址（只为走查）");
  await page.keyboard.press("Escape");
  await sleep(400);
  await page.getByRole("button", { name: "去连接" }).last().click();
  const token = page.locator('section[aria-label="工作空间凭据"] input').first();
  await token.waitFor({ timeout: 15000 });
  await token.fill(JSON.parse(GOOGLE.secret).token);
  await page.getByRole("button", { name: "保存凭据" }).click();
  await sleep(800);
  const hdr = page.locator('input[id$="-developer-token"]').first();
  await hdr.fill("dev-token-walk");
  // 客户账号列表是空的（经理账号代管的常见情况）：卡片上直接填
  fake.fail.google_ads = { status: 200, body: { resourceNames: [] }, match: (c) => c.path.endsWith(":listAccessibleCustomers") };
  await page.getByRole("button", { name: "保存请求头" }).click();
  await until(async () => (await page.getByRole("dialog").count()) === 0, "G2 接好后抽屉自己关上，回到这条对话");
  check(new URL(page.url()).hash.startsWith(`#/c/${gsid}`), "G2 一直在这条对话里");
  await sleep(900);
  const toasts = await page.locator("[data-sonner-toast]").count();
  check(toasts <= 1, `G2 接好只留一条提示（现在 ${toasts} 条，设计复核 C3）`);
  await until(async () => !/搭建中/.test(await page.locator("aside").first().innerText()), "G2 接好后侧栏不再写「搭建中」（已知小问题 1）");
  const sname = (await owner(`/sessions/${gsid}`)).body?.session?.name;
  check(!!sname && sname !== "Google Ads", `G2 会话名留着问题（${sname}），不改成平台名（设计复核 C1）`);
  const manual = page.locator('[data-answer-first-manual="google_customer_id"]');
  await until(() => manual.isVisible(), "G2 卡片上「直接填客户编号」");
  await shot(page, "G2-卡片上填客户编号", { center: "[data-answer-first-manual]" });

  // ---- G3：developer token 只有测试权限
  fake.fail.google_ads = {
    status: 403,
    body: { error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure", errors: [{ errorCode: { authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED" }, message: "The developer token is only approved for use with test accounts. To access non-test accounts, apply for Basic or Standard access." }] }] } },
    match: (c) => c.path.endsWith("googleAds:search"),
  };
  await page.locator("[data-answer-first-manual-input]").fill("123-456-7890");
  await page.locator("[data-answer-first-manual-submit]").click();
  await until(() => page.locator("[data-answer-first-setup-error]").isVisible(), "G3 卡片上写出 developer token 只有测试权限");
  const errText = await page.locator("[data-answer-first-setup-error]").innerText();
  check(/API 中心/.test(errText) && /编号先不用改/.test(errText) && !/HTTP 403|PERMISSION_DENIED/.test(errText), "G3 修法指到 API 中心、说明编号没错，正文不露 HTTP 码（设计复核 C4）");
  check((await page.locator("[data-answer-first-manual-input]").getAttribute("aria-invalid")) !== "true", "G3 输入框不标红（问题不在编号）");
  check((await page.locator("[data-answer-first-setup-error]").getByRole("button", { name: "打开集成" }).count()) === 1, "G3 修法旁有「打开集成」");
  await shot(page, "G3-出错给修法", { center: "[data-answer-first-manual]" });

  // ---- G4：修好（假平台恢复）→ 再填 → 第一个数 → 接着答
  fake.fail.google_ads = { status: 200, body: { resourceNames: [] }, match: (c) => c.path.endsWith(":listAccessibleCustomers") };
  await page.locator("[data-answer-first-manual-submit]").click();
  const first = page.locator("[data-integration-first-answer]");
  await until(() => first.isVisible(), "G4 卡片上出第一个数");
  const ft = await first.innerText();
  check(/花费/.test(ft) && /昨天/.test(ft) && /Google Ads/.test(ft), `G4 第一个数写明指标、时间、平台：${ft.replace(/\s+/g, " ")}`);
  await until(() => page.getByText(/上周（.*Google Ads 一共花了/).first().isVisible(), "G4 Kumi 接着答完原问题");
  check(Date.now() - t0 < 60000, `G 从点「连接 Google Ads」到看到第一个数（走查里人做的步骤是脚本代填）${Math.round((Date.now() - t0) / 1000)} 秒`);
  await shot(page, "G4-第一个数与回答", { center: "[data-integration-first-answer]" });
  fake.fail.google_ads = undefined;

  // =========================== S Shopify：店铺地址 ===========================
  await newSession(page);
  await ask(page, "上周 Shopify 卖了多少？");
  const sOffer = page.locator('[data-connect-offer-platform="shopify"]');
  await until(() => sOffer.isVisible(), "回答下面的「连接 Shopify」");
  await sOffer.click();
  const shop = page.getByRole("dialog").locator('input[id^="int-shop-"]');
  await until(() => shop.isVisible(), "S1 第 1 步店铺地址");
  check((await page.getByRole("dialog").locator('input[id^="int-oauth-cid"]').count()) === 0, "S1 没填店铺前不出 Client ID 表单");
  check(new URL(page.url()).hash.startsWith("#/c/"), "S1 店铺地址也在对话上就地填");
  await shot(page, "S1-店铺地址", { top: "#int-auth-title" });
  await shop.fill("www.acme-boots.com");
  await shop.press("Enter");
  await until(() => page.getByText(/不是店铺的自定义域名/).first().isVisible(), "S2 填自定义域名给出修法");
  await shot(page, "S2-自定义域名的修法", { center: 'input[id^="int-shop-"]' });
  await shop.fill("https://admin.shopify.com/store/acme-boots/orders");
  await shop.press("Enter");
  await until(() => page.locator("[data-shopify-shop]").isVisible(), "S3 认出后台网址里的店铺");
  check(/acme-boots\.myshopify\.com/.test(await page.locator("[data-shopify-shop]").innerText()), "S3 显示 acme-boots.myshopify.com");
  check((await page.getByRole("dialog").locator('input[id^="int-oauth-cid"]').count()) === 1, "S3 填好店铺后出现 Client ID 表单");
  await shot(page, "S3-店铺已填", { center: "[data-shopify-shop]" });
  await page.keyboard.press("Escape");

  // =========================== A GA4：三语、键盘、减少动态效果 ===========================
  await newSession(page);
  await ask(page, "上周 GA4 的访问量怎么样？");
  const aOffer = page.locator('[data-connect-offer-platform="ga4"]');
  await until(() => aOffer.isVisible(), "回答下面的「连接 GA4」");
  await aOffer.click();
  await until(() => page.locator('[data-platform-guide="ga4"]').isVisible(), "A1 GA4 抽屉的平台步骤");
  const ga = await integrationByName("Google Analytics 4");
  await page.keyboard.press("Escape");
  for (const [loc, ui] of [["zh-CN", "zh"], ["en-US", "en"], ["ja-JP", "ja"]]) {
    const L = await open({ locale: loc, uiLocale: ui, reducedMotion: "reduce" });
    await L.page.goto(`${base}/#/connections/integrations?id=${encodeURIComponent(ga.id)}`);
    const g = L.page.locator('[data-platform-guide="ga4"]');
    await until(() => g.isVisible(), `A1 ${ui}：平台步骤`);
    const tx = await g.innerText();
    if (ui === "en") check(/What to do in Google/.test(tx) && /Google Analytics Data API/.test(tx) && !/[一-鿿]/.test(tx), "A1 en：步骤全是英文");
    if (ui === "ja") check(/Google\s側でやること/.test(tx) && !/[们这个请]/.test(tx), `A1 ja：步骤是日文${/Google\s側でやること/.test(tx) ? "" : "：" + tx.slice(0, 80)}`);
    // 键盘：焦点移到「在 GA4 上要做的事」，回车收起、再回车展开；减少动态效果下箭头不做过渡
    await g.locator("summary").focus();
    await L.page.keyboard.press("Enter");
    const closed = (await g.getAttribute("open")) === null;
    await L.page.keyboard.press("Enter");
    const reopened = (await g.getAttribute("open")) !== null;
    check(closed && reopened, `A1 ${ui}：键盘回车能收起、展开平台步骤`);
    const focusRing = await g.locator("summary").evaluate((el) => getComputedStyle(el).boxShadow !== "none");
    check(focusRing, `A1 ${ui}：键盘焦点有可见的焦点环`);
    const dur = await g.locator("summary svg").evaluate((el) => getComputedStyle(el).transitionDuration);
    check(parseFloat(dur) <= 0.01, `A1 ${ui}：减少动态效果时箭头不做过渡（${dur}）`);
    await shot(L.page, `A1-GA4抽屉-${ui}`, { top: "#int-auth-title" });
    await L.ctx.close();
  }
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  model.close();
  await fake.close();
}
writeFileSync(join(out, "walkthrough-result.json"), JSON.stringify({ passed, errors }, null, 2));
log(`通过 ${passed.length} 项，问题 ${errors.length} 项；截图在 ${out}`);
if (errors.length) {
  for (const e of errors) log("  ✖ " + e);
  process.exitCode = 1;
}
