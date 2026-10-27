// B2 计费自助走查（docs/superpowers/specs/2026-10-26-b2-design.md）：生产前端构建 + 临时数据目录 + 打桩的 Stripe + 不出网（scripts/billing-walk-server.ts）。
// 账号与订阅用接口种好（专业版走打桩结账页、再加到 7 个席位、4 位编辑者），之后全程看界面：
//   S1 编辑者席位「可以减」；S2 正常订阅的取消确认框（四问）；S3 减少确认框（键盘步进、减少动态效果）；S4 确认后「已安排」与当前套餐卡；
//   S5 键盘撤回；S6 都有人在用；S7 付款逾期：条款行与取消按钮；S8 逾期取消确认框（含已暂停那一句）；S9 确认后改为免费版。
// 每个画面 1440×900 与 390×844，中英日；每张前做几何检查（不横向滚动、文字不截断、不出视口）与语言检查（英文界面没有汉字）。
// 截图写到 B2_WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/b2）。
// 用法：npm run build && node --import tsx scripts/b2-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js") || !existsSync("dist/client/index.html")) throw new Error("先运行 npm run build");
const OUT = resolve(process.env.B2_WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/b2"));
mkdirSync(OUT, { recursive: true });
const DAY = 86_400_000;
const PASSWORD = "b2-walk-pass-1";
const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
];
const LANGS = ["zh", "en", "ja"];
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[b2] ${s}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};

// ---------------------------------------------------------------- 服务
const port = await freePort();
const ctlPort = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-b2-walk-"));
const env = walkthroughEnv({
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  KUMI_CLIENT_DIR: resolve("dist/client"),
  ALLOW_SIGNUP: "true",
  KUMI_BILLING_DEFAULT_PLAN: "free",
  BILLING_SALES_EMAIL: "sales@kumi.example",
  WALK_UPSTREAM_BASE: "http://127.0.0.1:9",
  WALK_CTL_PORT: String(ctlPort),
  TZ: "Asia/Tokyo",
});
const server = spawn(process.execPath, ["--import", "tsx", "scripts/billing-walk-server.ts", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 600 && !logs.includes("Kumi 已就绪"); i++) await sleep(100);
if (!logs.includes("Kumi 已就绪")) throw new Error(`服务没起来：\n${logs.slice(-3000)}`);
log(`服务 ${base}，数据目录 ${dataDir}`);
const ctl = async (op, body = {}) => {
  const r = await fetch(`http://127.0.0.1:${ctlPort}/${op}`, { method: "POST", body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`ctl ${op}: ${j.error}`);
  return j;
};
const q = (sql, params = []) => ctl("query", { sql, params });

// ---------------------------------------------------------------- 账号与订阅（接口）
const client = () => {
  let cookie = "";
  let ws = "";
  const call = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...(ws ? { "x-workspace-id": ws } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return json;
  };
  return { call, setWs: (w) => (ws = w), cookie: () => cookie };
};
const owner = client();
await owner.call("POST", "/auth/setup", { name: "Nathan", email: "nathan@acme.example", password: PASSWORD });
const boot = await owner.call("GET", "/bootstrap");
const WS = boot.workspace.id;
owner.setWs(WS);
const invite = async (name, email, role, accept = true) => {
  const r = await owner.call("POST", "/members", { email, role });
  if (!accept) return;
  const token = r.inviteUrl.split("#/invite/")[1];
  const c = client();
  await c.call("POST", `/invites/${token}/accept`, { name, password: PASSWORD });
};
// 专业版 · 按月：打桩结账页「支付成功」
const co = await owner.call("POST", "/billing/checkout", { plan: "pro", interval: "month", currency: "USD" });
await owner.call("POST", `/billing/fake-checkout/${co.url.split("/").pop()}`, { result: "success" });
await owner.call("POST", "/billing/seats", { seats: 7 });
for (const [n, e] of [["Lin", "lin@acme.example"], ["Mei", "mei@acme.example"], ["Ken", "ken@acme.example"]]) await invite(n, e, "editor");
await invite("Zhou", "zhou@acme.example", "member");
const ov0 = await owner.call("GET", "/billing");
notes.push(`种好：${ov0.subscription.plan} · 席位 ${ov0.subscription.seats} · 编辑者 ${ov0.subscription.editors} · 下期 ${ov0.subscription.seatsNext}`);

// ---------------------------------------------------------------- 浏览器
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
let shots = 0;
const HAN = /[一-鿿]/;
function geometryCheck() {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  const roots = [...document.querySelectorAll('[data-billing-section],[role="alertdialog"],[role="dialog"]')];
  for (const root of roots) {
    for (const el of root.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || el.closest(".sr-only") || el.closest("details:not([open]) > :not(summary)")) continue;
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!hasText) continue;
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      // 横向滚动容器里的（账单表格在窄屏可以左右滑）不算出视口
      let inScroller = false;
      for (let a = el.parentElement; a && a !== root.parentElement; a = a.parentElement) if (["auto", "scroll"].includes(getComputedStyle(a).overflowX)) inScroller = true;
      if (inScroller) continue;
      if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== "auto" && cs.overflowX !== "scroll" && cs.display !== "inline") bad.push(`文字被截断「${el.textContent.trim().slice(0, 30)}」`);
      if (r.right > innerWidth + 1 || r.left < -1) bad.push(`出视口「${el.textContent.trim().slice(0, 30)}」${Math.round(r.left)}–${Math.round(r.right)}`);
    }
  }
  // 对话框里的按钮与文字不超出对话框（设计复核 I2：日文 390 宽时按钮压到边上）
  for (const dlg of document.querySelectorAll('[role="alertdialog"]')) {
    const d = dlg.getBoundingClientRect();
    for (const el of dlg.querySelectorAll("button, p, dd, dt, h2")) {
      const r = el.getBoundingClientRect();
      if (r.width && (r.left < d.left + 8 || r.right > d.right - 8)) bad.push(`对话框里贴边或超出「${el.textContent.trim().slice(0, 20)}」${Math.round(r.left)}–${Math.round(r.right)} / ${Math.round(d.left)}–${Math.round(d.right)}`);
    }
  }
  return bad;
}
const USER_TEXT = ["Nathan的工作空间", "Acme DTC", "Nathan", "Lin", "Mei", "Ken", "Zhou", "开始使用 Kumi", "nathan@acme.example"];
const open = async (lang, vp, o = {}) => {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: { zh: "zh-CN", en: "en-US", ja: "ja-JP" }[lang], timezoneId: "Asia/Tokyo", reducedMotion: o.reducedMotion ? "reduce" : "no-preference" });
  const [name, ...rest] = owner.cookie().split("=");
  await ctx.addCookies([{ name, value: rest.join("="), url: base }]);
  await ctx.addInitScript(([w, l]) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", l);
    localStorage.setItem("kumi-locale-explicit", "1");
  }, [WS, lang]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误 ${lang} ${vp.name}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|402|403|404|409)/.test(m.text()) && errors.push(`[console ${lang} ${vp.name}] ${m.text().split("\n")[0]}`));
  return { ctx, page };
};
const shoot = async (page, label, lang, vp) => {
  await page.waitForTimeout(300);
  const bad = await page.evaluate(geometryCheck);
  for (const b of bad) errors.push(`[几何 ${label} ${lang} ${vp.name}] ${b}`);
  if (lang === "en") {
    const txt = await page.evaluate(() => {
      const main = document.querySelector("main") ?? document.body;
      const dlg = document.querySelector('[role="alertdialog"],[role="dialog"]');
      return (dlg ? dlg.innerText : "") + "\n" + main.innerText;
    });
    let rest = txt;
    for (const u of USER_TEXT) rest = rest.split(u).join("");
    const han = rest.split("\n").filter((l) => HAN.test(l));
    if (han.length) errors.push(`[语言 ${label} en ${vp.name}] 有汉字：${han.slice(0, 3).join(" | ")}`);
  }
  const file = join(OUT, `${String(++shots).padStart(2, "0")}-${label}-${lang}-${vp.name}.png`);
  await page.screenshot({ path: file });
  return file;
};
const billing = async (page) => {
  await page.goto(base + "/#/settings/billing");
  await page.locator('[data-billing-section="seats"]').waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
};
const toSection = async (page, id) => page.locator(`[data-billing-section="${id}"]`).evaluate((n) => n.scrollIntoView({ block: "start" }));
const everywhere = async (label, go, o = {}) => {
  for (const vp of VIEWPORTS)
    for (const lang of o.langs ?? LANGS) {
      const { ctx, page } = await open(lang, vp, o);
      try {
        await go(page, lang, vp);
        await shoot(page, label, lang, vp);
      } catch (e) {
        errors.push(`[${label} ${lang} ${vp.name}] ${String(e).split("\n")[0]}`);
      } finally {
        await ctx.close();
      }
    }
};
const check = (ok, what) => (ok ? notes.push(`✔ ${what}`) : errors.push(`✖ ${what}`));
const dialog = (page) => page.locator('[role="alertdialog"]');

try {
  // ==================================================================== S1 可以减
  await everywhere("S1-席位-可以减", async (page) => {
    await billing(page);
    await toSection(page, "seats");
  });
  {
    const { ctx, page } = await open("zh", VIEWPORTS[0]);
    await billing(page);
    const seats = await page.locator('[data-billing-section="seats"]').innerText();
    check(/编辑者 4 \/ 7/.test(seats) && /现在有 3 个空着/.test(seats), `席位块：${seats.replace(/\s+/g, " ")}`);
    check(/可以减掉 2 个空着的额外席位，每月省 \$70：\d{4}-\d{2}-\d{2} 起生效，本期不退。/.test(seats) && !/联系我们/.test(seats), "银行卡订阅可以自助减少：能减几个、多少钱、哪天、不退");
    await ctx.close();
  }

  // ==================================================================== S2 正常订阅的取消确认框
  await everywhere("S2-取消确认框-正常", async (page) => {
    await billing(page);
    await page.locator("[data-billing-cancel]").click();
    await dialog(page).waitFor({ timeout: 5000 });
  });

  // ==================================================================== S3 减少确认框（键盘、减少动态效果）
  await everywhere("S3-减少确认框", async (page) => {
    await billing(page);
    await page.locator("[data-seat-reduce]").click();
    await dialog(page).waitFor({ timeout: 5000 });
  });
  {
    const vp = VIEWPORTS[0];
    const { ctx, page } = await open("zh", vp, { reducedMotion: true });
    await billing(page);
    await page.locator("[data-seat-reduce]").focus();
    await page.keyboard.press("Enter");
    await dialog(page).waitFor({ timeout: 5000 });
    const val = () => page.locator("[data-seat-reduce-value]").innerText();
    check((await val()) === "5", "默认减到最少（5 = 套餐含 5 个）");
    const minus = page.getByRole("button", { name: "减少一个" });
    check((await minus.getAttribute("aria-disabled")) === "true", "到最少时「减少一个」不可用（aria-disabled）");
    await page.getByRole("button", { name: "增加一个" }).focus();
    await page.keyboard.press("Enter");
    check((await val()) === "6", "键盘回车「增加一个」→ 6");
    const plusFocus = await page.getByRole("button", { name: "增加一个" }).evaluate((el) => getComputedStyle(el).boxShadow !== "none" || getComputedStyle(el).outlineStyle !== "none");
    check(plusFocus, "步进按钮有键盘焦点框");
    const txt = await dialog(page).innerText();
    check(/从 \d{4}-\d{2}-\d{2} 起每月共付 \$534（不含税），比现在少 \$35；本期已付的不退。/.test(txt), "减到 6 个：下期 $534、少 $35");
    await shoot(page, "S3-减少确认框-键盘到6", "zh", vp);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    check((await val()) === "5", "回到 5");
    // 确认
    await dialog(page).getByRole("button", { name: "减少席位" }).click();
    await page.locator("[data-seat-pending]").waitFor({ timeout: 10000 });
    const toast = await page.locator("[data-sonner-toast]").first().innerText().catch(() => "");
    check(/已安排：\d{4}-\d{2}-\d{2} 起减到 5 个席位/.test(toast), `提示：${toast}`);
    await toSection(page, "seats");
    await shoot(page, "S3-确认后-提示", "zh", vp);
    await ctx.close();
  }
  const row1 = (await q("SELECT seats, seatsNext FROM billing_subscriptions WHERE workspaceId = ?", [WS]))[0];
  check(Number(row1.seats) === 7 && Number(row1.seatsNext) === 5, `库里：本期 ${row1.seats}，下期 ${row1.seatsNext}`);

  // ==================================================================== S4 已安排
  await everywhere("S4-已安排-席位", async (page) => {
    await billing(page);
    await toSection(page, "seats");
  });
  await everywhere("S4-已安排-当前套餐", async (page) => {
    await billing(page);
  });
  {
    const { ctx, page } = await open("zh", VIEWPORTS[0]);
    await billing(page);
    const plan = await page.locator('[data-billing-section="plan"]').innerText();
    check(/下次付款 \d{4}-\d{2}-\d{2} · \$499（不含税）/.test(plan) && /本期 \$569；\d{4}-\d{2}-\d{2} 起去掉 2 个额外席位，每月 \$499/.test(plan), "当前套餐卡：下次付款按下期、拆分写本期与之后");
    // S5 键盘撤回
    await page.locator("[data-seat-undo]").focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-seat-reduce]").waitFor({ timeout: 10000 });
    const toast = await page.locator("[data-sonner-toast]").first().innerText().catch(() => "");
    check(/已撤回，席位保持 7 个/.test(toast), `撤回提示：${toast}`);
    await toSection(page, "seats");
    await shoot(page, "S5-撤回后", "zh", VIEWPORTS[0]);
    await ctx.close();
  }

  // ==================================================================== S6 都有人在用（再邀请 3 位编辑者，待接受的也占席位）
  for (const e of ["a@acme.example", "b@acme.example", "c@acme.example"]) await invite("x", e, "editor", false);
  await everywhere(
    "S6-席位-都有人在用",
    async (page) => {
      await billing(page);
      await toSection(page, "seats");
    },
    { langs: ["zh", "en", "ja"] },
  );

  // ==================================================================== S7 付款逾期
  const f = await ctl("failNextRenewal", { workspaceId: WS });
  await ctl("fakeRenewals", { now: f.periodEnd + 60_000 });
  const st = (await q("SELECT status FROM billing_subscriptions WHERE workspaceId = ?", [WS]))[0];
  check(st.status === "past_due", `续费失败后：${st.status}`);
  await everywhere("S7-逾期-当前套餐", billing);
  await everywhere("S8-逾期-取消确认框", async (page) => {
    await billing(page);
    await page.locator("[data-billing-cancel]").click();
    await dialog(page).waitFor({ timeout: 5000 });
  });
  await ctl("setPastDueSince", { workspaceId: WS, at: Date.now() - 15 * DAY });
  await everywhere("S7-逾期满14天-当前套餐", billing, { langs: ["zh", "en", "ja"] });
  for (const lang of ["en", "ja"]) {
    const vp = VIEWPORTS[0];
    const { ctx, page } = await open(lang, vp);
    await billing(page);
    await page.locator("[data-billing-cancel]").click();
    await dialog(page).waitFor({ timeout: 5000 });
    await shoot(page, "S8-逾期满14天-取消确认框", lang, vp);
    await ctx.close();
  }
  {
    const vp = VIEWPORTS[1];
    const { ctx, page } = await open("zh", vp, { reducedMotion: true });
    await billing(page);
    await page.locator("[data-billing-cancel]").click();
    await dialog(page).waitFor({ timeout: 5000 });
    const txt = await dialog(page).innerText();
    check(/现在因逾期暂停；确认后立即恢复，按免费版的额度使用。/.test(txt), "逾期满 14 天：确认框第一行写 Kumi 模型会恢复");
    check(/这一步立即生效，不能撤回/.test(txt), "写清不能撤回、可以重新升级");
    await shoot(page, "S8-逾期满14天-取消确认框", "zh", vp);
    // S9 确认 → 免费版
    await dialog(page).getByRole("button", { name: "取消订阅并改为免费版" }).click();
    await page.waitForTimeout(1500);
    const title = await page.locator("[data-billing-plan-title]").innerText();
    check(/免费版/.test(title), `取消后：${title}`);
    const toast = await page.locator("[data-sonner-toast]").first().innerText().catch(() => "");
    check(/已取消订阅，现在是免费版/.test(toast), `取消提示：${toast}`);
    await shoot(page, "S9-取消后-免费版", "zh", vp);
    await ctx.close();
  }
  const fin = (await q("SELECT plan, status, channel, subscriptionRef FROM billing_subscriptions WHERE workspaceId = ?", [WS]))[0];
  check(fin.plan === "free" && fin.channel === "none" && !fin.subscriptionRef, `库里：${JSON.stringify(fin)}`);
  await everywhere("S9-取消后-免费版", billing, { langs: ["zh", "en", "ja"] });
  // 取消后的账单列表（那期没扣成功的那张怎么显示：待拍板）
  {
    const vp = VIEWPORTS[0];
    const { ctx, page } = await open("zh", vp);
    await billing(page);
    await toSection(page, "invoices");
    check(/订阅已取消，不会再自动扣款/.test(await page.locator('[data-billing-section="invoices"]').innerText()), "取消后那张「待付款」账单写清不会再自动扣款");
    await shoot(page, "S9-取消后-账单", "zh", vp);
    await ctx.close();
  }
  const outbound = (await ctl("outbound")).filter((o) => o.blocked);
  check(outbound.length === 0, `没有出网连接（${outbound.length}）`);
} finally {
  await browser.close();
  server.kill();
}

writeFileSync(join(OUT, "walk-result.json"), JSON.stringify({ shots, errors, notes }, null, 2));
for (const n of notes) log(n);
for (const e of errors) log(`错误 ${e}`);
log(`截图 ${shots} 张 → ${OUT}；错误 ${errors.length}`);
process.exit(errors.length ? 1 : 0);
