// p2「继续打磨」走查（docs/superpowers/specs/2026-10-27-p2-design.md）：生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1
// （不碰 3008、不读 .env）+ 脚本化假模型 + 假 Meta（带写回）。只截改到的界面，1440 / 390 × 中英日：
//   R  评审的参考：对照「策略与原则」的参考框（只是参考，主按钮仍是「打开评审」）；不相关的评审没有参考、手机收起时第二行写卡在哪（不再空着）
//   U  恢复原样之后「重新暂停广告活动」：5 秒倒计时 → 平台上再暂停一次 → 又能恢复原样；「今天处理过」里同样能重新做
//   B  侧栏数字：某一类取不到时沿用上次的件数写 N+；一件都不知道时不写数、名字里说明
//   F  「补上」开的会话顶部一条系统横幅（第一句不再代发「来自…」）
// 用法：npm run build 后 node --import tsx scripts/p2-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/p2）。
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv, stripReminder } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/p2"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[p2] ${s}\n`);
const errors = [];
const passed = [];
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假 Meta（d 流同一批活动）
const fake = await startFakePlatforms();
const CAMPS = [
  { id: "23850000000101", name: "2611_retarget" },
  { id: "23850000000102", name: "秋冬新品种草" },
  { id: "23850000000103", name: "品牌词" },
];
fake.meta.campaigns.splice(0, Infinity, ...CAMPS.map((c) => ({ ...c, status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" })));
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");

// ---------------------------------------------------------------- 假模型：评审参考按语言写；会话里出对比卡
const model = await startScriptedModel();
const NOTE = {
  "Simplified Chinese": "方案 A 把 70% 预算放在再营销，和这条不一致，可以确认一下比例",
  English: "Plan A puts 70% into retargeting, above the 40% cap; check the split",
  Japanese: "案 A はリターゲティングに 70% を配分しており、上限 40% を超えています。配分を確認してください",
};
const card = (title, items) => ({ type: "compare", title, data: { items, select: "single" }, actions: [{ id: "rv", label: "请人评审", kind: "review" }] });
const BUDGET = card("下周 Meta 预算分配", [{ id: "A", title: "方案 A", body: "再营销 70%（¥35,000），拉新 30%（¥15,000）" }, { id: "B", title: "方案 B", body: "再营销 50%，拉新 50%" }]);
const NOTEBOOK = card("小红书笔记标题", [{ id: "A", title: "版本 A", body: "秋冬通勤穿搭 5 套，不重样" }, { id: "B", title: "版本 B", body: "一件风衣的 5 种穿法" }]);
model.setScript("kumi-p2-walk", (i) => {
  if (/You help a reviewer/.test(i.system)) {
    const lang = /Write the note in (Simplified Chinese|English|Japanese)/.exec(i.system)?.[1] ?? "Simplified Chinese";
    return { text: /预算分配/.test(i.lastUser) ? JSON.stringify({ strategy: "新客获取优先", note: NOTE[lang] }) : '{"strategy": null}' };
  }
  const u = stripReminder(i.lastUser);
  if (/预算分配/.test(u)) return i.toolResults.length ? { text: "两版方案都在上面。" } : { calls: [{ id: "call_cmp", name: "show_card", args: BUDGET }] };
  if (/笔记标题/.test(u)) return i.toolResults.length ? { text: "两个标题都在上面。" } : { calls: [{ id: "call_cmp", name: "show_card", args: NOTEBOOK }] };
  return { text: "好的，我先看看 TikTok Ads 怎么接。" };
});

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-p2-walk-"));
const env = walkthroughEnv({ KUMI_ONTOLOGY_LABELS: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", TZ: "Asia/Shanghai" });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
process.once("exit", () => server.exitCode === null && server.kill("SIGKILL"));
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
const ws = boot0.workspace.id;
const ownerId = boot0.user.id;
const as = (c) => (path, method, body) => api(c, path, method, body, { "x-workspace-id": ws });
const own = as(cookie);
const must = (r, what) => {
  if (r.status >= 300) throw new Error(`${what}失败：${r.text}`);
  return r.body;
};
must(await own("/resources", "POST", { kind: "provider", name: "模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-p2-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" }), "建模型连接");
await own("/sessions", "POST", {});
const inv = must(await own("/members", "POST", { email: "xiaolin@example.test", role: "member" }), "邀请成员");
const token = String(inv.inviteUrl).split("/#/invite/")[1];
const acc = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "小林", password: "walkthrough-pass-1" }) });
const memberCookie = acc.headers.get("set-cookie").split(";")[0];
const memberId = (await api(memberCookie, "/bootstrap", "GET", undefined, { "x-workspace-id": ws })).body.user.id;

const run = promisify(execFile);
const { stdout: prep } = await run(process.execPath, ["--import", "tsx", "scripts/d-walk-setup.ts"], { env: { ...env, D_WORKSPACE: ws, D_OWNER: ownerId, D_MEMBER: memberId, D_FAKE: JSON.stringify(fake.integrations()), D_CAMPAIGNS: JSON.stringify(CAMPS) }, encoding: "utf8" });
log("d 流准备：" + prep.trim().split("\n").at(-1));
const { stdout: prep2 } = await run(process.execPath, ["--import", "tsx", "scripts/p2-walk-setup.ts"], { env: { ...env, D_WORKSPACE: ws, D_OWNER: ownerId }, encoding: "utf8" });
log("p2 准备：" + prep2.trim().split("\n").at(-1));

// 成员发起两份评审给所有者：预算分配（和「新客获取优先」有关）、笔记标题（都不沾边）
const review = async (input) => {
  const s = must(await as(memberCookie)("/sessions", "POST", { name: input }), "建会话");
  const r = must(await as(memberCookie)(`/sessions/${s.id}/runs`, "POST", { input }), "发消息");
  for (let n = 0; n < 300; n++) {
    const x = (await as(memberCookie)(`/runs/${r.runId}`)).body;
    if (x && x.status !== "running") break;
    await sleep(100);
  }
  return must(await as(memberCookie)("/reviews", "POST", { sessionId: s.id, stepId: "call_cmp", reviewers: [{ userId: ownerId }] }), "请所有者评审");
};
await review("下周 Meta 预算分配，给两版");
await review("小红书笔记标题，给两版");
const setLocale = (l) => api(cookie, "/auth/locale", "PATCH", { locale: l });

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: o.locale ?? "zh-CN", timezoneId: "Asia/Shanghai" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      localStorage.setItem("kumi-locale", l);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, [ws, o.uiLocale ?? "zh"]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|500|503)|ERR_/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  const shot = async (page, name, o = {}) => {
    for (const [w, h] of o.widths ?? [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(400);
      if (o.top) await page.locator(o.top).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
      const geo = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const over = doc.scrollWidth > doc.clientWidth + 1;
        const clipped = [...document.querySelectorAll("[data-decision] button, [data-decision-done] button, [data-decision-pending] button, [data-fill-origin] button, [data-decision-reference]")].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        }).length;
        const cut = [...document.querySelectorAll("[data-decision] h3, [data-decision] p, [data-decision-done] button, [data-fill-origin] span")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).whiteSpace === "nowrap" && getComputedStyle(e).overflow !== "visible").length;
        return { over, clipped, cut };
      });
      check(!geo.over, `${name} @${w}：页面不横向滚动`);
      check(geo.clipped === 0, `${name} @${w}：按钮与框没有被裁掉`);
      check(geo.cut === 0, `${name} @${w}：文字没有被截断`);
      if (o.full) {
        const hh = await page.evaluate(() => Math.ceil(document.querySelector("[data-decisions-page]")?.scrollHeight ?? 0));
        if (hh > h) await page.setViewportSize({ width: w, height: hh + 40 });
        await page.waitForTimeout(200);
      }
      await page.screenshot({ path: join(out, `${name}-${w}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const until = async (fn, what, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn().catch(() => false)) return true;
      await sleep(250);
    }
    check(false, "没等到：" + what);
    return false;
  };
  const LANGS = [
    { ui: "zh", locale: "zh-CN", ref: /参考 · 对照策略与原则「新客获取优先」/, note: /方案 A 把 70% 预算放在再营销/, sign: /只是参考，Kumi 不替你下结论/, redo: /重新暂停广告活动/ },
    { ui: "en", locale: "en-US", ref: /For reference · checked against “新客获取优先” in Strategy & principles/, note: /Plan A puts 70% into retargeting/, sign: /Just a reference/, redo: /暂停广告活动 again/ },
    { ui: "ja", locale: "ja-JP", ref: /参考 · 戦略と原則「新客获取优先」に照らして/, note: /案 A はリターゲティングに 70%/, sign: /あくまで参考です/, redo: /もう一度暂停广告活动/ },
  ];

  // =========================== R 评审的参考（三语） ===========================
  for (const L of LANGS) {
    await setLocale(L.ui);
    const { page: p, ctx } = await open({ uiLocale: L.ui, locale: L.locale });
    await p.goto(base + "/#/decisions");
    const budgetRow = p.locator('[data-decision-kind="review"]').filter({ hasText: /下周 Meta 预算分配/ });
    await budgetRow.waitFor({ timeout: 20000 });
    // 参考在后台生成：清单带 refreshIn，界面过几秒自己再取
    await until(async () => (await budgetRow.locator("[data-decision-reference]").count()) === 1, `R ${L.ui} 参考框出现（不用手动刷新）`, 25000);
    const rt = await budgetRow.innerText();
    check(L.ref.test(rt) && L.note.test(rt) && L.sign.test(rt), `R ${L.ui} 参考框：对照哪条、一句话、只是参考（${rt.split("\n").slice(0, 6).join(" | ").slice(0, 200)}）`);
    check(/打开评审|Open review|レビューを開く/.test(await budgetRow.locator("[data-primary]").innerText()), `R ${L.ui} 主按钮仍是「打开评审」`);
    check(!/不替你判断|leaves this call to you|判断しません/.test(await budgetRow.locator("h3 + p").innerText().catch(() => "")), `R ${L.ui} 有参考时第二行不再重复「不替你判断」`);
    const other = p.locator('[data-decision-kind="review"]').filter({ hasText: /小红书笔记标题/ });
    check((await other.locator("[data-decision-reference]").count()) === 0, `R ${L.ui} 不相关的评审没有参考`);
    await budgetRow.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot(p, `R1-${L.ui}-评审参考`, { widths: [[1440, 900]] });
    // 390：只有最急的一件展开；评审收起，第二行不再空着
    await p.setViewportSize({ width: 390, height: 844 });
    await sleep(500);
    const small = await budgetRow.innerText();
    check(/参考 · 「|For reference · “|参考 · 「/.test(small) || (await budgetRow.locator("[data-decision-reference]").count()) === 1, `R ${L.ui} 390：收起的评审第二行写参考（${small.split("\n").slice(0, 3).join(" | ").slice(0, 120)}）`);
    const os = await other.innerText();
    check(os.split("\n").filter((x) => x.trim()).length >= 2 && /评审|Review|レビュー/.test(os.split("\n").slice(1).join(" ")), `R ${L.ui} 390：没有参考的评审第二行写卡在哪（${os.split("\n").slice(0, 3).join(" | ").slice(0, 120)}）`);
    await budgetRow.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await shot(p, `R2-${L.ui}-手机收起`, { widths: [[390, 844]] });
    await ctx.close();
  }
  await setLocale("zh");

  // =========================== U 恢复原样之后重新暂停（中文走完，英日看「今天处理过」） ===========================
  {
    const { page: p, ctx } = await open();
    await p.goto(base + "/#/decisions");
    const rule = p.locator('[data-decision-kind="rule_action"]').first();
    await rule.waitFor({ timeout: 20000 });
    await rule.locator("[data-primary]").click();
    await sleep(6000);
    await until(async () => /已暂停广告活动/.test(await p.locator("[data-decision-done]").first().innerText()), "U 允许 → 5 秒后执行");
    await p.locator("[data-decision-done] [data-decision-revert]").first().click();
    await sleep(6000);
    const done = p.locator('[data-decision-done="reverted"]').first();
    await until(async () => /已恢复广告活动/.test(await done.innerText()), "U 恢复原样（5 秒后）");
    check(/重新暂停广告活动/.test(await done.locator("[data-decision-redo]").innerText()), "U1 恢复之后这一行给「重新暂停广告活动」");
    await done.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot(p, "U1-zh-恢复后可重新暂停");
    const before = posts().length;
    await done.locator("[data-decision-redo]").click();
    const pend = p.locator("[data-decision-pending]").first();
    await pend.waitFor({ timeout: 3000 });
    check(/\d 秒后重新暂停广告活动/.test(await pend.innerText()), "U2 重新暂停也先等 5 秒，行内倒数、能撤销");
    check(posts().length === before, "U2 等的这 5 秒里平台上什么都没做");
    await shot(p, "U2-zh-重新暂停倒计时");
    await p.keyboard.press("Meta+z");
    await until(async () => (await p.locator("[data-decision-pending]").count()) === 0 && (await p.locator("[data-decision-redo]").count()) >= 1, "U2 ⌘Z 撤销重新暂停");
    check(posts().length === before, "U2 撤销后平台上什么都没做");
    await p.locator("[data-decision-redo]").first().click();
    await sleep(6000);
    await until(async () => /已重新暂停广告活动/.test(await p.locator("[data-decision-done]").first().innerText()), "U3 5 秒后真的再暂停一次");
    check(posts().slice(before).filter((x) => x.body?.status === "PAUSED").length === 2, `U3 假 Meta 上又暂停了 2 个（${posts().slice(before).map((x) => x.body?.status)}）`);
    check(/恢复广告活动/.test(await p.locator("[data-decision-done] [data-decision-revert]").first().innerText()), "U3 之后又能恢复原样");
    await shot(p, "U3-zh-已重新暂停");
    // 再恢复一次，留着给英日的「今天处理过」看
    await p.locator("[data-decision-done] [data-decision-revert]").first().click();
    await sleep(6000);
    await until(async () => (await p.locator("[data-decision-redo]").count()) >= 1, "U 再恢复一次");
    await ctx.close();
  }
  for (const L of LANGS.slice(1)) {
    await setLocale(L.ui);
    const { page: p, ctx } = await open({ uiLocale: L.ui, locale: L.locale });
    await p.goto(base + "/#/decisions");
    await p.locator("[data-decision]").first().waitFor({ timeout: 20000 });
    await p.locator('[aria-controls="decisions-handled"]').click();
    const h = p.locator("#decisions-handled [data-decision-redo]").first();
    await h.waitFor({ timeout: 5000 });
    check(L.redo.test(await h.innerText()), `U ${L.ui} 「今天处理过」里的重新做按钮（${await h.innerText()}）`);
    await h.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot(p, `U1-${L.ui}-今天处理过可重新做`);
    await ctx.close();
  }
  await setLocale("zh");

  // =========================== B 侧栏数字：某一类取不到 ===========================
  for (const L of LANGS) {
    const { page: p, ctx } = await open({ uiLocale: L.ui, locale: L.locale });
    await p.goto(base + "/#/");
    const nav = p.locator("aside").getByRole("button", { name: /项等你处理|waiting for you|対応待ち/i }).first();
    await nav.waitFor({ timeout: 20000 });
    const n0 = Number((await nav.innerText()).match(/\d+/)?.[0] ?? 0);
    // 评审这一类这次取不到：拦下清单，去掉评审、记成 gap
    let mode = "carry";
    await p.route("**/api/decisions", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.items = body.items.filter((x) => (mode === "none" ? x.urgency !== "blocking" : x.kind !== "review"));
      body.gaps = mode === "none" ? [{ kind: "review" }, { kind: "approval" }, { kind: "rule_action" }, { kind: "question" }, { kind: "setup_request" }] : [{ kind: "review" }];
      await route.fulfill({ response: res, json: body });
    });
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await sleep(6000);
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await until(async () => /\+/.test(await nav.innerText()), `B ${L.ui} 侧栏写 N+`);
    const t = await nav.innerText();
    check(new RegExp(`${n0}\\+`).test(t), `B ${L.ui} 取不到的评审沿用上次的件数：${n0} → ${t.replace(/\s+/g, " ")}`);
    const home = await p.locator('[data-decisions-home="blocking"]').innerText().catch(() => "");
    check(home.includes(`${n0}+`), `B ${L.ui} 首页一行与侧栏同一个数（${home.split("\n")[0]}）`);
    await shot(p, `B1-${L.ui}-侧栏N加`, { widths: [[1440, 900]] });
    await ctx.close();
  }
  {
    // 从来没取到过、一件都不知道：不写数，名字里写「有一部分暂时取不到」
    const { page: p, ctx } = await open();
    await p.route("**/api/decisions", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.items = body.items.filter((x) => x.urgency !== "blocking");
      body.gaps = [{ kind: "review" }];
      await route.fulfill({ response: res, json: body });
    });
    await p.goto(base + "/#/");
    const nav = p.locator("aside").getByRole("button", { name: /等你处理/ }).first();
    await nav.waitFor({ timeout: 20000 });
    await sleep(1500);
    check(/有一部分暂时取不到/.test((await nav.getAttribute("aria-label")) ?? ""), `B2 一件都不知道：名字里写「有一部分暂时取不到」（${await nav.getAttribute("aria-label")}）`);
    check(!/\d/.test(await nav.innerText()), "B2 不写「0+」");
    const hl = await p.locator('[data-decisions-home="partial"]').innerText().catch(() => "");
    check(/有一部分暂时取不到/.test(hl), `B2 首页一行写明有一部分取不到，不说成只剩不急的（${hl.split("\n")[0]}）`);
    await shot(p, "B2-zh-一件都不知道", { widths: [[1440, 900]] });
    await ctx.close();
  }

  // =========================== F 补上会话的横幅（三语） ===========================
  const fill = must(await own("/decisions/decide", "POST", { itemId: "suggestion:sg_p2_walk", actionId: "fill" }), "补上");
  const sid = fill.link?.sessionId;
  check(!!sid, "F 补上开了搭建会话");
  for (let n = 0; n < 100; n++) {
    const d = (await own(`/sessions/${sid}`)).body;
    if (!d?.session?.activeRun) break;
    await sleep(200);
  }
  for (const L of LANGS) {
    await setLocale(L.ui);
    const { page: p, ctx } = await open({ uiLocale: L.ui, locale: L.locale });
    await p.goto(base + `/#/c/${sid}`);
    const banner = p.locator("[data-fill-origin]");
    await banner.waitFor({ timeout: 20000 });
    const bt = await banner.innerText();
    check(/来自「等你处理」的建议：补上 TikTok Ads 数据 · Nathan|From a “Waiting for you” suggestion: Connect TikTok Ads · approved by Nathan|「対応待ち」の提案から：TikTok Ads を接続する · Nathan/.test(bt), `F ${L.ui} 横幅写来源与谁同意（${bt.replace(/\s+/g, " ")}）`);
    const firstUser = await p.locator("[data-message-role=user], [data-role=user]").first().innerText().catch(() => "");
    check(!/来自「等你处理」|From a suggestion|提案から/.test(firstUser), `F ${L.ui} 第一句不再带「来自…」（${firstUser.slice(0, 60)}）`);
    await banner.getByRole("button").click();
    await p.waitForURL(/#\/decisions/);
    check(true, `F ${L.ui} 「打开「等你处理」」去决策台`);
    await p.goto(base + `/#/c/${sid}`);
    await banner.waitFor({ timeout: 20000 });
    await shot(p, `F1-${L.ui}-补上会话横幅`);
    await ctx.close();
  }
  await setLocale("zh");
} finally {
  await browser?.close();
  server.kill();
  await fake.close();
  await model.close();
}
log(`通过 ${passed.length} 项，失败 ${errors.length} 项；截图在 ${out}`);
for (const e of errors) log("  ✖ " + e);
process.exit(errors.length ? 1 : 0);
