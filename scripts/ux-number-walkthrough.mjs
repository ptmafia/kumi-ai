// 数字一致走查（feat/ux-number-consistency，静态稿 kumi-mockups/ux-north-star.html §2、调研报告 §5 ②）：
// 生产构建 + 随机端口 + 临时数据目录 + 假 Ptengine MCP（不经过本体）+ 脚本化假模型，重演 10b 那一屏：
//   1. 指标卡「完成下单率」引用了人数字段 → show_card 当场退回；改引用比率字段、不写单位 → 按字段语义显示成百分比；
//      「平均会话时长」单位写毫秒 → 显示「几分几秒」；
//   2. 近 7 天表格按日期分组、下标错一位 → 退回；改对后「跳出率」列写成数字 → 按字段语义显示成百分比；
//   3. 正文写「跳出率 0.xxxx」「完成下单率 0.xxxx」（和卡片同一个数、写法不同）→ 运行保护补一轮重写，重写后写百分比；
// 1280×800 与 420×860 下截图并量几何（页面 / 正文列不横向滚动、卡片在正文列内、文字不被裁掉），英文、日文各截一张 1280。
// 用法：npm run build && node --import tsx scripts/ux-number-walkthrough.mjs（环境变量：CHROME_PATH、UX_NUM_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePtengine, seedPtRows } from "../tests/helpers/fake-ptengine-mcp.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.UX_NUM_WALK_OUT || join("/tmp/kumi-ux-number-walk", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假 Ptengine：最近 14 天 ---------------------------------------------------------------------------
const pt = await startFakePtengine();
const from = new Date(Date.parse(pt.today ?? new Date().toISOString().slice(0, 10)) - 13 * 86_400_000).toISOString().slice(0, 10);
seedPtRows(pt, from, 14);
// 完成下单（checkout_completed）：每天按活跃用户的 1% 左右
for (const r of pt.rows) r.goals = { ...(r.goals ?? {}), "goal-buy-1": Math.max(1, Math.round((r.base ?? r.users) * 0.012)) };

// ---- 假模型：按 10b 那一屏的做法（先引用错、被退回后改对） ---------------------------------------------
const model = await startScriptedModel();
const jsonOf = (s) => JSON.parse(String(s).slice(String(s).indexOf("{"), String(s).lastIndexOf("}") + 1));
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
const toolNamed = (i, re) => (i.toolDefs ?? []).find((d) => re.test(String(d.function?.description ?? "")))?.function?.name;
let stage = 0;
model.setScript("ux-number-walk", (i) => {
  const run = toolNamed(i, /Execute a Ptengine analytics query/);
  if (!run) return { text: "网站表现" };
  const q = i.lastUser;
  // 运行保护的重写提醒（正文和指标卡写法不一致）：照卡片写百分比、分秒
  if (/指标和卡片上的不一致|differ from the card|カードと一致していません/.test(q)) {
    const lang = /differ from the card/.test(q) ? "en" : /カード/.test(q) ? "ja" : "zh";
    return { text: lang === "en" ? "Today so far: bounce rate is in the card's percentage, conversion rate likewise; traffic is still building up." : lang === "ja" ? "今日はここまで、直帰率・購入完了率ともカードのとおりです。" : `今天到目前，跳出率 ${pctOf(stats.bounce)}、完成下单率 ${pctOf(stats.buy)}，平均会话时长约 1 分钟，流量还在累积。` };
  }
  const res = i.toolResults;
  const n = res.length;
  if (n === 0) return call("rq_today", run, { queryType: "traffic_insight", profileId: "pt_demo01", params: { timeRange: "today", conversions: ["goal-lead-1", "goal-buy-1"] }, question: q });
  if (n === 1) return call("rq_7d", run, { queryType: "traffic_insight", profileId: "pt_demo01", params: { timeRange: "last_7_days", dimension: "date" }, question: q });
  const today = jsonOf(res[0].content);
  stats = { bounce: Number(today.rows[0][2]), buy: Number(today.rows[0][16]) };
  const kpi = (buyIdx, buyUnit) => ({
    type: "kpi",
    title: "今日网站表现",
    data: {
      items: [
        { label: "会话数", value: { $ref: "rq_today#/rows/0/0" }, unit: "次" },
        { label: "独立用户", value: { $ref: "rq_today#/rows/0/6" }, unit: "人" },
        { label: "跳出率", value: { $ref: "rq_today#/rows/0/2" } },
        { label: "平均会话时长", value: { $ref: "rq_today#/rows/0/3" }, unit: "毫秒" },
        { label: "完成下单率", value: { $ref: `rq_today#/rows/0/${buyIdx}` }, ...(buyUnit ? { unit: buyUnit } : {}) },
      ],
    },
    sources: [{ stepId: "rq_today", label: "全站指标 · 今日" }],
  });
  const table = (map) => ({
    type: "table",
    title: "近 7 天每日趋势",
    data: {
      columns: [
        { key: "date", label: "日期", type: "date" },
        { key: "sessions", label: "会话数", type: "number" },
        { key: "users", label: "独立用户", type: "number" },
        { key: "pv", label: "PV", type: "number" },
        { key: "bounce", label: "跳出率", type: "number" },
        { key: "pvps", label: "平均会话 PV", type: "number" },
      ],
      rows: { $ref: "rq_7d#/rows", map },
    },
    sources: [{ stepId: "rq_7d", label: "近 7 天逐日" }],
  });
  if (n === 2) return call("card_kpi_bad", "show_card", kpi(15, "percent"));
  if (n === 3) return call("card_kpi", "show_card", kpi(16));
  if (n === 4) return call("card_table_bad", "show_card", table({ date: "/0", sessions: "/1", bounce: "/2", pvps: "/4", users: "/6", pv: "/7" }));
  if (n === 5) return call("card_table", "show_card", table({ date: "/0", sessions: "/1", bounce: "/3", pvps: "/5", users: "/7", pv: "/8" }));
  return { text: `今天到目前流量还在累积；跳出率 ${stats.bounce.toFixed(4)}，完成下单率 ${stats.buy}，都在近 7 天的正常区间。` };
});
let stats = { bounce: 0, buy: 0 };
const pctOf = (r) => `${(r * 100).toFixed(r * 100 < 10 ? 2 : 1)}%`;

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-uxnum-"));
const EMAIL = "owner@example.com";
const PASSWORD = "ux-number-walk-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ux-number-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_PT_URL: pt.url } });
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
const ask = async (input) => {
  const s = await api("POST", "/sessions", { agentId: setup.agentId });
  const r = await api("POST", `/sessions/${s.id}/runs`, { input });
  for (let k = 0; k < 480; k++) {
    const run = await api("GET", `/runs/${r.runId}`);
    if (!["queued", "running", "awaiting_approval"].includes(run.status)) break;
    await sleep(250);
  }
  return s.id;
};

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  const sid = await ask("今天网站表现怎么样？");
  const msgs = (await api("GET", `/sessions/${sid}`)).messages ?? [];
  const results = msgs.filter((m) => m.role === "toolResult").map((m) => ({ id: m.data?.toolCallId, error: !!m.data?.isError, text: (m.data?.content ?? []).map((b) => b.text ?? "").join(""), details: m.data?.details }));
  const of = (id) => results.find((r) => r.id === id);
  if (!of("card_kpi_bad")?.error || !/引用的字段和列名/.test(of("card_kpi_bad")?.text ?? "")) errors.push("[1] 指标卡引用了人数字段却没被退回：" + (of("card_kpi_bad")?.text ?? "").slice(0, 200));
  else notes.push("[1] 退回：" + of("card_kpi_bad").text.split("\n").slice(0, 2).join(" / ").slice(0, 300));
  if (!of("card_table_bad")?.error) errors.push("[2] 下标错位的表格没被退回");
  else notes.push("[2] 退回：" + of("card_table_bad").text.split("\n").slice(1, 5).join(" / ").slice(0, 400));
  const kpiCard = of("card_kpi")?.details?.card;
  const items = kpiCard?.data?.items ?? [];
  if (items.find((x) => x.label === "跳出率")?.unit !== "percent") errors.push("[1] 跳出率没按字段语义补成百分比：" + JSON.stringify(items.find((x) => x.label === "跳出率")));
  if (items.find((x) => x.label === "完成下单率")?.unit !== "percent") errors.push("[1] 完成下单率没补成百分比");
  const tableCard = of("card_table")?.details?.card;
  if (tableCard?.data?.columns?.find((c) => c.key === "bounce")?.type !== "percent") errors.push("[2] 表格跳出率列没补成百分比");
  const users = msgs.filter((m) => m.role === "user").map((m) => (typeof m.data?.content === "string" ? m.data.content : (m.data?.content ?? []).map((b) => b.text ?? "").join("")));
  const answer = msgs.filter((m) => m.role === "assistant").map((m) => (m.data?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("")).filter(Boolean).at(-1) ?? "";
  if (!/%/.test(answer) || /0\.\d{4}/.test(answer)) errors.push("[3] 重写后的回答仍不是百分比：" + answer);
  notes.push(`[3] 最终回答：${answer}`);
  notes.push(`用户侧消息条数（含隐藏提醒，界面不显示）：${users.length}`);

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  await page.goto(base);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  const shoot = async (lang, w) => {
    await page.setViewportSize({ width: w, height: w === 420 ? 860 : 800 });
    await page.goto(base + "/");
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    await page.goto(`${base}/#/c/${sid}`);
    // 改了语言后整页重载（偶尔赶上前一次导航没结束：再来一次）
    await page.reload().catch(async () => {
      await sleep(500);
      await page.goto(`${base}/#/c/${sid}`);
      await page.reload();
    });
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await page.locator("[data-card]").first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(600);
    const g = await page.evaluate(geometry);
    for (const b of g) errors.push(`[${lang} ${w}] ${b}`);
    const text = await page.locator("[data-transcript]").innerText();
    const dur = { zh: /\d+ 分( \d+ 秒)?/, en: /\d+m( \d+s)?/, ja: /\d+分(\d+秒)?/ }[lang];
    if (!dur.test(text)) errors.push(`[${lang} ${w}] 没看到时长写成分秒`);
    if (/毫秒|\d{2,3},\d{3}(\.\d+)? ?ms/.test(text)) errors.push(`[${lang} ${w}] 仍有毫秒`);
    if (!/\d+(\.\d+)?\s?%/.test(text)) errors.push(`[${lang} ${w}] 没看到百分比`);
    // 指标卡（最后一张，被退回的那张不显示）与表格、正文各截一张
    const cards = page.locator("[data-card]");
    for (const [k, name] of [[0, "kpi"], [-1, "table"]]) {
      const el = k < 0 ? cards.last() : cards.first();
      await el.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      const f = join(out, `${String(shots.length + 1).padStart(2, "0")}-${lang}-${w}-${name}.png`);
      await page.screenshot({ path: f });
      shots.push(f);
    }
  };
  await shoot("zh", 1280);
  await shoot("zh", 420);
  await shoot("en", 1280);
  await shoot("ja", 1280);
} catch (e) {
  errors.push("[中断] " + (e?.stack ?? e));
} finally {
  await browser?.close();
  server.kill();
  await model.close?.();
  await pt.close?.();
}
writeFileSync(join(out, "report.json"), JSON.stringify({ errors, notes, shots }, null, 2));
console.log(notes.join("\n"));
console.log(errors.length ? `问题 ${errors.length}：\n` + errors.join("\n") : "没有问题");
console.log("截图：" + out);
process.exit(errors.length ? 1 : 0);
