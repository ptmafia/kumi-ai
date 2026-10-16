// 首页「今天」走查（feat/ux-today，静态稿 kumi-mockups/ux-north-star.html §4）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1 + 假 Meta / Shopify + 脚本化假模型。
//   1. 第一次打开：「正在看」（后台还没跑完）→ 自动刷新出 3 条（主推缺货、ROAS 比前 7 天均值低、目标已达成）；
//   2. × 菜单（今天先不看 / 不再提醒这类）→ 不再提醒后提示里能「撤回」；键盘 Tab 能到按钮；
//   3. 点「看原因」直接开一个会话、问题发出去；
//   4. 状态：今天一切正常（三类都关掉）、出错（重试）、断网（没有结果 / 有上次的结果）、加载中、有的数据没取到；
//   5. 个性化里的「首页「今天」」（从首页设置按钮进来时滚到这一段并聚焦），降频后「恢复每天」；
//   6. 英文、日文各走一遍有结果的首页与设置。
// 每个状态在 1280×800 与 420×860 下截图并量几何（页面不横向滚动、「今天」在输入框那一列内、每条的文字与按钮不出这一条、
// 按钮不互相压、窄屏按钮换到文字下面、「今天」和「试试」不重叠）。
// 用法：npm run build && node --import tsx scripts/today-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、TODAY_WALK_OUT（默认 /tmp/kumi-today-walk/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.TODAY_WALK_OUT || join("/tmp/kumi-today-walk", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假平台：Meta（最近 40 天，昨天 ROAS 从 2.5 左右掉到 2.1）、Shopify（主推的银灰跑鞋两个款式都是 0） --------------
const fake = await startFakePlatforms();
const TZ = "Asia/Shanghai";
const ymdAt = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const CAMPAIGN = "238500000001";
fake.meta.campaigns.splice(0, Infinity, { id: CAMPAIGN, name: "秋冬新品种草", status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
fake.meta.insights.splice(0, Infinity);
for (let back = 40; back >= 1; back--) {
  const date = ymdAt(Date.now() - back * 86_400_000);
  const spend = 1000 + ((back * 7) % 5) * 4;
  const roas = back === 1 ? 2.1 : 2.5 + (((back * 13) % 5) - 2) / 100;
  fake.meta.insights.push({ campaign_id: CAMPAIGN, campaign_name: "秋冬新品种草", date_start: date, spend: String(spend), account_currency: "CNY", action_values: [{ action_type: "purchase", value: String(Math.round(spend * roas * 100) / 100) }] });
}
const PRODUCTS = [
  { id: "8001", handle: "runner-grey", title: "银灰跑鞋", qty: [0, 0] },
  { id: "8002", handle: "wool-scarf", title: "羊毛围巾", qty: [42] },
];
fake.shopify.products.splice(0, Infinity, ...PRODUCTS.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: "鞋服", vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...PRODUCTS.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `${38 + i}`, displayName: `${p.title} - ${38 + i}`, sku: null, price: "499.00", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: "鞋服", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);

// ---- 脚本化模型：标题请求回标题；Kumi 被问到原因时回一句（走查只看会话开起来、问题发出去） --------------------------
const model = await startScriptedModel();
model.setScript("today-walk", (i) => {
  if (!/Kumi/.test(i.system)) return { text: "ROAS 为什么掉了" };
  return { text: "昨天 ROAS 比前 7 天均值低，主要是转化价值少了；花费基本没变。要的话我可以按广告活动拆开看。" };
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-todaywalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "today-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/today-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount } });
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

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", timezoneId: TZ, deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
  const page = await ctx.newPage();
  let where = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${where}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (401|404|500)|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text()) && errors.push(`[console ${where}] ${m.text().split("\n")[0]}`));
  await page.goto(base);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  const setLang = async (l) => {
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
    await api("PATCH", "/auth/locale", { locale: l });
  };
  const shot = async (name) => {
    const file = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  /** 首页几何：页面不横向滚动；「今天」在输入框那一列内；每条的子元素不出这一条、按钮不互相压、标题不横向溢出；窄屏按钮在文字下面；「今天」与「试试」不重叠 */
  const geom = async (label) => {
    const bad = await page.evaluate(() => {
      const out = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1) out.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      const sec = document.querySelector("[data-home-today]");
      const composer = document.querySelector("[data-composer-root]");
      if (!sec) return out;
      const s = sec.getBoundingClientRect();
      if (composer) {
        const c = composer.getBoundingClientRect();
        if (s.left < c.left - 1 || s.right > c.right + 1) out.push(`「今天」出了输入框那一列（${Math.round(s.left)}–${Math.round(s.right)} / ${Math.round(c.left)}–${Math.round(c.right)}）`);
        if (s.top < c.bottom - 1) out.push("「今天」压在输入框上");
      }
      if (sec.scrollWidth > sec.clientWidth + 1) out.push(`「今天」横向溢出 ${sec.scrollWidth}>${sec.clientWidth}`);
      const sug = document.querySelector("[data-home-suggestions]");
      if (sug) {
        const g = sug.getBoundingClientRect();
        if (g.top < s.bottom - 1 && g.bottom > s.top) out.push("「今天」和「试试」重叠");
      }
      const rows = [...sec.querySelectorAll("[data-today-item]")];
      let prev = null;
      for (const li of rows) {
        const row = li.firstElementChild.getBoundingClientRect();
        if (prev && row.top < prev.bottom - 1) out.push("两条重叠");
        prev = row;
        for (const el of li.querySelectorAll("p, button, span")) {
          const r = el.getBoundingClientRect();
          if (!r.width) continue;
          if (r.left < row.left - 1 || r.right > row.right + 1 || r.top < row.top - 1 || r.bottom > row.bottom + 1) out.push(`「${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 16)}」出了这一条`);
        }
        for (const p of li.querySelectorAll("p")) if (p.scrollWidth > p.clientWidth + 1) out.push(`「${p.textContent.slice(0, 16)}」横向溢出`);
        const btns = [...li.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
        for (let i = 0; i < btns.length; i++)
          for (let j = i + 1; j < btns.length; j++) {
            const a = btns[i];
            const b = btns[j];
            if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push("按钮互相压");
          }
        for (const b of li.querySelectorAll("button")) {
          const r = b.getBoundingClientRect();
          const before = getComputedStyle(b, "::before");
          const hw = Math.max(r.width, parseFloat(before.width) || 0);
          const hh = Math.max(r.height, parseFloat(before.height) || 0);
          if (hw < 31.5 || hh < 31.5) out.push(`按钮「${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 10)}」命中区 ${Math.round(hw)}×${Math.round(hh)}`);
        }
        // 窄屏（这一条不到 34rem 宽）：按钮在标题下面，不和标题挤在一行
        if (row.width < 544) {
          const title = li.querySelector("p").getBoundingClientRect();
          const act = li.querySelector("[data-today-action]");
          if (act && act.getBoundingClientRect().top < title.bottom - 1) out.push("窄屏时按钮没换到文字下面");
        }
      }
      return out;
    });
    const m = await page.evaluate(() => {
      const sec = document.querySelector("[data-home-today]");
      if (!sec) return "（没有「今天」）";
      const s = sec.getBoundingClientRect();
      const rows = [...sec.querySelectorAll("[data-today-item]")].map((li) => Math.round(li.getBoundingClientRect().height));
      return `「今天」${Math.round(s.left)}–${Math.round(s.right)}×${Math.round(s.top)}–${Math.round(s.bottom)}，状态 ${sec.getAttribute("data-home-today")}，每条高 ${rows.join("/") || "-"}`;
    });
    notes.push(`[${label}] ${m}`);
    for (const b of bad) errors.push(`[几何 ${label}] ${b}`);
  };
  const home = async (w, h = w <= 420 ? 860 : 800) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${base}/#/`);
    await page.reload();
    await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
  };
  const waitState = async (state, ms = 60000) => {
    await page.locator(`[data-home-today="${state}"]`).waitFor({ timeout: ms });
    await sleep(300);
  };

  // 0. TODAY_WALK_GAPS=1：第一次检测时 Shopify 网关超时（504）、Meta 的按天花费限流（429）——「今天」下面写明哪一类、哪个平台没取到，点开看完整列表
  if (process.env.TODAY_WALK_GAPS === "1") {
    where = "没取到的数据";
    fake.fail.shopify = { status: 504 };
    fake.fail.meta = { status: 429, match: (c) => /insights/.test(String(c.path ?? "")) };
    await home(1280);
    await page.locator('[data-home-today="items"], [data-home-today="clear"]').first().waitFor({ timeout: 70000 });
    await page.locator("[data-today-gaps]").waitFor({ timeout: 5000 });
    const line = await page.locator("[data-today-gaps] summary").textContent();
    notes.push(`没取到的那一行：${line}`);
    if (!/Shopify/.test(line ?? "") || !/Meta/.test(line ?? "")) errors.push(`那一行没写明平台：${line}`);
    await shot("gaps-zh-1280");
    await geom("gaps zh 1280");
    await page.locator("[data-today-gaps] summary").click();
    await sleep(200);
    notes.push(...(await page.$$eval("[data-today-gaps] li", (els) => els.map((e) => `  · ${e.textContent}`))));
    await shot("gaps-zh-1280-open");
    for (const l of ["zh", "en", "ja"]) {
      if (l !== "zh") await setLang(l);
      await home(420);
      await page.locator("[data-today-gaps]").waitFor({ timeout: 20000 });
      await page.locator("[data-today-gaps]").scrollIntoViewIfNeeded();
      await shot(`gaps-${l}-420`);
      await geom(`gaps ${l} 420`);
      // 键盘：Tab 到这一行，回车展开
      await page.locator("[data-today-gaps] summary").focus();
      await page.keyboard.press("Enter");
      await sleep(200);
      if (!(await page.locator("[data-today-gaps][open]").count())) errors.push(`${l}：回车没有展开完整列表`);
      await page.locator("[data-today-gaps]").scrollIntoViewIfNeeded();
      await shot(`gaps-${l}-420-open`);
      if (l !== "zh") {
        await home(1280);
        await page.locator("[data-today-gaps]").waitFor({ timeout: 20000 });
        await shot(`gaps-${l}-1280`);
        await geom(`gaps ${l} 1280`);
      }
    }
    await setLang("zh");
    throw Object.assign(new Error("done"), { done: true });
  }

  // 1. 第一次打开：正在看 → 自动刷新出结果
  where = "第一次打开";
  await home(1280);
  await waitState("pending", 15000);
  await shot("zh-1280-pending");
  await geom("zh 1280 正在看");
  await waitState("items", 70000);
  await shot("zh-1280-items");
  await geom("zh 1280 有");
  const kinds = await page.$$eval("[data-today-item]", (els) => els.map((e) => e.getAttribute("data-today-item")));
  notes.push(`第一次看到的：${kinds.join("、")}`);
  if (kinds.length !== 3) errors.push(`应该 3 条，实际 ${kinds.length} 条：${kinds.join("、")}`);
  const titles = await page.$$eval("[data-today-item] p:first-child", (els) => els.map((e) => e.textContent));
  notes.push(...titles.map((t) => `  · ${t}`));
  await home(420);
  await waitState("items");
  await shot("zh-420-items");
  await geom("zh 420 有");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.locator("[data-home-today]").scrollIntoViewIfNeeded();
  await shot("zh-420-items-scrolled");

  // 2. 键盘：从输入框 Tab 能到「今天」的按钮；× 菜单
  where = "键盘与菜单";
  await home(1280);
  await waitState("items");
  await page.locator("[data-composer-root] textarea").focus();
  let reached = false;
  for (let k = 0; k < 25 && !reached; k++) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(() => !!document.activeElement?.closest("[data-today-item]"));
  }
  if (!reached) errors.push("从输入框 Tab 25 次没到「今天」的按钮");
  else await shot("zh-1280-keyboard-focus");
  const firstX = page.locator("[data-today-item]").first().locator('button[aria-label^="收起这条"]');
  await firstX.click();
  await page.locator('[role="menu"]').waitFor();
  await sleep(200);
  await shot("zh-1280-dismiss-menu");
  await page.keyboard.press("Escape");
  // 不再提醒「目标进度」这类 → 提示里撤回
  const goalX = page.locator('[data-today-item="goal"] button[aria-label^="收起这条"]');
  if (await goalX.count()) {
    await goalX.click();
    await page.getByRole("menuitem", { name: /不再提醒/ }).click();
    await page.locator("[data-sonner-toast]").first().waitFor();
    await sleep(300);
    await shot("zh-1280-muted-toast");
    if (await page.locator('[data-today-item="goal"]').count()) errors.push("点了不再提醒，目标那条还在");
    await page.locator("[data-sonner-toast] button", { hasText: "撤回" }).click();
    await sleep(800);
    if (!(await page.locator('[data-today-item="goal"]').count())) errors.push("撤回后目标那条没回来");
    const prefs = await api("GET", "/home/today/prefs");
    if (prefs.kinds.find((k) => k.kind === "goal").muted) errors.push("撤回后服务端仍记着关掉");
  } else errors.push("没有目标那条，测不了不再提醒");

  // 3. 点「看原因」：直接开会话、问题发出去
  where = "看原因";
  const why = page.locator('[data-today-action="why"]').first();
  if (await why.count()) {
    await why.click();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await page.getByText(/为什么比前 7 天均值低了/).first().waitFor({ timeout: 20000 });
    await sleep(2500);
    await shot("zh-1280-why-conversation");
  } else errors.push("没有「看原因」按钮");

  // 4. 状态
  where = "一切正常";
  for (const kind of ["stock", "anomaly", "goal"]) await api("POST", "/home/today/feedback", { action: "mute", kind });
  for (const w of [1280, 420]) {
    await home(w);
    await waitState("clear");
    await shot(`zh-${w}-clear`);
    await geom(`zh ${w} 一切正常`);
  }
  for (const kind of ["stock", "anomaly", "goal"]) await api("POST", "/home/today/feedback", { action: "unmute", kind });

  where = "出错";
  await page.route("**/api/home/today", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "服务暂时不可用，请稍后再试" }) }));
  for (const w of [1280, 420]) {
    await home(w);
    await waitState("error", 20000);
    await shot(`zh-${w}-error`);
    await geom(`zh ${w} 出错`);
  }
  await page.unroute("**/api/home/today");
  await page.getByRole("button", { name: "重试" }).first().click();
  await waitState("items", 20000).catch(() => errors.push("点重试后没恢复"));

  where = "断网（没有结果）";
  await page.route("**/api/home/today", (r) => r.abort("internetdisconnected"));
  for (const w of [1280, 420]) {
    await home(w);
    await waitState("offline", 20000);
    await shot(`zh-${w}-offline-empty`);
    await geom(`zh ${w} 断网`);
  }
  await page.unroute("**/api/home/today");

  where = "断网（有上次的结果）";
  await home(1280);
  await waitState("items");
  await ctx.setOffline(true);
  await page.getByText(/连接断开了，下面是上次看到的/).waitFor({ timeout: 5000 });
  await shot("zh-1280-offline-cached");
  await ctx.setOffline(false);
  await page.getByText(/连接断开了/).waitFor({ state: "detached", timeout: 10000 }).catch(() => errors.push("恢复连接后提示没消失"));

  where = "加载中";
  await page.route("**/api/home/today", async (r) => {
    await sleep(8000);
    await r.continue().catch(() => {});
  });
  for (const w of [1280, 420]) {
    await page.setViewportSize({ width: w, height: w <= 420 ? 860 : 800 });
    await page.goto(`${base}/#/`);
    await page.reload();
    await waitState("loading", 10000);
    await shot(`zh-${w}-loading`);
    await geom(`zh ${w} 加载中`);
  }
  await page.unroute("**/api/home/today");

  // 有的数据没取到：TODAY_WALK_GAPS=1 单独走（平台真的报错，见脚本开头），这里不注入
  // 5. 个性化里的设置（从首页设置按钮进来：滚到这一段并聚焦）
  where = "设置";
  for (const w of [1280, 420]) {
    await home(w);
    await waitState("items");
    await page.getByRole("button", { name: "「今天」的提醒设置" }).click();
    await page.locator("[data-today-settings]").waitFor({ timeout: 20000 });
    await sleep(600);
    const focused = await page.evaluate(() => document.activeElement?.id);
    if (focused !== "today-settings") errors.push(`${w}：设置页没聚焦到「首页「今天」」（${focused}）`);
    await shot(`zh-${w}-settings`);
  }
  // 降频后的说明与「恢复每天」（偏好里改成连续忽略 3 次的样子）
  await page.route("**/api/home/today/prefs", async (r) => {
    const res = await r.fetch();
    const body = await res.json();
    body.kinds = body.kinds.map((k) => (k.kind === "anomaly" ? { ...k, cadence: 3 } : k.kind === "pending" ? { ...k, muted: true } : k));
    await r.fulfill({ response: res, body: JSON.stringify(body) });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await page.locator("[data-today-settings]").waitFor({ timeout: 20000 });
  await page.locator("[data-today-settings]").scrollIntoViewIfNeeded();
  await sleep(400);
  await shot("zh-1280-settings-cadence");
  await page.unroute("**/api/home/today/prefs");

  // 6. 英文、日文
  for (const l of ["en", "ja"]) {
    where = l;
    await setLang(l);
    for (const w of [1280, 420]) {
      await home(w);
      await waitState("items");
      if (w === 420) await page.locator("[data-home-today]").scrollIntoViewIfNeeded();
      await shot(`${l}-${w}-items`);
      await geom(`${l} ${w} 有`);
    }
    const name = l === "en" ? "“Today” settings" : "「今日」の設定";
    await page.getByRole("button", { name }).click();
    await page.locator("[data-today-settings]").waitFor({ timeout: 20000 });
    await sleep(500);
    await shot(`${l}-420-settings`);
    await home(1280);
    await waitState("items");
    await page.locator('[data-today-item] button[aria-label]').last().click();
    await page.locator('[role="menu"]').waitFor();
    await sleep(200);
    await shot(`${l}-1280-dismiss-menu`);
    await page.keyboard.press("Escape");
  }
  await setLang("zh");
} catch (e) {
  if (!e?.done) errors.push(`[走查中断] ${e?.stack || e}`);
} finally {
  await browser?.close();
  server.kill();
  await model.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
}
const report = [`截图目录：${out}`, "", "说明：", ...notes, "", `问题：${errors.length}`, ...errors, "", "截图：", ...shots].join("\n");
writeFileSync(join(out, "report.txt"), report);
console.log(report);
process.exit(errors.length ? 1 : 0);
