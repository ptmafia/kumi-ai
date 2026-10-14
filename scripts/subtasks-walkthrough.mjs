// 临时子 Agent 走查（设计 docs/superpowers/specs/2026-10-15-temp-subagents-design.md，docs/ui-patterns.md「工作卡片 · 同时做几件事」）：
// 生产构建 + 随机端口 + KUMI_SKIP_DOTENV=1（walkthroughEnv）+ 门槛种子（gate-walk-setup + gate/seed）+ 脚本模型（每次回复前停 LATENCY 毫秒，模拟真实模型的一次请求）。
//   A. 「分别分析 Meta、Google、Shopify 上周表现再出总复盘」：并行（run_subtasks，3 件同时做，每件 3 次取数 + 交回）vs 串行（设置为不并行，Kumi 自己 9 次取数），比墙钟时间；
//      中英日三语各截 1280 / 420：进行中（「同时做 3 件事」展开、每件一行）、完成后·展开（每件的用时、点开一件看步骤与用量）。
//   B. 建场景本体时多来源取样：进入搭建 → 盘点来源 → 每个就绪的平台一件 sample_source（并行 vs 串行）。
//   C. 子任务里的写操作：两件各要暂停一个平台的广告，确认卡写「来自子任务 · X」，逐个确认；截 1280 / 420。
// 断言：键盘（Tab 到「同时做 3 件事」、Enter 展开、Tab 到第一件、Enter 展开它的步骤）；420 / 1280 下卡片与确认卡不出窗口、不横向滚动、文字不被裁。
// 用法：先构建，再 node --import tsx scripts/subtasks-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、CHROME_PATH、SUBTASKS_OUT（默认 /tmp/kumi-tempsub）、SUBTASKS_LATENCY（默认 1500）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.SUBTASKS_OUT || "/tmp/kumi-tempsub";
mkdirSync(out, { recursive: true });
const LAT = Number(process.env.SUBTASKS_LATENCY || 1500);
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

// ---------------------------------------------------------------- 脚本模型
const PLAT = {
  zh: [["Meta", "meta", "Meta 上周表现"], ["Google", "google_ads", "Google 上周表现"], ["Shopify", "shopify", "Shopify 上周表现"]],
  en: [["Meta", "meta", "Meta last week"], ["Google", "google_ads", "Google last week"], ["Shopify", "shopify", "Shopify last week"]],
  ja: [["Meta", "meta", "Meta 先週の成果"], ["Google", "google_ads", "Google 先週の成果"], ["Shopify", "shopify", "Shopify 先週の成果"]],
};
const ASK = {
  zh: "分别分析 Meta、Google、Shopify 上周表现再出总复盘",
  en: "Analyze last week's performance on Meta, Google and Shopify separately, then give me an overall recap",
  ja: "Meta、Google、Shopify の先週の成果をそれぞれ分析して、最後に全体の振り返りをまとめて",
};
const ANSWER = {
  zh: "上周三个平台整体是赚的：Meta 花费最高、回报稳定，Google 花费第二、回报略低，Shopify 订单与销售额和上一周持平。\n\n建议把 Google 里回报最低的两个活动预算挪给 Meta 的再营销活动。",
  en: "Overall the three platforms were profitable last week: Meta spent the most with steady returns, Google came second with slightly lower returns, and Shopify orders and sales were flat week over week.\n\nConsider moving budget from Google's two weakest campaigns to Meta retargeting.",
  ja: "先週は 3 つの媒体とも全体として黒字でした。Meta は費用が最も多く回収も安定、Google は費用 2 位で回収はやや低め、Shopify の注文と売上は前週並みでした。\n\nGoogle で回収の低い 2 つのキャンペーンの予算を Meta のリターゲティングに回すことを検討してください。",
};
const langOf = (text) => (/[ぁ-ゟ゠-ヿ]/.test(text) ? "ja" : /[一-鿿]/.test(text) ? "zh" : "en");
const isChild = (i) => /临时派出的子任务助手/.test(i.system);
const isKumi = (i) => !isChild(i) && /你是 Kumi/.test(i.system);
/** 一个平台的分析：先看口径，再算花费（和上一周比）、再算销售额 / ROAS */
const analysisCalls = (platform, k) => [
  { id: `d_${platform}_${k}`, name: "describe_ontology", args: { metric: "spend" } },
  { id: `s_${platform}_${k}`, name: "compute_metric", args: { metric: "spend", period: "last_week", filters: { platform }, compare: "previous_period" } },
  { id: `r_${platform}_${k}`, name: "compute_metric", args: { metric: platform === "shopify" ? "net_sales" : "platform_roas", period: "last_week", ...(platform === "shopify" ? {} : { filters: { platform } }) } },
];
let pauseTool = "";
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (!isChild(i) && !isKumi(i)) return { text: "上周投放复盘" };
  const n = i.toolResults.length;
  if (isChild(i)) {
    // 目标是子 conversation 的第一条用户消息（之后可能有运行保护的提醒）
    const first = i.messages.find((m) => m.role === "user");
    const goal = typeof first?.content === "string" ? first.content : (first?.content ?? []).map((b) => b?.text ?? "").join("");
    // C：子任务里的写操作
    if (/暂停/.test(goal)) return n ? { text: "已暂停这个平台上回报低于 1 的广告。", delayMs: LAT } : { calls: [{ id: "p_" + (/Meta/.test(goal) ? "meta" : "google"), name: pauseTool, args: { platform: /Meta/.test(goal) ? "meta" : "google_ads" } }], delayMs: LAT };
    // B：取样
    const sample = /sample_source：integration=(\S+) actions=(\S+)/.exec(goal);
    if (sample) {
      const todo = sample[2].split(",").find((a) => !i.messages.some((m) => m.role === "tool" && m.tool_call_id === "smp_" + a));
      return todo ? { calls: [{ id: "smp_" + todo, name: "sample_source", args: { integration: sample[1], action: todo } }], delayMs: LAT } : { text: "取到了样本：字段齐全，可以按数据包套用。", delayMs: LAT };
    }
    // A：分析——一次一步
    const platform = /Shopify/.test(goal) ? "shopify" : /Google/.test(goal) ? "google_ads" : "meta";
    const calls = analysisCalls(platform, "c");
    const next = calls.find((c) => !i.messages.some((m) => m.role === "tool" && m.tool_call_id === c.id));
    if (next) return { calls: [next], delayMs: LAT };
    return { text: `${{ meta: "Meta", google_ads: "Google", shopify: "Shopify" }[platform]} 上周整体平稳，花费和回报与上一周基本持平。`, delayMs: LAT };
  }
  // Kumi
  const lang = langOf(i.lastUser);
  const parallel = i.tools.includes("run_subtasks");
  if (/投放日报/.test(i.lastUser)) return buildScript(i, parallel);
  if (/暂停/.test(i.lastUser)) {
    if (!n) return { calls: [{ id: "c_title", name: "set_task_title", args: { doing: "正在处理两个平台的低效广告", done: "处理好了两个平台的低效广告" } }, { id: "c_pause", name: "run_subtasks", args: { tasks: [
      { title: "停 Meta 低效广告", goal: "暂停 Meta 上 ROAS 低于 1 的广告（上周）", tools: [pauseTool] },
      { title: "停 Google 低效广告", goal: "暂停 Google 上 ROAS 低于 1 的广告（上周）", tools: [pauseTool] },
    ] } }], delayMs: LAT };
    return { text: "两个平台的低效广告都处理好了。", delayMs: LAT };
  }
  const plats = PLAT[lang];
  if (parallel) {
    if (!n) return { calls: [{ id: "c_title", name: "set_task_title", args: { doing: { zh: "正在复盘三个平台上周的表现", en: "Reviewing last week on three platforms", ja: "3 媒体の先週の成果を振り返り中" }[lang], done: { zh: "复盘好了三个平台上周的表现", en: "Reviewed last week on three platforms", ja: "3 媒体の先週の成果を振り返りました" }[lang] } }, { id: "c_sub", name: "run_subtasks", args: { tasks: plats.map(([name, , title]) => ({ title, goal: `分析 ${name} 上周（上一个自然周）的表现：花费（和上一周比）、回报；${name === "Shopify" ? "Shopify 看销售额" : "按平台筛选"}`, tools: ["describe_ontology", "compute_metric"], output: "结论一句 + 三个要点" })) } }], delayMs: LAT };
    return { text: ANSWER[lang], delayMs: LAT };
  }
  // 串行：Kumi 自己一个平台一个平台做（每次一步）
  const all = plats.flatMap(([, platform], k) => analysisCalls(platform, k));
  const next = all.find((c) => !i.messages.some((m) => m.role === "tool" && m.tool_call_id === c.id));
  if (next === all[0]) return { calls: [{ id: "c_title", name: "set_task_title", args: { doing: "正在复盘三个平台上周的表现", done: "复盘好了三个平台上周的表现" } }, next], delayMs: LAT };
  if (next) return { calls: [next], delayMs: LAT };
  return { text: ANSWER[lang], delayMs: LAT };
});

/** B：进入搭建 → 盘点来源 → 每个就绪平台取样（并行一次交出去 / 串行一个个取）→ 小结 */
/** 第 3 步每个平台取两个关键读动作（账户 / 店铺 + 主数据） */
const ACTIONS = { meta: ["list_ad_accounts", "list_campaigns"], google_ads: ["list_accessible_customers", "search"], shopify: ["get_shop", "list_orders"] };
function buildScript(i, parallel) {
  const tools = i.messages.filter((m) => m.role === "tool");
  const called = (name) => i.messages.some((m) => m.role === "assistant" && (m.tool_calls ?? []).some((c) => c.function?.name === name));
  if (!called("start_build")) return { calls: [{ id: "b_start", name: "start_build", args: { kind: "ontology", name: "投放日报", layer: "scenario" } }], delayMs: LAT };
  if (!called("list_sources")) return { calls: [{ id: "b_list", name: "list_sources", args: {} }], delayMs: LAT };
  const listed = tools.find((m) => m.tool_call_id === "b_list");
  const c = listed?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => x?.text ?? "").join("\n") : "";
  let platforms = [];
  try {
    platforms = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).platforms ?? [];
  } catch {
    platforms = [];
  }
  const ready = platforms.filter((p) => p.ready && p.integration?.id && ACTIONS[p.platform]).map((p) => ({ platform: p.platform, id: p.integration.id }));
  if (!ready.length) return { text: "没有就绪的平台。" };
  if (parallel) {
    if (!called("run_subtasks")) return { calls: [{ id: "b_sub", name: "run_subtasks", args: { tasks: ready.map((r) => ({ title: `${{ meta: "Meta", google_ads: "Google Ads", shopify: "Shopify" }[r.platform]} 取样`, goal: `「投放日报」场景搭建第 3 步：用 sample_source：integration=${r.id} actions=${ACTIONS[r.platform].join(",")} 各取一页样本，交回字段画像要点`, tools: ["sample_source", "get_ontology"] })) } }], delayMs: LAT };
  } else {
    const next = ready.flatMap((r) => ACTIONS[r.platform].map((a) => ({ ...r, action: a }))).find((x) => !i.messages.some((m) => m.role === "tool" && m.tool_call_id === "smp_" + x.action));
    if (next) return { calls: [{ id: "smp_" + next.action, name: "sample_source", args: { integration: next.id, action: next.action } }], delayMs: LAT };
  }
  return { text: "三个平台都取过样了：字段齐全，下一步按数据包套用。", delayMs: LAT };
}

const fake = await startGateFakePlatforms();
// C 用的写工具：一个要确认的 HTTP 工具（记下被调了几次）
let pauseCalls = 0;
const pauseSrv = httpServer((req, res) => {
  req.resume();
  req.on("end", () => {
    pauseCalls++;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ paused: 2 }));
  });
});
await new Promise((r) => pauseSrv.listen(0, "127.0.0.1", r));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";

const errors = [];
const shots = [];
const timings = [];
const procs = [];
let browser;
const check = (cond, msg) => {
  if (!cond) errors.push(msg);
};
const geom = (sels) => {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  for (const sel of sels) {
    for (const el of [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0)) {
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1) bad.push(`${sel} 出了窗口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`);
      for (const c of [el, ...el.querySelectorAll("*")]) {
        const cs = getComputedStyle(c);
        if (cs.display === "inline" || c.closest(".sr-only") || c.closest("svg") || c.closest("[inert]")) continue;
        const hasText = [...c.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
        if (!hasText || c.clientWidth <= 1) continue;
        const titled = c.getAttribute("title") || c.closest("[title]");
        if (c.scrollWidth > c.clientWidth + 1 && !(cs.textOverflow === "ellipsis" && titled) && !(cs.overflowX === "auto" || cs.overflowX === "scroll")) bad.push(`${sel} 里的文字被裁：「${c.textContent.trim().slice(0, 24)}」${c.scrollWidth}>${c.clientWidth}`);
      }
    }
  }
  return bad;
};
const GEOM = ["[data-work-card]", "[data-approval]", "[data-message-actions='true']"];

try {
  const dataDir = mkdtempSync(join(tmpdir(), "kumi-subtasks-walk-"));
  const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
  const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
  lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据（gate/seed）");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
    env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", MAX_CONCURRENT_RUNS: "50", MAX_RUNS_PER_WORKSPACE: "50", KUMI_MEMORY_CONSOLIDATION: "off" }),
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
  const tool = await api("POST", "/resources", { kind: "tool", name: "暂停广告", data: { description: "暂停广告（写操作）", type: "http", url: `http://127.0.0.1:${pauseSrv.address().port}/pause`, method: "POST", schema: { type: "object", properties: { platform: { type: "string" } } }, headers: {}, approval: true, enabled: true } });
  pauseTool = "tool_" + String(tool.id).slice(-12);
  const setParallel = (n) => api("PUT", "/settings/assistant", { permissions: { limits: { parallelSubtasks: n } } });
  const waitRun = async (runId, ms = 180000) => {
    const t0 = Date.now();
    for (;;) {
      const r = await api("GET", `/runs/${runId}`);
      if (!["running", "awaiting_approval", "queued"].includes(r.status)) return r;
      if (Date.now() - t0 > ms) throw new Error("运行没结束：" + runId);
      await sleep(150);
    }
  };
  /** 发一条，等运行结束，量墙钟（发出到 run_finished） */
  const timed = async (label, input) => {
    const s = await api("POST", "/sessions", {});
    const t0 = Date.now();
    const r = await api("POST", `/sessions/${s.id}/runs`, { input });
    const done = await waitRun(r.runId);
    const ms = Date.now() - t0;
    timings.push({ label, ms, status: done.status, sessionId: s.id });
    check(done.status === "completed", `${label} 没完成：${done.status} ${done.error ?? ""}`);
    return { sessionId: s.id, runId: r.runId, ms };
  };

  // ---------------------------------------------------------------- 计时：并行 vs 串行
  await setParallel(4);
  const aPar = await timed("A 分析 · 并行", ASK.zh);
  const subRows = (await api("GET", `/sessions/${aPar.sessionId}`)).subRuns ?? [];
  check(subRows.length === 3 && subRows.every((x) => x.status === "completed"), `A 并行应有 3 个做完的子任务：${JSON.stringify(subRows.map((x) => [x.agentName, x.status]))}`);
  const bPar = await timed("B 取样 · 并行", "帮我搭一个「投放日报」场景本体，三个平台的数据都要");
  const bSubs = (await api("GET", `/sessions/${bPar.sessionId}`)).subRuns ?? [];
  check(bSubs.length >= 3 && bSubs.every((x) => x.status === "completed"), `B 并行应有 3 个做完的取样子任务：${JSON.stringify(bSubs.map((x) => [x.agentName, x.status, x.error]))}`);
  await setParallel(1);
  await timed("A 分析 · 串行（不并行）", ASK.zh);
  await timed("B 取样 · 串行（不并行）", "帮我搭一个「投放日报」场景本体，三个平台的数据都要");
  await setParallel(4);

  // ---------------------------------------------------------------- 界面：三语，进行中 / 完成后·展开
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (width, locale) => {
    await api("PATCH", "/auth/locale", { locale: locale.slice(0, 2) });
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(({ w, l }) => {
      localStorage.setItem("kumi-workspace", w);
      localStorage.setItem("kumi-locale", l);
    }, { w: ws, l: locale.slice(0, 2) });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${width} ${locale}] ${e}`));
    return { ctx, page };
  };
  const shot = async (page, name) => {
    const file = join(out, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  const geomCheck = async (page, tag) => {
    for (const b of await page.evaluate(geom, GEOM)) errors.push(`[${tag}] ${b}`);
  };
  const both = async (page, name, tag, focus) => {
    if (focus) await page.locator(focus).first().scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, `${name}-1280`);
    await geomCheck(page, `${tag} 1280`);
    await page.setViewportSize({ width: 420, height: 860 });
    await sleep(400);
    if (focus) await page.locator(focus).first().scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, `${name}-420`);
    await geomCheck(page, `${tag} 420`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await sleep(200);
  };

  for (const [lang, locale] of [["zh", "zh-CN"], ["en", "en-US"], ["ja", "ja-JP"]]) {
    const { ctx, page } = await open(1280, locale);
    const s = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${s.id}`);
    const box = page.locator("[data-composer]");
    await box.waitFor({ timeout: 30000 });
    await box.fill(ASK[lang]);
    await page.keyboard.press("Enter");
    // 进行中：「同时做 3 件事」默认展开，三件都有一行
    await page.waitForSelector("[data-work-subtasks='3']", { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll("[data-work-subtask]").length === 3, null, { timeout: 30000 });
    await sleep(LAT * 1.5);
    const rowsLive = await page.locator("[data-work-subtask]").allInnerTexts();
    check(rowsLive.length === 3, `[${lang}] 进行中应有 3 件：${rowsLive.length}`);
    check((await page.locator("[data-work-subtasks='3'] > button").first().getAttribute("aria-expanded")) === "true", `[${lang}] 进行中「同时做 3 件事」应默认展开`);
    await both(page, `A-${lang}-1-进行中`, `${lang} 进行中`, "[data-work-card]");
    // 完成后
    await page.waitForSelector("[data-work-state='done']", { timeout: 120000 });
    await page.waitForSelector("[data-message-actions='true']", { timeout: 20000 });
    await sleep(600);
    const card = page.locator("[data-work-card]").last();
    const toggle = card.locator("[data-work-toggle]");
    // 键盘：标题行 Enter 展开 → Tab 到「同时做 3 件事」→ Enter → Tab 到第一件 → Enter 看它的步骤与用量
    await toggle.focus();
    await page.keyboard.press("Enter");
    await sleep(300);
    check((await toggle.getAttribute("aria-expanded")) === "true", `[${lang}] Enter 没展开卡片`);
    let found = false;
    for (let k = 0; k < 8 && !found; k++) {
      await page.keyboard.press("Tab");
      found = await page.evaluate(() => !!document.activeElement?.closest("[data-work-subtasks]") && !document.activeElement?.closest("[data-work-subtask]"));
    }
    check(found, `[${lang}] Tab 到不了「同时做 3 件事」`);
    // 在做时默认展开过的，做完后保持原样；收着的话 Enter 展开
    if ((await page.evaluate(() => document.activeElement?.getAttribute("aria-expanded"))) !== "true") await page.keyboard.press("Enter");
    await sleep(300);
    check((await page.evaluate(() => document.activeElement?.getAttribute("aria-expanded"))) === "true", `[${lang}] 「同时做 3 件事」没展开`);
    check((await page.locator("[data-work-subtask]").count()) === 3, `[${lang}] 展开后应 3 件`);
    await page.keyboard.press("Tab");
    const onFirst = await page.evaluate(() => document.activeElement?.closest("[data-work-subtask]")?.getAttribute("data-work-subtask") ?? null);
    check(!!onFirst, `[${lang}] Tab 到不了第一件`);
    await page.keyboard.press("Enter");
    await sleep(300);
    check((await page.locator("[data-subtask-usage]").count()) >= 1, `[${lang}] 点开一件没看到用量`);
    check((await page.locator("[data-subtask-goal]").count()) >= 1, `[${lang}] 点开一件没看到它要做什么`);
    const doneTexts = await page.locator("[data-work-subtask]").allInnerTexts();
    check(doneTexts.every((x) => /\d/.test(x)), `[${lang}] 做完后每件应有用时：${JSON.stringify(doneTexts)}`);
    await both(page, `A-${lang}-2-完成后展开`, `${lang} 完成后展开`, "[data-work-subtasks]");
    await ctx.close();
  }

  // ---------------------------------------------------------------- C：子任务里的确认卡
  {
    const { ctx, page } = await open(1280, "zh-CN");
    const s = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${s.id}`);
    const box = page.locator("[data-composer]");
    await box.waitFor({ timeout: 30000 });
    await box.fill("分别暂停 Meta 和 Google 上 ROAS 低于 1 的广告");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll("[data-approval]").length === 2, null, { timeout: 60000 });
    await sleep(500);
    const cards = await page.locator("[data-approval]").allInnerTexts();
    check(cards.every((x) => /来自子任务 · 停 (Meta|Google) 低效广告/.test(x)), `确认卡没写来源子任务：${JSON.stringify(cards.map((x) => x.slice(0, 60)))}`);
    check(pauseCalls === 0, "批准前不该执行");
    check(/等待你确认/.test(await page.locator("[data-work-subtasks]").first().innerText()), "「同时做 2 件事」那一行应写等待你确认");
    await both(page, "C-确认卡", "确认卡", "[data-approval]");
    for (let k = 0; k < 2; k++) {
      await page.locator("[data-approval]").first().getByRole("button", { name: /^(批准|确认|允许|执行)/ }).first().click();
      await sleep(600);
    }
    await page.waitForSelector("[data-work-state='done']", { timeout: 60000 });
    check(pauseCalls === 2, `两件各执行一次：${pauseCalls}`);
    await ctx.close();
  }
} catch (e) {
  errors.push(String(e?.stack ?? e));
} finally {
  for (const p of procs) p.kill();
  await browser?.close();
  await model.close();
  await fake.close?.();
  pauseSrv.close();
}
const ratio = (a, b) => {
  const x = timings.find((t) => t.label === a)?.ms;
  const y = timings.find((t) => t.label === b)?.ms;
  return x && y ? `${(y / 1000).toFixed(1)}s → ${(x / 1000).toFixed(1)}s（快 ${Math.round((1 - x / y) * 100)}%）` : "—";
};
const summary = { latencyMs: LAT, timings, analysis: ratio("A 分析 · 并行", "A 分析 · 串行（不并行）"), sampling: ratio("B 取样 · 并行", "B 取样 · 串行（不并行）"), shots, errors };
writeFileSync(join(out, "walkthrough.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ analysis: summary.analysis, sampling: summary.sampling, timings }, null, 2));
if (errors.length) {
  console.error("走查发现问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`走查通过，截图在 ${out}`);
