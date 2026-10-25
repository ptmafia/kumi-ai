// 「Kumi 天生懂你的网站」走查（P 流，docs/superpowers/specs/2026-10-25-p-design.md）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 脚本化假模型 + 假 Meta + 假 Ptengine MCP。
//   1. 首页「今天」出现「广告落地页」两条：2 个活动落地页跳出率升高（展开名单）、1 个活动点了广告没到网站（按落地页的活动参数对上）；
//   2. 键盘：从输入框 Tab 到「看看」，回车 → 对话里直接给表（昨天花费 / 跳出率 / 前 7 天）；
//   3. 「准备暂停」→ 一张批量确认卡（不执行）；
//   4. 个性化里的「广告落地页」一类；「不再提醒这类」可撤回；
//   5. Ptengine 出错：缺数据那一行写「Ptengine 落地页数据」；
//   6. 本体设置「从账号里选」Ptengine 站点：选了别的站点时提示广告落地页在哪个域名；没选时预先选好；
//   7. 英文、日文：首页与「看看」；减少动态效果下首页与名单展开。
// 每张截图 1440×900 与 390×844 两宽（对话与设置页同样），先量几何（不横向滚动、条目内文字与按钮不出界、按钮不互压、命中区 ≥ 32）。
// 用法：npm run build && node --import tsx scripts/p-site-walkthrough.mjs；截图目录 P_WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/p）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";
import { startFakePtengine } from "../tests/helpers/fake-ptengine-mcp.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.P_WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/p");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[p-walk] ${s}\n`);

// ---- 假平台 ---------------------------------------------------------------------------------------------------
const TZ = "Asia/Shanghai";
const ymdAt = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const fake = await startFakePlatforms();
const ACC = FAKE_IDS.metaAccount.slice(4);
const creative = (link) => ({ data: [{ id: "ad1", creative: { object_story_spec: { link_data: { link } } } }] });
const CAMPAIGNS = [
  { id: "238500000101", name: "2611_retarget", spend: 3200, clicks: 900, link: "https://kumi.example/products/kumi-tee?utm_campaign=2611_retarget" },
  { id: "238500000102", name: "秋冬新品种草", spend: 2100, clicks: 600, link: "https://kumi.example/lp/aw?utm_campaign=%E7%A7%8B%E5%86%AC%E6%96%B0%E5%93%81%E7%A7%8D%E8%8D%89" },
  { id: "238500000103", name: "Brand Always On", spend: 1500, clicks: 400, link: "https://kumi.example/lp/brand?utm_source=facebook&utm_campaign=brand_ao" },
  { id: "238500000104", name: "日常拉新", spend: 800, clicks: 300, link: "https://kumi.example/" },
];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((c) => ({ id: c.id, name: c.name, status: "ACTIVE", account_id: ACC, daily_budget: "500000", ads: creative(c.link) })));
fake.meta.insights.splice(0, Infinity);
const pt = await startFakePtengine({ today: ymdAt(Date.now()) });
pt.rows.length = 0;
for (let back = 10; back >= 1; back--) {
  const date = ymdAt(Date.now() - back * 86_400_000);
  const y = back === 1;
  for (const c of CAMPAIGNS) fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: date, spend: String(c.spend), clicks: String(c.clicks), account_currency: "CNY", action_values: [{ action_type: "purchase", value: String(c.spend * 2.4) }] });
  const row = (campaign, sessions, bounced, landing = "/") => ({ date, source_channel: "Campaign $$ facebook", campaign, landing_page: landing, sessions, users: Math.round(sessions * 0.9), bounced, durationMs: 45_000 });
  pt.rows.push(row("2611_retarget", 720, y ? 562 : 374, "/products/kumi-tee"));
  pt.rows.push(row("秋冬新品种草", 480, y ? 341 : 211, "/lp/aw"));
  pt.rows.push(row("brand_ao", y ? 52 : 340, y ? 20 : 120, "/lp/brand"));
  pt.rows.push({ date, source_channel: "Direct", campaign: "", landing_page: "/", sessions: 900, users: 800, bounced: 380, durationMs: 60_000 });
}

// ---- 脚本化模型 ------------------------------------------------------------------------------------------------
const model = await startScriptedModel();
const JOINT_Q = "最近 7 天各广告活动每次到站访问成本是多少？";
const JOINT = { metric: "cost_per_site_visit", groupBy: ["campaign"], period: "last_7_days" };
const jid = { n: 0 };
model.setScript("p-walk", (i) => {
  if (!/Kumi/.test(i.system)) return { text: "落地页跳出率升高" };
  const u = i.lastUser;
  // 跨平台口径（接 S 按需同步）：算不了 → 同步确认卡 → 确认后接着算 → 表格
  if (u.includes(JOINT_Q) || /数据同步完成了/.test(u)) {
    const last = String(i.toolResults.at(-1)?.content ?? "");
    const lastId = i.toolResults.at(-1)?.id;
    const lastTool = lastId ? i.messages.flatMap((m) => m.tool_calls ?? []).find((c) => c.id === lastId)?.function?.name : null;
    if (!i.toolResults.length) return { calls: [{ id: `j${++jid.n}`, name: "compute_metric", args: JOINT }] };
    if (lastTool === "compute_metric" && /暂不可算|要先同步/.test(last)) return { text: "这个要把每日广告花费和网站上的活动访问同步到 Kumi 才能算。", calls: [{ id: `j${++jid.n}`, name: "sync_data", args: { metric: "cost_per_site_visit", since: ymdAt(Date.now() - 14 * 86_400_000), question: JOINT_Q } }] };
    if (lastTool === "sync_data") return /"status"/.test(last) ? { calls: [{ id: `j${++jid.n}`, name: "compute_metric", args: JOINT }] } : { text: "好，先不同步。" };
    if (lastTool === "compute_metric")
      return {
        calls: [
          {
            id: `j${++jid.n}`,
            name: "show_card",
            args: {
              type: "table",
              title: "每次到站访问成本 · 最近 7 天 · 按广告活动",
              data: { columns: [{ key: "name", label: "广告活动", type: "text" }, { key: "v", label: "每次到站访问成本", type: "currency", unit: "currency:CNY", priority: 1 }], rows: { $ref: `${lastId}#/rows`, map: { name: "/group/campaign/title", v: "/value" } } },
            },
          },
        ],
      };
    return { text: "「Brand Always On」每次到站访问最贵——点了广告的人大多没到网站；先查它的落地页。" };
  }
  const brand = /Brand Always On/.test(u);
  if (/[ぁ-んァ-ン]/.test(u)) return { text: brand ? "昨日は広告クリック 400 回に対し訪問は 52 回だけでした。LP が開けるか、URL のキャンペーンパラメータが残っているかを先に確認しましょう。" : "2 件とも広告費はいつも通りですが、LP の直帰率が上がっています。広告費が最も多い 2611_retarget から確認しましょう。" };
  if (!/[一-鿿]/.test(u)) return { text: brand ? "Yesterday 400 ad clicks turned into only 52 site visits. Check first whether the landing page loads and still carries the campaign parameter." : "Both campaigns are still spending at their usual pace while their landing pages lose visitors right away. Start with 2611_retarget: it spends the most." };
  return { text: brand ? "昨天 400 次点击只换来 52 次访问，平时每 100 次点击有 85 次到站。先确认落地页能不能打开、链接里的活动参数还在不在。" : "两个活动昨天都照常在花钱，落地页却留不住人；先看花费最多的「2611_retarget」。" };
});

// ---- 起服务 ----------------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-p-walk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "p-walk-pass-1";
const env = walkthroughEnv({ KUMI_ANSWER_FIRST: "on", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0", TZ });
const runSetup = (extra) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", "tsx", "scripts/p-site-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount, WALK_PT_URL: pt.url, ...extra } });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => resolve({ status, stdout, stderr }));
  });
const prep = await runSetup({});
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
  const newPage = async (o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: TZ, deviceScaleFactor: 2, ...(o.reduce ? { reducedMotion: "reduce" } : {}) });
    await ctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
    await ctx.addInitScript((ws) => localStorage.setItem("kumi-workspace", ws), o.ws ?? setup.workspaceId);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (401|404|409|500)|Failed to load resource/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  let { ctx, page } = await newPage();
  const setLang = async (l) => {
    await page.evaluate((l) => {
      localStorage.setItem("kumi-locale", l);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, l);
    await api("PATCH", "/auth/locale", { locale: l });
  };
  /** 通用几何：页面不横向滚动；「今天」每一条里的文字与按钮不出这一条、按钮不互压、命中区 ≥ 32 */
  const geom = async (label) => {
    const bad = await page.evaluate(() => {
      const out = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1) out.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      for (const li of document.querySelectorAll("[data-today-item]")) {
        const row = li.firstElementChild.getBoundingClientRect();
        for (const el of li.querySelectorAll("p, button, summary")) {
          const r = el.getBoundingClientRect();
          if (!r.width) continue;
          if (r.left < row.left - 1 || r.right > row.right + 1 || r.top < row.top - 1 || r.bottom > row.bottom + 1) out.push(`「${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 16)}」出了这一条`);
        }
        for (const p of li.querySelectorAll("p")) if (p.scrollWidth > p.clientWidth + 1) out.push(`「${p.textContent.slice(0, 16)}」横向溢出`);
        // 标题、出处行被行数截断（关键数字看不到）：只量限了行数的那几个元素（出处行里还有「为什么提醒」按钮，它的命中区会撑大外层的 scrollHeight）
        for (const el of li.querySelectorAll('[class*="line-clamp"]')) if (el.scrollHeight > el.clientHeight + 2) out.push(`「${el.textContent.slice(0, 24)}」被截断`);
        const btns = [...li.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
        for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) if (btns[i].left < btns[j].right - 1 && btns[j].left < btns[i].right - 1 && btns[i].top < btns[j].bottom - 1 && btns[j].top < btns[i].bottom - 1) out.push("按钮互相压");
        for (const b of li.querySelectorAll("button")) {
          const r = b.getBoundingClientRect();
          const before = getComputedStyle(b, "::before");
          if (Math.max(r.width, parseFloat(before.width) || 0) < 31.5 || Math.max(r.height, parseFloat(before.height) || 0) < 31.5) out.push(`按钮「${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 10)}」命中区太小`);
        }
      }
      for (const el of document.querySelectorAll("[data-ontology-setting-hint]")) if (el.scrollWidth > el.clientWidth + 1) out.push("站点提示横向溢出");
      return out;
    });
    for (const b of bad) errors.push(`[几何 ${label}] ${b}`);
  };
  const shot = async (name) => {
    const file = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  /** 两宽各一张（先量） */
  const both = async (name, prepare) => {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await sleep(250);
      if (prepare) await prepare(w);
      await geom(`${name} ${w}`);
      await shot(`${name}-${w}`);
    }
  };
  const home = async () => {
    await page.goto(`${base}/#/`);
    await page.reload();
    await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
  };
  const waitItems = async () => {
    await page.locator('[data-home-today="items"]').waitFor({ timeout: 90000 });
    await page.locator('[data-today-item="site"]').first().waitFor({ timeout: 5000 });
    await sleep(300);
  };
  const scrollToday = async (w) => {
    if (w < 600) await page.locator("[data-home-today]").scrollIntoViewIfNeeded();
  };

  // 0. 首次使用旅程（第二个工作空间「新品牌站」：只接好了 Meta 与 Ptengine、本体还是空的）：先答后建自动对上站点 → 第一个答案与口径说明 → 「今天」马上出联合发现
  {
    const j = await newPage({ ws: setup.workspace2 });
    const jp = j.page;
    const prev = page;
    page = jp;
    await home();
    await page.locator('[data-answer-first="answer"]').waitFor({ timeout: 90000 }).catch(() => errors.push("新品牌站：首页没出第一个答案"));
    await sleep(800);
    const asks = await page.$$eval("[data-first-answer-ask]", (els) => els.map((e) => e.textContent.trim()));
    notes.push(`新品牌站的接着问：${asks.join(" | ")}`);
    if (!asks.includes("上周各广告活动带来的访问，跳出率多少？")) errors.push("接着问里没有广告 × 网站的问题");
    if (await page.locator('[data-answer-first="choose"]').count()) errors.push("新品牌站：还停在让人选站点");
    await both("journey-first-answer", async () => {
      await page.locator('[data-answer-first="answer"]').scrollIntoViewIfNeeded();
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("[data-basis-hint] button", { hasText: "看看" }).first().click();
    await sleep(300);
    const basisText = (await page.locator("#basis-hint-list").textContent().catch(() => "")) ?? "";
    notes.push(`口径说明：${basisText.replace(/\s+/g, " ").slice(0, 200)}`);
    if (!/网站访问按 Ptengine 站点 kumi\.example 统计的访问次数/.test(basisText)) errors.push("口径说明里没写站点域名 kumi.example");
    await both("journey-basis", async () => {
      await page.locator("[data-basis-hint]").scrollIntoViewIfNeeded();
    });
    // 「今天」：默认本体发布时多了平台 → 马上重算（不用等第二天 08:00）
    await page.setViewportSize({ width: 1440, height: 900 });
    let seen = false;
    for (let k = 0; k < 20 && !seen; k++) {
      await home();
      seen = await page.locator('[data-today-item="site"]').first().waitFor({ timeout: 6000 }).then(() => true, () => false);
    }
    if (!seen) errors.push("新品牌站：接上后「今天」没出现广告落地页");
    await both("journey-today", async (w) => {
      if (w < 600) await page.locator("[data-home-today]").scrollIntoViewIfNeeded();
    });
    await j.ctx.close();
    page = prev;
  }

  // 1. 首页「今天」
  await home();
  await waitItems();
  const titles = await page.$$eval('[data-today-item="site"]', (els) => els.map((e) => e.querySelector("p").textContent));
  notes.push("「广告落地页」：", ...titles.map((t) => `  · ${t}`));
  if (!titles.some((t) => /2 个广告活动的落地页跳出率升高/.test(t))) errors.push("没有「2 个广告活动的落地页跳出率升高」");
  if (!titles.some((t) => /「Brand Always On」昨天广告点击 400 次，网站只记到 52 次访问/.test(t))) errors.push("没有 Brand Always On 没到站那条");
  await both("zh-home", scrollToday);
  // 展开名单
  await page.setViewportSize({ width: 1440, height: 900 });
  const sum = page.locator('[data-today-item="site"] [data-today-list] summary').first();
  await sum.focus();
  await page.keyboard.press("Enter");
  await sleep(250);
  const names = await page.$$eval('[data-today-item="site"] [data-today-list-item]', (els) => els.map((e) => e.textContent));
  if (!/^2611_retarget · 跳出率 .+ → .+ · 昨天花费 ¥3,200$/.test(names[0] ?? "") || !/^秋冬新品种草 · /.test(names[1] ?? "")) errors.push(`名单不对：${names}`);
  await both("zh-home-list", scrollToday);

  // 2. 键盘：Tab 到「看看」，回车 → 对话里的表
  await page.setViewportSize({ width: 1440, height: 900 });
  await home();
  await waitItems();
  await page.locator("[data-composer-root] textarea").focus();
  let reached = false;
  for (let k = 0; k < 30 && !reached; k++) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(() => document.activeElement?.closest('[data-today-item="site"]') && document.activeElement?.getAttribute("data-today-action") === "look");
  }
  if (!reached) errors.push("从输入框 Tab 30 次没到「广告落地页」的「看看」");
  await shot("zh-keyboard-focus-1440");
  // Tab 走完这一条：检查落地页 → 准备暂停 → 收起
  await page.keyboard.press("Tab");
  const second = await page.evaluate(() => document.activeElement?.getAttribute("data-today-action") ?? document.activeElement?.getAttribute("aria-label") ?? "");
  notes.push(`Tab 下一个：${second}`);
  if (second !== "prepare_pause") errors.push(`Tab 后不是准备暂停：${second}`);
  await shot("zh-keyboard-focus-pause-1440");
  await page.keyboard.press("Tab");
  const third = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
  if (!/收起这条/.test(third)) errors.push(`再 Tab 不是「收起这条」：${third}`);
  await shot("zh-keyboard-focus-dismiss-1440");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  const lookText = await page.evaluate(() => document.activeElement?.closest("[data-today-item]")?.querySelector("p")?.textContent ?? "");
  notes.push(`键盘聚焦的那条：${lookText}`);
  await page.keyboard.press("Enter");
  await page.waitForURL(/#\/c\//, { timeout: 15000 });
  await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
  await page.locator("table").first().waitFor({ timeout: 40000 }).catch(() => errors.push("「看看」后没出表"));
  await sleep(2500);
  const head = await page.$$eval("table th", (els) => els.map((e) => e.textContent.trim()));
  notes.push(`「看看」的表头：${head.join(" | ")}`);
  const chatUrl = page.url();
  await both("zh-look", async () => {
    await page.locator("table").first().scrollIntoViewIfNeeded().catch(() => {});
  });

  // 2b. 跳出率那一条的「看看」：名单表（昨天跳出率、平时跳出率）
  await page.setViewportSize({ width: 1440, height: 900 });
  await home();
  await waitItems();
  {
    const bounceRow = page.locator('[data-today-item="site"]', { hasText: "跳出率升高" }).first();
    await bounceRow.locator('[data-today-action="look"]').click();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    await page.locator("table").first().waitFor({ timeout: 40000 }).catch(() => errors.push("跳出率那条「看看」后没出表"));
    await sleep(2500);
    const h2 = await page.$$eval("table th", (els) => els.map((e) => e.textContent.trim()));
    notes.push(`跳出率「看看」的表头：${h2.join(" | ")}`);
    await both("zh-look-bounce", async () => {
      await page.locator("table").first().scrollIntoViewIfNeeded().catch(() => {});
    });
  }

  // 3. 准备暂停 → 确认卡
  await page.setViewportSize({ width: 1440, height: 900 });
  await home();
  await waitItems();
  await page.locator('[data-today-item="site"] [data-today-action="prepare_pause"]').first().click();
  await page.waitForURL(/#\/c\//, { timeout: 15000 });
  const confirm = page.locator("[data-approval]").first();
  await confirm.waitFor({ timeout: 40000 }).catch(() => errors.push("准备暂停后没出确认卡"));
  await sleep(1500);
  await both("zh-prepare-pause", async () => {
    await confirm.scrollIntoViewIfNeeded().catch(() => {});
  });
  notes.push(`确认卡：${((await confirm.textContent().catch(() => "")) || "").replace(/\s+/g, " ").slice(0, 160)}`);

  // 4. 个性化里的「广告落地页」；不再提醒这类 → 撤回
  await page.setViewportSize({ width: 1440, height: 900 });
  await home();
  await waitItems();
  await page.getByRole("button", { name: "「今天」的提醒设置" }).click();
  await page.locator("[data-today-settings]").waitFor({ timeout: 20000 });
  await sleep(600);
  await both("zh-settings", async () => {
    await page.locator('[data-today-kind="site"]').scrollIntoViewIfNeeded();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await home();
  await waitItems();
  await page.locator('[data-today-item="site"] button[aria-label^="收起这条"]').first().click();
  await page.locator('[role="menu"]').waitFor();
  await sleep(200);
  await shot("zh-dismiss-menu-1440");
  await page.getByRole("menuitem", { name: /不再提醒「广告落地页」这类/ }).click();
  await page.locator("[data-sonner-toast]").first().waitFor();
  await sleep(300);
  if (await page.locator('[data-today-item="site"]').count()) errors.push("不再提醒后「广告落地页」还在");
  await shot("zh-muted-toast-1440");
  await page.locator("[data-sonner-toast] button", { hasText: "撤回" }).click();
  await sleep(900);
  if (!(await page.locator('[data-today-item="site"]').count())) errors.push("撤回后「广告落地页」没回来");

  // 5. 本体设置：Ptengine 站点
  const drawer = async (value) => {
    await page.goto(`${base}/#/ontology/core?settings=ptengine_profile_id`);
    await page.reload();
    await page.locator('[data-ontology-setting="ptengine_profile_id"]').waitFor({ timeout: 20000 });
    await page.locator('[data-ontology-setting="ptengine_profile_id"]').fill(value);
    await page.locator('[data-ontology-setting-pick="ptengine_profile_id"]').click();
    await page.locator('[data-ontology-setting-hint="ptengine_profile_id"]').waitFor({ timeout: 30000 });
    await page.locator('[data-ontology-setting-hint="ptengine_profile_id"]').scrollIntoViewIfNeeded();
    await sleep(300);
    return (await page.locator('[data-ontology-setting-hint="ptengine_profile_id"]').textContent()) ?? "";
  };
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    const warn = await drawer("pt_demo02");
    if (!/广告落地页在 kumi\.example，和这个站点不是同一个域名/.test(warn) || !(await page.locator('[data-ontology-setting-switch="ptengine_profile_id"]').count())) errors.push(`选了别的站点时的提示不对：${warn}`);
    await geom(`站点提示 ${w}`);
    await shot(`zh-site-picker-other-${w}`);
    await page.locator('[data-ontology-setting-switch="ptengine_profile_id"]').click();
    await sleep(200);
    if ((await page.locator('[data-ontology-setting="ptengine_profile_id"]').inputValue()) !== "pt_demo01") errors.push("点「换成」后没换成 pt_demo01");
    const auto = await drawer("");
    if (!/和广告落地页同一个域名（kumi\.example），已帮你选好/.test(auto)) errors.push(`没选时的提示不对：${auto}`);
    if ((await page.locator('[data-ontology-setting="ptengine_profile_id"]').inputValue()) !== "pt_demo01") errors.push("没有预先选好 pt_demo01");
    await geom(`站点自动 ${w}`);
    await shot(`zh-site-picker-auto-${w}`);
    await page.keyboard.press("Escape");
  }

  // 6. Ptengine 出错：缺数据那一行
  pt.fail = { text: "INTERNAL_ERROR upstream timeout" };
  const reset = await runSetup({ WALK_RESET_TODAY: "1", WALK_WS: setup.workspaceId });
  if (reset.status !== 0) errors.push("清「今天」缓存失败：" + reset.stderr.slice(-400));
  await page.setViewportSize({ width: 1440, height: 900 });
  await home();
  await page.locator("[data-today-gaps]").waitFor({ timeout: 90000 }).catch(() => errors.push("Ptengine 出错时没有缺数据那一行"));
  const gapLine = (await page.locator("[data-today-gaps] summary").textContent().catch(() => "")) ?? "";
  notes.push(`缺数据那一行：${gapLine}`);
  if (!/Ptengine 落地页数据/.test(gapLine)) errors.push(`缺数据那一行没写 Ptengine 落地页数据：${gapLine}`);
  await page.locator("[data-today-gaps] summary").click();
  await sleep(200);
  await both("zh-gaps", async () => {
    await page.locator("[data-today-gaps]").scrollIntoViewIfNeeded();
  });
  pt.fail = null;
  const reset2 = await runSetup({ WALK_RESET_TODAY: "1", WALK_WS: setup.workspaceId });
  if (reset2.status !== 0) errors.push("清「今天」缓存失败：" + reset2.stderr.slice(-400));

  // 7. 英文、日文
  for (const l of ["en", "ja"]) {
    await setLang(l);
    await page.setViewportSize({ width: 1440, height: 900 });
    await home();
    await waitItems();
    const t2 = await page.$$eval('[data-today-item="site"]', (els) => els.map((e) => e.querySelector("p").textContent));
    notes.push(`${l}：`, ...t2.map((t) => `  · ${t}`));
    await both(`${l}-home`, scrollToday);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-today-item="site"] [data-today-action="look"]').first().click();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    await page.locator("table").first().waitFor({ timeout: 40000 }).catch(async () => {
      errors.push(`${l}：「看看」后没出表`);
      const sid = page.url().split("#/c/")[1]?.split(/[?/]/)[0];
      const tree = sid ? await api("GET", `/sessions/${sid}/tree`).catch((e) => String(e)) : null;
      notes.push(`${l} 看看的会话：${JSON.stringify(tree).match(/.{0,300}(isError|失败|Error).{0,600}/)?.[0] ?? JSON.stringify(tree).slice(0, 1500)}`);
    });
    await sleep(2500);
    await both(`${l}-look`, async () => {
      await page.locator("table").first().scrollIntoViewIfNeeded().catch(() => {});
    });
  }
  await setLang("zh");

  // 7b. 跨平台口径：对话里问「每次到站访问成本」→ 要先同步 → 同步确认卡（S）→ 确认 → 答案表格，来源写清两边各自是什么
  await page.setViewportSize({ width: 1440, height: 900 });
  {
    const sess = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${sess.id}`);
    await page.reload();
    await page.locator("[data-composer]").waitFor({ timeout: 20000 });
    await page.locator("[data-composer]").fill(JOINT_Q);
    await page.keyboard.press("Enter");
    await page.locator("[data-sync-preview]").waitFor({ timeout: 90000 }).catch(() => errors.push("问跨平台口径时没出同步确认卡"));
    const card = (await page.locator("[data-approval]").last().innerText().catch(() => "")) ?? "";
    notes.push(`同步确认卡：${card.replace(/\s+/g, " ").slice(0, 240)}`);
    if (!/每次到站访问成本/.test(card)) errors.push("同步确认卡没写为了算哪个指标");
    if (!/Ptengine/.test(card) || !/Meta/.test(card)) errors.push("同步确认卡没写两边的来源");
    await both("joint-sync-card", async () => {
      await page.locator("[data-approval]").last().scrollIntoViewIfNeeded();
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("[data-approval]").last().getByRole("button", { name: /^开始同步/ }).first().click();
    // 回填完会在原对话里接着回答；等到表格出来
    let ok = false;
    for (let k = 0; k < 120 && !ok; k++) {
      await sleep(3000);
      await page.reload();
      ok = (await page.locator("[data-card]", { hasText: "每次到站访问成本 · 最近 7 天" }).count()) > 0;
    }
    if (!ok) {
      await page.reload();
      await sleep(3000);
      ok = (await page.locator("[data-card]", { hasText: "每次到站访问成本" }).count()) > 0;
    }
    if (!ok) errors.push("同步后没出答案表格");
    await sleep(1500);
    const src = (await page.locator("[data-card]").last().innerText().catch(() => "")) ?? "";
    notes.push(`答案卡：${src.replace(/\s+/g, " ").slice(0, 300)}`);
    await both("joint-answer", async () => {
      await page.locator("[data-card]").last().scrollIntoViewIfNeeded();
    });
    // 「怎么算的」/ 来源行：两边各自是什么
    const how = page.locator("[data-card]").last().getByRole("button", { name: /怎么算的|来源/ }).first();
    if (await how.count()) {
      await how.click().catch(() => {});
      await sleep(600);
    }
    const all = await page.locator("body").innerText();
    const line = (all.match(/已同步：[^\n]+/) ?? [""])[0];
    notes.push(`来源行：${line}`);
    if (!/花费、点击来自 Meta/.test(line) || !/来自 Ptengine/.test(line)) errors.push(`来源行没写清两边：${line || "（没找到）"}`);
    await both("joint-source", async () => {
      await page.locator("[data-card]").last().scrollIntoViewIfNeeded();
    });
  }

  // 8. 减少动态效果：首页与名单展开
  await ctx.close();
  ({ ctx, page } = await newPage({ reduce: true }));
  await home();
  await waitItems();
  await page.locator('[data-today-item="site"] [data-today-list] summary').first().click();
  await sleep(200);
  // 减少动态效果：名单的小箭头、按钮的过渡都关掉（计算样式 ≤ 1ms）
  const durs = await page.evaluate(() => [...document.querySelectorAll('[data-today-item="site"] svg, [data-today-item="site"] button')].map((e) => parseFloat(getComputedStyle(e).transitionDuration) || 0));
  notes.push(`减少动态效果下最长的过渡：${Math.max(...durs)}s`);
  if (durs.some((d) => d > 0.001)) errors.push(`减少动态效果下还有过渡：${Math.max(...durs)}s`);
  await both("zh-reduced-motion", scrollToday);
  notes.push(`对话地址（看看）：${chatUrl}`);
} catch (e) {
  errors.push(`[走查中断] ${e?.stack || e}`);
  try {
    const pages = browser?.contexts().flatMap((c) => c.pages()) ?? [];
    const p = pages.at(-1);
    if (p) {
      await p.screenshot({ path: join(out, "debug-failure.png") });
      notes.push(`中断时首页「今天」：${await p.evaluate(() => document.querySelector("[data-home-today]")?.getAttribute("data-home-today") ?? "（没有）")}`);
      notes.push(`中断时 /home/today：${JSON.stringify(await api("GET", "/home/today")).slice(0, 1500)}`);
    }
  } catch {
    /* 尽力而为 */
  }
  notes.push("服务日志（末尾）：", logs.slice(-3000));
} finally {
  await browser?.close();
  server.kill();
  await model.close();
  await fake.close();
  await pt.close();
  rmSync(dataDir, { recursive: true, force: true });
}
const report = [`截图目录：${out}`, "", "说明：", ...notes, "", `问题：${errors.length}`, ...errors, "", "截图：", ...shots].join("\n");
writeFileSync(join(out, "report.txt"), report);
console.log(report);
process.exit(errors.length ? 1 : 0);
