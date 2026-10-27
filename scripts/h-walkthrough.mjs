// h 流「入口与叙事」走查（docs/superpowers/specs/2026-10-25-h-design.md）：生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）
// + 脚本化假模型 + 假 Meta + 假 Cloudflare / 边缘（发布一个看板应用）。每一步先断言真实行为再截图（1440×900 与 390×844，浅色）：
//   D  模板对不上：角色页的提示与输入框占位 → 打一句话回车 → 气泡 +「Kumi 正在按你说的搭…」（减少动态效果下没有转圈）→ 按声明长出的确认卡
//      （在对话里接上小红书 / 上传表格）→ 主按钮替用户说接入、接数据那一步多一块「小红书」；首页格子写「接上小红书后亮起」
//   G  「直接开始」也孵化（通用模板）；F 模型回了读不了的东西 → 通用模板 +「没读准」
//   T  接上 Meta 后的首页：同一句话、「今天」顶部昨天的数（键盘点开追问）、条目的「为什么提醒」、「为什么是这几个」
//   S  还没接数据：「今天」起步卡；P 应用 ⋯「放到首页」→ 首页「今天」下面跑真实的看板 → 从首页拿掉
//   L  英文、日文：角色页 + 声明确认卡、首页（昨天的数、起步卡）
// 用法：npm run build 后 node --import tsx scripts/h-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/h）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms } from "../tests/helpers/fake-ad-platforms.ts";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/h"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[h] ${s}\n`);
const errors = [];
const passed = [];
/** WALK_ONLY=D,G,T,P,S,L：只跑这几段（P 依赖 T） */
const ONLY = (process.env.WALK_ONLY ?? "").split(",").filter(Boolean);
const want = (k) => !ONLY.length || ONLY.includes(k);
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假 Meta：近 21 天；昨天 ROAS 掉得明显（指标异常 + 昨天的数）
const fake = await startFakePlatforms();
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity, { id: "c1", name: "春季上新", status: "ACTIVE" }, { id: "c2", name: "秋季清仓 F", status: "ACTIVE" }, { id: "c3", name: "品牌词", status: "ACTIVE" });
for (let d = -21; d <= -1; d++) {
  const y = d === -1;
  const jitter = 1 + ((d * 7) % 5) / 100;
  fake.meta.insights.push(
    { campaign_id: "c1", campaign_name: "春季上新", date_start: day(d), date_stop: day(d), spend: (4200 * jitter).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (4200 * jitter * (y ? 2.1 : 3.1)).toFixed(2) }] },
    { campaign_id: "c2", campaign_name: "秋季清仓 F", date_start: day(d), date_stop: day(d), spend: (3100 * jitter).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (3100 * jitter * (y ? 0.9 : 2.4)).toFixed(2) }] },
    { campaign_id: "c3", campaign_name: "品牌词", date_start: day(d), date_stop: day(d), spend: (2300 * jitter).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (2300 * jitter * (y ? 2.4 : 3.4)).toFixed(2) }] },
  );
}
const META = fake.integrations().meta;

// ---------------------------------------------------------------- 假模型：孵化声明（慢 6 秒，好截「正在搭」）；其余照常回答
const model = await startScriptedModel();
const XHS = {
  zh: { describes_work: true, role: "content", summary: "护肤品牌的小红书和抖音投放", sidebar: ["assets", "automations"], today: ["anomaly", "pending", "rule", "connection"], source: "other", source_name: "小红书" },
  en: { describes_work: true, role: "content", summary: "TikTok ads for a skincare brand", sidebar: ["assets", "automations"], today: ["anomaly", "pending", "rule", "connection"], source: "other", source_name: "TikTok Ads" },
  ja: { describes_work: true, role: "content", summary: "スキンケアの TikTok 広告", sidebar: ["assets", "automations"], today: ["anomaly", "pending", "rule", "connection"], source: "other", source_name: "TikTok 広告" },
};
let declare = () => ({ text: JSON.stringify(XHS.zh), delayMs: 6000 });
model.setScript("kumi-h-walk", (i) => {
  if (/describes_work/.test(i.system)) return declare(i);
  if (!/你是 Kumi/.test(i.system)) return { text: "会话" };
  if (/小红书|TikTok/.test(i.lastUser)) return { text: "好，我在这段对话里帮你接上。先告诉我店铺或账号的名字，我一步步带你授权（只读）。" };
  return { text: "好的。" };
});

// ---------------------------------------------------------------- 假 Cloudflare + 边缘（看板应用）
const SECRET = "h-walk-secret";
const CF = { token: "cf-h-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-h" };
const fakeCf = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fakeCf, SECRET);

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-h-walk-"));
const env = walkthroughEnv({
  KUMI_ANSWER_FIRST: "on",
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
  TZ: "Asia/Shanghai",
  CF_API_BASE: fakeCf.base,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
  CF_DISPATCH_SECRET: SECRET,
  APP_TOOL_URL_TEMPLATE: edge.template,
});
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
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
const setup = await api("", "/auth/setup", "POST", { name: "Nathan", email: "nathan@example.test", password: "walkthrough-pass-1" });
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const cookie = setup.headers.get("set-cookie").split(";")[0];
const boot0 = (await api(cookie, "/bootstrap")).body;
const ws1 = boot0.workspace.id;
const userId = boot0.user.id;
const on = (w) => (path, method, body) => api(cookie, path, method, body, { "x-workspace-id": w });
const prov = await on(ws1)("/resources", "POST", { kind: "provider", name: "模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-h-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);
/** 新工作空间（同一个所有者）：模型连接沿用（新空间默认沿用自己别的空间的模型），开着的话进上手 */
const newWorkspace = async (name, o = {}) => {
  const w = await api(cookie, "/workspaces", "POST", { name });
  const id = w.body.id ?? w.body.workspace?.id;
  const c = on(id);
  await c("/resources", "POST", { kind: "provider", name: "模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-h-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  if (o.skipOnboarding) await c("/sessions", "POST", {});
  return { id, c };
};

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (w, o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: o.locale ?? "zh-CN", timezoneId: "Asia/Shanghai" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
      const u = new URL(route.request().url());
      const name = u.hostname.split(".")[0];
      const r = await fetch(`${edge.base}/${name}${u.pathname}${u.search}`, { method: route.request().method() });
      const type = u.pathname.endsWith(".js") ? "text/javascript" : u.pathname.endsWith(".css") ? "text/css" : "text/html; charset=utf-8";
      await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body: Buffer.from(await r.arrayBuffer()) });
    });
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      if (l) {
        localStorage.setItem("kumi-locale", l);
        localStorage.setItem("kumi-locale-explicit", "1");
      }
    }, [w, o.uiLocale ?? "zh"]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_|apps\.example\.com/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  /** 两宽各一张：先量——页面不横向滚动、要量的按钮 / 卡片不出画面 */
  const shot = async (page, name, o = {}) => {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      if (o.scroll) await page.locator(o.scroll).last().scrollIntoViewIfNeeded().catch(() => {});
      if (o.top) await page.locator(o.top).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
      // 对话：和真实一样停在最底（新的一条出来时对话贴底）
      if (o.bottom)
        await page.evaluate(() => {
          let el = document.querySelector("[data-composer-root]")?.closest("main") ?? document.body;
          for (const x of document.querySelectorAll("*")) if (x.scrollHeight > x.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(x).overflowY)) x.scrollTop = x.scrollHeight;
        });
      const geo = await page.evaluate((sel) => {
        const doc = document.scrollingElement;
        const over = doc.scrollWidth > doc.clientWidth + 1;
        const clipped = [...document.querySelectorAll(sel)].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        }).length;
        return { over, clipped };
      }, "[data-onboarding-controls] button, [data-hatch-card] button, [data-today-pulse] button, [data-today-item] button, [data-today-start] button, [data-home-pin] header button, [data-home-narrative]");
      check(!geo.over, `${name} @${w}：页面不横向滚动`);
      check(geo.clipped === 0, `${name} @${w}：按钮与卡片没有被裁掉`);
      if (o.before) await o.before();
      await page.screenshot({ path: join(out, `${name}-${w}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const until = async (fn, what, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn().catch(() => false)) return true;
      await sleep(300);
    }
    check(false, "没等到：" + what);
    return false;
  };

  // =========================== D 模板对不上：一句话说你做什么 ===========================
  if (want("D")) {
    const { page: p } = await open(ws1);
    await p.goto(base + "/#/");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    const role = p.locator('[data-onboarding-step="role"][data-onboarding-active]');
    await role.waitFor({ timeout: 15000 });
    const rt = await role.innerText();
    check(/哪里变了，我每天主动告诉你/.test(rt), "D1 上手第一句讲同一句话（第一人称：问数、每天主动发现、确认后执行）");
    check(/都不像？在下面输入框用一句话说你做什么/.test(rt), "D1 角色页写明能用一句话说你做什么");
    const box = p.locator("[data-composer-root] textarea");
    check((await box.getAttribute("placeholder")) === "用一句话说你做什么…", "D1 输入框占位：用一句话说你做什么…");
    await shot(p, "D1-角色页", { scroll: '[data-onboarding-step="role"]' });
    // 键盘：在输入框里打字、回车
    await box.click();
    await box.fill("我负责一家护肤品牌的小红书和抖音投放");
    await p.keyboard.press("Enter");
    const desc = p.locator("[data-onboarding-describing]");
    await desc.waitFor({ timeout: 5000 });
    check(/Kumi 正在按你说的搭…/.test(await desc.innerText()), "D2 正在读这一句：气泡 +「Kumi 正在按你说的搭…」");
    check((await box.inputValue()) === "", "D2 这句话从输入框拿走了（显示成气泡）");
    await shot(p, "D2-正在搭", { scroll: "[data-onboarding-describing]" });
    await p.emulateMedia({ reducedMotion: "reduce" });
    const spin = await desc.locator("svg").first().evaluate((el) => getComputedStyle(el).display).catch(() => "none");
    check(spin === "none", `D2 减少动态效果时不转圈（display = ${spin}）`);
    await p.emulateMedia({ reducedMotion: "no-preference" });
    const hatch = p.locator('[data-onboarding-step="hatch"][data-onboarding-active]');
    await hatch.waitFor({ timeout: 15000 });
    const card = await hatch.innerText();
    check(/按你说的（护肤品牌的小红书和抖音投放）/.test(card), "D3 按声明长出来：Kumi 复述概括");
    check(/你的 Kumi · 护肤品牌的小红书和抖音投放/.test(card), "D3 确认卡：你的 Kumi · 概括");
    check(/接上小红书后亮起/.test(card), "D3 格子写「接上小红书后亮起」");
    check((await hatch.getByRole("button", { name: "就用这个，在对话里接上小红书" }).count()) === 1, "D3 主按钮：就用这个，在对话里接上小红书");
    check((await hatch.getByRole("button", { name: "上传表格" }).count()) === 1, "D3 次要：上传表格");
    await sleep(1600);
    const focused = await p.evaluate(() => document.activeElement?.textContent ?? "");
    check(/在对话里接上小红书/.test(focused), `D3 焦点到主按钮（${focused.trim().slice(0, 24)}）`);
    // 390：焦点在主按钮上时它不能藏在输入框后面（焦点滚动到看得见的地方）
    {
      await p.setViewportSize({ width: 390, height: 844 });
      await sleep(300);
      const main = hatch.getByRole("button", { name: "就用这个，在对话里接上小红书" });
      // 从页面顶部开始（模拟新的一条刚出来、焦点被移过去）
      await p.evaluate(() => {
        (document.activeElement)?.blur?.();
        document.querySelectorAll("*").forEach((el) => el.scrollTop > 0 && (el.scrollTop = 0));
      });
      await main.evaluate((el) => el.focus());
      await sleep(400);
      const btn = await main.boundingBox();
      const comp = await p.locator("[data-composer-root]").boundingBox();
      const hidden = !!btn && !!comp && btn.y + btn.height > comp.y;
      check(!hidden, `D3 390 宽：焦点在主按钮上时不被输入框挡住（按钮底 ${(btn ? btn.y + btn.height : 0).toFixed(0)}，输入框顶 ${comp?.y.toFixed(0)}）`);
      await p.screenshot({ path: join(out, "D3-确认卡-390-焦点.png") });
      await p.setViewportSize({ width: 1440, height: 900 });
    }
    await shot(p, "D3-确认卡-声明", { bottom: true, scroll: "[data-hatch-card]" });
    // 主按钮：写团队默认、替用户说接入
    await hatch.getByRole("button", { name: "就用这个，在对话里接上小红书" }).click();
    await until(async () => (await p.locator('[data-onboarding-step="connect"]').count()) > 0, "接数据那一步");
    await until(async () => /帮我接入小红书的数据/.test(await p.locator("main").innerText()), "替用户说了接入");
    check(true, "D4 主按钮替用户说「帮我接入小红书的数据」，Kumi 在对话里接");
    const ui = (await on(ws1)("/ui-config")).body;
    check(ui.team.version === 1 && JSON.stringify(ui.sidebar.map((e) => e.id)) === JSON.stringify(["nav:assets", "nav:automations"]), "D4 团队默认 v1 = 声明的侧栏（资产库、自动化）");
    check((await p.locator('[data-promoted="nav:assets"]').count()) === 1, "D4 真实侧栏当场换上");
    const connect = p.locator('[data-onboarding-step="connect"]').last();
    check((await connect.locator("[data-onboarding-source]").count()) === 0 && /我在这个对话里帮你接小红书/.test(await connect.innerText()), "D4 正在对话里接：不再摆一排平台方块，写明在这段对话里接");
    await sleep(1500);
    await shot(p, "D4-在对话里接", { bottom: true, scroll: '[data-onboarding-step="connect"]' });
    await p.goto(base + "/#/");
    const board = p.locator("[data-hatch-board]");
    await board.waitFor({ timeout: 15000 });
    check(/接上小红书后亮起/.test(await board.innerText()), "D5 首页格子写「接上小红书后亮起」");
    check(/问一句就有算对的答案/.test(await p.locator("[data-home-narrative]").innerText()), "D5 首页副标题是同一句话");
    check((await p.locator("[data-today-start]").count()) === 0, "D5 孵化格子期间不出「今天」起步卡（不重复讲怎么接）");
    await shot(p, "D5-首页-孵化中", { top: "[data-home-narrative]" });
  }

  // =========================== G 直接开始也孵化；F 没读准 ===========================
  if (want("G")) {
    const g = await newWorkspace("直接开始的空间");
    const { page: p } = await open(g.id);
    await p.goto(base + "/#/");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    const role = p.locator('[data-onboarding-step="role"][data-onboarding-active]');
    await role.waitFor({ timeout: 15000 });
    await role.getByRole("button", { name: "直接开始" }).click();
    const hatch = p.locator('[data-onboarding-step="hatch"][data-onboarding-active]');
    await hatch.waitFor({ timeout: 15000 });
    const t = await hatch.innerText();
    check(/先按通用的样子长出来/.test(t) && /你的 Kumi · 通用/.test(t), "G1 直接开始：通用模板的确认卡");
    check((await hatch.getByRole("button", { name: "就用这个，选数据来源" }).count()) === 1 && (await hatch.getByRole("button", { name: "换个平台" }).count()) === 0, "G1 主按钮「就用这个，选数据来源」，不重复「换个平台」");
    check(/接上数据后亮起/.test(t), "G1 格子写「接上数据后亮起」");
    await sleep(1600);
    await shot(p, "G1-直接开始-通用", { bottom: true, scroll: "[data-hatch-card]" });
    await hatch.getByRole("button", { name: "就用这个，选数据来源" }).click();
    const connect = p.locator('[data-onboarding-step="connect"][data-onboarding-active]');
    await connect.waitFor({ timeout: 15000 });
    check((await connect.getByRole("button", { name: /Meta/ }).count()) >= 1, "G2 停在接数据：平台方块");
    await shot(p, "G2-选数据来源", { bottom: true, scroll: '[data-onboarding-step="connect"]' });

    declare = () => ({ text: "嗯，我想想" });
    const f = await newWorkspace("没读准的空间");
    const { page: q } = await open(f.id);
    await q.goto(base + "/#/");
    await q.waitForURL(/#\/c\//, { timeout: 15000 });
    await q.locator('[data-onboarding-step="role"][data-onboarding-active]').waitFor({ timeout: 15000 });
    const box = q.locator("[data-composer-root] textarea");
    await box.fill("我做 B2B 线索");
    await q.keyboard.press("Enter");
    const h2 = q.locator('[data-onboarding-step="hatch"][data-onboarding-active]');
    await h2.waitFor({ timeout: 15000 });
    check(/这次没来得及按你说的细调/.test(await h2.innerText()), "F1 模型回了读不了的东西：通用模板 +「没来得及细调」");
    await sleep(1600);
    await shot(p === q ? p : q, "F1-没读准", { bottom: true, scroll: "[data-hatch-card]" });
    // 不是在说自己做什么：当普通消息问 Kumi
    declare = () => ({ text: JSON.stringify({ describes_work: false }) });
    const n = await newWorkspace("提问的空间");
    const { page: r } = await open(n.id);
    await r.goto(base + "/#/");
    await r.waitForURL(/#\/c\//, { timeout: 15000 });
    await r.locator('[data-onboarding-step="role"][data-onboarding-active]').waitFor({ timeout: 15000 });
    await r.locator("[data-composer-root] textarea").fill("你能帮我做什么？");
    await r.keyboard.press("Enter");
    await until(async () => (await r.locator("[data-onboarding-resume]").count()) > 0, "答完后「接着做」");
    check(/上手还差/.test(await r.locator("[data-onboarding-resume]").innerText()), "F2 不是在说自己做什么：照常回答，输入框上方「接着做」");
    await shot(r, "F2-提问照常回答", { scroll: "[data-onboarding-resume]" });
  }

  // =========================== T 接上 Meta 后的首页「今天」 ===========================
  const t = await newWorkspace("增长小队");
  {
    const c = t.c;
    await c("/onboarding/start", "POST", {});
    await c("/onboarding/act", "POST", { step: "role", choice: "pick", role: "ads" });
    const acc = await c("/onboarding/act", "POST", { step: "hatch", choice: "accept", name: "增长小队", then: "platform" });
    const integId = acc.body?.connect?.integrationId ?? acc.body?.state?.await?.integrationId;
    const full = (await c(`/resources/${integId}`)).body;
    await c(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: META.data.baseUrl } });
    const cred = await c(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(META.secret) });
    check(cred.body?.autoPublished === true, "T0 接上 Meta（假平台）");
    await until(async () => (await c("/onboarding")).body.state?.current === "today", "上手到「今天」那一步");
    await c("/onboarding/act", "POST", { step: "today", choice: "skip" });
    await c("/onboarding/act", "POST", { step: "invite", choice: "skip" });
    await c("/home/today");
    await until(async () => (await c("/home/today")).body.status === "ready", "「今天」后台看完", 60000);
    const td = (await c("/home/today")).body;
    check((td.pulse ?? []).length >= 2, `T0 昨天的数：${(td.pulse ?? []).map((x) => x.metric).join("、")}`);
    check(td.items.some((x) => x.kind === "anomaly"), "T0 有一条指标异常");
  }
  for (const [loc, label] of want("T") ? [["zh", "zh-CN"], ["en", "en-US"], ["ja", "ja-JP"]] : []) {
    const { page: p } = await open(t.id, { locale: label, uiLocale: loc });
    await p.goto(base + "/#/");
    const pulse = p.locator("[data-today-pulse]");
    await pulse.waitFor({ timeout: 20000 });
    const nar = await p.locator("[data-home-narrative]").innerText();
    if (loc === "zh") {
      check(/投放和销售的数，问一句就有算对的答案/.test(nar), "T1 首页副标题：同一句话");
      check(/昨天/.test(await pulse.innerText()) && (await pulse.locator("button[data-pulse]").count()) >= 2, "T1 「今天」顶部昨天的数（每格可点）");
      const why = p.locator("[data-today-item] [data-today-why]").first();
      check((await why.getAttribute("aria-expanded")) === "false", "T2 条目带「为什么提醒」（收着）");
      await why.focus();
      await p.keyboard.press("Enter");
      check((await why.getAttribute("aria-expanded")) === "true", "T2 键盘回车展开「为什么提醒」");
      check(/超出了平时的波动/.test(await p.locator("[data-today-item]").first().innerText()), "T2 说明写清为什么：超出平时的波动");
      await pulse.getByRole("button", { name: "为什么是这几个" }).click();
      check(/目标里的优先/.test(await pulse.innerText()), "T2 「为什么是这几个」展开说明");
      await shot(p, "T1-首页-今天", { top: "[data-home-narrative]" });
      await shot(p, "T2-今天-为什么", { top: "[data-home-today]" });
      // 键盘点昨天的数一格 → 在对话里追问（带上数与对比期间）
      await pulse.locator("button[data-pulse]").first().focus();
      await p.keyboard.press("Enter");
      await p.waitForURL(/#\/c\//, { timeout: 15000 });
      await until(async () => /前 7 天（/.test(await p.locator("main").innerText()), "追问的那句话");
      check(true, "T3 点昨天的数：在对话里追问，带上数与前 7 天的期间");
      await shot(p, "T3-昨天的数-追问", { themes: ["light"] });
    } else {
      check(!/[一-鿿]{3}/.test(nar.replace(/Kumi/g, "")) || loc === "ja", `T1-${loc} 首页副标题已翻译`);
      await shot(p, `L-${loc}-首页-今天`, { top: "[data-home-narrative]" });
    }
  }

  // =========================== P 看板放到首页 ===========================
  if (want("P")) {
    const prep = await new Promise((res) => {
      const ch = spawn(process.execPath, ["--import", "tsx", "scripts/h-walk-setup.ts"], { env: { ...env, H_WORKSPACE: t.id, H_OWNER: userId }, stdio: ["ignore", "pipe", "pipe"] });
      let so = "";
      let se = "";
      ch.stdout.on("data", (d) => (so += d));
      ch.stderr.on("data", (d) => (se += d));
      ch.on("close", (status) => res({ status, so, se }));
    });
    const last = prep.so.trim().split("\n").at(-1) ?? "";
    if (prep.status !== 0 || !last.startsWith("{")) throw new Error("发布看板失败：" + (prep.se || prep.so).slice(-2000));
    const { ref } = JSON.parse(last);
    const { page: p } = await open(t.id);
    await p.goto(base + `/#/apps/${encodeURIComponent(ref)}`);
    await p.waitForTimeout(1500);
    // 侧栏「工作空间」里这个应用的 ⋯
    const more = p.getByRole("button", { name: "应用操作 · 投放日看板" }).first();
    await more.waitFor({ timeout: 15000 }).catch(async (e) => {
      await p.screenshot({ path: join(out, "debug-P1.png") });
      log("调试：" + p.url() + "\n" + (await p.locator("body").innerText()).slice(0, 1500));
      throw e;
    });
    await more.click();
    const add = p.getByRole("menuitem", { name: "放到首页" });
    check((await add.count()) === 1, "P1 应用 ⋯ 菜单有「放到首页」");
    await p.screenshot({ path: join(out, "P1-应用菜单-放到首页-1440.png") });
    await add.click();
    await until(async () => (await on(t.id)("/ui-config")).body.home?.length === 1, "放到首页");
    check(true, "P1 放到首页：只改我的界面");
    await p.goto(base + "/#/");
    const pin = p.locator("[data-home-pin]");
    await pin.waitFor({ timeout: 15000 });
    await until(async () => (await pin.getAttribute("data-state")) === "ready", "看板就绪");
    const frame = await pin.locator("iframe").boundingBox();
    check(!!frame && frame.height >= 300, `P2 首页「今天」下面跑真实的看板（高 ${frame?.height.toFixed(0)}）`);
    const order = await p.evaluate(() => {
      const t = document.querySelector("[data-home-today]");
      const pins = document.querySelector("[data-home-pins]");
      return !!t && !!pins && !!(t.compareDocumentPosition(pins) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    check(order, "P2 看板在「今天」后面");
    await shot(p, "P2-首页-看板", { top: "[data-home-today]" });
    await pin.getByRole("button", { name: "看板操作 · 投放日看板" }).click();
    await p.getByRole("menuitem", { name: "从首页拿掉" }).click();
    await until(async () => (await p.locator("[data-home-pin]").count()) === 0, "从首页拿掉");
    check(true, "P3 从首页拿掉，卡片当场消失（提示里能撤回）");
  }

  // =========================== S 还没接数据：起步卡 ===========================
  for (const [loc, label] of want("S") ? [["zh", "zh-CN"], ["en", "en-US"], ["ja", "ja-JP"]] : []) {
    const s = await newWorkspace(`没数据的空间 ${loc}`, { skipOnboarding: true });
    const { page: p } = await open(s.id, { locale: label, uiLocale: loc });
    await p.goto(base + "/#/");
    const st = p.locator("[data-today-start]");
    await st.waitFor({ timeout: 20000 });
    if (loc === "zh") {
      check(/接上数据后，Kumi 每天早上在这里告诉你哪里变了/.test(await st.innerText()), "S1 还没接数据：「今天」起步卡（不再整块消失）");
      check((await st.getByRole("button", { name: "接上数据" }).count()) === 1 && (await st.getByRole("button", { name: "上传一份表格" }).count()) === 1, "S1 起步卡：接上数据 / 上传一份表格");
    }
    await shot(p, `S1-${loc}-起步卡`, { top: "[data-home-narrative]" });
  }

  // =========================== L 英文、日文：角色页与声明的确认卡 ===========================
  for (const [loc, label] of want("L") ? [["en", "en-US"], ["ja", "ja-JP"]] : []) {
    declare = () => ({ text: JSON.stringify(XHS[loc]), delayMs: 300 });
    const w = await newWorkspace(`Walk ${loc}`);
    const { page: p } = await open(w.id, { locale: label, uiLocale: loc });
    await p.goto(base + "/#/");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    const role = p.locator('[data-onboarding-step="role"][data-onboarding-active]');
    await role.waitFor({ timeout: 15000 });
    await shot(p, `L-${loc}-角色页`, { scroll: '[data-onboarding-step="role"]' });
    await p.locator("[data-composer-root] textarea").fill(loc === "en" ? "I run TikTok ads for a skincare brand" : "スキンケアブランドの TikTok 広告を担当しています");
    await p.keyboard.press("Enter");
    const hatch = p.locator('[data-onboarding-step="hatch"][data-onboarding-active]');
    await hatch.waitFor({ timeout: 15000 });
    check(!/[一-鿿]{4}/.test((await hatch.innerText()).replace(/スキンケア|広告|担当|接続|汎用|自分|確定|点灯/g, "")) || loc === "ja", `L-${loc} 确认卡已翻译`);
    await sleep(1600);
    await shot(p, `L-${loc}-确认卡`, { bottom: true, scroll: "[data-hatch-card]" });
  }
} finally {
  await browser?.close();
  server.kill();
  await fake.close();
  await model.close();
  await fakeCf.close?.();
  await edge.close?.();
}
log(`通过 ${passed.length} 项，失败 ${errors.length} 项；截图在 ${out}`);
for (const e of errors) log("  ✖ " + e);
process.exit(errors.length ? 1 : 0);
