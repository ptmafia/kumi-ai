// 对话式上手 + 孵化你的 Kumi 走查（docs/superpowers/specs/2026-10-24-conversational-onboarding-design.md、2026-10-25-hatch-your-kumi-design.md）：
// 生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 脚本化假模型 + 假 Meta（tests/helpers/fake-ad-platforms.ts）。
// 每一步先断言真实行为再截图（1440×900 与 390×844；浅色 + 暗色取值预览——应用本体还没有暗色主题，注入 src/styles/tokens-dark.css 只看新组件在暗色下的样子）：
//   A1 真正的 0：第一次进来就是「开始使用 Kumi」，侧栏只有产品保证的部件 +「孵化中 · 0 / 4」；首页是一块空白画布
//   A2 键盘回车选「广告投放」→ 界面一块一块长出来（≤ 1.5 秒；减少动态效果时直接出现）→ 确认卡（起名字、每格的状态、出口）
//   A3 起名「增长小队」回车 = 就用这个，接上 Meta：真实侧栏当场换上、名字出现在侧栏顶部、填凭据（经接口填，假 Meta）
//   A4 第一个答案；侧栏 3 / 4；首页格子按模板亮起、「刚长出来」；「建一条」回到对话
//   A5 规则确认 → 诞生记录（用时、5 项资产，每项能点开）→ 已孵化；A6 首页已孵化
//   B  被邀请的成员：欢迎（谁孵化的、谁接好了什么）→ 电商运营 → 界面微调卡（只改我的）→ 团队口径 + 试一个 → 需要你的时候
//   V  查看者：只有欢迎、团队口径、需要你的时候
//   L  英文、日文：第一步与接数据那一步
// 用法：npm run build 后 node --import tsx scripts/onboarding-walkthrough.mjs；截图目录 WALK_OUT（默认 docs/product-review/onboarding/shots）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || "docs/product-review/onboarding/shots");
mkdirSync(out, { recursive: true });
const DARK_CSS = readFileSync(new URL("../src/styles/tokens-dark.css", import.meta.url), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[onboarding] ${s}\n`);
const errors = [];
const passed = [];
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假 Meta：两个活动、近 15 天每天都有花费（USD）；「秋季清仓 F」ROAS 最低
const fake = await startFakePlatforms();
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity, { id: "c1", name: "春季上新", status: "ACTIVE" }, { id: "c2", name: "秋季清仓 F", status: "ACTIVE" }, { id: "c3", name: "品牌词", status: "ACTIVE" });
for (let d = -21; d <= -1; d++) {
  const w = d >= -7 ? 1.12 : 1;
  fake.meta.insights.push(
    { campaign_id: "c1", campaign_name: "春季上新", date_start: day(d), date_stop: day(d), spend: (4200 * w).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (4200 * w * 3.1).toFixed(2) }] },
    { campaign_id: "c2", campaign_name: "秋季清仓 F", date_start: day(d), date_stop: day(d), spend: (3100 * w).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (3100 * w * (d >= -7 ? 1.2 : 2.4)).toFixed(2) }] },
    { campaign_id: "c3", campaign_name: "品牌词", date_start: day(d), date_stop: day(d), spend: (2300 * w).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (2300 * w * 3.4).toFixed(2) }] },
  );
}
const META = fake.integrations().meta;

// ---------------------------------------------------------------- 假模型：中途的提问与「试一个」照常回答（一段话）；标题
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "会话" };
  if (/能做什么|What can|何ができる/.test(i.lastUser)) return { text: "我能帮你问数、盯指标、做复盘和报告。比如问「上周哪个活动最赚钱」，我按你接好的数据算给你看。" };
  if (/ROAS|花费|费用/.test(i.lastUser) && i.tools.includes("compute_metric") && !i.toolResults.length) return { calls: [{ id: "c_m1", name: "compute_metric", args: { metric: "platform_roas", period: "last_week", groupBy: ["campaign"] } }] };
  if (i.toolResults.length) return { text: "上周 ROAS 最低的是「秋季清仓 F」，大约 1.2，比前一周的 2.4 掉了一半；另外两个活动都在 3 以上。" };
  return { text: "好的。" };
});

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-onboarding-walk-"));
const env = walkthroughEnv({ KUMI_ANSWER_FIRST: "on", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", TZ: "Asia/Shanghai" });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务：${base}，数据目录 ${dataDir}`);

// ---- 接口客户端（等同注册与首次设置；之后全程走界面）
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
const PASSWORD = "walkthrough-pass-1";
const setup = await api("", "/auth/setup", "POST", { name: "Nathan", email: "nathan@example.test", password: PASSWORD });
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const ownerCookie = setup.headers.get("set-cookie").split(";")[0];
const ws = (await api(ownerCookie, "/bootstrap")).body.workspace.id;
const as = (cookie, w = ws) => (path, method, body, headers = {}) => api(cookie, path, method, body, { "x-workspace-id": w, ...headers });
const owner = as(ownerCookie);
const prov = await owner("/resources", "POST", { kind: "provider", name: "模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (cookie, o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: o.locale ?? "zh-CN", timezoneId: "Asia/Shanghai" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      // 亲手选的语言（登录后写回账号，不被账号上的中文盖掉、不整页刷新）
      if (l) {
        localStorage.setItem("kumi-locale", l);
        localStorage.setItem("kumi-locale-explicit", "1");
      }
    }, [o.ws ?? ws, o.uiLocale ?? ""]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  const setDark = (page, dark) =>
    page.evaluate(
      ([dark, css]) => {
        document.getElementById("walk-dark")?.remove();
        delete document.documentElement.dataset.theme;
        if (dark) {
          const s = document.createElement("style");
          s.id = "walk-dark";
          s.textContent = css;
          document.head.appendChild(s);
          document.documentElement.dataset.theme = "dark";
        }
      },
      [dark, DARK_CSS],
    );
  /** 两宽 × 浅 / 暗；每一张先量：页面不横向滚动、上手的按钮不被裁掉 */
  const shot = async (page, name, o = {}) => {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(250);
      const geo = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const over = doc.scrollWidth > doc.clientWidth + 1;
        const clipped = [...document.querySelectorAll("[data-onboarding-controls] button, [data-onboarding-resume] button, [data-hatch-card] button, [data-hatch-birth] button, [data-hatch-board] button")].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        }).length;
        return { over, clipped };
      });
      check(!geo.over, `${name} @${w}：页面不横向滚动`);
      check(geo.clipped === 0, `${name} @${w}：上手的按钮没有被裁掉`);
      for (const theme of o.themes ?? ["light", "dark"]) {
        await setDark(page, theme === "dark");
        if (o.scroll) await page.locator(o.scroll).last().scrollIntoViewIfNeeded().catch(() => {});
        if (o.top) await page.locator(o.top).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
        if (o.before) await o.before();
        await page.screenshot({ path: join(out, `${name}-${w}-${theme}.png`) });
      }
      await setDark(page, false);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const view = async (call) => (await call("/onboarding")).body;
  const until = async (fn, what, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await sleep(250);
    }
    check(false, "没等到：" + what);
    return false;
  };

  // =========================== A 所有者：孵化你的 Kumi ===========================
  const A = await open(ownerCookie);
  const p = A.page;
  const t0 = Date.now();
  await p.goto(base + "/#/");
  await p.waitForURL(/#\/c\//, { timeout: 15000 });
  const role = p.locator('[data-onboarding-step="role"][data-onboarding-active]');
  await role.waitFor({ timeout: 15000 });
  check(/你好 Nathan，我是 Kumi/.test(await role.innerText()), "A1 第一次进来就是「开始使用 Kumi」：Kumi 先打招呼、问负责什么");
  check(/长出一个你自己的 Kumi/.test(await role.innerText()), "A1 预告：选好后长出一个你自己的 Kumi");
  const progress = p.locator("[data-hatch-progress]");
  check(/孵化中 · 0 \/ 4/.test(await progress.innerText()), "A1 真正的 0：侧栏顶部名字下面「孵化中 · 0 / 4」");
  check((await p.locator("[data-promoted]").count()) === 0, "A1 真正的 0：侧栏没有提上来的入口，只有产品保证的部件");
  for (const [sel, what] of [["[data-sidebar-search]", "搜索"], ["aside >> text=新会话", "新会话"], ["aside >> text=工作空间", "工作空间"]]) check((await p.locator(sel).count()) > 0, `A1 产品保证的部件在：${what}`);
  await shot(p, "A1-认识你");
  // 首页：「今天」的位置是一块空白画布
  await p.goto(base + "/#/");
  await p.reload();
  const canvas = p.locator("[data-hatch-canvas]");
  await canvas.waitFor({ timeout: 15000 });
  check(/在「开始使用 Kumi」里告诉我你负责什么/.test(await canvas.innerText()), "A1 首页：空白画布指向「开始使用 Kumi」");
  await sleep(800);
  const tryTexts = await p.locator("main").innerText();
  check(!/帮我建一套投放分析的本体|我有一份活动花费表/.test(tryTexts), "A1 首页：孵化完成前「试试」不放新建本体、上传文件，只留接着做");
  await shot(p, "A1-空白的0-首页");
  await canvas.getByRole("button", { name: "回到对话" }).click();
  await p.waitForURL(/#\/c\//, { timeout: 15000 });
  await role.waitFor({ timeout: 15000 });

  // 键盘：Tab 到「广告投放」回车 → 界面一块一块长出来，焦点落到主按钮
  const ads = role.getByRole("button", { name: "广告投放" });
  await ads.focus();
  await p.keyboard.press("Enter");
  const hatch = p.locator('[data-onboarding-step="hatch"][data-onboarding-active]');
  await hatch.waitFor({ timeout: 15000 });
  const growing = await p.locator(".hatch-grow").count();
  check(growing >= 6, `A2 组装：侧栏入口与「今天」板块逐块长出（${growing} 块）`);
  const total = await p.evaluate(() => Math.max(...[...document.querySelectorAll(".hatch-grow")].map((el) => { const cs = getComputedStyle(el); return parseFloat(cs.animationDelay) + parseFloat(cs.animationDuration); })));
  check(total <= 1.5, `A2 组装总时长 ≤ 1.5 秒（${total.toFixed(2)} 秒）`);
  await sleep(300);
  const focused = await p.evaluate(() => document.activeElement?.textContent ?? "");
  check(/就用这个，接上 Meta/.test(focused), `A2 回车选了以后焦点到主按钮（${focused.trim().slice(0, 20)}）`);
  // 组装中：每张截图前重播一次动画，截在长到一半的时候
  const replay = async () => {
    await p.evaluate(() => document.querySelectorAll(".hatch-grow").forEach((el) => { el.classList.remove("hatch-grow"); void el.offsetWidth; el.classList.add("hatch-grow"); }));
    await sleep(420);
  };
  await shot(p, "A2-组装中", { scroll: "[data-hatch-card]", before: replay, settle: 0 });
  // 减少动态效果：直接出现
  await p.emulateMedia({ reducedMotion: "reduce" });
  const anim = await p.evaluate(() => getComputedStyle(document.querySelector(".hatch-grow")).animationName);
  check(anim === "none", `A2 减少动态效果时没有组装动画（animation-name = ${anim}）`);
  await shot(p, "A2-减少动态效果", { scroll: "[data-hatch-card]", themes: ["light"] });
  await p.emulateMedia({ reducedMotion: "no-preference" });
  // 换回来会重播一次组装：等它长完
  await sleep(1600);
  const shown = await p.evaluate(() => [...document.querySelectorAll(".hatch-grow")].every((el) => getComputedStyle(el).opacity === "1"));
  check(shown, "A2 组装结束后每一块都完全显示");
  const twoCol = await p.evaluate(() => getComputedStyle(document.querySelector("[data-hatch-preview]")).gridTemplateColumns.split(" ").length);
  check(twoCol === 2, `A2 1440 宽：预览侧栏与「今天」左右并排（${twoCol} 栏）`);
  const card = await hatch.innerText();
  check(/给它起个名字/.test(card) && /现在就有/.test(card) && /接上 Meta 后亮起/.test(card) && /建好第一条规则后亮起/.test(card), "A2 确认卡：起名字、每格写清现在有 / 接上后亮起");
  for (const x of ["改一改", "换个平台", "先用示例数据看看", "以后再接"]) check((await hatch.getByRole("button", { name: x }).count()) === 1, `A2 次要出口：${x}`);
  await shot(p, "A2-确认卡", { scroll: "[data-hatch-card]" });
  // 390 宽、对话滚到最底：主按钮不能被输入框压住
  {
    await p.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    await p.evaluate(() => {
      let el = document.querySelector("[data-hatch-card]");
      while (el && !(el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
    await sleep(500);
    const btn = await hatch.getByRole("button", { name: "就用这个，接上 Meta" }).boundingBox();
    const comp = await p.locator("[data-composer-root]").boundingBox();
    const overlap = !!btn && !!comp && btn.y + btn.height > comp.y && btn.y < comp.y + comp.height;
    log(`  390 滚到底：主按钮 y=${btn?.y.toFixed(1)}–${(btn ? btn.y + btn.height : 0).toFixed(1)}，输入框 y=${comp?.y.toFixed(1)}–${(comp ? comp.y + comp.height : 0).toFixed(1)}`);
    check(!overlap, "A2 390 宽滚到底：主按钮「就用这个，接上 Meta」不被输入框挡住");
    await p.screenshot({ path: join(out, "A2-确认卡-390-滚到底.png") });
    await p.setViewportSize({ width: 1440, height: 900 });
  }
  // 起名字 → 回车 = 就用这个，接上 Meta
  const nameBox = hatch.getByLabel("给它起个名字");
  await nameBox.fill("增长小队");
  await nameBox.press("Enter");
  await p.waitForURL(/#\/connections/, { timeout: 15000 });
  await sleep(800);
  check((await p.locator("[data-hatch-progress]").innerText()).includes("增长小队"), "A3 名字当场出现在侧栏顶部");
  check((await p.locator('[data-promoted="nav:automations"]').count()) === 1 && (await p.locator('[data-promoted="nav:connections"]').count()) === 1, "A3 真实侧栏当场换了：「自动化」「连接与能力」提上来");
  check(/孵化中 · 1 \/ 4/.test(await p.locator("[data-hatch-progress]").innerText()), "A3 「界面」格亮：孵化中 · 1 / 4");
  await shot(p, "A3-接上Meta-填凭据", { themes: ["light"] });
  const st = (await view(owner)).state;
  const integId = st.await?.integrationId;
  check(!!integId, "A3 主按钮：界面写成团队默认 v1，同时开始接 Meta");
  const ui = (await owner("/ui-config")).body;
  check(ui.team.version === 1, "A3 团队默认 v1");
  const full = (await owner(`/resources/${integId}`)).body;
  await owner(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: META.data.baseUrl } });
  const cred = await owner(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(META.secret) });
  check(cred.body?.autoPublished === true, "A3 填好令牌、试调用通过就自动发布");
  await p.goBack();
  await p.waitForURL(/#\/c\//, { timeout: 15000 });
  const today = p.locator('[data-onboarding-step="today"][data-onboarding-active]');
  await today.waitFor({ timeout: 30000 });
  const t1 = Date.now();
  const answer = p.locator('[data-onboarding-step="answer"]');
  const at = await answer.innerText();
  check(/Meta 已连接 · 只读/.test(at) && /花费/.test(at) && /秋季清仓 F/.test(at), "A4 第一个答案：上周花费、ROAS、最拖后腿的活动");
  check(t1 - t0 < 5 * 60_000, `A4 注册 → 第一个真实答案 < 5 分钟（走查里 ${((t1 - t0) / 1000).toFixed(1)} 秒，含截图）`);
  await until(async () => /3 \/ 4/.test(await p.locator("[data-hatch-progress]").innerText()), "侧栏进度到 3 / 4");
  check(/孵化中 · 3 \/ 4/.test(await p.locator("[data-hatch-progress]").innerText()), "A4 连接、本体亮：侧栏「孵化中 · 3 / 4」");
  // 等确认时那一下高亮过去（2.4 秒），截半亮的样子
  await sleep(2500);
  check((await p.locator("aside [data-ui-new]").count()) === 0, "A4 侧栏的高亮只亮一下，过后消失");
  await shot(p, "A4-半亮-对话", { scroll: '[data-onboarding-step="answer"]' });
  // 首页：格子在真实界面里亮了，刚亮的有「刚长出来」
  await p.goto(base + "/#/");
  const board = p.locator("[data-hatch-board]");
  await board.waitFor({ timeout: 15000 });
  const states = await board.locator("[data-hatch-section]").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-hatch-section")}:${e.getAttribute("data-state")}`));
  check(JSON.stringify(states) === JSON.stringify(["pending:lit", "anomaly:lit", "rule:waiting", "connection:lit"]), `A4 首页格子按模板顺序、该亮的亮（${states.join(",")}）`);
  check((await board.getByText("刚长出来").count()) >= 2, "A4 刚亮的格子有「刚长出来」角标（本次会话）");
  await shot(p, "A4-半亮-首页", { top: "[data-hatch-board]" });
  // 390：打开菜单看侧栏顶部的进度
  await p.setViewportSize({ width: 390, height: 844 });
  await p.getByRole("button", { name: "打开菜单" }).click();
  await sleep(400);
  const pw = await p.locator("[data-hatch-progress]").last().evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  check(pw.sw <= pw.cw + 1, "A4 390 宽：侧栏进度不溢出");
  for (const theme of ["light", "dark"]) {
    await setDark(p, theme === "dark");
    await p.screenshot({ path: join(out, `A4-半亮-侧栏-390-${theme}.png`) });
  }
  await setDark(p, false);
  await p.keyboard.press("Escape");
  await p.setViewportSize({ width: 1440, height: 900 });
  // 「建一条」回到对话里接着做
  await board.locator('[data-hatch-section="rule"]').getByRole("button", { name: "建一条" }).click();
  await p.waitForURL(/#\/c\//, { timeout: 15000 });
  await today.waitFor({ timeout: 15000 });

  // 好，每天早上 09:00 → 建规则确认卡 → 确认 → 诞生记录 → 叫上同事
  await today.getByRole("button", { name: /好，每天早上 09:00/ }).click();
  const approval = p.locator("[data-approval]").last();
  await approval.waitFor({ timeout: 30000 });
  check(/ROAS/.test(await approval.innerText()), "A5 建规则走现有的确认卡（条件按角色定好）");
  await shot(p, "A5-规则确认卡", { scroll: "[data-approval]", themes: ["light"] });
  const buttons = approval.locator("[data-approval-bar] button");
  let clicked = false;
  for (let i = 0; i < (await buttons.count()); i++) {
    const tx = await buttons.nth(i).innerText();
    if (!/拒绝|取消|修改/.test(tx) && /建|允许|执行|确认|开始运行/.test(tx)) {
      await buttons.nth(i).click();
      clicked = true;
      break;
    }
  }
  check(clicked, "A5 点确认");
  const invite = p.locator('[data-onboarding-step="invite"][data-onboarding-active]');
  await invite.waitFor({ timeout: 30000 });
  const birth = p.locator("[data-hatch-birth]");
  await birth.waitFor({ timeout: 15000 });
  const bt = await birth.innerText();
  check(/增长小队 从 0 到 1 用了 \d+ 分 \d+ 秒|增长小队 从 0 到 1 用了 \d+ 秒/.test(bt), "A5 诞生记录：「增长小队 从 0 到 1 用了 …」");
  const kinds = await birth.locator("[data-birth-item]").evaluateAll((els) => els.map((e) => e.getAttribute("data-birth-item")));
  check(JSON.stringify(kinds) === JSON.stringify(["ui", "connection", "ontology", "answer", "rule"]), `A5 诞生记录按时间列出 5 项（${kinds.join(",")}）`);
  check(/Meta 广告/.test(bt) && /上周花费和 ROAS/.test(bt), "A5 诞生记录：连接写「Meta 广告」，第一个答案写「上周花费和 ROAS」");
  check((await p.locator('[data-onboarding-step="hatch"] h3').innerText()).includes("增长小队"), "A5 确认过的卡片显示新名字「增长小队」");
  await until(async () => /已孵化/.test(await p.locator("[data-hatch-progress]").innerText()), "侧栏进度变成已孵化");
  check(/已孵化/.test(await p.locator("[data-hatch-progress]").innerText()), "A5 四格全亮：侧栏「已孵化 · 日期」");
  await shot(p, "A5-诞生记录", { scroll: "[data-hatch-birth]" });
  // 每项能点开：界面 → 资产页
  await birth.locator('[data-birth-item="ui"] button').click();
  await p.waitForURL(/#\/assets\//, { timeout: 15000 });
  await until(async () => /按「广告投放」孵化/.test(await p.locator("body").innerText()), "资产页加载出版本说明");
  check(/按「广告投放」孵化/.test(await p.locator("body").innerText()), "A5 点「界面」打开资产页，版本说明「按「广告投放」孵化」");
  await shot(p, "A5-界面资产页", { themes: ["light"] });
  await p.goBack();
  await p.waitForURL(/#\/c\//, { timeout: 15000 });
  await birth.locator('[data-birth-item="answer"] button').click();
  await sleep(500);
  check(await p.evaluate(() => document.activeElement?.hasAttribute("data-onboarding-answer") ?? false), "A5 点「第一个答案」：滚到这段对话里的答案并聚焦");
  // 键盘：Tab 能走到诞生记录的每一项
  await birth.locator('[data-birth-item="ui"] button').focus();
  await p.keyboard.press("Tab");
  check(await p.evaluate(() => document.activeElement?.closest("[data-birth-item]")?.getAttribute("data-birth-item") === "connection"), "A5 键盘：Tab 依次走到诞生记录的下一项");
  await invite.getByRole("button", { name: "以后再说" }).click();
  await p.locator('[data-onboarding-step="closing"]').waitFor({ timeout: 15000 });
  await p.goto(base + "/#/");
  await p.reload();
  await sleep(1500);
  check(!/#\/c\//.test(p.url()), "A 走完后再打开首页：不再跳到上手");
  await p.locator("[data-hatch-board]").waitFor({ timeout: 15000 });
  await shot(p, "A6-已孵化-首页", { top: "[data-hatch-board]" });
  await A.ctx.close();

  // =========================== B 被邀请的成员 ===========================
  const joinAs = async (role, label) => {
    const inv = await owner("/members", "POST", { email: `${role}-${Date.now()}@example.test`, role });
    if (inv.status !== 200) throw new Error("邀请失败：" + inv.text);
    const token = String(inv.body.inviteUrl).split("/#/invite/")[1];
    const r = await api("", `/invites/${token}/accept`, "POST", { name: label, password: PASSWORD });
    if (r.status !== 200) throw new Error("接受邀请失败：" + r.text);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const memberCookie = await joinAs("member", "小林");
  const B = await open(memberCookie);
  const q = B.page;
  await q.goto(base + "/#/");
  await q.waitForURL(/#\/c\//, { timeout: 15000 });
  const welcome = q.locator('[data-onboarding-step="role"][data-onboarding-active]');
  await welcome.waitFor({ timeout: 15000 });
  check(/增长小队 是 Nathan 孵化的，这是团队的界面/.test(await welcome.innerText()), "B1 欢迎第一句：增长小队是 Nathan 孵化的，这是团队的界面");
  check(/Nathan 已经接好了 Meta/.test(await welcome.innerText()), "B1 欢迎：写明谁接好了哪些数据");
  check((await welcome.getByRole("button", { name: "管团队、看全局" }).count()) === 0, "B1 被邀请的人不列「管团队」");
  check((await q.locator("[data-hatch-progress]").count()) === 0 && (await q.locator('[data-promoted="nav:automations"]').count()) === 1, "B1 成员不孵化：继承团队界面，侧栏没有孵化进度");
  await shot(q, "B1-欢迎");
  await welcome.getByRole("button", { name: "电商运营" }).click();
  const tune = q.locator('[data-onboarding-step="tune"][data-onboarding-active]');
  await tune.waitFor({ timeout: 15000 });
  check((await tune.locator('[data-ui-pane="sidebar-after"]').count()) === 1, "B2 角色和团队默认不同：出现有的界面对比卡（只改我的）");
  await shot(q, "B2-界面微调", { scroll: '[data-onboarding-step="tune"]' });
  await tune.getByRole("button", { name: "只改我的" }).click();
  const tryNote = q.locator('[data-onboarding-step="try"][data-onboarding-active]');
  await tryNote.waitFor({ timeout: 15000 });
  const rules = await q.locator('[data-onboarding-step="rules"]').innerText();
  await until(async () => (await q.locator('[data-promoted="nav:ontology"]').count()) === 1, "侧栏刷新出「本体」", 8000);
  check((await q.locator('[data-promoted="nav:ontology"]').count()) === 1, "B2 只改我的：自己的侧栏多了「本体」");
  check(/平台口径/.test(rules) && /看完整口径/.test(rules), "B2 团队口径（最多 3 条）+「看完整口径」");
  check((await tryNote.locator("[data-onboarding-controls] button").count()) === 4, "B3 试一个：三个问题 +「以后再说」");
  await shot(q, "B2-规矩与试一个", { scroll: '[data-onboarding-step="try"]' });
  await tryNote.getByRole("button", { name: /ROAS 最低/ }).click();
  const needs = q.locator('[data-onboarding-step="needs"]');
  await needs.waitFor({ timeout: 30000 });
  check(/等你处理/.test(await needs.innerText()), "B4 点一个问题得到答案后：需要你的时候（等你处理、今天）");
  await shot(q, "B4-需要你的时候", { scroll: '[data-onboarding-step="needs"]' });
  await B.ctx.close();

  // =========================== V 查看者 ===========================
  const viewerCookie = await joinAs("viewer", "Aki");
  const V = await open(viewerCookie);
  const v = V.page;
  await v.goto(base + "/#/");
  await v.waitForURL(/#\/c\//, { timeout: 15000 });
  const vrole = v.locator('[data-onboarding-step="role"][data-onboarding-active]');
  await vrole.waitFor({ timeout: 15000 });
  check(/你是查看者/.test(await vrole.innerText()), "V1 查看者：欢迎里说清能看什么、不能提问");
  await vrole.getByRole("button", { name: "直接开始" }).click();
  await v.locator('[data-onboarding-step="needs"]').waitFor({ timeout: 15000 });
  const steps = await v.locator("[data-onboarding-step]").evaluateAll((els) => els.map((e) => e.getAttribute("data-onboarding-step")));
  check(JSON.stringify(steps) === JSON.stringify(["role", "rules", "needs"]), `V 查看者只走欢迎、团队口径、需要你的时候（${steps.join(",")}）`);
  check((await v.locator("[data-hatch-progress], [data-hatch-card], [data-hatch-canvas]").count()) === 0, "V 查看者不孵化、不出改界面");
  await shot(v, "V-查看者", { scroll: '[data-onboarding-step="needs"]' });
  await V.ctx.close();

  // =========================== S 示例数据：格子标「示例」，诞生记录写（示例），接上真实数据排第一 ===========================
  {
    const w = await owner("/workspaces", "POST", { name: "示例空间" });
    const wid = w.body.id ?? w.body.workspace?.id;
    const S = await open(ownerCookie, { ws: wid });
    const sp = S.page;
    await sp.goto(base + "/#/");
    await sp.waitForURL(/#\/c\//, { timeout: 15000 });
    const r1 = sp.locator('[data-onboarding-step="role"][data-onboarding-active]');
    await r1.waitFor({ timeout: 15000 });
    await r1.getByRole("button", { name: "电商运营" }).click();
    const sh = sp.locator('[data-onboarding-step="hatch"][data-onboarding-active]');
    await sh.waitFor({ timeout: 15000 });
    check(/就用这个，接上 Shopify/.test(await sh.innerText()), "S 电商运营：主按钮按角色猜 Shopify");
    await sh.getByRole("button", { name: "先用示例数据看看" }).click();
    const sb = sp.locator("[data-hatch-birth]");
    await sb.waitFor({ timeout: 15000 });
    const st = await sb.innerText();
    check(/（示例）/.test(st) && /接上真实数据/.test(st), "S 诞生记录：示例项写（示例），「接上真实数据」排在还能长出来的第一条");
    await shot(sp, "S-示例-诞生记录", { scroll: "[data-hatch-birth]", themes: ["light"] });
    await sp.goto(base + "/#/");
    const sboard = sp.locator("[data-hatch-board]");
    await sboard.waitFor({ timeout: 15000 });
    const states = await sboard.locator("[data-hatch-section]").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-hatch-section")}:${e.getAttribute("data-state")}`));
    check(JSON.stringify(states) === JSON.stringify(["pending:lit", "anomaly:sample", "rule:waiting", "connection:sample"]), `S 首页格子用示例点亮并标「示例」（${states.join(",")}）`);
    await shot(sp, "S-示例-首页", { top: "[data-hatch-board]", themes: ["light"] });
    // 接上真实数据：回到对话里的接数据
    await sboard.locator('[data-hatch-section="connection"]').getByRole("button", { name: "接上" }).click();
    await sp.waitForURL(/#\/c\//, { timeout: 15000 });
    await sp.locator("[data-hatch-birth]").getByRole("button", { name: "接上真实数据" }).click();
    await sp.locator('[data-onboarding-step="connect"][data-onboarding-active]').waitFor({ timeout: 15000 });
    check(true, "S 点「接上真实数据」：回到接数据这一步");
    await S.ctx.close();
  }

  // =========================== L 英文、日文 ===========================
  for (const [lang, locale] of [["en", "en-US"], ["ja", "ja-JP"]]) {
    const w = await owner("/workspaces", "POST", { name: `Walk ${lang}` }, { "x-locale": lang });
    const wid = w.body.id ?? w.body.workspace?.id;
    const L = await open(ownerCookie, { ws: wid, uiLocale: lang, locale });
    const lp = L.page;
    await lp.goto(base + "/#/");
    await lp.waitForURL(/#\/c\//, { timeout: 15000 });
    const r1 = lp.locator('[data-onboarding-step="role"][data-onboarding-active]');
    await r1.waitFor({ timeout: 15000 });
    const text = await r1.innerText();
    check(lang === "en" ? /I'm Kumi/.test(text) : /Kumi です/.test(text), `L ${lang}：上手按界面语言写`);
    check(!/[一-鿿]{3,}/.test(lang === "en" ? text : ""), `L ${lang}：没有残留中文`);
    await shot(lp, `L-${lang}-认识你`, { themes: ["light"] });
    await r1.locator("[data-onboarding-controls] button").first().click();
    const lh = lp.locator('[data-onboarding-step="hatch"][data-onboarding-active]');
    await lh.waitFor({ timeout: 15000 });
    await sleep(1500);
    const lt = await lh.innerText();
    check(!/[一-鿿]{2,}/.test(lang === "en" ? lt.replace(/Walk en/g, "") : ""), `L ${lang}：确认卡没有残留中文`);
    await shot(lp, `L-${lang}-确认卡`, { themes: ["light"], scroll: "[data-hatch-card]" });
    await lh.locator("[data-onboarding-controls] button").nth(1).click();
    await lp.locator('[data-onboarding-step="connect"][data-onboarding-active]').waitFor({ timeout: 15000 });
    await shot(lp, `L-${lang}-接上数据`, { themes: ["light"], scroll: '[data-onboarding-step="connect"]' });
    await L.ctx.close();
  }
} catch (e) {
  errors.push("[中断] " + (e instanceof Error ? e.stack : String(e)));
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await fake.close();
  await model.close();
}
writeFileSync(join(out, "..", "walk-result.json"), JSON.stringify({ passed, errors }, null, 2));
log(`通过 ${passed.length} 项，失败 ${errors.length} 项`);
for (const e of errors) log("✖ " + e);
process.exit(errors.length ? 1 : 0);
