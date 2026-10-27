// r 流「孵化闭环完成感」走查（docs/superpowers/specs/2026-10-26-r-design.md）：生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1
// （不碰 3008、不读 .env）+ 脚本化假模型 + 假 Meta。每一步先断言真实行为再截图：
//   N  中文 / 日文 / 英文 / emoji 开头的名字各走一遍：0 / 4 → 接上 Meta 3 / 4（键盘 ↓ 打开四格卡）→ 在对话里建第一条规则 → 合上
//      （补上 / 光绕一圈 / 合拢瞬间三帧，冻结动画取帧）→ 定格（已孵化、看看它是怎么长出来的、会话标签已孵化）→ 去诞生记录 → 7 天后
//   M  390 宽：抽屉关着时不播、打开抽屉补播；点环在抽屉里原地展开四格卡
//   R  减少动态效果：直接是合上的样子，读屏照常播报
//   S  示例：还差真实数据 · 1 / 4（点线）；K 跳过规则：还差规则 · 3 / 4（虚线）→ 在别处建了规则 → 环在对话以外合上、诞生记录重写一份
// 用法：npm run build 后 node --import tsx scripts/r-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/r）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/r"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[r] ${s}\n`);
const errors = [];
const passed = [];
const ONLY = (process.env.WALK_ONLY ?? "").split(",").filter(Boolean);
const want = (k) => !ONLY.length || ONLY.includes(k);
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假 Meta（近 15 天）与假模型
const fake = await startFakePlatforms();
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity, { id: "c1", name: "春季上新", status: "ACTIVE" }, { id: "c2", name: "秋季清仓 F", status: "ACTIVE" });
for (let d = -15; d <= -1; d++)
  fake.meta.insights.push(
    { campaign_id: "c1", campaign_name: "春季上新", date_start: day(d), date_stop: day(d), spend: "100", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "400" }] },
    { campaign_id: "c2", campaign_name: "秋季清仓 F", date_start: day(d), date_stop: day(d), spend: "100", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "50" }] },
  );
const META = fake.integrations().meta;
const model = await startScriptedModel();
model.setScript("kumi-r-walk", (i) => (/你是 Kumi/.test(i.system) ? { text: "好的。" } : { text: "会话" }));

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-r-walk-"));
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
const userId = boot0.user.id;
const on = (w) => (path, method, body) => api(cookie, path, method, body, { "x-workspace-id": w });
const LANG = { zh: "zh-CN", ja: "ja-JP", en: "en-US" };
/** 按界面语言发请求（建规则的那次运行、上手的点选按请求的语言写） */
const newWorkspace = async (name, loc = "zh") => {
  const w = await api(cookie, "/workspaces", "POST", { name });
  const id = w.body.id ?? w.body.workspace?.id;
  const c = (path, method, body) => api(cookie, path, method, body, { "x-workspace-id": id, "accept-language": LANG[loc] });
  await c("/resources", "POST", { kind: "provider", name: "模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-r-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  return { id, c };
};
const prep = (vars) =>
  new Promise((res, rej) => {
    const ch = spawn(process.execPath, ["--import", "tsx", "scripts/r-walk-setup.ts"], { env: { ...env, ...vars }, stdio: ["ignore", "pipe", "pipe"] });
    let se = "";
    ch.stderr.on("data", (d) => (se += d));
    ch.on("close", (status) => (status === 0 ? res() : rej(new Error("准备数据失败：" + se.slice(-2000)))));
  });

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (w, o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: o.locale ?? "zh-CN", timezoneId: "Asia/Shanghai" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      localStorage.setItem("kumi-locale", l);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, [w, o.uiLocale ?? "zh"]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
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
  /** 整屏一张 + 侧栏顶部放大一张；先量：不横向滚动、孵化行与卡片不出画面 */
  const page390 = async (page, name) => {
    const over = await page.evaluate(() => document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1);
    check(!over, `${name}：页面不横向滚动`);
    await page.screenshot({ path: join(out, `${name}.png`) });
  };
  const shot = async (page, name, o = {}) => {
    const geo = await page.evaluate(() => {
      const doc = document.scrollingElement;
      const over = doc.scrollWidth > doc.clientWidth + 1;
      const outside = [...document.querySelectorAll("[data-hatch-progress], [data-hatch-parts], [data-hatch-birth-link]")].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1 || r.bottom > window.innerHeight + 1);
      }).length;
      return { over, outside };
    });
    check(!geo.over, `${name}：页面不横向滚动`);
    check(geo.outside === 0, `${name}：孵化行与卡片在画面里`);
    if (!o.cropOnly) await page.screenshot({ path: join(out, `${name}.png`) });
    if (o.crop !== false) {
      const w = page.viewportSize().width;
      await page.screenshot({ path: join(out, `${name}-侧栏.png`), clip: { x: 0, y: 0, width: w < 768 ? Math.min(w, 340) : o.wide ? 600 : 260, height: o.tall ?? 200 } });
    }
  };
  const progress = (p) => p.locator("[data-hatch-progress]").first();
  const text = async (p) => (await p.locator("[data-hatch-text]").first().innerText()).trim();
  const hatchView = async (c) => (await c("/bootstrap")).body.hatch;
  const connectMeta = async (c, name) => {
    await c("/onboarding/act", "POST", { step: "role", choice: "pick", role: "ads" });
    const r = await c("/onboarding/act", "POST", { step: "hatch", choice: "accept", name, then: "platform" });
    const integId = r.body.connect?.integrationId;
    const full = (await c(`/resources/${integId}`)).body;
    await c(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: META.data.baseUrl } });
    await c(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(META.secret) });
    await until(async () => (await c("/onboarding")).body.state?.current === "today", "接好 Meta 后到「今天」", 60000);
  };
  const buildRule = async (c, sid) => {
    const a = await c("/onboarding/act", "POST", { step: "today", choice: "accept", time: "09:00" });
    const run = await c(`/sessions/${sid}/runs`, "POST", { input: a.body.send });
    let action;
    await until(async () => {
      const x = (await c(`/runs/${run.body.runId}`)).body;
      action = x.actions?.find((y) => y.status === "awaiting_approval");
      return !!action || !["running", "queued"].includes(x.status);
    }, "建规则的确认", 60000);
    if (action) await c(`/actions/${action.id}/decision`, "POST", { approved: true });
    await until(async () => (await c("/onboarding")).body.state?.current === "invite", "建好规则后到「叫上同事」", 60000);
  };
  /** 合上的一帧：清掉「播过」重新载入，动画一开始就冻结在第 ms 毫秒（Web Animations），只截侧栏 */
  const frame = async (p, ws, name, ms) => {
    await p.evaluate((k) => localStorage.removeItem(k), `kumi-hatch-closed:${ws}`);
    await p.reload();
    await p.locator("[data-hatch-ring][data-closing]").first().waitFor({ timeout: 15000 });
    await p.evaluate((t) => document.getAnimations().forEach((a) => (a.pause(), (a.currentTime = t))), ms);
    const before = await text(p);
    const w = p.viewportSize().width;
    await p.screenshot({ path: join(out, `${name}-侧栏.png`), clip: { x: 0, y: 0, width: w < 768 ? Math.min(w, 340) : 260, height: 140 } });
    return before;
  };

  // =========================== N 四种名字 ===========================
  const NAMES = [
    { key: "zh", name: "增长小队", loc: "zh", label: "zh-CN", glyph: "增" },
    { key: "ja", name: "渋谷店", loc: "ja", label: "ja-JP", glyph: "渋" },
    { key: "en", name: "acme growth", loc: "en", label: "en-US", glyph: "A" },
    { key: "emoji", name: "🚀 增长小队", loc: "zh", label: "zh-CN", glyph: "增" },
  ];
  const made = {};
  for (const n of NAMES.filter(() => want("N"))) {
    const w = await newWorkspace(n.name, n.loc);
    const { page: p } = await open(w.id, { locale: n.label, uiLocale: n.loc });
    await p.goto(base + "/#/");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    await p.locator('[data-onboarding-step="role"][data-onboarding-active]').waitFor({ timeout: 15000 });
    const sid = (await hatchView(w.c)).sessionId;
    made[n.key] = { ...w, sid, page: p };
    check((await p.locator("[data-ring-glyph]").first().innerText()) === n.glyph, `${n.key} 环心是「${n.glyph}」`);
    check(/0 \/ 4/.test(await text(p)), `${n.key} 0 / 4：${await text(p)}`);
    check((await progress(p).locator('[data-ring-cell][data-state="waiting"]').count()) === 4, `${n.key} 0 / 4：四段都是灰轨`);
    await shot(p, `N-${n.key}-1-0of4`);

    await connectMeta(w.c, n.name);
    await p.reload();
    await until(async () => /3 \/ 4/.test(await text(p)), `${n.key} 3 / 4`);
    await sleep(2500);
    check((await progress(p).locator('[data-ring-cell][data-state="lit"]').count()) === 3, `${n.key} 3 / 4：三段实线`);
    const tag = await p.locator("[data-session-hatch]").first().innerText();
    check(n.loc !== "zh" || tag.includes("孵化中"), `${n.key} 会话标签：${tag}`);
    check((await p.locator(`[data-session-build]`).count()) === 0, `${n.key} 「开始使用 Kumi」不挂「搭建」`);
    await shot(p, `N-${n.key}-2-3of4`);
    // 键盘：Tab 到孵化行，↓ 打开四格卡，焦点在第一个还没长出来的格子（规则）；Esc 收起、焦点回到孵化行
    const row = progress(p).locator("[data-hatch-row]");
    await row.focus();
    await p.keyboard.press("ArrowDown");
    await p.locator("[data-hatch-parts]").first().waitFor({ timeout: 5000 });
    await sleep(250);
    check((await p.evaluate(() => document.activeElement?.getAttribute("data-hatch-card-cell"))) === "rule", `${n.key} ↓ 打开卡片，焦点在「规则」`);
    await p.keyboard.press("ArrowUp");
    check((await p.evaluate(() => document.activeElement?.getAttribute("data-hatch-card-cell"))) === "ontology", `${n.key} ↑ 换到「本体」`);
    await p.keyboard.press("ArrowDown");
    await shot(p, `N-${n.key}-3-3of4-键盘卡片`, { wide: true, tall: 330 });
    await p.keyboard.press("Escape");
    await sleep(200);
    check((await p.evaluate(() => document.activeElement?.hasAttribute("data-hatch-row"))), `${n.key} Esc 收起，焦点回到孵化行`);

    await buildRule(w.c, sid);
    await until(async () => (await hatchView(w.c)).phase === "hatched", `${n.key} 已孵化`);
    // 合上的三帧（冻结动画）：补上 / 光绕一圈 / 合拢瞬间；前 960ms 文字还是合上前的样子
    await frame(p, w.id, `N-${n.key}-4a-合上-补上`, 120);
    await frame(p, w.id, `N-${n.key}-4b-合上-光绕一圈`, 480);
    const pre = await frame(p, w.id, `N-${n.key}-4c-合拢瞬间`, 840);
    check(/3 \/ 4/.test(pre), `${n.key} 合拢瞬间（960ms 前）文字还是 3 / 4：${pre}`);
    await p.evaluate(() => document.getAnimations().forEach((a) => a.play()));
    await sleep(1500);
    check((await p.locator("[data-ring-closed]").count()) >= 1 && (await p.locator("[data-hatch-ring][data-closing]").count()) === 0, `${n.key} 定格：合上的整圆`);
    check(!/3 \/ 4/.test(await text(p)), `${n.key} 定格：${await text(p)}`);
    check((await p.locator("[data-hatch-birth-link]").count()) === 1, `${n.key} 出「看看它是怎么长出来的」`);
    const live = await p.locator("[data-hatch-progress] [role=status]").innerText();
    check(live.includes(n.name) && live.length > 20, `${n.key} 读屏播报：${live}`);
    await shot(p, `N-${n.key}-5-定格`);
    const fits = await p.evaluate(() => {
      const tag = document.querySelector("[data-session-hatch]");
      const title = tag?.parentElement?.querySelector("span.truncate");
      return !!title && title.scrollWidth <= title.clientWidth + 1;
    });
    check(fits, `${n.key} 会话名不被「已孵化」标签挤成省略号（放不下时标签只留记号）`);
    // 刷新不再播
    await p.reload();
    await progress(p).waitFor();
    await sleep(300);
    check((await p.locator("[data-hatch-ring][data-closing]").count()) === 0, `${n.key} 刷新后不再播`);
    // 去诞生记录
    await p.locator("[data-hatch-birth-link]").click();
    await p.locator("[data-birth-flash]").first().waitFor({ timeout: 10000 });
    check((await p.evaluate(() => document.activeElement?.hasAttribute("data-hatch-birth"))) === true, `${n.key} 点链接：焦点落在诞生记录上`);
    await sleep(500);
    await shot(p, `N-${n.key}-6-诞生记录`, { crop: false });
    // p2：诞生记录标题里名字首尾的 emoji 不再和环重复；类别叫「自动规则」，与环的格子同一个词
    const bt = await p.locator("[data-hatch-birth] h3").last().innerText();
    check(!/🚀/.test(bt) && bt.includes(n.name.replace(/^🚀\s*/, "")), `${n.key} 诞生记录标题不重复 emoji：${bt}`);
    const kind = await p.locator('[data-hatch-birth] [data-birth-item="rule"]').last().innerText();
    check(n.loc !== "zh" || /自动规则/.test(kind), `${n.key} 诞生记录的类别：${kind.split("\n")[0]}`);
    await p.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    await p.locator("[data-hatch-birth]").last().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await sleep(200);
    await page390(p, `N-${n.key}-6-诞生记录-390`);
    await p.setViewportSize({ width: 1440, height: 900 });
    check((await p.locator("[data-hatch-birth-link]").count()) === 0, `${n.key} 链接点过收起`);
  }

  // =========================== M 390 宽：抽屉 ===========================
  if (want("M") && made.zh) {
    const { page: p, id } = made.zh;
    await p.setViewportSize({ width: 390, height: 844 });
    await p.evaluate((ks) => ks.forEach((k) => localStorage.removeItem(k)), [`kumi-hatch-closed:${id}`, `kumi-hatch-birth-seen:${id}`]);
    await p.goto(base + "/#/");
    await sleep(1500);
    check((await p.evaluate((k) => localStorage.getItem(k), `kumi-hatch-closed:${id}`)) === null, "M 抽屉关着时不播（本地没记已播）");
    await p.getByRole("button", { name: "打开菜单" }).click();
    await p.locator("[data-hatch-ring][data-closing]").first().waitFor({ timeout: 5000 });
    await p.evaluate(() => document.getAnimations().forEach((a) => (a.pause(), (a.currentTime = 840))));
    await p.screenshot({ path: join(out, "M-390-抽屉-打开补播-合拢瞬间.png") });
    await p.evaluate(() => document.getAnimations().forEach((a) => a.play()));
    await sleep(1500);
    check((await p.evaluate((k) => localStorage.getItem(k), `kumi-hatch-closed:${id}`)) !== null, "M 打开抽屉补播一次，记下已播");
    check((await p.locator("[data-hatch-birth-link]").count()) === 1, "M 手机上定格后也有「看看它是怎么长出来的」");
    await shot(p, "M-390-抽屉-定格", { crop: false });
    await p.locator("[data-hatch-ring-button]").click();
    await p.locator("[data-hatch-parts]").first().waitFor({ timeout: 5000 });
    await shot(p, "M-390-抽屉-点环展开四格", { crop: false });
    check((await p.locator("[data-hatch-birth-link]").count()) === 0, "M 点环展开四格时链接行收起（卡底已有「看诞生记录」，不重复、不被挤到卡片下面）");
    await p.setViewportSize({ width: 1440, height: 900 });
  }

  // =========================== R 减少动态效果 ===========================
  if (want("R") && made.ja) {
    const { page: p, id } = made.ja;
    await p.emulateMedia({ reducedMotion: "reduce" });
    await p.evaluate((ks) => ks.forEach((k) => localStorage.removeItem(k)), [`kumi-hatch-closed:${id}`, `kumi-hatch-birth-seen:${id}`]);
    await p.reload();
    await progress(p).waitFor();
    check((await p.locator("[data-hatch-ring][data-closing]").count()) === 0 && (await p.locator("[data-ring-closed]").count()) >= 1, "R 减少动态效果：不播动画，直接是合上的样子");
    await sleep(400);
    const live = await p.locator("[data-hatch-progress] [role=status]").innerText();
    check(live.length > 10, `R 读屏照常播报：${live}`);
    check((await p.locator("[data-hatch-birth-link]").count()) === 1, "R 减少动态效果：链接当场出现");
    await shot(p, "R-减少动态效果-ja");
  }

  // =========================== 7 天后（N 之后） ===========================
  for (const k of want("N") ? Object.keys(made) : []) {
    const { page: p, id } = made[k];
    await prep({ R_MODE: "age", R_WS: id, R_USER: userId });
    await p.emulateMedia({ reducedMotion: "no-preference" });
    await p.goto(base + "/#/");
    await p.reload();
    await p.locator("[data-composer-root]").first().waitFor({ timeout: 15000 });
    await sleep(500);
    check((await p.locator("[data-hatch-progress]").count()) === 0, `${k} 7 天后：环收走`);
    check((await p.locator("[data-session-hatch]").count()) === 0 && (await p.locator("[data-session-build]").count()) === 0, `${k} 7 天后：会话标签收走，不回到「搭建」`);
    await shot(p, `N-${k}-7-七天后`);
  }

  // =========================== S 示例 ===========================
  if (want("S")) {
    const w = await newWorkspace("示例的空间");
    const { page: p } = await open(w.id);
    await p.goto(base + "/#/");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    await w.c("/onboarding/act", "POST", { step: "role", choice: "pick", role: "ads" });
    await w.c("/onboarding/act", "POST", { step: "hatch", choice: "accept", name: "示例的空间", then: "sample" });
    await p.reload();
    await until(async () => /还差真实数据 · 1 \/ 4/.test(await text(p)), "S 还差真实数据 · 1 / 4");
    await sleep(2500);
    check((await progress(p).locator('[data-ring-cell][data-state="sample"]').count()) === 2, "S 连接、本体两段点线");
    await shot(p, "S-示例-还差真实数据");
    await progress(p).locator("[data-hatch-row]").hover();
    await p.locator("[data-hatch-parts]").first().waitFor({ timeout: 3000 });
    await sleep(300);
    await sleep(800);
    check((await p.locator("[data-hatch-parts]").count()) === 1, "S 悬停卡停着不收（鼠标还在这一行上）");
    const sc = await p.locator("[data-hatch-parts]").first().innerText();
    check(/示例数据/.test(sc) && (await p.locator("[data-hatch-parts]").count()) === 1, `S 悬停卡：连接、本体写「示例数据 · 接上 Meta 换成真的」（${sc.slice(0, 60)}）`);
    await shot(p, "S-示例-悬停卡", { wide: true, tall: 330 });
  }

  // =========================== K 跳过规则 → 在别处建了规则（对话以外合上） ===========================
  if (want("K") && made.zh) {
    const w = await newWorkspace("跳过规则的空间");
    const { page: p } = await open(w.id);
    await p.goto(base + "/#/");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    await connectMeta(w.c, "跳过规则的空间");
    await w.c("/onboarding/act", "POST", { step: "today", choice: "skip" });
    await w.c("/onboarding/act", "POST", { step: "invite", choice: "skip" });
    await p.reload();
    await until(async () => /还差自动规则 · 3 \/ 4/.test(await text(p)), "K 还差自动规则 · 3 / 4");
    await sleep(2500);
    check((await progress(p).locator('[data-ring-cell="rule"][data-state="skipped"]').count()) === 1, "K 规则段画虚线");
    await shot(p, "K-跳过-还差规则");
    await progress(p).locator("[data-hatch-row]").hover();
    await p.locator("[data-hatch-parts]").first().waitFor({ timeout: 3000 });
    await sleep(300);
    const kc = await p.locator("[data-hatch-parts]").first().innerText();
    check(/先跳过了/.test(kc) && /自动规则/.test(kc), `K 悬停卡：自动规则写「先跳过了 · 建第一条自动规则」（${kc.slice(0, 80)}）`);
    await shot(p, "K-跳过-悬停卡", { wide: true, tall: 330 });
    await p.mouse.move(900, 600);
    await prep({ R_MODE: "copy-rule", R_FROM: made.zh.id, R_TO: w.id });
    await p.reload();
    await p.locator("[data-hatch-ring][data-closing]").first().waitFor({ timeout: 15000 });
    check(true, "K 在别处建了规则：回来时环合上（播一次）");
    await sleep(1600);
    await shot(p, "K-对话以外合上-定格");
    const sid = (await hatchView(w.c)).sessionId;
    const notes = ((await w.c(`/sessions/${sid}`)).body.messages ?? []).filter((m) => m.data?.customType === "kumi.onboarding").map((m) => m.data.details);
    const births = notes.filter((n) => n.step === "birth");
    check(births.length === 2 && births[1].birth.cells.rule === "lit", `K 诞生记录按当时的资产重写一份（${births.length} 份）`);
    await p.locator("[data-hatch-birth-link]").click();
    await p.locator("[data-birth-flash]").first().waitFor({ timeout: 10000 });
    await sleep(500);
    await shot(p, "K-重写的诞生记录", { crop: false });
  }

  // =========================== 只有 emoji 的名字：Kumi 标志 ===========================
  if (want("N")) {
    const w = await newWorkspace("🚀🔥");
    const { page: p } = await open(w.id);
    await p.goto(base + "/#/");
    await p.waitForURL(/#\/c\//, { timeout: 15000 });
    await progress(p).waitFor();
    check((await p.locator("[data-ring-logo]").count()) === 1, "只有 emoji 的名字：环心放 Kumi 标志");
    await shot(p, "N-emoji-only-0of4");
  }
} finally {
  await browser?.close();
  server.kill();
  await fake.close();
  await model.close();
}
log(`通过 ${passed.length} 项，失败 ${errors.length} 项；截图在 ${out}`);
for (const e of errors) log("  ✖ " + e);
process.exit(errors.length ? 1 : 0);
