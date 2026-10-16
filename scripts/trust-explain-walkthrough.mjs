// 「怎么算的」「我替你做了这些选择」走查（feat/trust-explain，静态稿 kumi-mockups/trust-explain.html）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1 + 假 Shopify / Meta + 脚本化假模型，演示空间 v9 公共本体。
//   A. 「主推商品「[Regina Pro]…」现在库存怎么样？」：同名五件按本月主推记录选了黑色 → 选择块「主推的是」可改（同名的其余几件 / 全店）；库存卡「怎么算的」；
//   B. 「最近 7 天每天的 ROAS」：选择块「时间范围」；按天的 ROAS 图「怎么算的」（结果行前 5 行、看全部）；
//      键盘：Tab 到「怎么算的」按 Enter 展开（aria-expanded=true）；「改」→ 方向键选「最近 30 天」→「按这个重算」发出一句普通消息，再算一次；
//   C. 「全店现在缺货的有多少款？」：实时取数上限很小 → 没取全，出处行变提醒色并写明取到多少；
//   每个状态在 1280×800 与 420×860 下截图并量几何（页面 / 正文列不横向滚动、卡片与展开区在正文列内、按钮命中区 ≥ 32、
//   选择块与卡片不重叠）；英文、日文各走一遍 B。
// 用法：npm run build && node --import tsx scripts/trust-explain-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、TRUST_WALK_OUT（默认 /tmp/kumi-trust-walk/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.TRUST_WALK_OUT || join("/tmp/kumi-trust-walk", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假平台：Shopify（同名的 Regina 五件 + 300 件别的商品）、Meta（最近 40 天、5 个活动） -------------------------
const REGINA = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
const fake = await startFakePlatforms();
const reginas = [
  { id: "9101", handle: "boots-reginapro-black", status: "ACTIVE", qty: [1000, 1000, 583] },
  { id: "9102", handle: "boots-reginapro-blackrubyred", status: "ACTIVE", qty: [600, 735, 2, 4] },
  { id: "9103", handle: "boots-reginapro-brown", status: "ACTIVE", qty: [3, 50] },
  { id: "9104", handle: "boots-reginapro-beige", status: "ACTIVE", qty: [5, 0, 70] },
  { id: "9105", handle: "boots-reginapro-richgreygreen", status: "DRAFT", qty: [0, 0] },
];
const others = Array.from({ length: 300 }, (_, i) => ({ id: String(20000 + i), handle: `item-${i}`, title: `商品 ${i}`, status: "ACTIVE", qty: [i % 5, 3, 0, 8] }));
const products = [...others.slice(0, 200), ...reginas.map((r) => ({ ...r, title: REGINA })), ...others.slice(200)];
fake.shopify.products.splice(0, Infinity, ...products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...products.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `${22 + i}cm`, displayName: `${p.title} - ${22 + i}cm`, sku: `${p.handle}-${i}`, price: "9900", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);
const ymd = (d) => d.toISOString().slice(0, 10);
const CAMPAIGNS = ["秋冬新品种草", "品牌词搜索", "直播引流", "老客召回", "相似人群拓展"];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((name, i) => ({ id: `2385000000${i + 1}`, name, status: "ACTIVE" })));
fake.meta.insights.splice(0, Infinity);
for (let back = 40; back >= 0; back--) {
  const date = ymd(new Date(Date.now() + 8 * 3600_000 - back * 86_400_000));
  CAMPAIGNS.forEach((name, i) => {
    const spend = 1200 + ((back * 37 + i * 131) % 900);
    const roas = 1.8 + ((back * 13 + i * 7) % 11) / 10;
    fake.meta.insights.push({ campaign_id: `2385000000${i + 1}`, campaign_name: name, date_start: date, spend: String(spend), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: String(Math.round(spend * roas * 100) / 100) }] });
  });
}

// ---- 脚本化模型：按用户的问题走真实会走的调用 ------------------------------------------------------------
const model = await startScriptedModel();
const jsonOf = (s) => JSON.parse(String(s).slice(String(s).indexOf("{")));
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
const roasRun = (period, word) => (i) => {
  const n = i.toolResults.length;
  if (n === 0) return call("c_roas", "compute_metric", { metric: "platform_roas", period, groupBy: ["date"], grain: "day" });
  if (n === 1)
    return call("c_card", "show_card", {
      type: "chart",
      title: `ROAS（平台口径）· ${word}`,
      data: { kind: "bar", x: { key: "date", label: "日期", type: "time" }, series: [{ key: "roas", label: "ROAS（平台口径）" }], rows: { $ref: "c_roas#/rows", map: { date: "/group/date", roas: "/value" } } },
      sources: [{ stepId: "c_roas" }],
    });
  const r = jsonOf(i.toolResults[0].content);
  return { text: `${word}整体 ROAS（平台口径）**${Number(r.total.value).toFixed(2)}**，每天在 2 上下。要的话，我可以按活动拆开看哪几个拉低了。` };
};
model.setScript("trust-walk", (i) => {
  if (!i.tools.includes("compute_metric")) return { text: "投放与库存" };
  const q = i.lastUser;
  const n = i.toolResults.length;
  // G. 按商品名「包含」筛库存、按商品和商品名称分组（真实复测 r3 q4b）：范围写「名称含」、分组名不重复
  if (/名称含/.test(q)) {
    if (n === 0) return call("c_stock", "compute_metric", { metric: "stock_units", period: "today", groupBy: ["product", "product_title"], filters: { product_title: { contains: "Regina Pro" } } });
    if (n === 1) return call("c_card", "show_card", { type: "kpi", title: "可售库存 · Regina Pro", data: { items: [{ label: "可售库存", value: { $ref: "c_stock#/total/value" } }] }, sources: [{ stepId: "c_stock" }] });
    return { text: `名称含 Regina Pro 的几件现在一共可售 **${jsonOf(i.toolResults[0].content).total.value} 件**。` };
  }
  if (q.includes("Regina")) {
    if (n === 0) return call("c_res", "resolve_entity", { text: REGINA, type: "product", context: q });
    if (n === 1) return call("c_stock", "compute_metric", { metric: "stock_units", period: "today", filters: { product: jsonOf(i.toolResults[0].content).candidates[0]._oid } });
    if (n === 2) return call("c_card", "show_card", { type: "kpi", title: "可售库存 · 主推的黑色款", data: { items: [{ label: "可售库存", value: { $ref: "c_stock#/total/value" } }] }, sources: [{ stepId: "c_stock" }] });
    return { text: "主推的黑色款（boots-reginapro-black）现在可售 **2,583 件**，3 个尺码都没缺货（按本月主推记录选的这件，同名的其他几件没算）。" };
  }
  // D. 只说「主推商品」：按本月主推记录直接认出黑色那件（这一轮结果里没有同名几件，「改」点开时再取）
  if (/^主推商品现在/.test(q)) {
    if (n === 0) return call("c_res", "resolve_entity", { text: "主推商品", context: q });
    if (n === 1) return call("c_stock", "compute_metric", { metric: "stock_units", period: "today", filters: { product: jsonOf(i.toolResults[0].content).candidates[0]._oid } });
    if (n === 2) return call("c_card", "show_card", { type: "kpi", title: "可售库存 · 主推商品", data: { items: [{ label: "可售库存", value: { $ref: "c_stock#/total/value" } }] }, sources: [{ stepId: "c_stock" }] });
    return { text: "主推的黑色款现在可售 **2,583 件**。" };
  }
  // F. 上周、本周两次计算出一张表（真实复测 r3 q7）：选择块两条时间范围都列
  if (/上周和本周/.test(q)) {
    if (n === 0) return call("c_this", "compute_metric", { metric: "spend", period: "this_week", groupBy: ["date"], grain: "day" });
    if (n === 1) return call("c_last", "compute_metric", { metric: "spend", period: "last_week", groupBy: ["date"], grain: "day" });
    if (n === 2) {
      const len = jsonOf(i.toolResults[0].content).rows.length;
      const days = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
      return call("c_card", "show_card", {
        type: "table",
        title: "上周与本周每日花费",
        data: { columns: [{ key: "d", label: "星期", type: "text" }, { key: "last", label: "上周", type: "currency" }, { key: "this", label: "本周", type: "currency" }], rows: days.map((d, k) => ({ d, last: { $ref: `c_last#/rows/${k}/value` }, this: k < len ? { $ref: `c_this#/rows/${k}/value` } : "—" })) },
        sources: [{ stepId: "c_last" }, { stepId: "c_this" }],
      });
    }
    return { text: "本周到今天的每日花费和上周同一天差不多，周三略高。" };
  }
  if (/全店/.test(q)) {
    if (n === 0) return call("c_out", "compute_metric", { metric: "out_of_stock_variants", period: "today" });
    if (n === 1) return call("c_card", "show_card", { type: "kpi", title: "缺货款数 · 全店", data: { items: [{ label: "缺货款数", value: { $ref: "c_out#/total/value" } }] }, sources: [{ stepId: "c_out" }] });
    return { text: `目前取到的部分里有 **${jsonOf(i.toolResults[0].content).total.value} 款**缺货。全店款式太多，这次没取全，实际只会更多。` };
  }
  if (/30/.test(q)) return roasRun("last_30_days", "最近 30 天")(i);
  return roasRun("last_7_days", "最近 7 天")(i);
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-trustwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "trust-walk-pass-1";
// 实时取数上限压小（500 条）：问全店缺货时取不全，演示「没取全」
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_ENGINE_MAX_ROWS: "500", ONTOLOGY_LIVE_SLOW_TIMEOUT_MS: "3000", ONTOLOGY_LIVE_CACHE_TTL_MS: "0" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/trust-explain-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount, WALK_REGINA: REGINA } });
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
const waitIdle = async (sid, ms = 90000) => {
  for (let k = 0; k < ms / 250; k++) {
    const s = await api("GET", `/sessions/${sid}`);
    if (!s.activeRun) return s;
    await sleep(250);
  }
  throw new Error("运行没结束：" + sid);
};
const ask = async (input) => {
  const s = await api("POST", "/sessions", { agentId: setup.agentId });
  const r = await api("POST", `/sessions/${s.id}/runs`, { input });
  // 等这次运行结束（不只看会话上有没有进行中的运行：刚发起时可能还没登记上）
  for (let k = 0; k < 360; k++) {
    const run = await api("GET", `/runs/${r.runId}`);
    if (!["queued", "running", "awaiting_approval"].includes(run.status)) break;
    await sleep(250);
  }
  await waitIdle(s.id);
  return s.id;
};

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  const sidA = await ask(`主推商品「${REGINA}」现在库存怎么样？`);
  const sidB = await ask("最近 7 天每天的 ROAS 怎么样？");
  const sidC = await ask("全店现在缺货的有多少款？");
  const sidD = await ask("主推商品现在库存怎么样？");
  const sidF = await ask("按星期几对比上周和本周每天的花费");
  const sidG = await ask("商品名称含 Regina Pro 的现在各有多少库存？");
  // E. Meta 每次取数慢 2.5 秒、时限 3 秒：最近 30 天按天只取到前几天，其余的日子没取到（fix/live-partial-1016 的 partialDays / missingDays）
  fake.delayFn.meta = (c) => (/\/insights/.test(String(c.path ?? "")) ? 2500 : 0);
  const sidE = await ask("最近 30 天每天的 ROAS（按天）");
  fake.delayFn.meta = () => 0;
  {
    const msgs = (await api("GET", `/sessions/${sidE}`)).messages ?? [];
    const res = msgs.find((m) => m.role === "toolResult" && m.data?.toolCallId === "c_roas");
    const text = (res?.data?.content ?? []).map((b) => b.text ?? "").join("");
    const v = text.includes("{") ? JSON.parse(text.slice(text.indexOf("{"))) : null;
    notes.push(`E 取数：truncated=${v?.truncated} coverage=${JSON.stringify(v?.coverage ?? null)} 行数=${v?.rows?.length} insights 调用=${fake.callsOf("meta").filter((c) => /insights/.test(String(c.path))).length}`);
  }
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
  const page = await ctx.newPage();
  let where = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${where}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (401|404)/.test(m.text()) && errors.push(`[console ${where}] ${m.text().split("\n")[0]}`));
  await page.goto(base);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  const setLang = async (l) => {
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
    await api("PATCH", "/auth/locale", { locale: l });
    await page.reload();
  };
  const open = async (sid, w, h = 860) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${base}/#/c/${sid}`);
    // 同一个会话换宽度时整页重载：从默认（收起）开始
    await page.reload();
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await page.locator("[data-card]").first().waitFor({ timeout: 20000 });
    await sleep(400);
  };
  const shot = async (name, el) => {
    const file = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    if (el) await el.screenshot({ path: file });
    else await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  /** 几何：通用（页面、正文列、卡片）+ 这次的：展开区与选择块在正文列内、不和卡片重叠、按钮命中区 ≥ 32、文字不被裁 */
  const geom = async (label) => {
    const bad = await page.evaluate(geometry);
    const mine = await page.evaluate(() => {
      const out = [];
      const col = document.querySelector("[data-transcript]").getBoundingClientRect();
      const inCol = (el, what) => {
        const r = el.getBoundingClientRect();
        if (r.width && (r.left < col.left - 1 || r.right > col.right + 1)) out.push(`${what}出了正文列（${Math.round(r.left)}–${Math.round(r.right)} / ${Math.round(col.left)}–${Math.round(col.right)}）`);
        return r;
      };
      for (const el of document.querySelectorAll("[data-card-explain]")) {
        const r = inCol(el, "「怎么算的」展开区");
        const card = el.closest("[data-card]").getBoundingClientRect();
        if (r.left < card.left - 1 || r.right > card.right + 1) out.push("展开区出了卡片");
        if (el.scrollWidth > el.clientWidth + 1) out.push(`展开区横向溢出 ${el.scrollWidth}>${el.clientWidth}`);
        for (const dd of el.querySelectorAll("dd")) if (dd.scrollWidth > dd.clientWidth + 1) out.push(`「${dd.textContent.slice(0, 12)}」被裁`);
      }
      for (const el of document.querySelectorAll("[data-assumptions]")) {
        const r = inCol(el, "选择块");
        for (const c of document.querySelectorAll("[data-card]")) {
          const b = c.getBoundingClientRect();
          if (r.bottom > b.top + 1 && r.top < b.bottom - 1) out.push("选择块和卡片重叠");
        }
        // 子元素的框出了这一行（按钮命中区的伪元素看不见，不算）
        for (const li of el.querySelectorAll("[data-assumption]")) {
          const lb = li.getBoundingClientRect();
          for (const c of li.querySelectorAll("*")) {
            const cr = c.getBoundingClientRect();
            if (cr.width && !c.closest(".sr-only") && (cr.right > lb.right + 1 || cr.left < lb.left - 1)) out.push(`选择「${li.textContent.slice(0, 10)}」里「${c.textContent.trim().slice(0, 10)}」出了这一行`);
          }
        }
      }
      for (const b of document.querySelectorAll("[data-card-explain-toggle], [data-assumptions] button, [data-card-explain] button")) {
        const r = b.getBoundingClientRect();
        if (!r.width) continue;
        const before = getComputedStyle(b, "::before");
        const hw = Math.max(r.width, parseFloat(before.width) || 0);
        const hh = Math.max(r.height, parseFloat(before.height) || 0);
        if (hw < 31.5 || hh < 31.5) out.push(`「${b.textContent.trim().slice(0, 10)}」命中区 ${Math.round(hw)}×${Math.round(hh)}`);
        if (r.right > innerWidth + 1) out.push(`「${b.textContent.trim().slice(0, 10)}」出了窗口`);
      }
      return out;
    });
    for (const x of [...bad, ...mine]) errors.push(`[${label}] ${x}`);
  };
  const toggle = (card) => card.locator("[data-card-explain-toggle]");
  const step = async (name, fn) => {
    where = name;
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message ?? e).split("\n")[0]}`);
      await page.screenshot({ path: join(out, `fail-${name}.png`) }).catch(() => {});
    }
  };

  for (const w of [1280, 420]) {
    await step(`A 主推 ${w}`, async () => {
      await open(sidA, w);
      const block = page.locator("[data-assumptions]");
      await block.waitFor({ timeout: 10000 });
      const text = await block.innerText();
      if (!/主推的是/.test(text) || !/boots-reginapro-black/.test(text)) throw new Error("选择块没写主推的那件：" + text);
      if (w === 1280 && !/按「本月主推」记录/.test(text)) throw new Error("宽屏选择块没写来源半句：" + text);
      const card = page.locator("[data-card]").first();
      if ((await toggle(card).getAttribute("aria-expanded")) !== "false") throw new Error("「怎么算的」默认应收起");
      await card.scrollIntoViewIfNeeded();
      await geom(`A 收起 ${w}`);
      await shot(`A-主推库存-收起-${w}`);
      // 改：同名的其余几件 + 全店
      await block.getByRole("button", { name: /改「主推的是」/ }).click();
      const group = block.getByRole("radiogroup");
      const opts = await group.getByRole("radio").allInnerTexts();
      if (!opts.some((o) => o.includes("boots-reginapro-blackrubyred")) || !opts.some((o) => /全店/.test(o))) throw new Error("改的选项不对：" + opts.join(" | "));
      if (!(await block.getByRole("button", { name: "按这个重算" }).isDisabled())) throw new Error("还是当前这件时「按这个重算」应不可点");
      await toggle(card).click();
      if ((await toggle(card).getAttribute("aria-expanded")) !== "true") throw new Error("展开后 aria-expanded 应为 true");
      const panel = card.locator("[data-card-explain]");
      const pt = await panel.innerText();
      for (const k of ["口径", "范围", "数据", "可售库存 = 「商品款式」的「可售数量」之和", "现在的数（不按日期）", "取全了", "技术细节：指标 stock_units"]) if (!pt.includes(k)) throw new Error(`展开区缺「${k}」：${pt.slice(0, 300)}`);
      if (/核对/.test(pt)) throw new Error("没有独立核对却写了「核对」");
      await geom(`A 展开 + 改 ${w}`);
      await block.scrollIntoViewIfNeeded();
      await shot(`A-主推库存-改选项与怎么算的-${w}`);
      await block.getByRole("button", { name: "取消" }).click();
    });

    await step(`B ROAS ${w}`, async () => {
      await open(sidB, w);
      const block = page.locator("[data-assumptions]");
      await block.waitFor({ timeout: 10000 });
      const bt = await block.innerText();
      if (!/时间范围/.test(bt) || !/不含今天/.test(bt)) throw new Error("选择块没写时间范围：" + bt);
      const card = page.locator("[data-card]").first();
      await card.scrollIntoViewIfNeeded();
      await geom(`B 收起 ${w}`);
      await shot(`B-ROAS-收起-${w}`);
      // 键盘：Tab 到「怎么算的」，Enter 展开
      await toggle(card).focus();
      await page.keyboard.press("Enter");
      if ((await toggle(card).getAttribute("aria-expanded")) !== "true") throw new Error("按 Enter 没展开");
      const panel = card.locator("[data-card-explain]");
      const pt = await panel.innerText();
      for (const k of ["ROAS（平台口径） = 转化价值（平台自报） ÷ 花费", "每天一行", "实时从 Meta 取", "取全了"]) if (!pt.includes(k)) throw new Error(`展开区缺「${k}」：${pt.slice(0, 400)}`);
      const rows = await panel.locator("tbody tr").count();
      if (rows !== 5) throw new Error(`结果行应先列 5 行，实际 ${rows}`);
      await panel.getByRole("button", { name: /看全部 7 行/ }).click();
      if ((await panel.locator("tbody tr").count()) !== 7) throw new Error("看全部后应是 7 行");
      await geom(`B 展开 ${w}`);
      await panel.scrollIntoViewIfNeeded();
      await shot(`B-ROAS-展开-${w}`, page.locator("[data-transcript]"));
    });

    await step(`C 没取全 ${w}`, async () => {
      await open(sidC, w);
      const card = page.locator("[data-card]").first();
      const src = card.locator("[data-card-sources]");
      const cls = await src.getAttribute("class");
      if (!/text-warn-fg/.test(cls)) throw new Error("没取全时出处行没变提醒色");
      const ft = await card.locator("footer").innerText();
      if (!/没取全/.test(ft) || !/只取到 [\d,]+ 条/.test(ft)) throw new Error("出处行没写明取到多少：" + ft);
      await card.scrollIntoViewIfNeeded();
      await geom(`C 收起 ${w}`);
      await shot(`C-没取全-收起-${w}`);
      await toggle(card).click();
      await geom(`C 展开 ${w}`);
      await shot(`C-没取全-展开-${w}`, card);
    });
  }

  for (const w of [1280, 420])
    await step(`D 按记录认出 · 改里取同名几件 ${w}`, async () => {
      await open(sidD, w);
      const block = page.locator("[data-assumptions]");
      await block.waitFor({ timeout: 10000 });
      await block.locator("[data-assumption]", { hasText: "主推的是" }).locator("button[aria-expanded]").click();
      await block.getByRole("radio", { name: /boots-reginapro-blackrubyred · 在售 · 1,341 件/ }).waitFor({ timeout: 15000 });
      const opts = await block.getByRole("radio").allInnerTexts();
      if (opts.some((o) => /\b9\d{3}\b|现在/.test(o))) throw new Error("选项露了编号或残词：" + opts.join(" | "));
      const card = page.locator("[data-card]").first();
      await toggle(card).click();
      const pt = await card.locator("[data-card-explain]").innerText();
      if (!pt.includes("boots-reginapro-black")) throw new Error("范围里看不出是哪件：" + pt.slice(0, 300));
      await geom(`D ${w}`);
      await block.scrollIntoViewIfNeeded();
      await shot(`D-按记录认出-改里同名几件-${w}`);
    });

  for (const w of [1280, 420])
    await step(`E 有日子没取到 ${w}`, async () => {
      await open(sidE, w);
      const card = page.locator("[data-card]").first();
      const cls = await card.locator("[data-card-sources]").getAttribute("class");
      if (!/text-warn-fg/.test(cls)) throw new Error("有日子没取到时出处行没变提醒色");
      await toggle(card).click();
      const pt = (await card.locator("[data-card-explain]").innerText()).replace(/[\u00a0\u2060\u202f]/g, " ");
      if (!/(只取到一部分|没取到)，没给数/.test(pt)) throw new Error("「数据」一行没写哪几天没给数：" + pt.slice(0, 400));
      // 结果行与图表：没给数的日子写字，不是 0 / 空白
      const zeros = await card.locator("[data-card-explain] td[data-row-gap]").count();
      if (w === 1280) {
        const gapRows = await card.locator("[data-card-explain] tr:has(td[data-row-gap])").allInnerTexts();
        if (gapRows.some((r) => /(^|\s)—(\s|$)/.test(r))) throw new Error("没给数的日子分子、分母列写了「—」：" + gapRows.find((r) => /—/.test(r)));
      }
      const cap = await card.locator("[data-card-gaps]").innerText().catch(() => "");
      if (!/(只取到一部分|没取到)，没给数/.test(cap)) throw new Error("卡片正文下面没写哪几天没给数");
      notes.push(`E ${w}：结果行里标出 ${zeros} 个没给数的日子；卡片下写「${cap.trim()}」`);
      await geom(`E ${w}`);
      await card.scrollIntoViewIfNeeded();
      await shot(`E-有日子没取到-${w}`, card);
    });

  for (const w of [1280, 420])
    await step(`F 上周和本周两次计算 ${w}`, async () => {
      await open(sidF, w);
      const block = page.locator("[data-assumptions]");
      await block.waitFor({ timeout: 10000 });
      const items = await block.locator("[data-assumption]").allInnerTexts();
      const times = items.filter((x) => /时间范围/.test(x));
      if (times.length !== 2 || !times.some((x) => /本周/.test(x)) || !times.some((x) => /上周/.test(x))) throw new Error("选择块里没有本周、上周两条：" + items.join(" | "));
      await geom(`F ${w}`);
      await block.scrollIntoViewIfNeeded();
      await shot(`F-上周和本周-${w}`);
    });

  for (const w of [1280, 420])
    await step(`G 名称含的筛选 ${w}`, async () => {
      await open(sidG, w);
      const card = page.locator("[data-card]").first();
      await toggle(card).click();
      const pt = (await card.locator("[data-card-explain]").innerText()).replace(/[\u00a0\u2060\u202f]/g, " ");
      if (!/只算商品名称含「Regina Pro」/.test(pt) || /contains/.test(pt)) throw new Error("范围里的筛选没写成业务话：" + pt.slice(0, 300));
      const rows = await card.locator("[data-card-explain-rows] tbody td:first-child").allInnerTexts();
      const dup = rows.filter((r) => r.split(" · ").length > 1);
      if (dup.length) throw new Error("分组名重复写了同一件：" + dup[0]);
      await geom(`G ${w}`);
      await card.scrollIntoViewIfNeeded();
      await shot(`G-名称含-${w}`, card);
    });

  await step("B 改时间范围 → 按这个重算", async () => {
    await open(sidB, 1280);
    const block = page.locator("[data-assumptions]");
    const edit = block.locator("[data-assumption]", { hasText: "时间范围" }).locator("button[aria-expanded]");
    await edit.focus();
    await page.keyboard.press("Enter");
    if ((await edit.getAttribute("aria-expanded")) !== "true") throw new Error("「改」没展开");
    // 方向键：最近 7 天（现在）→ 最近 14 天 → 最近 30 天
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    const checked = await block.getByRole("radio", { checked: true }).innerText();
    if (!/最近 30 天/.test(checked)) throw new Error("方向键没选到最近 30 天：" + checked);
    await geom("B 改 1280");
    await shot("B-改时间范围-1280", block);
    await block.getByRole("button", { name: "按这个重算" }).click();
    await page.getByText("把时间范围换成「最近 30 天」，按这个重算").first().waitFor({ timeout: 15000 });
    await waitIdle(sidB);
    await sleep(800);
    const n = await page.locator("[data-card]").count();
    if (n < 2) throw new Error("重算后没有新的卡片");
    notes.push("改时间范围后发出「把时间范围换成「最近 30 天」，按这个重算」，又出了一张卡片");
    await shot("B-改后重算-1280");
  });

  for (const [lang, word, rowsWord] of [
    ["en", "How it's calculated", "Show all 7 rows"],
    ["ja", "計算方法", "全 7 行を表示"],
  ]) {
    await step(`B ${lang}`, async () => {
      await setLang(lang);
      const sid = await ask("最近 7 天每天的 ROAS 怎么样？");
      for (const w of [1280, 420]) {
        await open(sid, w);
        const card = page.locator("[data-card]").first();
        if ((await toggle(card).innerText()).trim() !== word) throw new Error(`${lang} 开关文字不对：${await toggle(card).innerText()}`);
        await toggle(card).click();
        const pt = (await card.locator("[data-card-explain]").innerText()).replace(/[\u00a0\u2060\u202f]/g, " ").replace(/ +/g, " ");
        if (!pt.includes(rowsWord)) throw new Error(`${lang} 展开区缺「${rowsWord}」`);
        const block = await page.locator("[data-assumptions]").innerText();
        if (lang === "en" && /[一-鿿]/.test(block.replace(/ROAS（[^）]*）|平台口径|最近 7 天/g, ""))) notes.push(`en 选择块里有中文（本体数据原样）：${block.slice(0, 120)}`);
        await geom(`B ${lang} ${w}`);
        await card.scrollIntoViewIfNeeded();
        await shot(`B-${lang}-展开-${w}`);
      }
    });
  }
  await setLang("zh");
} finally {
  await browser?.close();
  server.kill();
  await model.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(join(out, "result.json"), JSON.stringify({ errors, notes, shots }, null, 2));
console.log(`截图 ${shots.length} 张：${out}`);
for (const n of notes) console.log("· " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  ✗ " + e);
  process.exit(1);
}
console.log("没有问题");
