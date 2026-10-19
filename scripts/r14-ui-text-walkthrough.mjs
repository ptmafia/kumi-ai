// 验收前真实复测 r14 界面类 P1 的走查（docs/product-review/r14-ui-text）：生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1
// + 假 Shopify / Meta + 脚本化假模型，演示空间 v9 公共本体（准备同 scripts/trust-explain-setup.ts）。
//   A. 「上周 ROAS 最差的 3 个广告活动」：表格 名次 / 广告活动 / 花费（模型标 priority 1）/ 转化价值 / ROAS——390 宽要看得到 ROAS；同名活动带后缀；
//   B. 「上周和上上周每天的花费和 ROAS」：两期逐日对比——390 宽至少留一对「上上周花费 / 上周花费」；
//   C. 「上个月转化怎么样」：KPI 两项，转化价值那次取数平台慢、没取全——不显示涨跌方向，写中性提示；花费取全了照常；
//   D. 英文界面问同一句「最差 3 个」，模型列名照抄了本体中文「花费」：卡片上写界面语言的叫法，同名后缀是英文。
// 每个在 1440×900 与 390×844 下截卡片，并量几何（正文列 / 卡片不横向溢出、表格不出卡片、表头文字不被裁、被问到的列在可见列里）。
// 注：390 宽下表格 scrollWidth 比 clientWidth 多 4px（「更多」按钮），main 上同样，不在这次范围里，只查表格没出卡片。
// 用法：npm run build && node --import tsx scripts/r14-ui-text-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、R14_WALK_OUT（默认 docs/product-review/r14-ui-text/shots）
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
const out = process.env.R14_WALK_OUT || "docs/product-review/r14-ui-text/shots";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假平台：Meta 最近 75 天、8 个活动（其中 3 个同名、状态也一样）；Shopify 只要有就行 -------------------------
const fake = await startFakePlatforms();
const ymd = (d) => d.toISOString().slice(0, 10);
const CAMPAIGNS = [
  { id: "23850000001", name: "【zt】【销量-图文】【fiona】【boots】【商详】", roas: 0.3 },
  { id: "23850000002", name: "【YJ】【销量-合创】【cecily】【flats】【多落地页】", roas: 0.31 },
  { id: "23850000003", name: "【zt】【大组】", roas: 0.42 },
  { id: "23850000004", name: "【zt】【大组】", roas: 2.6 },
  { id: "23850000005", name: "【zt】【大组】", roas: 3.1 },
  { id: "23850000006", name: "秋冬新品种草", roas: 2.2 },
  { id: "23850000007", name: "品牌词搜索", roas: 4.1 },
  { id: "23850000008", name: "老客召回", roas: 1.9 },
];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((c) => ({ id: c.id, name: c.name, status: "ACTIVE" })));
fake.meta.insights.splice(0, Infinity);
for (let back = 75; back >= 0; back--) {
  const date = ymd(new Date(Date.now() + 8 * 3600_000 - back * 86_400_000));
  CAMPAIGNS.forEach((c, i) => {
    const spend = 300 + ((back * 37 + i * 131) % 700);
    fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: date, spend: String(spend), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: String(Math.round(spend * c.roas * (0.9 + ((back + i) % 5) / 20) * 100) / 100) }] });
  });
}

// ---- 脚本化模型 ------------------------------------------------------------------------------------------
const model = await startScriptedModel();
const jsonOf = (s) => JSON.parse(String(s).slice(String(s).indexOf("{")));
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
const shift = (iso, days) => ymd(new Date(Date.parse(iso + "T00:00:00Z") + days * 86_400_000));
const WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const worstCard = (labels) => ({
  type: "table",
  title: labels.title,
  data: {
    columns: [
      { key: "rank", label: labels.rank, type: "number" },
      { key: "name", label: labels.name, type: "text" },
      { key: "spend", label: "花费", type: "currency", priority: 1 },
      { key: "value", label: labels.value, type: "currency" },
      { key: "roas", label: "ROAS", type: "number", priority: 1 },
    ],
    rows: { $ref: "c_rank#/rows", map: { rank: "/rank", name: "/group/campaign/title", spend: "/denominator", value: "/numerator", roas: "/value" } },
  },
  sources: [{ stepId: "c_rank" }],
});
model.setScript("trust-walk", (i) => {
  if (!i.tools.includes("compute_metric")) return { text: "投放" };
  const q = i.lastUser;
  const n = i.toolResults.length;
  if (/最差|worst/i.test(q)) {
    const en = /worst/i.test(q);
    if (n === 0) return call("c_rank", "compute_metric", { metric: "platform_roas", period: "last_week", groupBy: ["campaign"], order: "asc", limit: 3 });
    if (n === 1) return call("c_card", "show_card", worstCard(en ? { title: "Worst 3 campaigns by ROAS last week", rank: "Rank", name: "Campaign", value: "Conv. value" } : { title: "上周 ROAS 最差的 3 个广告活动", rank: "名次", name: "广告活动", value: "转化价值" }));
    return { text: en ? "These are the 3 campaigns with the lowest ROAS last week." : "上周 ROAS 最差的是这 3 个。" };
  }
  if (/上上周/.test(q)) {
    if (n === 0) return call("c_s2", "compute_metric", { metric: "spend", period: "last_week", groupBy: ["date"], grain: "day" });
    const lw = jsonOf(i.toolResults[0].content).period;
    const prev = { from: shift(lw.from, -7), to: shift(lw.to, -7) };
    if (n === 1) return call("c_s1", "compute_metric", { metric: "spend", period: prev, groupBy: ["date"], grain: "day" });
    if (n === 2) return call("c_o2", "compute_metric", { metric: "platform_roas", period: "last_week", groupBy: ["date"], grain: "day" });
    if (n === 3) return call("c_o1", "compute_metric", { metric: "platform_roas", period: prev, groupBy: ["date"], grain: "day" });
    if (n === 4)
      return call("c_card", "show_card", {
        type: "table",
        title: "上周与上上周每日花费与 ROAS",
        data: {
          columns: [
            { key: "wd", label: "星期", type: "text" },
            { key: "s1", label: "上上周花费", type: "currency" },
            { key: "s2", label: "上周花费", type: "currency" },
            { key: "o1", label: "上上周 ROAS", type: "number" },
            { key: "o2", label: "上周 ROAS", type: "number" },
          ],
          rows: WEEK.map((wd, k) => ({ wd, s1: { $ref: `c_s1#/rows/${k}/value` }, s2: { $ref: `c_s2#/rows/${k}/value` }, o1: { $ref: `c_o1#/rows/${k}/value` }, o2: { $ref: `c_o2#/rows/${k}/value` } })),
        },
        sources: [{ stepId: "c_s1" }, { stepId: "c_s2" }, { stepId: "c_o1" }, { stepId: "c_o2" }],
      });
    return { text: "上周每天的花费都比上上周低一些。" };
  }
  if (/上个月/.test(q)) {
    if (n === 0) return call("c_sp", "compute_metric", { metric: "spend", period: "last_month", compare: "previous_period" });
    // 第二次取数时 Meta 每两次调用有一次慢 4 秒、时限 3 秒：只取到一部分
    if (n === 1) {
      let k = 0;
      fake.delayFn.meta = (c) => (/\/insights/.test(String(c.path ?? "")) && k++ % 2 === 1 ? 4000 : 0);
      return call("c_cv", "compute_metric", { metric: "platform_conversion_value", period: "last_month", compare: "previous_period" });
    }
    if (n === 2) {
      fake.delayFn.meta = () => 0;
      return call("c_card", "show_card", {
        type: "kpi",
        title: "上个月转化表现",
        data: {
          items: [
            { label: "花费", value: { $ref: "c_sp#/total/value" }, compare: { value: { $ref: "c_sp#/previous/total/value" }, label: "前一个月" }, goodWhen: "down" },
            { label: "转化价值", value: { $ref: "c_cv#/total/value" }, compare: { value: { $ref: "c_cv#/previous/total/value" }, label: "前一个月" }, goodWhen: "up" },
          ],
        },
        sources: [{ stepId: "c_sp" }, { stepId: "c_cv" }],
      });
    }
    return { text: "上个月花费和前一个月差不多；转化价值这次没取全，先不比涨跌。" };
  }
  return { text: "好" };
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-r14walk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "r14-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_SLOW_TIMEOUT_MS: "3000", ONTOLOGY_LIVE_CACHE_TTL_MS: "0" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/trust-explain-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount, WALK_REGINA: "[Regina Pro] ブーツ" } });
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
const api = async (method, path, body, headers = {}) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: `${cookieName}=${cookieValue}`, "x-workspace-id": setup.workspaceId, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
const ask = async (input, locale = "zh") => {
  const s = await api("POST", "/sessions", { agentId: setup.agentId });
  const r = await api("POST", `/sessions/${s.id}/runs`, { input }, { "x-locale": locale });
  for (let k = 0; k < 480; k++) {
    const run = await api("GET", `/runs/${r.runId}`);
    if (!["queued", "running", "awaiting_approval"].includes(run.status)) break;
    await sleep(250);
  }
  for (let k = 0; k < 360; k++) {
    if (!(await api("GET", `/sessions/${s.id}`)).activeRun) break;
    await sleep(250);
  }
  return s.id;
};

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  await api("PATCH", "/auth/locale", { locale: "zh" });
  const sidA = await ask("上周 ROAS 最差的 3 个广告活动");
  const sidB = await ask("用一张表对比：上周和上上周每天的花费和 ROAS");
  const sidC = await ask("上个月转化怎么样");
  {
    const msgs = (await api("GET", `/sessions/${sidC}`)).messages ?? [];
    for (const id of ["c_sp", "c_cv"]) {
      const res = msgs.find((m) => m.role === "toolResult" && m.data?.toolCallId === id);
      const text = (res?.data?.content ?? []).map((b) => b.text ?? "").join("");
      const v = text.includes("{") ? JSON.parse(text.slice(text.indexOf("{"))) : null;
      notes.push(`C 取数 ${id}：truncated=${v?.truncated} coverage=${JSON.stringify(v?.coverage ?? null)} total=${JSON.stringify(v?.total ?? null)}`);
    }
    const card = msgs.find((m) => m.role === "toolResult" && m.data?.toolName === "show_card")?.data?.details?.card;
    notes.push(`C 卡片项：${JSON.stringify(card?.data?.items ?? null)}`);
  }
  await api("PATCH", "/auth/locale", { locale: "en" });
  const sidD = await ask("Worst 3 campaigns by ROAS last week", "en");
  await api("PATCH", "/auth/locale", { locale: "zh" });

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", deviceScaleFactor: 2 });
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
  const open = async (sid, w, h) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${base}/#/c/${sid}`);
    await page.reload();
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await page.locator("[data-card]").first().waitFor({ timeout: 20000 });
    await sleep(500);
  };
  const shot = async (name, el) => {
    const file = join(out, `${name}.png`);
    await el.screenshot({ path: file });
    shots.push(file);
  };
  /** 通用几何 + 卡片：表格不横向溢出、表头文字没被裁 */
  const geom = async (label) => {
    const bad = await page.evaluate(geometry);
    const mine = await page.evaluate(() => {
      const res = [];
      for (const card of document.querySelectorAll("[data-card]")) {
        const c = card.getBoundingClientRect();
        for (const t of card.querySelectorAll("table")) if (t.getBoundingClientRect().right > c.right + 1) res.push(`表格出了卡片 ${Math.round(t.getBoundingClientRect().right)}>${Math.round(c.right)}`);
        for (const th of card.querySelectorAll("th span:not(.sr-only)")) if (th.scrollWidth > th.clientWidth + 1) res.push(`表头「${th.textContent}」被裁`);
      }
      return res;
    });
    for (const x of [...bad, ...mine]) errors.push(`[${label}] ${x}`);
  };
  const headers = async (card) => (await card.locator("thead th").allInnerTexts()).map((x) => x.trim()).filter(Boolean);
  const step = async (name, fn) => {
    where = name;
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message ?? e).split("\n")[0]}`);
      await page.screenshot({ path: join(out, `fail-${name.replace(/\s+/g, "-")}.png`) }).catch(() => {});
    }
  };
  const sizes = [
    [1440, 900],
    [390, 844],
  ];
  await setLang("zh");
  for (const [w, h] of sizes) {
    await step(`A 最差 3 个 ${w}`, async () => {
      await open(sidA, w, h);
      const card = page.locator("[data-card]").first();
      const hs = await headers(card);
      if (!hs.includes("ROAS")) throw new Error(`看不到 ROAS 列：${hs.join(" | ")}`);
      if (!hs.includes("广告活动")) throw new Error(`看不到广告活动列：${hs.join(" | ")}`);
      const body = await card.innerText();
      if (!/【zt】【大组】（同名 · 第 \d 个）/.test(body)) throw new Error("同名活动没有中文后缀：" + body.slice(0, 300));
      notes.push(`A ${w}：表头 ${hs.join(" / ")}`);
      await card.scrollIntoViewIfNeeded();
      await geom(`A ${w}`);
      await shot(`A-worst3-${w}`, card);
    });
    await step(`B 两周对比 ${w}`, async () => {
      await open(sidB, w, h);
      const card = page.locator("[data-card]").first();
      const hs = await headers(card);
      if (!hs.includes("上上周花费") || !hs.includes("上周花费")) throw new Error(`没留一对花费列：${hs.join(" | ")}`);
      notes.push(`B ${w}：表头 ${hs.join(" / ")}`);
      await card.scrollIntoViewIfNeeded();
      await geom(`B ${w}`);
      await shot(`B-two-weeks-${w}`, card);
    });
    await step(`C 没取全的 KPI ${w}`, async () => {
      await open(sidC, w, h);
      const card = page.locator("[data-card]").first();
      const partial = card.locator("[data-kpi-partial]");
      if ((await partial.count()) !== 1) throw new Error(`应只有转化价值一项写中性提示，实际 ${await partial.count()}`);
      const items = await card.locator("li").allInnerTexts();
      const cv = items.find((x) => x.includes("转化价值")) ?? "";
      const sp = items.find((x) => x.includes("花费")) ?? "";
      if (/[+-]\d/.test(cv.replace(/对比[\s\S]*$/, ""))) throw new Error("没取全的转化价值还写了涨跌：" + cv);
      if (!/没取全，不比涨跌/.test(cv)) throw new Error("没写中性提示：" + cv);
      if (!/[+-]\d/.test(sp)) throw new Error("取全的花费没有涨跌：" + sp);
      if ((await card.locator("li .text-err-fg, li .text-ok-fg").count()) > 1) throw new Error("没取全的那项也上了颜色");
      notes.push(`C ${w}：${items.map((x) => x.replace(/\s+/g, " ")).join(" ‖ ")}`);
      await card.scrollIntoViewIfNeeded();
      await geom(`C ${w}`);
      await shot(`C-kpi-incomplete-${w}`, card);
    });
  }
  await setLang("en");
  for (const [w, h] of sizes)
    await step(`D 英文界面 ${w}`, async () => {
      await open(sidD, w, h);
      const card = page.locator("[data-card]").first();
      const hs = await headers(card);
      const body = await card.innerText();
      if (/花费|同名/.test(body)) throw new Error("英文界面卡片还有中文：" + body.slice(0, 400));
      if (!hs.includes("ROAS")) throw new Error(`看不到 ROAS 列：${hs.join(" | ")}`);
      if (w === 1440 && !hs.includes("Spend")) throw new Error(`列名没换成 Spend：${hs.join(" | ")}`);
      if (!/【zt】【大组】 \(same name · #\d\)/.test(body)) throw new Error("同名后缀不是英文：" + body.slice(0, 400));
      notes.push(`D ${w}：表头 ${hs.join(" / ")}`);
      await card.scrollIntoViewIfNeeded();
      await geom(`D ${w}`);
      await shot(`D-en-worst3-${w}`, card);
    });
} finally {
  await browser?.close();
  server.kill();
  await model.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
}
const summary = { shots: shots.map((s) => s.split("/").pop()), notes, errors };
writeFileSync(join(out, "walkthrough.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
process.exit(errors.length ? 1 : 0);
