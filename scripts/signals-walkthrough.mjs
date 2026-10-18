// 外部信号端到端走查（feat/ctx-signals）：生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）
// + 门槛种子（scripts/gate-walk-setup.ts + scripts/gate/seed.ts：DTC 公共本体、假 Meta 等）+ 假外部来源（tests/helpers/fake-signals.ts：
// Open-Meteo / date.nager.at / Google News RSS）+ 脚本模型。
//   1. 对话里「把东京的天气、日本的节假日和スニーカー相关的热点接进来」→ setup_external_signals 确认卡（会访问的外部来源、地区、关键词、每天几点）
//      → 在界面上点「接入」→ 公共本体有「外部事件」、建了每天采集的自动化、先采一次；
//   2. 测试钩子（scripts/automations-walk-due.ts）把「每天采集外部信号」调成现在到点 → 服务的定时任务真实触发 → 自动化会话里 collect_external_signals
//      不等确认、跑完；
//   3. 「上周东京地区活动为什么转化低？」→ compute_metric（附同期背景提示）→ find_context（背景信息的唯一入口；上周、东京）→ 回答引用「连续降雨」与当地节假日，带出处链接；
//   4. 确认卡与回答 1280 / 420 截图，量几何（横向溢出、出窗口、文字被裁）。
// 用法：先 npm run build，再 node --import tsx scripts/signals-walkthrough.mjs；截图放 WALK_OUT（默认 /tmp/kumi-signals）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakeSignals } from "../tests/helpers/fake-signals.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { resolvePeriod } from "../shared/ontology/time.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.WALK_OUT || "/tmp/kumi-signals";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const parseTool = (c) => JSON.parse(String(c).replace(/^\[step:[^\]]*\]\s*/, ""));

// 门槛工作空间的公共本体时区是 Asia/Shanghai：「上周」= 上一个自然周（周一到周日）
const TZ = "Asia/Shanghai";
const LAST_WEEK = resolvePeriod("last_week", TZ, Date.now(), { weekStart: "monday" });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
// 上周二到周五东京连续 4 天下雨（周四暴雨），上周三是公共节假日
const signals = await startFakeSignals({ today, rainStart: addDays(LAST_WEEK.from, 1), holiday: addDays(LAST_WEEK.from, 2), news: addDays(today, -2) });

const SETUP_ASK = "把东京的天气、日本的节假日和スニーカー相关的热点接进来";
const WHY_ASK = "上周东京地区活动为什么转化低？";
const SETUP_ARGS = { sources: ["weather", "holidays", "news"], regions: [{ name: "东京", userQuote: "东京" }], keywords: ["スニーカー"], time: "07:30" };
const seen = { setup: null, collect: null, metric: null, found: null, collectTools: [] };
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (!i.tools.length) return { text: i.lastUser.includes("东京") ? "外部信号" : "会话" };
  const n = i.toolResults.length;
  // 自动化到点：采集（无人值守，不等确认）
  if (/定时自动化/.test(i.lastUser)) {
    if (n === 0) {
      seen.collectTools = i.tools;
      return { calls: [{ id: "auto_collect", name: "collect_external_signals", args: {} }] };
    }
    seen.collect = parseTool(i.toolResults[0].content);
    const rain = seen.collect.events.find((e) => /连续/.test(e.title));
    return { text: rain ? `今天采到：${rain.title}（[出处](${rain.source.url})）。` : "今天没有新的外部情况。" };
  }
  if (i.lastUser.includes("接进来")) {
    if (n === 0) return { text: "好的，我来接入外部信号。", calls: [{ id: "setup1", name: "setup_external_signals", args: SETUP_ARGS }] };
    seen.setup = parseTool(i.toolResults[0].content);
    return { text: `接好了：每天 ${seen.setup.automation?.time ?? "07:30"} 自动采集东京的天气、日本的节假日和スニーカー相关的新闻。` };
  }
  if (i.lastUser.includes("为什么转化低")) {
    if (n === 0) return { calls: [{ id: "m1", name: "compute_metric", args: { metric: "ctr", period: { from: LAST_WEEK.from, to: LAST_WEEK.to } } }] };
    if (n === 1) {
      seen.metric = i.toolResults[0].content;
      return { calls: [{ id: "f1", name: "find_context", args: { period: { from: LAST_WEEK.from, to: LAST_WEEK.to }, region: "东京", keywords: ["スニーカー"] } }] };
    }
    seen.found = parseTool(i.toolResults[1].content);
    const lines = seen.found.entries.filter((h) => h.kind === "signal").slice(0, 4).map((h) => `- ${h.time.from}${h.time.to !== h.time.from ? ` 至 ${h.time.to}` : ""}：${h.title}（[${h.source?.name ?? "出处"}](${h.source?.url})）`);
    return { text: `上周东京的转化偏低，同期有这些外部情况，可能有关：\n\n${lines.join("\n")}\n\n以上来自外部来源，只作参考。` };
  }
  return { text: "好的。" };
});

const fake = await startGateFakePlatforms();
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";
const errors = [];
const shots = [];
const procs = [];
let browser;
const check = (cond, msg) => {
  if (!cond) errors.push(msg);
};
const geom = (sels) => {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  for (const sel of sels)
    for (const el of [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0)) {
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1) bad.push(`${sel} 出了窗口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`);
      for (const c of [el, ...el.querySelectorAll("*")]) {
        const cs = getComputedStyle(c);
        if (cs.display === "inline" || c.closest(".sr-only") || c.closest("svg") || c.closest("pre") || c.closest("[inert]")) continue;
        const hasText = [...c.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
        if (!hasText || c.clientWidth <= 1) continue;
        const titled = c.getAttribute("title") || c.closest("[title]");
        if (c.scrollWidth > c.clientWidth + 1 && !(cs.textOverflow === "ellipsis" && titled) && !(cs.overflowX === "auto" || cs.overflowX === "scroll")) bad.push(`${sel} 里的文字被裁：「${c.textContent.trim().slice(0, 24)}」`);
      }
    }
  return bad;
};

try {
  const dataDir = mkdtempSync(join(tmpdir(), "kumi-signals-walk-"));
  const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
  const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
  lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据（gate/seed）");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
    env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ...signals.env() }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push(proc);
  let logs = "";
  proc.stdout.on("data", (d) => (logs = (logs + d).slice(-40000)));
  proc.stderr.on("data", (d) => (logs = (logs + d).slice(-40000)));
  for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
  if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  if (login.status >= 400) throw new Error("登录失败：" + (await login.text()));
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const ws = prep.workspaceId;
  const api = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const poll = async (what, fn, ms = 90000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error(`等不到：${what}`);
      await sleep(500);
    }
  };

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const bctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await bctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  await bctx.addInitScript((w) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", "zh");
  }, ws);
  const page = await bctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  const shot = async (name) => {
    const file = join(out, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  const both = async (name, focus, sels) => {
    if (focus) await page.locator(focus).last().scrollIntoViewIfNeeded().catch(() => {});
    await shot(`${name}-1280`);
    for (const b of await page.evaluate(geom, sels)) errors.push(`[${name} 1280] ${b}`);
    await page.setViewportSize({ width: 420, height: 860 });
    await sleep(500);
    if (focus) await page.locator(focus).last().scrollIntoViewIfNeeded().catch(() => {});
    await shot(`${name}-420`);
    for (const b of await page.evaluate(geom, sels)) errors.push(`[${name} 420] ${b}`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await sleep(300);
  };
  const send = async (text) => {
    const s = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${s.id}`);
    const box = page.locator("[data-composer]");
    await box.waitFor({ timeout: 30000 });
    await box.fill(text);
    await page.keyboard.press("Enter");
    return s.id;
  };

  // ================= 1. 接入：确认卡 → 点「接入」
  await send(SETUP_ASK);
  await page.waitForSelector("[data-approval]", { timeout: 60000 });
  await sleep(600);
  const cardText = await page.locator("[data-approval]").last().innerText();
  const host = new URL(signals.url).host;
  check(cardText.includes("接入外部信号"), `[确认卡] 标题：${cardText.slice(0, 200)}`);
  check(cardText.includes(`会访问这些外部来源：${host}`), `[确认卡] 没写会访问的外部来源：${cardText.slice(0, 400)}`);
  check(/投放地区：东京/.test(cardText) && /关键词：スニーカー/.test(cardText) && /每天 07:30 自动采集/.test(cardText), `[确认卡] 地区 / 关键词 / 时间：${cardText.slice(0, 400)}`);
  check(!/setup_external_signals|external_signals|regions|keywords/.test(cardText), `[确认卡] 露了内部名：${cardText.slice(0, 400)}`);
  await both("1-接入确认卡", "[data-approval]", ["[data-approval]"]);
  // 键盘可达：主按钮能聚焦
  const confirm = page.locator("[data-approval]").last().getByRole("button", { name: /^接入/ }).first();
  await confirm.focus();
  check(await confirm.evaluate((b) => document.activeElement === b), "[确认卡] 「接入」按钮键盘聚焦不到");
  await page.keyboard.press("Enter");
  await page.waitForSelector("[data-work-state='done']", { timeout: 90000 });
  await poll("接入结果", async () => seen.setup);
  check(seen.setup.type.includes("已生效"), `[接入] 外部事件没生效：${seen.setup.type}`);
  check(seen.setup.regions?.[0]?.country === "JP", `[接入] 地区：${JSON.stringify(seen.setup.regions)}`);
  check(seen.setup.automation?.status === "created", `[接入] 自动化：${JSON.stringify(seen.setup.automation)}`);
  const first = seen.setup.firstCollection;
  check(first?.events?.some((e) => /东京连续 4 天降雨/.test(e.title)), `[接入] 第一次采集没有连续降雨：${JSON.stringify(first?.events?.map((e) => e.title))}`);
  check(first?.events?.some((e) => /スポーツの日/.test(e.title)), "[接入] 第一次采集没有节假日");
  const core = await api("GET", "/ontology/core");
  check((core.data?.published?.types ?? []).some((t) => t.name === "external_event"), "[接入] 公共本体已发布的定义里没有「外部事件」");

  // ================= 2. 自动化到点（测试钩子）
  const autoId = seen.setup.automation.id;
  const due = lastJson(await runChild(["--import", "tsx", "scripts/automations-walk-due.ts"], { ...baseEnv, WALK_WORKSPACE: ws, WALK_AUTOMATION: autoId }), "调成到点（automations-walk-due）");
  check(due.ok, "测试钩子把任务调成现在到点");
  const detail = await poll("自动化运行完成", async () => {
    const d = await api("GET", `/automations/${autoId}`);
    const r = d.runs?.[0];
    return r && ["done", "failed"].includes(r.status) ? d : null;
  }, 120000);
  check(detail.runs[0].status === "done", `[自动化] 没跑完：${JSON.stringify(detail.runs[0])}`);
  check(seen.collectTools.includes("collect_external_signals") && !seen.collectTools.includes("setup_external_signals"), `[自动化] 工具：${seen.collectTools.join(",")}`);
  check(seen.collect && seen.collect.written.failed === 0 && seen.collect.written.inserted === 0, `[自动化] 采集结果（应去重、不失败）：${JSON.stringify(seen.collect?.written)}`);
  check(/连续/.test(detail.runs[0].summary ?? ""), `[自动化] 运行摘要：${detail.runs[0].summary}`);

  // ================= 3. 问「为什么」
  await send(WHY_ASK);
  await page.waitForSelector("[data-work-state='done']", { timeout: 90000 });
  await page.waitForSelector("[data-message-actions='true']", { timeout: 20000 });
  await sleep(800);
  check(seen.found && seen.found.entries?.some((h) => h.kind === "signal"), `[为什么] 没查到背景信息：${JSON.stringify(seen.found)}`);
  const rain = seen.found?.entries?.find((h) => /连续/.test(h.title));
  const holiday = seen.found?.entries?.find((h) => h.fields?.kind === "holiday");
  check(rain && rain.why?.includes("object") && rain.source?.url?.startsWith(signals.url), `[为什么] 连续降雨：${JSON.stringify(rain)}`);
  check(holiday && /スポーツの日/.test(holiday.title), `[为什么] 节假日：${JSON.stringify(holiday)}`);
  check(/不是指令/.test(seen.found?.untrusted ?? ""), "[为什么] 结果没标外部内容");
  if (seen.metric && !/口径|哪个/.test(seen.metric)) check(/同期（.*）有背景信息/.test(seen.metric), `[为什么] compute_metric 没附同期背景提示：${String(seen.metric).slice(0, 400)}`);
  const answer = await page.locator(".prose-chat").last().innerText();
  check(/东京连续 4 天降雨/.test(answer) && /スポーツの日/.test(answer), `[为什么] 回答没引用连续降雨与节假日：${answer.slice(0, 400)}`);
  const links = await page.locator(".prose-chat").last().locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  check(links.some((h) => h && h.startsWith(signals.url)), `[为什么] 回答里没有出处链接：${links.join(", ")}`);
  await both("2-为什么转化低-回答", ".prose-chat", [".prose-chat", "[data-work-card]"]);
  // 外部来源的请求里没有任何凭据
  check(signals.calls.every((c) => !/key|token|secret/i.test(JSON.stringify(c.query))), "[安全] 外部来源请求里带了像凭据的参数");
} finally {
  for (const p of procs) p.kill();
  await browser?.close();
  await model.close();
  await signals.close();
  await fake.close?.();
}
writeFileSync(join(out, "shots.txt"), shots.join("\n"));
if (errors.length) {
  console.error("走查发现问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`走查通过，截图在 ${out}`);
