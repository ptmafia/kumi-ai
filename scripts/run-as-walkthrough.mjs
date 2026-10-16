// 运行身份走查（安全修复：编辑别人的自动化 / 自动规则后改为以改的人的身份运行）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 门槛种子 + 脚本模型。
//   1. 所有者（林夏）在对话里建一个按时间的自动化、一条按条件的自动规则，把自动化分享给编辑者（王磊，能编辑）；
//   2. 编辑者在对话里改它们（update_automation / update_rule）：确认卡上写「保存后将改为以你的身份运行，原创建者会收到通知」——中英日、1280 与 420；
//      中文那次确认保存：运行身份换成编辑者；所有者铃铛里收到「你的自动化「…」已被 王磊 修改，之后以 王磊 的身份运行」；
//   3. 所有者打开详情：「运行身份」是王磊；点「立刻运行一次」先弹确认（之后以你的身份运行）——中英日、1280 与 420；
//   4. 编辑者在本体「自动规则」抽屉里展开所有者的规则：改数字前写「改了…的话，保存后将改为以你的身份运行」。
// 量几何（横向溢出、按钮出界）。用法：先 npm run build，再 node --import tsx scripts/run-as-walkthrough.mjs；截图放 WALK_OUT（默认 /tmp/kumi-run-as）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.WALK_OUT || "/tmp/kumi-run-as";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[run-as] ${s}\n`);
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-run-as-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "run-as-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...env, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "种门槛数据（gate/seed）");
log(`数据就绪：${dataDir}`);
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-80000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-80000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const cookieOf = (r) => r.headers.get("set-cookie").split(";")[0];
const ownerCookie = cookieOf(await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) }));
const apiAs = (cookie) => async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
const api = apiAs(ownerCookie);
// 编辑者王磊（邀请链接流程）
const inv = await api("POST", "/members", { email: "wanglei@kumi-gate.test", role: "editor" });
const token = String(inv.inviteUrl).split("/#/invite/")[1];
const acc = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "王磊", password: "run-as-pass-2" }) });
const editorCookie = cookieOf(acc);
const edApi = apiAs(editorCookie);
const editorId = (await edApi("GET", "/bootstrap")).user.id;
const waitIdle = async (call, sid, ms = 60000) => {
  for (let k = 0; k < ms / 250; k++) {
    const s = await call("GET", `/sessions/${sid}`);
    if (!s.activeRun) return s;
    await sleep(250);
  }
  throw new Error("运行没结束：" + sid);
};

// ---- 脚本模型
const WEEKLY = { title: "周一投放复盘", instruction: "用公共本体算上周各渠道的花费、ROAS（平台口径）与环比，给出下周预算建议。", schedule: { freq: "weekly", days: [1], time: "10:00" }, recipients: ["me"], save_to_library: false, writes: false };
const RULE = { ontology: "core", title: "Meta 投放盯盘", when: { type: "campaign", where: "daysInRow('platform_roas', '<', 1) >= 2" }, check: "daily@09:00", then: [{ notify: ["creator"] }] };
let ruleId = "";
model.setScript("kumi-walk", (i) => {
  if (/标题|title/i.test(i.system.slice(0, 200)) && !i.tools.length) return { text: "会话" };
  const n = i.toolResults.length;
  const u = i.lastUser;
  if (u.includes("每周一 10 点把上周投放复盘发给我")) return n === 0 ? { calls: [{ id: "a1", name: "create_automation", args: WEEKLY }] } : { text: "建好了。" };
  if (u.includes("每天 9 点盯 Meta")) return n === 0 ? { calls: [{ id: "r1", name: "create_rule", args: RULE }] } : { text: "规则建好了。" };
  if (/周一投放复盘.*(抖音|TikTok|TikTok)/.test(u)) return n === 0 ? { calls: [{ id: "u1", name: "update_automation", args: { automation: "周一投放复盘", instruction: "用公共本体算上周各渠道（含抖音）的花费、ROAS（平台口径）与环比，给出下周预算建议。", recipients: ["me", "linxia@kumi-gate.test"] } }] } : { text: "改好了。" };
  if (/Meta 投放盯盘/.test(u)) return n === 0 ? { calls: [{ id: "u2", name: "update_rule", args: { id: ruleId, when: RULE.when, check: RULE.check, then: [{ notify: ["creator", editorId] }] } }] } : { text: "改好了。" };
  return { text: "好的。" };
});

// ---- 浏览器
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const contextFor = async (cookie, lang) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: lang === "en" ? "en-US" : lang === "ja" ? "ja-JP" : "zh-CN" });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  await ctx.addInitScript(([w, l]) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", l);
  }, [prep.workspaceId, lang]);
  return ctx;
};
let ctx;
let page;
const open = async (cookie, lang) => {
  await ctx?.close();
  ctx = await contextFor(cookie, lang);
  page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[${lang}] 页面错误：${e}`));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|favicon/.test(m.text()) && errors.push(`[${lang}] 控制台错误：${m.text().slice(0, 300)}`));
};
const geometry = async (name) =>
  page.evaluate(() => {
    const vw = window.innerWidth;
    const bad = [];
    const scrollers = [document.scrollingElement, ...document.querySelectorAll("main, main *, [role=dialog], [role=dialog] *")].filter((el) => {
      const s = getComputedStyle(el);
      return el === document.scrollingElement || s.overflowX === "auto" || s.overflowX === "scroll";
    });
    for (const el of scrollers) if (el.scrollWidth > el.clientWidth + 1 && !el.closest('[role="radiogroup"]') && !el.closest("table") && !el.closest("pre")) bad.push(`横向溢出：${el.tagName}.${String(el.className).slice(0, 60)}`);
    for (const el of document.querySelectorAll("button, [data-run-as-notice], [role=dialog]")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      if (r.right > vw + 1 || r.left < -1) bad.push(`出界：${(el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30)}（${Math.round(r.left)}–${Math.round(r.right)} / ${vw}）`);
    }
    // 提醒句完整可见：没有被截断（一行省略号）或被容器裁掉
    for (const el of document.querySelectorAll("[data-run-as-notice]")) {
      const r = el.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) bad.push("提醒句被截断");
      if (r.right > vw + 1) bad.push("提醒句出界");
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
const L = {
  zh: { save: /^保存修改/, deny: /^拒绝/, runNow: "立刻运行一次", runsAs: "运行身份", notice: /保存后将改为以你的身份运行，原创建者会收到通知/, cancel: /^取消/, editAuto: "把周一投放复盘也发给我，并加上抖音", editRule: "Meta 投放盯盘也提醒我", confirmTitle: /以你的身份立刻运行/ },
  en: { save: /^Save/, deny: /^Deny/, runNow: "Run now", runsAs: "Runs as", notice: /After you save, it will run as you, and the original creator will be notified/, cancel: /^Cancel/, editAuto: "Also send 周一投放复盘 to me and include TikTok", editRule: "Alert me too for Meta 投放盯盘", confirmTitle: /now as you/ },
  ja: { save: /^変更を保存|^保存/, deny: /^拒否/, runNow: "今すぐ実行", runsAs: "実行ユーザー", notice: /保存後はあなたの権限で動き、元の作成者に通知されます/, cancel: /^キャンセル/, editAuto: "周一投放复盘を私にも送って、TikTok も含めて", editRule: "Meta 投放盯盘 で私にも通知して", confirmTitle: /あなたの権限で今すぐ実行/ },
};

let auto;
try {
  // ================= 1. 所有者建自动化与规则
  await open(ownerCookie, "zh");
  const s1 = await api("POST", "/sessions", {});
  await send(s1.id, "每周一 10 点把上周投放复盘发给我");
  await page.locator("[data-automation-preview]").waitFor({ timeout: 30000 });
  check(!(await page.locator("[data-run-as-notice]").count()), "所有者新建：确认卡上没有运行身份提醒");
  await page.locator("[data-approval]").last().getByRole("button", { name: /^创建/ }).first().click();
  await waitIdle(api, s1.id);
  const s2 = await api("POST", "/sessions", {});
  await send(s2.id, "每天 9 点盯 Meta，ROAS 连续 2 天低于 1 就提醒我");
  await page.locator("[data-ontology-rule-preview]").waitFor({ timeout: 60000 });
  await page.locator("[data-approval]").last().getByRole("button", { name: /^开始运行/ }).first().click();
  await waitIdle(api, s2.id);
  const list = await api("GET", "/automations");
  auto = list.items.find((x) => x.trigger === "time" && x.title === "周一投放复盘");
  const rule = list.items.find((x) => x.trigger === "condition" && x.title === "Meta 投放盯盘");
  check(!!auto && !!rule, "所有者建好了自动化与规则");
  ruleId = rule.id;
  await api("PUT", `/assets/${auto.id}/sharing`, { grants: [{ userId: editorId, permission: "edit" }] });

  // ================= 2. 编辑者改：确认卡（三语、两宽度）
  for (const lang of ["en", "ja", "zh"]) {
    await edApi("PATCH", "/auth/locale", { locale: lang });
    await open(editorCookie, lang);
    const sa = await edApi("POST", "/sessions", {});
    await send(sa.id, L[lang].editAuto);
    await page.locator("[data-automation-preview]").waitFor({ timeout: 30000 });
    const card = await page.locator("[data-approval]").last().innerText();
    check(L[lang].notice.test(card), `[${lang}] 改别人的自动化：确认卡写明保存后以你的身份运行`);
    check(/林夏|linxia/.test(card), `[${lang}] 确认卡写明现在以谁的身份运行`);
    await shots(`1-card-automation-${lang}`, "[data-run-as-notice]");
    if (lang === "zh") {
      await page.locator("[data-approval]").last().getByRole("button", { name: L.zh.save }).first().click();
      await waitIdle(edApi, sa.id);
      const after = await edApi("GET", `/automations/${auto.id}`);
      check(after.createdBy === editorId && after.runNow === "self", "确认后运行身份换成编辑者，编辑者可以立刻运行");
    } else {
      await page.locator("[data-approval]").last().getByRole("button", { name: L[lang].deny }).first().click();
      await waitIdle(edApi, sa.id).catch(() => undefined);
    }
    const sr = await edApi("POST", "/sessions", {});
    await send(sr.id, L[lang].editRule);
    await page.locator("[data-ontology-rule-preview]").waitFor({ timeout: 60000 });
    const rc = await page.locator("[data-approval]").last().innerText();
    check(L[lang].notice.test(rc), `[${lang}] 改别人的规则：确认卡写明保存后以你的身份运行`);
    await shots(`2-card-rule-${lang}`, "[data-run-as-notice]");
    await page.locator("[data-approval]").last().getByRole("button", { name: L[lang].deny }).first().click().catch(() => errors.push(`[${lang}] 规则卡没有拒绝按钮`));
    await waitIdle(edApi, sr.id).catch(() => undefined);
    // 本体抽屉：改别人规则的数字前的提醒
    await page.goto(base + `/#/ontology/core?rules=${ruleId}`);
    await page.locator(`[data-rule="${ruleId}"]`).waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    const drawer = await page.locator(`[data-rule="${ruleId}"]`).innerText();
    check(/data-run-as-notice/.test(await page.locator(`[data-rule="${ruleId}"]`).innerHTML()), `[${lang}] 抽屉里改别人规则的数字前有提醒（${drawer.slice(0, 40).replace(/\s+/g, " ")}…）`);
    await shots(`3-drawer-rule-${lang}`, "[data-run-as-notice]");
  }

  // ================= 3. 所有者：通知、详情、立刻运行前确认（三语、两宽度）
  const notes1 = (await api("GET", "/notifications")).items.filter((n) => n.kind === "run_as_changed");
  check(notes1.length === 1, `所有者收到 1 条 run_as_changed 通知（${notes1.length}）`);
  for (const lang of ["zh", "en", "ja"]) {
    await api("PATCH", "/auth/locale", { locale: lang });
    await open(ownerCookie, lang);
    await page.goto(base + "/#/");
    await page.locator("[data-composer]").waitFor();
    await page.locator('button[aria-label^="通知"], button[aria-label^="Notifications"], button[aria-label^="通知"]').first().click().catch(() => undefined);
    await page.waitForTimeout(700);
    const body = await page.locator("body").innerText();
    check(lang === "zh" ? /你的自动化「周一投放复盘」已被 王磊 修改，之后以 王磊 的身份运行/.test(body) : lang === "en" ? /王磊 edited your automation “周一投放复盘”\. It now runs as 王磊/.test(body) : /周一投放复盘」が王磊さんによって変更されました/.test(body), `[${lang}] 铃铛里写着谁改了、之后以谁的身份运行`);
    await page.keyboard.press("Escape");
    // 换宽度会收起铃铛：每个宽度重新打开再截
    for (const width of [1280, 420]) {
      await page.setViewportSize({ width, height: 860 });
      await page.waitForTimeout(400);
      await page.locator('button[aria-label^="通知"]:visible, button[aria-label^="Notifications"]:visible').first().click().catch(() => errors.push(`[${lang}] @${width} 找不到铃铛`));
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(out, `4-bell-${lang}-${width}.png`) });
      await geometry(`4-bell-${lang} @${width}`);
      await page.keyboard.press("Escape");
    }
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(base + `/#/automations/${auto.id}`);
    await page.locator("h1").waitFor();
    await page.waitForTimeout(700);
    check((await page.locator("body").innerText()).includes(L[lang].runsAs), `[${lang}] 详情写「${L[lang].runsAs}」`);
    await page.getByRole("button", { name: L[lang].runNow }).click();
    await page.locator('[role="alertdialog"], [role="dialog"]').last().waitFor();
    const dlg = await page.locator('[role="alertdialog"], [role="dialog"]').last().innerText();
    check(L[lang].confirmTitle.test(dlg) && /王磊/.test(dlg), `[${lang}] 所有者立刻运行别人的：先确认改为以自己的身份运行`);
    await shots(`5-run-confirm-${lang}`, '[role="alertdialog"], [role="dialog"]');
    await page.getByRole("button", { name: L[lang].cancel }).last().click();
  }
  await api("PATCH", "/auth/locale", { locale: "zh" });
  const still = await api("GET", `/automations/${auto.id}`);
  check(still.createdBy === editorId, "取消确认：运行身份没变");
} catch (e) {
  errors.push("走查中断：" + (e instanceof Error ? e.stack : String(e)));
  await page?.screenshot({ path: join(out, "error.png") }).catch(() => {});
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
