// 定价透明走查（docs/superpowers/specs/2026-10-25-b-design.md）：生产前端构建 + 临时数据目录 + 打桩的 Stripe + 不出网（scripts/billing-walk-server.ts）。
// 账号、订阅与用量用接口和走查控制端口种好（相当于测试里种数据），之后全程看界面：
//   P1 专业版 · 按月 · 2 个额外席位 · 够用：所有者 30 秒三问（付了多少 / 得到什么、会不会超、超了会怎样）；「查看全部」键盘展开
//   P2 用量页预计句（所有者、成员）
//   P3 会超：预计句警示 + 按来源拆开；billingTick 发提醒——所有者铃铛、编辑者铃铛点开去「用量」，成员不收
//   P4 升级对话框底部的取消规则
//   P5 用完：「积分用完后 · 现在就是这样」；会话输入框上方提示（写恢复日期、照常可用的）
//   P6 免费版
// 每个画面 1440×900 与 390×844，中英日；每张前做几何检查（不横向滚动、文字不截断、不出视口）与语言检查（英文界面没有汉字）；
// 另开一次「减少动态效果」+ 键盘（Tab 到「查看全部」回车展开）。截图写到 PRICING_WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/b）。
// 用法：npm run build && node --import tsx scripts/pricing-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js") || !existsSync("dist/client/index.html")) throw new Error("先运行 npm run build");
const OUT = resolve(process.env.PRICING_WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/b"));
mkdirSync(OUT, { recursive: true });
const DAY = 86_400_000;
const HOUR = 3_600_000;
const PASSWORD = "pricing-walk-pass-1";
const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
];
const LANGS = ["zh", "en", "ja"];
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[pricing] ${s}\n`);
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-pricing-walk-"));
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
  KUMI_MODEL_KEY_DEEPSEEK: "sk-walk-deepseek-platform",
  KUMI_MODEL_KEY_OPENROUTER: "sk-walk-openrouter-platform",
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

// ---------------------------------------------------------------- 账号（接口）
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
const ownerId = boot.user.id;
owner.setWs(WS);
const invite = async (name, email, role) => {
  const r = await owner.call("POST", "/members", { email, role });
  const token = r.inviteUrl.split("#/invite/")[1];
  const c = client();
  await c.call("POST", `/invites/${token}/accept`, { name, password: PASSWORD });
  const b = await c.call("GET", "/bootstrap");
  c.setWs(WS);
  return { c, userId: b.user.id };
};

const now = Date.now();
const periodStart = now - 9 * DAY;
await ctl("setSubscription", {
  workspaceId: WS,
  plan: "pro",
  interval: "month",
  seats: 7,
  price: { currency: "USD", base: 49_900, extraSeat: 3_500 },
  paymentMethod: { brand: "visa", last4: "4242" },
  periodStart,
  createdAt: now - 60 * DAY,
  name: "Acme DTC",
});
const editor = await invite("Lin", "lin@acme.example", "editor");
const member = await invite("Zhou", "zhou@acme.example", "member");
// 平常的 9 天：每天 会话 700 · 自动规则 250 · 执行服务 80 · 应用 60 · 评估 40 · 会话标题 10
const steady = [];
for (let d = 0; d < 9; d++) {
  const at = periodStart + d * DAY + 3 * HOUR;
  steady.push({ at, source: "conversation", credits: 700, userId: ownerId }, { at: at + 1000, source: "rule", credits: 250, userId: editor.userId }, { at: at + 2000, source: "sandbox", credits: 80, userId: ownerId }, { at: at + 3000, source: "app", credits: 60, userId: member.userId }, { at: at + 4000, source: "eval", credits: 40, userId: editor.userId }, { at: at + 5000, source: "title", credits: 10, userId: ownerId });
}
steady.push({ at: now - 30 * 60_000, source: "conversation", credits: 1, userId: ownerId });
await ctl("seedUsage", { workspaceId: WS, events: steady });

// ---------------------------------------------------------------- 浏览器
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
let shots = 0;
const HAN = /[一-鿿]/;

/** 页面里：不横向滚动、计费相关区域里的文字不被截断、不出视口 */
function geometryCheck() {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  const roots = [...document.querySelectorAll('[data-billing-section],[data-usage-meter],[data-credits-bar],[data-upgrade-dialog],[data-notifications-panel],[role="dialog"]')];
  for (const root of roots) {
    for (const el of root.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || el.closest(".sr-only") || el.closest("details:not([open]) > :not(summary)")) continue;
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!hasText) continue;
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const truncates = cs.textOverflow === "ellipsis" && el.hasAttribute("title");
      if (!truncates && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== "auto" && cs.overflowX !== "scroll") bad.push(`文字被截断「${el.textContent.trim().slice(0, 30)}」`);
      if (r.right > innerWidth + 1 || r.left < -1) bad.push(`出视口「${el.textContent.trim().slice(0, 30)}」${Math.round(r.left)}–${Math.round(r.right)}`);
    }
  }
  return bad;
}

// 种的数据（工作空间名、人名）与所有者第一次进来时用中文起的会话名，不算界面文案
const USER_TEXT = ["Acme DTC", "Nathan", "Lin", "Zhou", "开始使用 Kumi"];
const open = async (user, lang, vp, o = {}) => {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: { zh: "zh-CN", en: "en-US", ja: "ja-JP" }[lang], timezoneId: "Asia/Tokyo", reducedMotion: o.reducedMotion ? "reduce" : "no-preference" });
  const [name, ...rest] = user.cookie().split("=");
  await ctx.addCookies([{ name, value: rest.join("="), url: base }]);
  await ctx.addInitScript(([w, l]) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", l);
    localStorage.setItem("kumi-locale-explicit", "1");
  }, [o.ws ?? WS, lang]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误 ${lang} ${vp.name}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|402|403|404|409)/.test(m.text()) && errors.push(`[console ${lang} ${vp.name}] ${m.text().split("\n")[0]}`));
  return { ctx, page };
};
const shoot = async (page, label, lang, vp, o = {}) => {
  await page.waitForTimeout(250);
  const bad = await page.evaluate(geometryCheck);
  for (const b of bad) errors.push(`[几何 ${label} ${lang} ${vp.name}] ${b}`);
  if (lang === "en") {
    const txt = await page.evaluate(() => {
      const main = document.querySelector("main") ?? document.body;
      const dlg = document.querySelector('[role="dialog"]');
      return (dlg ? dlg.innerText : "") + "\n" + main.innerText;
    });
    let rest = txt;
    for (const u of USER_TEXT) rest = rest.split(u).join("");
    const han = rest.split("\n").filter((l) => HAN.test(l));
    if (han.length) errors.push(`[语言 ${label} en ${vp.name}] 有汉字：${han.slice(0, 3).join(" | ")}`);
  }
  const file = join(OUT, `${String(++shots).padStart(2, "0")}-${label}-${lang}-${vp.name}.png`);
  await page.screenshot({ path: file, fullPage: !!o.full });
  return file;
};
/** 每个画面：两宽 × 三语 */
const everywhere = async (user, label, go, o = {}) => {
  for (const vp of VIEWPORTS)
    for (const lang of o.langs ?? LANGS) {
      const { ctx, page } = await open(user, lang, vp, o);
      try {
        await go(page, lang, vp);
        await shoot(page, label, lang, vp, { full: o.full });
        // 长页面：再滚到后面几块各截一张（设置页在内部滚动，整页截图截不到）
        for (const [i, sel] of (o.sections ?? []).entries()) {
          const el = page.locator(sel).first();
          if (!(await el.count())) continue;
          await el.evaluate((n) => n.scrollIntoView({ block: "start" }));
          await shoot(page, `${label}-${i + 2}`, lang, vp);
        }
      } catch (e) {
        errors.push(`[${label} ${lang} ${vp.name}] ${String(e).split("\n")[0]}`);
      } finally {
        await ctx.close();
      }
    }
};
const billing = async (page) => {
  await page.goto(base + "/#/settings/billing");
  await page.locator('[data-billing-section="when-out"]').waitFor({ timeout: 15000 });
};
const check = (ok, what) => (ok ? notes.push(`✔ ${what}`) : errors.push(`✖ ${what}`));

try {
  // ==================================================================== P1 够用
  {
    const { ctx, page } = await open(owner, "zh", VIEWPORTS[0]);
    const t0 = Date.now();
    await billing(page);
    const plan = await page.locator("[data-billing-plan-line]").innerText();
    const breakdown = await page.locator("[data-billing-charge-breakdown]").innerText();
    const includes = await page.locator("[data-billing-includes]").innerText();
    const forecast = await page.locator("[data-billing-forecast]").innerText();
    const whenOut = await page.locator('[data-billing-section="when-out"]').innerText();
    notes.push(`P1 首屏读到：${plan} / ${breakdown} / ${includes.split("\n")[0]} / ${forecast.split("\n").slice(0, 2).join(" ")} / 打开到全部可读 ${Date.now() - t0}ms`);
    check(/\$569（不含税）/.test(plan), "当前套餐写合计 $569（套餐 + 2 个额外席位）");
    check(/套餐 \$499 \+ 2 个额外编辑者席位 \$70/.test(breakdown), "合计拆开写");
    check(/每月 40,000 积分/.test(includes) && /随时可以取消/.test(await page.locator("[data-billing-terms]").innerText()), "包含与取消规则");
    check((await page.locator("[data-billing-hero-price]").innerText()).includes("$569"), "标题旁写每月合计 $569");
    check(/周期结束还剩约/.test(forecast) && (await page.locator('[data-forecast-tone="neutral"]').count()) === 1, "够用时预计句为中性");
    check(/会暂停/.test(whenOut) && /不会自动扣费/.test(whenOut), "积分用完后常驻");
    // 30 秒三问：三个答案都在 1440 首屏（不用滚动）之内或紧接着
    const box = await page.locator('[data-billing-section="when-out"]').boundingBox();
    notes.push(`P1 「积分用完后」顶部 y=${Math.round(box?.y ?? -1)}（视口高 900）`);
    await ctx.close();
  }
  const SECTIONS = ['[data-billing-section="credits"]', '[data-billing-section="when-out"]'];
  await everywhere(owner, "P1-套餐与账单-够用", billing, { sections: SECTIONS });
  // 「查看全部」：键盘 Tab 到 summary 回车展开；减少动态效果
  for (const lang of ["zh"]) {
    const vp = VIEWPORTS[0];
    const { ctx, page } = await open(owner, lang, vp, { reducedMotion: true });
    await billing(page);
    const summary = page.locator("[data-billing-all-entitlements] > summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    const opened = await page.locator("[data-billing-all-entitlements]").evaluate((d) => d.open);
    check(opened, "键盘回车展开「查看全部」（减少动态效果）");
    const focusVisible = await summary.evaluate((el) => getComputedStyle(el).boxShadow !== "none" || getComputedStyle(el).outlineStyle !== "none");
    check(focusVisible, "「查看全部」有键盘焦点框");
    await summary.scrollIntoViewIfNeeded();
    await shoot(page, "P1-查看全部-键盘展开", lang, vp);
    await ctx.close();
  }
  await everywhere(
    owner,
    "P1-查看全部-展开",
    async (page) => {
      await billing(page);
      await page.locator("[data-billing-all-entitlements] > summary").click();
      await page.locator("[data-billing-all-entitlements]").scrollIntoViewIfNeeded();
    },
    { langs: ["zh", "en", "ja"] },
  );

  // ==================================================================== P2 用量页
  await everywhere(owner, "P2-用量-所有者", async (page) => {
    await page.goto(base + "/#/settings/usage");
    await page.locator("[data-usage-forecast]").waitFor({ timeout: 15000 });
  });
  {
    const { ctx, page } = await open(member.c, "zh", VIEWPORTS[1]);
    await page.goto(base + "/#/settings/usage");
    await page.locator("[data-usage-forecast]").waitFor({ timeout: 15000 });
    const f = await page.locator("[data-usage-forecast]").innerText();
    check(/本周期预计用约/.test(f), `成员在用量页看到工作空间的预计：${f}`);
    await shoot(page, "P2-用量-成员", "zh", VIEWPORTS[1]);
    await ctx.close();
  }

  // ==================================================================== P3 会超
  const heavy = [];
  for (let d = 0; d < 7; d++) heavy.push({ at: now - (d + 0.4) * DAY, source: "rule", credits: 2900, userId: editor.userId });
  heavy.push({ at: now - 20 * 60_000, source: "conversation", credits: 1, userId: ownerId });
  const after = await ctl("seedUsage", { workspaceId: WS, events: heavy });
  notes.push(`P3 种完重用量后可用 ${after.available}`);
  await ctl("tick", {});
  const notices = await q("SELECT userId, data FROM notifications WHERE workspaceId = ? AND kind = 'billing'", [WS]);
  const fc = notices.filter((n) => JSON.parse(n.data).event === "credits_forecast");
  check(fc.some((n) => n.userId === ownerId), "所有者收到预计用完提醒");
  check(fc.some((n) => n.userId === editor.userId && JSON.parse(n.data).to === "usage"), "编辑者收到预计用完提醒（去用量页）");
  check(!fc.some((n) => n.userId === member.userId), "成员不收预计用完提醒");
  await everywhere(owner, "P3-套餐与账单-会超", async (page) => {
    await billing(page);
    await page.locator('[data-forecast-tone="warn"]').waitFor({ timeout: 10000 });
  }, { sections: SECTIONS });
  const bell = async (page) => {
    const b = page.locator('button[aria-label^="通知"], button[aria-label^="Notifications"], button:has([data-slot="bell-badge"])').first();
    if (!(await b.isVisible().catch(() => false))) {
      const menu = page.locator('button[aria-label="打开菜单"], button[aria-label="Open menu"], button[aria-label="メニューを開く"]').first();
      if (await menu.isVisible().catch(() => false)) await menu.click();
    }
    await page.locator('button[aria-label^="通知"], button[aria-label^="Notifications"], button:has([data-slot="bell-badge"])').first().click();
    await page.waitForTimeout(600);
  };
  await everywhere(owner, "P3-铃铛-所有者", async (page) => {
    await page.goto(base + "/#/");
    await page.waitForTimeout(1200);
    await bell(page);
  });
  {
    const vp = VIEWPORTS[0];
    const { ctx, page } = await open(editor.c, "zh", vp);
    await page.goto(base + "/#/");
    await page.waitForTimeout(1200);
    await bell(page);
    await shoot(page, "P3-铃铛-编辑者", "zh", vp);
    const item = page.getByText("按现在的用法", { exact: false }).first();
    await item.click();
    await page.waitForURL(/#\/settings\/usage/, { timeout: 10000 }).catch(() => {});
    check(/#\/settings\/usage/.test(page.url()), `编辑者点提醒去「用量」：${page.url().split("#")[1]}`);
    await page.locator("[data-usage-forecast]").waitFor({ timeout: 15000 }).catch(() => {});
    await shoot(page, "P3-编辑者点开去用量", "zh", vp);
    await ctx.close();
  }

  // ==================================================================== P4 升级对话框的取消规则
  await everywhere(owner, "P4-更改套餐-取消规则", async (page) => {
    await billing(page);
    await page.locator("[data-billing-primary]").click();
    await page.locator("[data-upgrade-terms]").waitFor({ timeout: 10000 });
  });

  // ==================================================================== P5 用完
  await ctl("setAvailable", { workspaceId: WS, credits: 0 });
  await everywhere(owner, "P5-套餐与账单-已用完", async (page) => {
    await billing(page);
    await page.locator('[data-when-out="now"]').waitFor({ timeout: 10000 });
    await page.locator('[data-when-out="now"]').scrollIntoViewIfNeeded();
  });
  // 会话：成员发问被拦 → 输入框上方提示
  for (const [who, label] of [[member.c, "成员"], [owner, "所有者"]]) {
    for (const vp of VIEWPORTS)
      for (const lang of LANGS) {
        const { ctx, page } = await open(who, lang, vp);
        try {
          await page.goto(base + "/#/");
          const box = page.locator("textarea[data-composer]");
          await box.waitFor({ timeout: 15000 });
          await box.fill(lang === "en" ? "How did last week's campaigns do?" : lang === "ja" ? "先週のキャンペーンはどうだった？" : "上周各活动表现怎么样？");
          await page.keyboard.press("Enter");
          await page.locator("[data-credits-bar]").waitFor({ timeout: 15000 });
          const bar = await page.locator("[data-credits-bar]").innerText();
          if (lang === "zh") check(/恢复/.test(bar) && /自带 API Key/.test(bar), `${label}看到的提示：${bar.replace(/\s+/g, " ")}`);
          await shoot(page, `P5-会话-积分用完-${label}`, lang, vp);
        } catch (e) {
          errors.push(`[P5 会话 ${label} ${lang} ${vp.name}] ${String(e).split("\n")[0]}`);
        } finally {
          await ctx.close();
        }
      }
  }

  // ==================================================================== P6 免费版
  const ws2 = await owner.call("POST", "/workspaces", { name: "Side project" });
  await everywhere(owner, "P6-套餐与账单-免费版", billing, { ws: ws2.id, sections: SECTIONS });
} finally {
  await browser.close();
  server.kill();
}

const outbound = [];
writeFileSync(join(OUT, "walk-result.json"), JSON.stringify({ shots, errors, notes, outbound }, null, 2));
for (const n of notes) log(n);
for (const e of errors) log(`错误 ${e}`);
log(`截图 ${shots} 张 → ${OUT}；错误 ${errors.length}`);
process.exit(errors.length ? 1 : 0);
