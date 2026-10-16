// 自动化走查（设计 docs/superpowers/specs/2026-10-15-automations-design.md；效果图 /tmp/kumi-appchrome-mock/automations.html 的三个画面）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 门槛种子（scripts/gate-walk-setup.ts + scripts/gate/seed.ts：
// DTC 公共本体、假 Meta 等）+ 脚本模型。
//   1. 对话里说「每周一 10 点把上周投放复盘发给我」→ 确认卡（时间、每次做什么、发给谁、会不会改投放）→ 创建；
//      测试钩子（scripts/automations-walk-due.ts）把它调成现在到点 → 走查服务的定时任务真实触发一次 → 收到通知、资产库里有报告；
//   2. 「每天 9 点盯 Meta，ROAS 连续 2 天低于 1 就提醒我」→ 建出按条件的（本体自动规则）→ 两个活动的 ROAS 掉下来 →
//      详情页点「立刻检查一次」→ 命中、提醒；
//   3. 列表 / 详情（盯盘）/ 对话确认卡 1280 与 420 截图，英文、日文各抽查一遍；量几何（横向溢出、按钮出界）。
// 用法：先 npm run build，再 node --import tsx scripts/automations-walkthrough.mjs；截图放 WALK_OUT（默认 /tmp/kumi-automations）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms, ymdInShanghai } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.WALK_OUT || "/tmp/kumi-automations";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[automations] ${s}\n`);
const check = (cond, msg) => (cond ? notes.push("OK " + msg) : errors.push(msg));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const runChild = (args, env) =>
  new Promise((res) => {
    const c = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
const lastJson = (r, what) => {
  const last = (r.stdout || "").trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-2000));
  return JSON.parse(last);
};

// ---- 环境
const model = await startScriptedModel();
const platforms = await startGateFakePlatforms();
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-automations-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "automations-pass-1";
const env = walkthroughEnv({
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
});
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...env, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "种门槛数据（gate/seed）");
log(`数据就绪：${dataDir}`);

const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-80000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-80000)));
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
const waitIdle = async (sid, ms = 60000) => {
  for (let k = 0; k < ms / 250; k++) {
    const s = await api("GET", `/sessions/${sid}`);
    if (!s.activeRun) return s;
    await sleep(250);
  }
  throw new Error("运行没结束：" + sid);
};
const poll = async (what, fn, ms = 90000) => {
  for (let k = 0; k < ms / 1000; k++) {
    const v = await fn();
    if (v) return v;
    await sleep(1000);
  }
  throw new Error(`等不到：${what}`);
};

// ---- 脚本模型（照真实模型的调用顺序）
const WEEKLY = { title: "周一投放复盘", instruction: "用公共本体算上周（周一到周日）各渠道的花费、ROAS（平台口径）与环比；列出表现最好和最差的 3 个活动；给出下周预算建议。", schedule: { freq: "weekly", days: [1], time: "10:00" }, recipients: ["me"], save_to_library: true, writes: false };
const RULE = { ontology: "core", title: "Meta 投放盯盘", when: { type: "campaign", where: "daysInRow('platform_roas', '<', 1) >= 2" }, check: "daily@09:00", then: [{ notify: ["creator"] }] };
const REPORT = "**结论**：上周整体 ROAS（平台口径）1.62，比前一周低 0.21；Meta 花费占 68%，拉低了整体。\n\n| 渠道 | 花费 | ROAS（平台口径） |\n| --- | --- | --- |\n| Meta | ¥28,400 | 1.31 |\n| Google Ads | ¥13,200 | 2.29 |\n\n表现最差：新品种草 D、秋季清仓 F、相似人群 H。\n\n**下周建议**：Meta 预算下调 15%，转给「搜索 · 品牌词」。";
const seen = { hint: {} };
model.setScript("kumi-walk", (i) => {
  if (/标题|title/i.test(i.system.slice(0, 200)) && !i.tools.length) return { text: "会话" };
  const n = i.toolResults.length;
  const u = i.lastUser;
  const all = JSON.stringify(i.messages);
  // 定时运行的首条消息不带自动化的名字（运行身份的安全修复：名字谁能改都不换身份，不进给模型的要求）
  if (/这是一次定时自动化的运行|This is a scheduled automation run|オートメーションの定期実行です/.test(u)) return { text: REPORT };
  if (/每周一 10 点把上周投放复盘发给我|Every Monday at 10, send me last week|毎週月曜 10 時に先週の広告/.test(u)) {
    if (n === 0) seen.hint[/Every Monday/.test(u) ? "en" : /毎週/.test(u) ? "ja" : "zh"] = /第一步就调用 create_automation/.test(all);
    if (n === 0) return { text: "好，我建一个每周一 10:00 运行的自动化。每次会用公共本体算上周（周一到周日）各渠道的花费、ROAS 和变化，给出下周预算建议，发给你，同时存到资产库。", calls: [{ id: "a1", name: "create_automation", args: WEEKLY }] };
    return { text: "建好了：每周一 10:00 运行，结果发给你并存到资产库。在侧栏「自动化」里能看到、暂停、立刻运行一次。" };
  }
  if (u.includes("每天 9 点盯 Meta")) {
    if (n === 0) seen.hint.rule = /第一步就调用 create_rule/.test(all);
    if (n >= 1) seen.ruleResult = String(i.toolResults.at(-1)?.content ?? "").slice(0, 1500);
    if (n === 0) return { text: "好，我建一条自动规则：每天 09:00 检查广告活动，ROAS（平台口径）连续 2 天低于 1 就提醒你。", calls: [{ id: "r1", name: "create_rule", args: RULE }] };
    return { text: "规则建好了：现在已经符合的不补发提醒，之后新跌破的会提醒你。" };
  }
  return { text: "好的。" };
});

// ---- 浏览器
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const contextFor = async (lang) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: lang === "en" ? "en-US" : lang === "ja" ? "ja-JP" : "zh-CN" });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  await ctx.addInitScript(([w, l]) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", l);
  }, [prep.workspaceId, lang]);
  return ctx;
};
let ctx = await contextFor("zh");
let page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(`页面错误：${e}`));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource|favicon/.test(m.text()) && errors.push(`控制台错误：${m.text().slice(0, 300)}`));

/** 量几何：页面与滚动容器没有横向溢出；可见的按钮、状态标签都在视口里 */
const geometry = async (name) =>
  page.evaluate(() => {
    const vw = window.innerWidth;
    const bad = [];
    const scrollers = [document.scrollingElement, ...document.querySelectorAll("main, main *")].filter((el) => {
      const s = getComputedStyle(el);
      return el === document.scrollingElement || s.overflowX === "auto" || s.overflowX === "scroll";
    });
    for (const el of scrollers) if (el.scrollWidth > el.clientWidth + 1 && !el.closest('[role="radiogroup"]') && !el.closest("table") && !el.closest("pre")) bad.push(`横向溢出：${el.tagName}.${String(el.className).slice(0, 60)}`);
    for (const el of document.querySelectorAll("button, [data-slot=badge], a[href^='#/automations/']")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      if (r.right > vw + 1 || r.left < -1) bad.push(`出界：${(el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30)}（${Math.round(r.left)}–${Math.round(r.right)} / ${vw}）`);
    }
    return bad;
  }).then((bad) => bad.forEach((b) => errors.push(`${name}：${b}`)));
const shots = async (name, locator) => {
  for (const width of [1280, 420]) {
    await page.setViewportSize({ width, height: 860 });
    await page.waitForTimeout(500);
    if (locator) await page.locator(locator).last().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(250);
    const file = join(out, `${name}-${width}.png`);
    await page.screenshot({ path: file });
    notes.push(file);
    await geometry(`${name} @${width}`);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
};
const send = async (sid, text) => {
  await page.goto(base + `/#/c/${sid}`);
  await page.locator("[data-composer]").waitFor();
  await page.locator("[data-composer]").fill(text);
  await page.keyboard.press("Enter");
};

let weekly;
let rule;
try {
  // ================= 1. 对话里新建（按时间）
  const s1 = await api("POST", "/sessions", {});
  await send(s1.id, "每周一 10 点把上周投放复盘发给我");
  await page.locator("[data-automation-preview]").waitFor({ timeout: 30000 });
  const card = await page.locator("[data-approval]").last().innerText();
  check(/新建自动化「周一投放复盘」/.test(card), "确认卡标题：新建自动化「周一投放复盘」");
  check(/每周一 10:00/.test(card) && /下次/.test(card), "确认卡写了时间与下次");
  check(/发给 你；同时存到资产库/.test(card), "确认卡写了发给谁、存到资产库");
  check(/只出报告，不改投放/.test(card), "确认卡写了不改投放");
  check(!/以后自动允许/.test(card), "确认卡没有「以后自动允许」（一律要人确认）");
  check(seen.hint.zh === true, "消息前有建自动化的提示（意图：按时间）");
  await shots("3-chat-confirm-zh", "[data-approval]");
  await page.locator("[data-approval]").last().getByRole("button", { name: /^创建/ }).first().click();
  await waitIdle(s1.id);
  let list = await api("GET", "/automations");
  weekly = list.items.find((x) => x.trigger === "time" && x.title === "周一投放复盘");
  check(!!weekly, "确认后建好了按时间的自动化");
  check(weekly && weekly.schedule?.freq === "weekly" && weekly.schedule.time === "10:00", "计划：每周一 10:00");
  check(weekly && weekly.timezone === "Asia/Shanghai", `按工作空间时区（${weekly?.timezone}）`);

  // ================= 2. 测试钩子：现在到点 → 定时任务真实触发一次
  const due = lastJson(await runChild(["--import", "tsx", "scripts/automations-walk-due.ts"], { ...env, WALK_WORKSPACE: prep.workspaceId, WALK_AUTOMATION: weekly.id }), "调成到点（automations-walk-due）");
  check(due.ok, "测试钩子把任务调成现在到点");
  const detail = await poll("自动化运行完成", async () => {
    const d = await api("GET", `/automations/${weekly.id}`);
    return d.runs?.[0]?.status === "done" ? d : null;
  }, 120000);
  check(detail.runs.length === 1, "到点只跑了一次");
  check(/上周整体 ROAS/.test(detail.runs[0].summary), "运行记录有结果摘要");
  const notices = (await api("GET", "/notifications")).items;
  const done = notices.find((n) => n.kind === "automation" && n.data.status === "done");
  check(!!done, "收到「自动化完成了」的站内通知");
  check(!!detail.runs[0].assetId, `这次的报告存进了资产库（${detail.runs[0].assetName}）`);
  const lib = await api("GET", "/assets?kind=message");
  check((lib.items ?? []).some((a) => a.id === detail.runs[0].assetId), "资产库「消息」里能找到报告");
  const libAuto = await api("GET", `/assets?kind=automation`);
  check((libAuto.items ?? []).some((a) => a.id === weekly.id), "资产库按类型「自动化」能找到它");
  // 侧栏数量与列表「全部」一致（bootstrap 的 automations）
  const boot = await api("GET", "/bootstrap");
  const all1 = (await api("GET", "/automations")).counts.all;
  check(boot.automations === all1, `bootstrap 的自动化数量与列表一致（${boot.automations} / ${all1}）`);
  // 通知铃铛
  await page.goto(base + "/#/");
  await page.locator('[data-nav="automations"]').waitFor();
  await page.waitForTimeout(800);
  const nav1 = await page.locator('[data-nav="automations"]').innerText();
  check(new RegExp(`自动化\\s*${all1}`).test(nav1), `首页侧栏「自动化」数量（${nav1.replace(/\s+/g, " ")}）`);
  await page.locator('button[aria-label^="通知"]:visible').first().click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(out, "2-notification-zh-1280.png") });
  check(/自动化「周一投放复盘」完成了/.test(await page.locator("body").innerText()), "铃铛里写着「自动化「周一投放复盘」完成了」");
  await page.keyboard.press("Escape");
  // 报告页
  await page.goto(base + `/#/assets/${detail.runs[0].assetId}`);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(out, "2-report-asset-zh-1280.png") });
  check(/上周整体 ROAS/.test(await page.locator("body").innerText()), "报告页显示了回答原文");
  // 按时间的详情
  await page.goto(base + `/#/automations/${weekly.id}`);
  await page.locator("h1").waitFor();
  await page.waitForTimeout(800);
  await shots("2-detail-time-zh");

  // ================= 3. 对话里新建（按条件）
  const s2 = await api("POST", "/sessions", {});
  await send(s2.id, "每天 9 点盯 Meta，ROAS 连续 2 天低于 1 就提醒我");
  await page.locator("[data-ontology-rule-preview]").waitFor({ timeout: 60000 }).catch((e) => {
    throw new Error(`没出自动规则的确认卡：${seen.ruleResult ?? ""}\n${e}`);
  });
  check(seen.hint.rule === true, "消息前有建自动规则的提示（意图：按条件）");
  await page.locator("[data-approval]").last().getByRole("button", { name: /^开始运行/ }).first().click();
  await waitIdle(s2.id);
  list = await api("GET", "/automations");
  rule = list.items.find((x) => x.trigger === "condition" && x.title === "Meta 投放盯盘");
  check(!!rule, "确认后建好了按条件的自动化（本体自动规则）");
  check(rule && rule.check === "daily@09:00", "检查时间：每天 09:00");
  // 两个活动的 ROAS 最近两天掉到 0.5（再营销 C、节日预热 J）
  const today = ymdInShanghai();
  const d1 = new Date(Date.parse(today + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
  const d2 = new Date(Date.parse(today + "T00:00:00Z") - 2 * 86_400_000).toISOString().slice(0, 10);
  for (const ins of platforms.meta.insights)
    if (["再营销 C", "节日预热 J"].includes(ins.campaign_name) && [today, d1, d2].includes(ins.date_start)) {
      const spend = Number(ins.spend);
      ins.action_values = [{ action_type: "link_click", value: "0" }, { action_type: "omni_purchase", value: (spend * 0.5).toFixed(2) }];
    }
  // 详情页：立刻检查一次
  await page.goto(base + `/#/automations/${rule.id}`);
  await page.getByRole("button", { name: "立刻检查一次" }).waitFor();
  await page.getByRole("button", { name: "立刻检查一次" }).click();
  const fired = await poll("规则命中", async () => {
    const d = await api("GET", `/automations/${rule.id}`);
    return d.ruleRuns?.[0]?.count > 0 ? d : null;
  }, 60000);
  const hit = fired.ruleRuns[0].objects.map((o) => o.title);
  check(hit.includes("再营销 C") && hit.includes("节日预热 J"), `立刻检查一次命中：${hit.join("、")}`);
  const ruleNotice = (await api("GET", "/notifications")).items.find((n) => n.kind === "ontology_rule" && n.data.ruleId === rule.id);
  check(!!ruleNotice, "收到自动规则的提醒");
  await page.reload();
  await page.locator("h1").waitFor();
  await page.waitForTimeout(800);
  await shots("2-detail-condition-zh");

  // ================= 4. 列表
  await page.goto(base + "/#/automations");
  await page.locator("[data-automation]").first().waitFor();
  await page.waitForTimeout(600);
  const navText = await page.locator('[data-nav="automations"]').innerText();
  const total = (await api("GET", "/automations")).counts.all;
  check(new RegExp(`自动化\\s*${total}`).test(navText), `侧栏「自动化」带数量（${navText.replace(/\s+/g, " ")}，列表全部 ${total}）`);
  await shots("1-list-zh");
  // 键盘：Tab 能到第一行，回车打开详情
  await page.locator("[data-automation] a").first().focus();
  await page.keyboard.press("Enter");
  await page.locator("h1").waitFor();
  check(/#\/automations\/./.test(page.url()), "列表行能用键盘打开详情");
  // 暂停 / 恢复（按时间的）
  await page.goto(base + `/#/automations/${weekly.id}`);
  await page.getByRole("button", { name: "暂停" }).click();
  await poll("已暂停", async () => (await api("GET", `/automations/${weekly.id}`)).status === "paused", 10000);
  check(true, "详情页能暂停");
  await page.getByRole("button", { name: "恢复" }).click();
  await poll("已恢复", async () => (await api("GET", `/automations/${weekly.id}`)).status === "active", 10000);
  check(true, "详情页能恢复");
  // ⌘K
  await page.goto(base + "/#/");
  await page.locator("[data-composer]").waitFor();
  await page.getByRole("button", { name: /^搜索/ }).first().click();
  await page.locator('[role="dialog"] input').first().fill("盯盘");
  await page.waitForTimeout(800);
  check(/Meta 投放盯盘/.test(await page.locator('[role="dialog"]').innerText()), "⌘K 搜「盯盘」找到「Meta 投放盯盘」");
  await page.screenshot({ path: join(out, "4-cmdk-zh-1280.png") });
  await page.keyboard.press("Escape");

  // ================= 5. 英文、日文抽查
  for (const lang of ["en", "ja"]) {
    await api("PATCH", "/auth/locale", { locale: lang });
    await ctx.close();
    ctx = await contextFor(lang);
    page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${lang}] 页面错误：${e}`));
    await page.goto(base + "/#/automations");
    await page.locator("[data-automation]").first().waitFor();
    await page.waitForTimeout(600);
    await shots(`1-list-${lang}`);
    await page.goto(base + `/#/automations/${rule.id}`);
    await page.locator("h1").waitFor();
    await page.waitForTimeout(800);
    await shots(`2-detail-condition-${lang}`);
    const s = await api("POST", "/sessions", {});
    await send(s.id, lang === "en" ? "Every Monday at 10, send me last week's ad review" : "毎週月曜 10 時に先週の広告の振り返りを送って");
    await page.locator("[data-automation-preview]").waitFor({ timeout: 30000 });
    const text = await page.locator("[data-approval]").last().innerText();
    check(seen.hint[lang] === true, `[${lang}] 消息前有建自动化的提示（意图：按时间）`);
    check(lang === "en" ? /Create automation/.test(text) && /Every Monday at 10:00/.test(text) : /オートメーション「周一投放复盘」を作成/.test(text) && /毎週月曜 10:00/.test(text), `[${lang}] 确认卡按界面语言`);
    check(!/[一-鿿]{2,}(?<!周一投放复盘)/.test(text.replace(/周一投放复盘|用公共本体[^\n]*|只出报告[^\n]*/g, "")) || lang === "ja", `[${lang}] 确认卡没有夹中文（用户写的名字、要求除外）`);
    await shots(`3-chat-confirm-${lang}`, "[data-approval]");
    // 拒绝：不建
    await page.locator("[data-approval]").last().getByRole("button", { name: lang === "en" ? /^Deny/ : /^拒否/ }).first().click().catch(() => errors.push(`[${lang}] 没找到拒绝按钮`));
    await waitIdle(s.id).catch(() => undefined);
  }
  await api("PATCH", "/auth/locale", { locale: "zh" });
  const final = await api("GET", "/automations");
  check(final.items.filter((x) => x.trigger === "time").length === 1, "拒绝的确认卡没有建出自动化");
} catch (e) {
  errors.push("走查中断：" + (e instanceof Error ? e.stack : String(e)));
  await page.screenshot({ path: join(out, "error.png") }).catch(() => {});
} finally {
  await browser.close();
  server.kill("SIGTERM");
  await model.close();
  await platforms.close();
}
for (const n of notes) console.log(n);
if (errors.length) {
  console.log("\nFAIL");
  for (const e of errors) console.log("  - " + e);
  console.log(logs.slice(-3000));
  process.exit(1);
}
console.log("\n全部通过");
