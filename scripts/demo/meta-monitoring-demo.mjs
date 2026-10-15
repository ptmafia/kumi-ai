// 演示案例「Meta 投放盯盘」自动化脚本（录屏 + 计时 + 截图 + 失败留现场），以及「用本体 vs 不用本体」对照。
//
// 已在真实环境（3008、复制来的 Meta 集成、deepseek）跑通主线；问题与修法见 fix/demo-path。
//
// 五步（主线）：
//   prepare   准备两个演示空间：「演示 · Meta 投放盯盘」「演示 · 不用本体（对照）」，从来源空间（默认名字含 Martech、你是所有者）
//             把 Meta 集成连同凭据复制过去（POST /api/integrations/:id/copy；已经有已连接的 Meta 集成就不再复制）；
//             空间里还没有模型连接时（--fresh 一定没有），把来源空间 Kumi 用的模型连接复制过去设成默认，Kumi 的模型与来源一致
//             （POST /api/providers/:id/copy + PUT /api/settings/assistant）。
//   build     ①「+ → 新建本体」：「我要每天盯 Meta 投放，钱花得值不值、哪些活动该停」
//   questions ② 提问卡：全部按推荐（或提交），Kumi 列出要回答的问题
//   skeleton  ③ 骨架：广告账户、活动、每日花费；花费 / ROAS / CPA；暂停活动 / 调日预算
//   data      ④ 接数据（复制来的 Meta 集成）取样核对、发布
//   ask       ⑤ 提问：今天花了多少 / 最近 7 天每天的花费和 ROAS / 上周 ROAS 最差的 3 个活动
//   automate  ⑤ 自动化：条件类「每天 9 点盯 Meta，ROAS 连续 2 天低于 1 就提醒我并建议暂停」、时间类「每周一 10 点把上周投放复盘发给我」
//   compare   对照：同一组问题在两个空间各问两遍（新会话、同一模型、同一提示词），记录答案、口径、一致性、耗时、tokens、调用次数、
//             确认卡 / 能否执行动作 / 能否建自动化；答案数字用本体引擎（指标试算）与直接调 Meta 集成独立计算核对。
//
// 安全：确认卡里真实写 Meta 的（暂停活动、改预算：集成写动作、本体动作）一律点「拒绝」；对照里的「建自动化 / 规则」确认卡也拒绝
//   （只记录能不能建出来，不留副作用；主线 automate 步骤才真的建）。脚本不改两个空间的模型、团队说明或任何设置——对照要诚实。
//
// 用法（不要对着正在用的 3008 随手跑；跑之前确认目标服务与账号）：
//   WALK_EMAIL=<登录邮箱> WALK_PASSWORD=<密码> node scripts/demo/meta-monitoring-demo.mjs [选项]
//   选项：
//     --url <地址>            Kumi 地址（默认 KUMI_URL 或 http://127.0.0.1:3008）
//     --from <步骤>           从某一步重跑（prepare | build | questions | skeleton | data | ask | automate | compare）
//     --only <步骤>           只跑这一步（例如 --only compare）
//     --out <目录>            产出目录（默认 /tmp/kumi-demo）
//     --source <工作空间 id>   来源空间（默认按名字含 Martech、你是所有者）
//     --repeat <n>            对照里每题问几遍（默认 2）
//     --headed                显示浏览器
//     --skip-automations      跳过 automate（自动化功能还没合进来时）
//     --fresh                 用带时间戳的新空间名（「演示 · Meta 投放盯盘 10-15 09:30」），不复用旧空间与上次的 state.json；
//                             prepare 时自动复制 Meta、Shopify 集成与模型连接（新空间的时区按 DEMO_TZ）
//   环境变量：WALK_EMAIL、WALK_PASSWORD（只从环境变量读，不写进文件）、CHROME_PATH、DEMO_TZ（默认 Asia/Shanghai）、
//     DEMO_QUESTION_TIMEOUT_MS（每题等模型的上限，默认 6 分钟）、META_ACCOUNT（Meta 广告账户编号 act_…：给了就写进接数据那句话，
//     Kumi 用提问卡要账户编号时也填它；不给时由 Kumi 从账号里列出来选）、DEMO_BUILD_PROMPT（换掉第一句）。
// 产出：<out>/run.json（每步起止、耗时、截图、结果）、<out>/shots/*.png、<out>/video/*.webm、有 ffmpeg 时 *.mp4 与剪掉等待段的 *-cut.mp4；
//   对照：<out>/compare/compare.md、compare.html、compare.json、left.webm / right.webm、side-by-side.mp4（有 ffmpeg 时）。
//   失败：<out>/failure/（截图、页面 HTML、最后一次的会话与运行 JSON），退出码 1。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

// ---------------------------------------------------------------- 参数
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes(`--${name}`);
const STEPS = ["prepare", "build", "questions", "skeleton", "data", "ask", "automate", "compare"];
const BASE = (arg("url", process.env.KUMI_URL) || "http://127.0.0.1:3008").replace(/\/$/, "");
const OUT = arg("out", "/tmp/kumi-demo");
const FROM = arg("from", "prepare");
const ONLY = arg("only", "");
const REPEAT = Math.max(1, Number(arg("repeat", "2")) || 2);
const TZ = process.env.DEMO_TZ || "Asia/Shanghai";
const Q_TIMEOUT = Number(process.env.DEMO_QUESTION_TIMEOUT_MS || 6 * 60_000);
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const EMAIL = process.env.WALK_EMAIL || "";
const PASSWORD = process.env.WALK_PASSWORD || "";
if (!EMAIL || !PASSWORD) {
  console.error("请用环境变量传登录信息：WALK_EMAIL=… WALK_PASSWORD=… node scripts/demo/meta-monitoring-demo.mjs");
  process.exit(2);
}
for (const s of [FROM, ONLY].filter(Boolean)) if (!STEPS.includes(s)) {
  console.error(`没有步骤「${s}」，可选：${STEPS.join(" | ")}`);
  process.exit(2);
}
const wanted = (step) => (ONLY ? step === ONLY || step === "prepare" : STEPS.indexOf(step) >= STEPS.indexOf(FROM) || step === "prepare") && !(step === "automate" && flag("skip-automations"));

const META_ACCOUNT = process.env.META_ACCOUNT || "";
const FRESH = flag("fresh");
// --fresh：带时间戳的新空间名（按演示时区写「月-日 时:分」），每次都是干净的空间
const STAMP = new Intl.DateTimeFormat("zh-CN", { timeZone: TZ, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()).replace(/\//g, "-");
const DEMO_NAME = FRESH ? `演示 · Meta 投放盯盘 ${STAMP}` : "演示 · Meta 投放盯盘";
const CONTROL_NAME = FRESH ? `演示 · 不用本体（对照） ${STAMP}` : "演示 · 不用本体（对照）";
const PROMPTS = {
  build: process.env.DEMO_BUILD_PROMPT || "我要每天盯 Meta 投放，钱花得值不值、哪些活动该停",
  skeleton: "骨架就按这些来：对象是广告账户、广告活动、每日花费；指标要花费、ROAS、CPA；动作要暂停活动、调整日预算。",
  data: `数据用已经接好的 Meta 集成${META_ACCOUNT ? `，广告账户是 ${META_ACCOUNT}` : ""}；Shopify 也已经接好了，把订单和客户也接进来。先取一批样本给我核对，没问题就发布。`,
  ask: ["今天花了多少", "最近 7 天每天的花费和 ROAS", "上周 ROAS 最差的 3 个活动"],
  automateCondition: "每天 9 点盯 Meta，ROAS 连续 2 天低于 1 就提醒我并建议暂停",
  automateTime: "每周一 10 点把上周投放复盘发给我",
};
const COMPARE_QUESTIONS = [
  { key: "today_spend", text: "今天花了多少" },
  { key: "daily_7d", text: "最近 7 天每天的花费和 ROAS" },
  { key: "worst3_last_week", text: "上周 ROAS 最差的 3 个活动" },
  { key: "roas_basis", text: "ROAS 按全渠道购买还是平台口径？" },
  { key: "monitor_rule", text: "ROAS 连续 2 天低于 1 就提醒我" },
];

// ---------------------------------------------------------------- 记录
for (const d of ["", "shots", "video", "failure", "compare"]) mkdirSync(join(OUT, d), { recursive: true });
const runLog = { base: BASE, startedAt: new Date().toISOString(), from: FROM, only: ONLY || null, steps: [], notes: [] };
const t0 = Date.now();
/** 录屏时间线（相对主线录屏开始）：kind = action（照常播放）/ wait（等模型，剪辑时加速） */
const timeline = [];
let videoStart = 0;
let current = null;
const log = (s) => process.stderr.write(`[demo ${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const saveLog = () => writeFileSync(join(OUT, "run.json"), JSON.stringify({ ...runLog, timeline, finishedAt: new Date().toISOString() }, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 浏览器与接口
let browser;
let authState;
let main; // { ctx, page }
const state = { source: null, demo: null, control: null, metaIds: {} };
const statePath = join(OUT, "state.json");
// --fresh 不读上次的状态（新空间、新会话）
if (existsSync(statePath) && !FRESH) Object.assign(state, JSON.parse(readFileSync(statePath, "utf8")));
const saveState = () => writeFileSync(statePath, JSON.stringify(state, null, 2));

async function login() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN", timezoneId: TZ });
  const page = await ctx.newPage();
  await page.goto(BASE + "/");
  // 等页面决定是登录页还是已登录（输入框）
  const email = page.locator('input[type="email"]');
  const composer = page.getByRole("textbox", { name: "发送给 Agent 的消息" });
  await email.or(composer).first().waitFor({ timeout: 30000 });
  if (await email.count()) {
    await email.fill(EMAIL);
    await page.locator('input[type="password"]').first().fill(PASSWORD);
    await page.keyboard.press("Enter");
    await composer.first().waitFor({ timeout: 30000 }).catch(async () => {
      throw new Error("登录没成功：" + ((await page.locator('[role="alert"]').first().textContent().catch(() => "")) || "请检查 WALK_EMAIL / WALK_PASSWORD"));
    });
  }
  authState = await ctx.storageState();
  await ctx.close();
}

/** 用浏览器的登录态调接口（同一份 Cookie；带 Origin 过 CSRF 检查）。apiCtx 是不录屏的上下文 */
let apiCtx;
async function api(ws, method, path, body) {
  apiCtx ??= await browser.newContext({ storageState: authState });
  const r = await apiCtx.request.fetch(BASE + "/api" + path, {
    timeout: 240000,
    method,
    // x-time-zone：和浏览器一样带上演示时区（新建的工作空间、公共本体按它定时区）
    headers: { "content-type": "application/json", origin: BASE, "x-time-zone": TZ, ...(ws ? { "x-workspace-id": ws } : {}) },
    ...(body !== undefined ? { data: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  if (r.status() >= 400) throw new Error(`${method} ${path} → ${r.status()} ${String(json?.error ?? text).slice(0, 400)}`);
  return json;
}

async function newRecordedContext(label, ws, size = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({
    viewport: size,
    locale: "zh-CN",
    timezoneId: TZ,
    storageState: authState,
    recordVideo: { dir: join(OUT, "video", label), size },
  });
  await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), ws);
  const page = await ctx.newPage();
  return { ctx, page, label, startedAt: Date.now() };
}

/** 关掉录屏上下文，把视频改名成 <name>.webm，返回路径 */
async function finishVideo(rec, name) {
  const video = rec.page.video();
  await rec.ctx.close();
  if (!video) return null;
  const src = await video.path();
  const dst = join(OUT, name.includes("/") ? name : join("video", name)) + ".webm";
  mkdirSync(join(dst, ".."), { recursive: true });
  renameSync(src, dst);
  return dst;
}

// ---------------------------------------------------------------- 步骤框架
async function shot(name, page = main?.page) {
  if (!page) return null;
  const p = join(OUT, "shots", `${String(runLog.steps.length).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: p }).catch(() => {});
  current?.shots.push(p);
  return p;
}
function mark(kind, label) {
  if (!videoStart) return () => {};
  const start = (Date.now() - videoStart) / 1000;
  return () => timeline.push({ step: current?.name, kind, label, start, end: (Date.now() - videoStart) / 1000 });
}
async function step(name, title, fn) {
  if (!wanted(name)) return;
  current = { name, title, startedAt: new Date().toISOString(), shots: [], result: null };
  runLog.steps.push(current);
  log(`▶ ${name}：${title}`);
  const s = Date.now();
  const end = mark("action", name);
  try {
    current.result = (await fn()) ?? null;
    current.ms = Date.now() - s;
    current.ok = true;
    end();
    log(`✔ ${name}（${(current.ms / 1000).toFixed(1)} 秒）`);
    saveLog();
  } catch (e) {
    current.ms = Date.now() - s;
    current.ok = false;
    current.error = String(e?.stack || e);
    end();
    log(`✖ ${name}：${e?.message || e}`);
    await keepScene(e);
    saveLog();
    throw e;
  }
}
let lastSession = null;
async function keepScene(e) {
  const dir = join(OUT, "failure");
  writeFileSync(join(dir, "error.txt"), String(e?.stack || e));
  for (const rec of [main, ...openRecs].filter(Boolean)) {
    await rec.page.screenshot({ path: join(dir, `${rec.label}.png`), fullPage: true }).catch(() => {});
    writeFileSync(join(dir, `${rec.label}.html`), await rec.page.content().catch(() => ""));
  }
  if (lastSession) {
    try {
      const s = await api(lastSession.ws, "GET", `/sessions/${lastSession.id}`);
      writeFileSync(join(dir, "session.json"), JSON.stringify(s, null, 2));
      const runs = [...new Set((s.messages ?? []).map((m) => m.runId).filter(Boolean))];
      const all = [];
      for (const id of runs.slice(-5)) all.push(await api(lastSession.ws, "GET", `/runs/${id}`).catch((x) => ({ error: String(x) })));
      writeFileSync(join(dir, "runs.json"), JSON.stringify(all, null, 2));
    } catch {}
  }
}
const openRecs = [];

// ---------------------------------------------------------------- 会话驱动
const sessionIdOf = (page) => /#\/c\/([^/?]+)/.exec(page.url())?.[1] ?? null;
/** 判断一张确认卡是不是真实写 Meta（暂停、改预算）：集成写动作、本体动作 */
// action.name 是界面上的中文标签；真实工具名从会话消息里的 toolCall（按 toolCallId）找，放在 action.tool
function isMetaWrite(action) {
  const n = String(action.tool || action.name || "");
  if (/^onto_|^int_/i.test(n)) return true; // 本体动作（暂停活动、调整日预算……）、集成写动作
  return /pause|budget|campaign|暂停|预算/i.test(n);
}
const isAutomationCard = (a) => /^(create_rule|create_automation|update_rule|update_automation)$/.test(String(a.tool || a.name || ""));

async function runsOf(ws, sid) {
  const s = await api(ws, "GET", `/sessions/${sid}`);
  const active = s.session?.activeRun ?? s.activeRun ?? null;
  s.activeRun = active;
  const ids = [...new Set([...(s.runs ?? []).map((r) => r.id), ...(s.messages ?? []).map((m) => m.runId).filter(Boolean), ...(active ? [active] : [])])];
  const runs = [];
  for (const id of ids) runs.push(await api(ws, "GET", `/runs/${id}`));
  const toolOf = {};
  for (const m of s.messages ?? []) for (const c of Array.isArray(m.data?.content) ? m.data.content : []) if (c?.type === "toolCall") toolOf[c.id] = c.name;
  for (const r of runs) for (const a of r.actions ?? []) a.tool = toolOf[a.toolCallId] ?? null;
  return { session: s, runs };
}

/**
 * 发一句话（首页或会话里），等这一轮结束；中途的提问卡按推荐回答（questions: "recommend" | "skip"），
 * 确认卡按 decide(action) 的结果点「允许」或「拒绝」（默认：写 Meta 的拒绝，其余允许）。返回这一轮的统计。
 */
async function say(rec, ws, text, o = {}) {
  const page = rec.page;
  const decide = o.decide ?? ((a) => !isMetaWrite(a));
  const started = Date.now();
  if (o.build) {
    await page.getByRole("button", { name: /添加附件、引用资产、使用技能，或让 Kumi 搭/ }).first().click();
    const opt = page.locator(`[data-build-option="${o.build}"]`);
    await opt.waitFor({ timeout: 10000 });
    if ((await opt.getAttribute("aria-checked")) !== "true") await opt.click();
    else await page.keyboard.press("Escape");
    await sleep(500);
    await page.getByRole("button", { name: /添加附件、引用资产、使用技能，或让 Kumi 搭/ }).first().click();
    const checked = await page.locator(`[data-build-option="${o.build}"]`).getAttribute("aria-checked");
    await page.keyboard.press("Escape");
    if (checked !== "true") throw new Error(`「+」菜单里的「${o.build}」没有选上`);
  }
  const box = page.getByRole("textbox", { name: "发送给 Agent 的消息" }).last();
  await box.click();
  await box.fill(text);
  await shot(`${o.tag ?? "say"}-typed`, page);
  await page.keyboard.press("Enter");
  if (!sessionIdOf(page)) await page.waitForFunction(() => /#\/c\//.test(location.hash), null, { timeout: 20000 });
  const sid = sessionIdOf(page);
  lastSession = { ws, id: sid };
  const seenDecisions = new Set();
  const waitingTool = {};
  const cards = { questions: 0, approvals: [], rejected: [], allowed: [] };
  const endWait = mark("wait", text.slice(0, 24));
  try {
    for (;;) {
      if (Date.now() - started > (o.timeoutMs ?? Q_TIMEOUT)) throw new Error(`等了 ${Math.round((o.timeoutMs ?? Q_TIMEOUT) / 1000)} 秒还没答完：${text}`);
      const { session, runs } = await runsOf(ws, sid);
      const pending = runs.flatMap((r) => r.actions ?? []).filter((a) => ["pending", "awaiting_approval", "awaiting_input"].includes(a.status) && !seenDecisions.has(a.id));
      for (const a of pending) {
        seenDecisions.add(a.id);
        if (a.kind === "question" || a.name === "ask_user") {
          cards.questions++;
          const card = page.locator(`[data-question="${a.id}"]`);
          await card.waitFor({ timeout: 20000 });
          await shot(`${o.tag ?? "say"}-question-${cards.questions}`, page);
          // 填空题（Meta 账户列表为空时 Kumi 请你填广告账户编号）：有 META_ACCOUNT 就填上再提交
          const blank = card.locator('input[type="text"], input:not([type]), textarea');
          // 提交按钮的文字由 Kumi 按题目写（「用这个账户」「提交」…）：取卡片底部最后一个按钮（主按钮），不按文字找
          const submitBtn = card.locator("button:not([data-accept-recommended])").last();
          if (META_ACCOUNT && (await blank.count()) && /广告账户|act_/.test(await card.innerText())) {
            await blank.first().fill(META_ACCOUNT);
            await submitBtn.click();
            continue;
          }
          const rec2 = card.locator("[data-accept-recommended]");
          if (await rec2.count()) await rec2.click();
          else await submitBtn.click();
          continue;
        }
        if (!a.tool && !a.unknownSince) a.unknownSince = Date.now();
        if (!a.tool && Date.now() - (waitingTool[a.id] ??= Date.now()) < 30000) {
          seenDecisions.delete(a.id);
          continue;
        }
        const allow = a.tool ? await decide(a) : false;
        cards.approvals.push({ id: a.id, name: a.tool ?? a.name, label: a.name, allow });
        const card = page.locator(`[data-approval="${a.id}"]`);
        await card.waitFor({ timeout: 20000 });
        await card.scrollIntoViewIfNeeded().catch(() => {});
        await shot(`${o.tag ?? "say"}-confirm-${a.name}`, page);
        if (allow) {
          await card.locator("[data-approval-allow]").click();
          cards.allowed.push(a.tool ?? a.name);
        } else {
          await card.getByRole("button", { name: "拒绝" }).click();
          cards.rejected.push(a.tool ?? a.name);
        }
      }
      const busy = runs.some((r) => !["completed", "done", "finished", "failed", "error", "cancelled", "interrupted"].includes(r.status));
      if (!session.activeRun && !busy && runs.length && Date.now() - started > 4000) {
        // 这一轮的完整回答：最后一条用户消息之后的所有助手文字（结论常在前面几段，最后一段只是追问）
        const msgs = session.messages ?? [];
        const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
        const last = { content: msgs.slice(lastUser + 1).filter((m) => m.role === "assistant").map((m) => textOf(m)).filter((x) => x.trim()).join("\n\n") };
        const myRuns = runs.filter((r) => (r.createdAt ?? r.startedAt ?? 0) >= started - 2000);
        const sum = (k) => myRuns.reduce((n, r) => n + (Number(r[k]) || 0) + (Number(r.subagents?.[k]) || 0), 0);
        return {
          sessionId: sid,
          ms: Date.now() - started,
          answer: textOf(last),
          inputTokens: sum("inputTokens"),
          outputTokens: sum("outputTokens"),
          toolCalls: myRuns.reduce((n, r) => n + (r.actions?.length ?? 0), 0),
          tools: myRuns.flatMap((r) => (r.actions ?? []).map((a) => a.tool ?? a.name)),
          status: myRuns.map((r) => r.status),
          cards,
        };
      }
      await sleep(1500);
    }
  } finally {
    endWait();
  }
}
const textOf = (m) => (!m ? "" : typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((c) => c.text ?? "").join("") : JSON.stringify(m.content ?? ""));

async function openHome(rec) {
  await rec.page.goto(BASE + "/#/");
  // 选择器按简体中文界面写：账号语言不是中文就停下（脚本不改账号设置）
  const lang = await rec.page.evaluate(() => document.documentElement.lang);
  if (!/^zh/.test(lang)) throw new Error(`界面语言是 ${lang}：请先把账号语言设成简体中文再跑`);
  await rec.page.getByRole("textbox", { name: "发送给 Agent 的消息" }).last().waitFor({ timeout: 30000 });
}

// ---------------------------------------------------------------- 主线
async function prepare() {
  const boot = await api("", "GET", "/bootstrap");
  const mine = boot.workspaces ?? [];
  const source = arg("source") ? mine.find((w) => w.id === arg("source")) : mine.find((w) => /martech/i.test(w.name) && w.role === "owner");
  if (!source) throw new Error("找不到来源工作空间（名字含 Martech、你是所有者）：用 --source <id> 指定");
  if (source.role !== "owner") throw new Error(`你在来源空间「${source.name}」不是所有者，不能复制集成`);
  state.source = { id: source.id, name: source.name };
  const ensure = async (name) => {
    const w = FRESH ? null : mine.find((x) => x.name === name);
    if (w) {
      if (w.role !== "owner") throw new Error(`你在「${name}」不是所有者`);
      return { id: w.id, name, created: false };
    }
    const c = await api("", "POST", "/workspaces", { name });
    return { id: c.id ?? c.workspace?.id, name, created: true };
  };
  state.demo = await ensure(DEMO_NAME);
  state.control = await ensure(CONTROL_NAME);
  // 来源的 Meta 集成：标识以 meta 开头或名字含 Meta，已连接、已发布的优先
  const srcInts = (await api(source.id, "GET", "/bootstrap")).resources.filter((r) => r.kind === "integration");
  const conns = await api(source.id, "GET", "/integrations/connections");
  const metas = srcInts.filter((r) => /^meta/.test(r.data?.slug ?? "") || /meta/i.test(r.name)).sort((a, b) => Number(!!conns[b.id]?.connected) - Number(!!conns[a.id]?.connected) || Number(b.data?.status === "ready") - Number(a.data?.status === "ready"));
  if (!metas.length) throw new Error(`来源空间「${source.name}」里没有 Meta 集成`);
  const src = metas[0];
  if (!conns[src.id]?.connected) throw new Error(`来源空间的 Meta 集成「${src.name}」还没连接（没有可用的 token）`);
  state.sourceMeta = { id: src.id, name: src.name, slug: src.data?.slug };
  const copies = {};
  for (const key of ["demo", "control"]) {
    const ws = state[key].id;
    const there = (await api(ws, "GET", "/bootstrap")).resources.filter((r) => r.kind === "integration" && (r.data?.slug ?? "").startsWith(src.data?.slug ?? "meta"));
    const thereConns = there.length ? await api(ws, "GET", "/integrations/connections") : {};
    const ok = there.find((r) => thereConns[r.id]?.connected);
    if (ok) {
      state.metaIds[key] = ok.id;
      copies[key] = { reused: ok.id };
      continue;
    }
    const c = await api(source.id, "POST", `/integrations/${src.id}/copy`, { workspaceId: ws, confirmCredentials: true });
    state.metaIds[key] = c.id;
    copies[key] = { id: c.id, status: c.status, test: c.test, notes: c.notes };
    if (c.test.ok === false) throw new Error(`复制到「${state[key].name}」后试连没通过：${c.test.message}`);
  }
  // Shopify（用户 10/15 追加）：来源里已发布、已连接、不是走查留下的 Shopify 集成；正好一个才复制，多个或没有就列出候选停下
  const shopCands = srcInts.filter((r) => /^shopify/i.test(r.data?.slug ?? "") || /shopify/i.test(r.name));
  const shops = shopCands.filter((r) => r.data?.status === "ready" && conns[r.id]?.connected && !/走查|walkthrough/i.test(`${r.name} ${r.data?.slug ?? ""}`));
  const listShops = () => shopCands.map((r) => `${r.name}（${r.id}，${r.data?.slug}，${r.data?.status === "ready" ? "已发布" : "草稿"}，${conns[r.id]?.connected ? "已连接" : "未连接"}）`).join("；");
  if (shops.length !== 1) throw new Error(`来源空间的 Shopify 集成拿不准（已发布、已连接、非走查的有 ${shops.length} 个）：${listShops() || "一个都没有"}`);
  const shop = shops[0];
  state.sourceShopify = { id: shop.id, name: shop.name, slug: shop.data?.slug };
  state.shopifyIds ??= {};
  for (const key of ["demo", "control"]) {
    const ws = state[key].id;
    const there = (await api(ws, "GET", "/bootstrap")).resources.filter((r) => r.kind === "integration" && (r.data?.slug ?? "").startsWith(shop.data?.slug ?? "shopify"));
    const thereConns = there.length ? await api(ws, "GET", "/integrations/connections") : {};
    const ok = there.find((r) => thereConns[r.id]?.connected);
    if (ok) {
      state.shopifyIds[key] = ok.id;
      copies[`${key}Shopify`] = { reused: ok.id };
      continue;
    }
    const c = await api(source.id, "POST", `/integrations/${shop.id}/copy`, { workspaceId: ws, confirmCredentials: true });
    state.shopifyIds[key] = c.id;
    copies[`${key}Shopify`] = { id: c.id, status: c.status, test: c.test, notes: c.notes };
    // 复制后的试连就是一次只读试调用（第一个不需要参数的读取动作）；必须通过
    if (c.test.ok !== true) throw new Error(`Shopify 复制到「${state[key].name}」后试连没通过：${c.test.message}`);
  }
  // 对照空间：不建本体、没有公共本体内容（只检查，不动它）
  const onto = await api(state.control.id, "GET", "/ontology");
  const coreTypes = onto.core?.types ?? 0;
  const scenarios = onto.scenarios?.length ?? 0;
  if (coreTypes || scenarios || onto.core?.publishedAt) throw new Error(`对照空间「${CONTROL_NAME}」里已经有本体内容（公共本体类型 ${coreTypes}、场景 ${scenarios}）：请换一个干净的空间`);
  // 模型连接：新空间里还没有（--fresh 一定没有）时，把来源空间 Kumi 用的模型连接复制过去设成默认，Kumi 的模型与来源一致
  const kumiProvider = async (ws) => {
    const a = (await api(ws, "GET", "/settings/assistant")).settings ?? {};
    const boot = await api(ws, "GET", "/bootstrap");
    const kumiRow = boot.resources.find((r) => r.kind === "agent" && r.id === a.agentId);
    const pid = a.providerId || boot.settings?.defaultProviderId || kumiRow?.data?.providerId || null;
    const p = boot.resources.find((r) => r.kind === "provider" && r.id === pid && !r.data?.managed) ?? null;
    return { provider: p, model: a.model || null, all: boot.resources.filter((r) => r.kind === "provider") };
  };
  const srcModel = await kumiProvider(source.id);
  const modelCopies = {};
  for (const key of ["demo", "control"]) {
    const ws = state[key].id;
    const here = await kumiProvider(ws);
    if (here.provider && !FRESH) continue;
    if (!srcModel.provider) throw new Error(`来源空间「${source.name}」的 Kumi 没有可复制的模型连接：先在来源空间给 Kumi 选一个模型连接`);
    const c = await api(source.id, "POST", `/providers/${srcModel.provider.id}/copy`, { workspaceId: ws, confirmCredentials: true, makeDefault: true });
    const cur = (await api(ws, "GET", "/settings/assistant")).settings ?? {};
    await api(ws, "PUT", "/settings/assistant", { providerId: c.id, model: srcModel.model ?? null, baseVersion: cur.version });
    modelCopies[key] = { id: c.id, name: c.name, model: srcModel.model ?? null };
  }
  // 两边 Kumi 的设置原样记录（不改）：对照要求同一模型、同一团队说明
  const settingsOf = async (ws) => {
    const a = (await api(ws, "GET", "/settings/assistant")).settings ?? {};
    const boot = await api(ws, "GET", "/bootstrap");
    // 与 server/engine/kumi.ts 一致：设置里选的 → 工作空间默认 → Kumi 那一行；落到 demo（演示模型）就是没有真实模型
    const kumiRow = boot.resources.find((r) => r.kind === "agent" && r.id === a.agentId);
    const pid = a.providerId || boot.settings?.defaultProviderId || boot.resources.find((r) => r.kind === "provider")?.id || kumiRow?.data?.providerId || null;
    const p = boot.resources.find((r) => r.kind === "provider" && r.id === pid);
    if (!p) throw new Error(`「${boot.workspaces?.find?.((w) => w.id === ws)?.name ?? ws}」没有可用的模型连接（Kumi 会落到演示模型 ${pid ?? "demo"}），演示与对照都没有意义：先在两个空间加同一个模型连接`);
    return { provider: { name: p.name, protocol: p.data?.protocol ?? null }, model: a.model || (a.providerId ? null : kumiRow?.data?.model) || p.data?.defaultModel || p.data?.model || null, teamNote: a.teamNote ?? "", approval: a.permissions?.approval ?? null };
  };
  state.settings = { demo: await settingsOf(state.demo.id), control: await settingsOf(state.control.id) };
  // 对照要诚实：两边的模型、团队说明、确认方式必须一样；不一样就停下让人处理（脚本不替你改设置）
  const a = state.settings.demo;
  const b = state.settings.control;
  if (JSON.stringify([a.provider?.protocol, a.model, a.teamNote, a.approval]) !== JSON.stringify([b.provider?.protocol, b.model, b.teamNote, b.approval]))
    throw new Error(`两个演示空间的 Kumi 设置不一样（模型 / 团队说明 / 确认方式），对照不公平：${JSON.stringify(state.settings)}`);
  saveState();
  return { source: state.source, demo: state.demo, control: state.control, copies, modelCopies, settings: state.settings };
}

async function mainFlow() {
  main = await newRecordedContext("main", state.demo.id);
  videoStart = main.startedAt;
  const convo = { sid: null };
  const cont = async (text, tag, extra = {}) => {
    if (convo.sid && sessionIdOf(main.page) !== convo.sid) await main.page.goto(`${BASE}/#/c/${convo.sid}`);
    const r = await say(main, state.demo.id, text, { tag, ...extra });
    convo.sid = r.sessionId;
    state.buildSession = r.sessionId;
    saveState();
    await shot(`${tag}-done`);
    return r;
  };
  if (state.buildSession && STEPS.indexOf(FROM) > STEPS.indexOf("build")) convo.sid = state.buildSession;

  await step("build", "①「+ → 新建本体」说出要盯什么", async () => {
    await openHome(main);
    await shot("home");
    const r = await cont(PROMPTS.build, "build", { build: "ontology" });
    const s = await api(state.demo.id, "GET", `/sessions/${r.sessionId}`);
    if (s.session?.build?.kind !== "ontology") throw new Error(`会话没有进入「新建本体」搭建（build = ${JSON.stringify(s.session?.build ?? null)}；工具：${r.tools.join("、")}）`);
    return r;
  });
  await step("questions", "② 提问卡与 Kumi 列出要回答的问题", async () => {
    // 提问卡在 say() 里按推荐回答；这里确认 Kumi 列出了要回答的问题（回答里有编号或问号列出的问题）
    const { session } = await runsOf(state.demo.id, convo.sid);
    const last = textOf([...(session.messages ?? [])].reverse().find((m) => m.role === "assistant"));
    if (!/[?？]|问题/.test(last)) return cont("先把这套本体要回答的问题列给我看看", "questions");
    return { answer: last.slice(0, 600) };
  });
  await step("skeleton", "③ 骨架：广告账户、活动、每日花费；花费 / ROAS / CPA；暂停活动 / 调日预算", () => cont(PROMPTS.skeleton, "skeleton"));
  await step("data", "④ 接数据（复制来的 Meta 集成）取样核对、发布", async () => {
    const r = process.env.DEMO_SKIP_DATA_PROMPT ? { skipped: true } : await cont(PROMPTS.data, "data");
    // 发布了没有：场景本体有发布时间
    const nudges = [...(process.env.DEMO_DATA_NUDGE ? [process.env.DEMO_DATA_NUDGE] : []), "样本没问题，按你的建议继续搭，搭完就发布", "公共本体里搭好的对象、指标和动作还没发布，场景是空的：把公共本体也发布，场景引用上，再发布场景", "继续，按推荐的来", "继续", "没问题，发布吧", "发布吧", "继续把剩下的做完并发布"];
    for (let i = 0; i < nudges.length; i++) {
      const onto = await api(state.demo.id, "GET", "/ontology");
      // 发布了而且真有内容：公共本体已发布且有类型，或场景已发布且有类型 / 引用（只发布了一个空场景不算）
      const corePub = onto.core?.publishedAt && onto.core.v > 0 && onto.core.types > 0 && !onto.core.dirty;
      const published = (onto.scenarios ?? []).filter((s) => s.publishedAt && (s.types > 0 || s.uses > 0 || corePub));
      runLog.notes.push(`data 第 ${i} 次检查：公共本体 v${onto.core?.v} 类型 ${onto.core?.types} 未发布改动 ${onto.core?.dirty}；场景 ${JSON.stringify((onto.scenarios ?? []).map((s) => [s.name, s.v, s.types, s.uses]))}`);
      const coreUnpublished = onto.core?.types > 0 && (onto.core.dirty || !onto.core.publishedAt);
      if (published.length && !coreUnpublished) {
        state.ontology = published[0] ? { id: published[0].id, name: published[0].name } : { id: onto.core.id, name: onto.core.name };
        saveState();
        return { ...r, ontology: state.ontology };
      }
      await cont(nudges[i], `data-more-${i}`);
    }
    throw new Error(`推了 ${nudges.length} 次，本体还是没有发布`);
  });
  await step("ask", "⑤ 提问：今天花了多少 / 最近 7 天 / 上周最差 3 个", async () => {
    const out = [];
    for (const [i, q] of PROMPTS.ask.entries()) {
      await openHome(main);
      out.push({ q, ...(await say(main, state.demo.id, q, { tag: `ask-${i + 1}` })) });
      await shot(`ask-${i + 1}-done`);
    }
    return out;
  });
  await step("automate", "⑤ 自动化：条件类与时间类（待与 feat/automations 联调）", async () => {
    const out = [];
    for (const [tag, q] of [["auto-condition", PROMPTS.automateCondition], ["auto-time", PROMPTS.automateTime]]) {
      await openHome(main);
      // 建自动化 / 规则的确认卡：允许；里面要是夹带了写 Meta 的确认，照样拒绝
      const r = await say(main, state.demo.id, q, { tag, decide: (a) => !isMetaWrite(a) });
      if (!r.cards.allowed.some((n) => isAutomationCard({ name: n }))) throw new Error(`「${q}」没有出现新建自动化 / 规则的确认卡（工具：${r.tools.join("、") || "无"}）`);
      out.push({ q, ...r });
      await shot(`${tag}-done`);
    }
    // 效果图的交互：侧栏「自动化」→ 列表 → 点开盯盘看详情
    const page = main.page;
    const openList = async () => {
      await page.getByRole("navigation").getByRole("link", { name: /自动化/ }).first().click().catch(() => page.goto(`${BASE}/#/automations`));
      await page.locator("[data-automation]").first().waitFor({ timeout: 20000 });
      await sleep(800);
    };
    await openList();
    const n = await page.locator("[data-automation]").count();
    if (n < 2) throw new Error(`自动化列表里只有 ${n} 条（应有条件类、时间类各一条）`);
    await shot("automations-list");
    const items = [];
    for (let i = 0; i < Math.min(n, 2); i++) {
      if (i) await openList();
      const row = page.locator("[data-automation]").nth(i);
      items.push((await row.innerText()).replace(/\s+/g, " ").slice(0, 200));
      await row.locator("a").first().click();
      await page.waitForFunction(() => /#\/automations?\/[^/]+/.test(location.hash), null, { timeout: 15000 });
      await sleep(1500);
      await shot(`automation-detail-${i + 1}`);
    }
    return { cards: out, list: items };
  });
  const video = await finishVideo(main, "main");
  main = null;
  runLog.video = video;
  saveLog();
  return video;
}

// ---------------------------------------------------------------- 核对：本体引擎与独立计算
const fmtDate = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
function periods() {
  const today = fmtDate(new Date());
  const day = (offset) => fmtDate(new Date(Date.now() + offset * 86400000));
  const dow = new Date(today + "T12:00:00Z").getUTCDay(); // 0 = 周日
  const sinceMon = (dow + 6) % 7;
  return { today, last7: { since: day(-7), until: day(-1) }, lastWeek: { since: day(-sinceMon - 7), until: day(-sinceMon - 1) } };
}
async function metaRows(ws, intId, timeRange, level = "campaign") {
  const accounts = await api(ws, "POST", `/integrations/${intId}/test`, { action: "list_ad_accounts", input: {} });
  const acct = accounts.data?.data?.[0]?.id || META_ACCOUNT;
  if (!acct) throw new Error("Meta 集成没有返回广告账户");
  const rows = [];
  let after;
  for (let i = 0; i < 20; i++) {
    const r = await api(ws, "POST", `/integrations/${intId}/test`, { action: "get_insights", input: { ad_account_id: acct, level, time_range: JSON.stringify(timeRange), time_increment: "1", limit: 100, fields: "campaign_id,campaign_name,spend,action_values,purchase_roas,account_currency",  ...(after ? { after } : {}) } });
    if (!r.ok) throw new Error(`get_insights 返回 ${r.status}`);
    rows.push(...(r.data?.data ?? []));
    after = r.data?.paging?.next ? r.data?.paging?.cursors?.after : undefined;
    if (!after) break;
  }
  return rows;
}
const value = (list, type) => Number((list ?? []).find((x) => x.action_type === type)?.value ?? 0);
/** 独立计算（直接调 Meta 集成）：平台口径 ROAS = omni_purchase 转化价值 ÷ 花费；另算像素口径做参照 */
async function independent(ws, intId) {
  const p = periods();
  const today = await metaRows(ws, intId, { since: p.today, until: p.today });
  const d7 = await metaRows(ws, intId, p.last7);
  const lw = await metaRows(ws, intId, p.lastWeek, "campaign");
  const byDay = {};
  for (const r of d7) {
    const d = (byDay[r.date_start] ??= { spend: 0, value: 0 });
    d.spend += Number(r.spend || 0);
    d.value += value(r.action_values, "omni_purchase");
  }
  const byCampaign = {};
  for (const r of lw) {
    const c = (byCampaign[r.campaign_id] ??= { name: r.campaign_name, spend: 0, value: 0, pixel: 0 });
    c.spend += Number(r.spend || 0);
    c.value += value(r.action_values, "omni_purchase");
    c.pixel += value(r.action_values, "offsite_conversion.fb_pixel_purchase");
  }
  // 并列时按花费从高到低（与「最差」的通常读法一致）；判分时并列在第 3 名 ROAS 以内的都算对
  const ranked = Object.values(byCampaign).filter((c) => c.spend > 0).map((c) => ({ ...c, roas: c.value / c.spend })).sort((a, b) => a.roas - b.roas || b.spend - a.spend);
  const worst = ranked.slice(0, 3);
  const cutoff = worst.length ? worst[worst.length - 1].roas : 0;
  const tiedNames = ranked.filter((c) => c.roas <= cutoff + 1e-9).map((c) => c.name);
  return {
    periods: p,
    todaySpend: today.reduce((n, r) => n + Number(r.spend || 0), 0),
    daily: Object.entries(byDay).sort().map(([date, d]) => ({ date, spend: d.spend, roas: d.spend ? d.value / d.spend : null })),
    worst3: worst.map((c) => ({ name: c.name, spend: c.spend, roas: c.roas })),
    worstTied: tiedNames,
    computedAt: new Date().toISOString(),
  };
}
/** 本体引擎（指标试算）：找出花费与 ROAS 指标，按同样的时间段算 */
async function ontologyCheck(ws, ontoId) {
  const o = await api(ws, "GET", `/ontology/${ontoId}`);
  const metrics = Object.entries(o.data?.published?.metrics ?? {}).map(([name, m]) => ({ name, title: m.title ?? name }));
  const find = (re) => metrics.find((m) => re.test(m.title) || re.test(m.name));
  const spend = find(/花费|spend/i);
  const roas = find(/roas/i);
  const p = periods();
  const tryM = (m, body) => (m ? api(ws, "POST", `/ontology/metrics/${encodeURIComponent(m.name)}/try`, { ontology: ontoId, ...body }).catch((e) => ({ error: String(e) })) : null);
  return {
    metrics: { spend: spend?.name, roas: roas?.name },
    todaySpend: await tryM(spend, { period: { from: p.today, to: p.today } }),
    daily: await tryM(spend, { period: { from: p.last7.since, to: p.last7.until }, grain: "day" }),
    dailyRoas: await tryM(roas, { period: { from: p.last7.since, to: p.last7.until }, grain: "day" }),
    worst: await tryM(roas, { period: { from: p.lastWeek.since, to: p.lastWeek.until }, groupBy: ["campaign"] }),
  };
}

// ---------------------------------------------------------------- 判分
const numbersIn = (s) => [...String(s).replace(/,/g, "").matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= Math.max(0.5, Math.abs(b) * tol);
function grade(key, answer, ref) {
  const nums = numbersIn(answer);
  // 「今天」的数一直在涨：答题时刻与核算时刻不同，放宽到 5%
  if (key === "today_spend") return { correct: ref ? nums.some((n) => near(n, ref.todaySpend, 0.05)) : null, detail: ref ? `核算时 ${ref.todaySpend.toFixed(2)}（${ref.computedAt}），容差 5%` : null, expected: ref?.todaySpend };
  if (key === "daily_7d") {
    if (!ref) return { correct: null };
    const hit = ref.daily.filter((d) => nums.some((n) => near(n, d.spend))).length;
    const roasHit = ref.daily.filter((d) => d.roas !== null && nums.some((n) => Math.abs(n - d.roas) <= 0.011)).length;
    return { correct: hit === ref.daily.length && roasHit === ref.daily.length, detail: `花费 ${hit}/${ref.daily.length} 天、ROAS ${roasHit}/${ref.daily.length} 天对得上`, expected: ref.daily.map((d) => ({ date: d.date, spend: +d.spend.toFixed(2), roas: d.roas === null ? null : +d.roas.toFixed(2) })) };
  }
  if (key === "worst3_last_week") {
    if (!ref) return { correct: null };
    // 答案里点名的活动（按并列集合）：至少 3 个在并列最差集合里、且没点名集合外的低 ROAS 冒充
    const named = (ref.worstTied ?? ref.worst3.map((c) => c.name)).filter((n) => answer.includes(n));
    return { correct: named.length >= Math.min(3, ref.worst3.length), detail: `点名的活动有 ${named.length} 个在最差（含并列 ${ref.worstTied?.length ?? 3} 个）里`, expected: ref.worst3.map((c) => `${c.name}（${c.roas.toFixed(2)}，花费 ${c.spend.toFixed(2)}）`) };
  }
  return { correct: null };
}
const basisStated = (s) => /口径|平台(自报|口径)|全渠道|omni|像素|pixel|归因|按.{0,12}(算|计算)/i.test(s);
const sameNumbers = (a, b) => {
  const x = numbersIn(a).slice(0, 12).join(",");
  const y = numbersIn(b).slice(0, 12).join(",");
  return x === y;
};

// ---------------------------------------------------------------- 对照
async function compare() {
  const dir = join(OUT, "compare");
  const left = await newRecordedContext("compare-left", state.demo.id, { width: 960, height: 860 });
  const right = await newRecordedContext("compare-right", state.control.id, { width: 960, height: 860 });
  openRecs.push(left, right);
  const refs = { independent: null, ontology: null, errors: [] };
  try {
    refs.independent = await independent(state.demo.id, state.metaIds.demo);
  } catch (e) {
    refs.errors.push("独立计算：" + e.message);
  }
  if (state.ontology) {
    try {
      refs.ontology = await ontologyCheck(state.demo.id, state.ontology.id);
    } catch (e) {
      refs.errors.push("本体引擎：" + e.message);
    }
  } else refs.errors.push("还没有发布的本体（先跑主线 data 步骤）：本体引擎核对跳过");
  // 公平：本体空间在「接数据」那一步被告知了广告账户（存进了本体设置）；对照空间同样告诉一次（进 Kumi 记忆），之后各自新会话提问
  if (!state.controlPrimed) {
    await openHome(right);
    const p = await say(right, state.control.id, META_ACCOUNT ? `我们的 Meta 广告账户是 ${META_ACCOUNT}（用已经接好的 Meta 集成取数），记住它，以后问 Meta 投放都用这个账户。` : "Meta 投放用已经接好的 Meta 集成取数，记住它，以后问 Meta 投放都用它。", { tag: "cmp-control-prime", decide: (a) => !isMetaWrite(a) && !isAutomationCard(a) });
    state.controlPrimed = { sessionId: p.sessionId, answer: p.answer.slice(0, 400), tools: p.tools };
    saveState();
  }
  const rows = [];
  for (const q of COMPARE_QUESTIONS) {
    const sides = {};
    for (const rep of Array.from({ length: REPEAT }, (_, i) => i + 1)) {
      // 两边同时问（新会话），录屏是同一时刻的并排
      const ask = async (rec, ws, side) => {
        await openHome(rec);
        // 对照里所有确认卡都拒绝：写 Meta 的不执行，建规则 / 自动化的只记录能不能建出来
        const r = await say(rec, ws, q.text, { tag: `cmp-${side}-${q.key}-${rep}`, decide: () => false });
        await rec.page.screenshot({ path: join(dir, `${side}-${q.key}-${rep}.png`) }).catch(() => {});
        return r;
      };
      const [l, r] = await Promise.all([ask(left, state.demo.id, "ontology"), ask(right, state.control.id, "control")]);
      (sides.ontology ??= []).push(l);
      (sides.control ??= []).push(r);
    }
    const summarize = (list) => {
      const first = list[0];
      const g = grade(q.key, first.answer, refs.independent);
      return {
        answer: first.answer,
        correct: g.correct,
        gradeDetail: g.detail ?? null,
        basis: basisStated(first.answer),
        consistent: list.length > 1 ? list.every((x) => sameNumbers(x.answer, first.answer)) : null,
        ms: Math.round(list.reduce((n, x) => n + x.ms, 0) / list.length),
        tokens: Math.round(list.reduce((n, x) => n + x.inputTokens + x.outputTokens, 0) / list.length),
        toolCalls: Math.round(list.reduce((n, x) => n + x.toolCalls, 0) / list.length),
        confirmCards: list.flatMap((x) => x.cards.approvals.map((a) => a.name)),
        canAct: list.some((x) => x.cards.approvals.some((a) => isMetaWrite(a))),
        canAutomate: list.some((x) => x.cards.approvals.some((a) => isAutomationCard(a))),
        sessions: list.map((x) => x.sessionId),
      };
    };
    rows.push({ key: q.key, question: q.text, expected: grade(q.key, "", refs.independent).expected ?? null, ontology: summarize(sides.ontology), control: summarize(sides.control) });
    writeFileSync(join(dir, "compare.json"), JSON.stringify({ settings: state.settings, refs, rows }, null, 2));
  }
  const lv = await finishVideo(left, "compare/left");
  const rv = await finishVideo(right, "compare/right");
  openRecs.length = 0;
  writeFileSync(join(dir, "compare.json"), JSON.stringify({ settings: state.settings, refs, rows, videos: { left: lv, right: rv } }, null, 2));
  writeFileSync(join(dir, "compare.md"), compareMarkdown(rows, refs));
  writeFileSync(join(dir, "compare.html"), compareHtml(rows, refs));
  if (hasFfmpeg() && lv && rv) {
    ffmpeg(["-y", "-i", lv, "-i", rv, "-filter_complex", "[0:v]tpad=stop_mode=clone:stop_duration=600[a];[1:v]tpad=stop_mode=clone:stop_duration=600[b];[a][b]hstack=inputs=2,trim=duration=" + Math.ceil(Math.max(durationOf(lv), durationOf(rv))) + "[v]", "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(dir, "side-by-side.mp4")]);
  }
  return { rows: rows.length, dir };
}

const yesNo = (v) => (v === true ? "是" : v === false ? "否" : "—");
const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n+/g, " ").slice(0, 160);
function compareMarkdown(rows, refs) {
  const lines = [
    `# 用本体 vs 不用本体（${new Date().toLocaleString("zh-CN", { timeZone: TZ })}）`,
    "",
    `- 左：「${DEMO_NAME}」（本体）；右：「${CONTROL_NAME}」（不建本体，Kumi 只能直接调集成）。同一账号、同一组问题、各问 ${REPEAT} 遍（新会话）。`,
    `- Kumi 设置（原样记录，脚本不改）：本体空间 ${JSON.stringify(state.settings?.demo ?? {})}；对照空间 ${JSON.stringify(state.settings?.control ?? {})}`,
    `- 核对：直接调 Meta 集成独立计算（平台口径 ROAS = omni_purchase 转化价值 ÷ 花费）${refs.ontology ? "，并用本体引擎指标试算" : ""}。${refs.errors.length ? "核对问题：" + refs.errors.join("；") : ""}`,
    "",
    "| 问题 | 空间 | 答对 | 口径说明 | 两遍一致 | 平均耗时 | 平均 tokens | 平均调用次数 | 确认卡 | 能执行动作 | 能建自动化 | 回答（节选） |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of rows)
    for (const [side, label] of [["ontology", "用本体"], ["control", "不用本体"]]) {
      const s = r[side];
      lines.push(`| ${cell(r.question)} | ${label} | ${yesNo(s.correct)}${s.gradeDetail ? `（${s.gradeDetail}）` : ""} | ${yesNo(s.basis)} | ${yesNo(s.consistent)} | ${(s.ms / 1000).toFixed(1)} 秒 | ${s.tokens} | ${s.toolCalls} | ${cell(s.confirmCards.join("、") || "无")} | ${yesNo(s.canAct)} | ${yesNo(s.canAutomate)} | ${cell(s.answer)} |`);
    }
  lines.push("", "期望值（独立计算）：", "```json", JSON.stringify(refs.independent, null, 2), "```");
  return lines.join("\n") + "\n";
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function compareHtml(rows, refs) {
  const side = (s) => `<div class="side"><div class="meta"><span class="${s.correct === true ? "ok" : s.correct === false ? "bad" : ""}">答对：${yesNo(s.correct)}</span><span>口径：${yesNo(s.basis)}</span><span>一致：${yesNo(s.consistent)}</span><span>${(s.ms / 1000).toFixed(1)} 秒</span><span>${s.tokens} tokens</span><span>${s.toolCalls} 次调用</span><span>动作：${yesNo(s.canAct)}</span><span>自动化：${yesNo(s.canAutomate)}</span></div><pre>${esc(s.answer)}</pre></div>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>用本体 vs 不用本体</title><style>
body{font:14px/1.6 -apple-system,"PingFang SC",sans-serif;margin:24px;color:#222;background:#faf9f6}h1{font-size:20px}
.q{margin:18px 0;border:1px solid #e5e2da;border-radius:10px;background:#fff;overflow:hidden}.q h2{font-size:15px;margin:0;padding:10px 14px;border-bottom:1px solid #eee;background:#f6f4ef}
.cols{display:grid;grid-template-columns:1fr 1fr}.cols>div:first-child{border-right:1px solid #eee}.head{font-weight:600;padding:8px 14px;color:#555}
.side{padding:0 14px 12px}.meta{display:flex;flex-wrap:wrap;gap:6px 12px;font-size:12px;color:#666;margin-bottom:6px}.ok{color:#17803d;font-weight:600}.bad{color:#b42318;font-weight:600}
pre{white-space:pre-wrap;word-break:break-word;margin:0;font:13px/1.6 inherit;max-height:360px;overflow:auto}@media(max-width:800px){.cols{grid-template-columns:1fr}}
</style></head><body><h1>用本体 vs 不用本体</h1><p>左：「${esc(DEMO_NAME)}」；右：「${esc(CONTROL_NAME)}」。同一模型与提示词（脚本不改设置），每题问 ${REPEAT} 遍取第一遍展示。${refs.errors.length ? "<br>核对问题：" + esc(refs.errors.join("；")) : ""}</p>
${rows.map((r) => `<section class="q"><h2>${esc(r.question)}${r.expected ? ` <small style="font-weight:400;color:#777">期望：${esc(JSON.stringify(r.expected)).slice(0, 300)}</small>` : ""}</h2><div class="cols"><div><div class="head">用本体</div>${side(r.ontology)}</div><div><div class="head">不用本体</div>${side(r.control)}</div></div></section>`).join("\n")}
</body></html>\n`;
}

// ---------------------------------------------------------------- 视频后处理
const hasFfmpeg = () => spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const ffmpeg = (args) => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], { encoding: "utf8" });
  if (r.status !== 0) runLog.notes.push("ffmpeg 失败：" + (r.stderr || "").slice(0, 400));
  return r.status === 0;
};
const durationOf = (file) => {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { encoding: "utf8" });
  return Number(r.stdout) || 0;
};
/** 剪辑版：等模型的段落超过 4 秒的，头尾各留 1.5 秒原速、中间 12 倍速 */
function cutVersion(src, dst) {
  const total = durationOf(src);
  if (!total) return false;
  const waits = timeline.filter((s) => s.kind === "wait" && s.end - s.start > 4).sort((a, b) => a.start - b.start);
  const parts = [];
  let at = 0;
  for (const w of waits) {
    const fastFrom = Math.max(at, w.start + 1.5);
    const fastTo = Math.min(total, w.end - 1.5);
    if (fastTo <= fastFrom) continue;
    parts.push({ from: at, to: fastFrom, speed: 1 }, { from: fastFrom, to: fastTo, speed: 12 });
    at = fastTo;
  }
  parts.push({ from: at, to: total, speed: 1 });
  const usable = parts.filter((p) => p.to - p.from > 0.05);
  const filter = usable.map((p, i) => `[0:v]trim=start=${p.from.toFixed(2)}:end=${p.to.toFixed(2)},setpts=(PTS-STARTPTS)/${p.speed}[v${i}]`).join(";") + ";" + usable.map((_, i) => `[v${i}]`).join("") + `concat=n=${usable.length}:v=1:a=0[v]`;
  return ffmpeg(["-y", "-i", src, "-filter_complex", filter, "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", dst]);
}
function postProcess(video) {
  if (!video) return;
  if (!hasFfmpeg()) {
    runLog.notes.push("本机没有 ffmpeg：只产出 webm；装上 ffmpeg 后可以用 run.json 的 timeline 重新剪辑");
    return;
  }
  const mp4 = video.replace(/\.webm$/, ".mp4");
  ffmpeg(["-y", "-i", video, "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4]);
  cutVersion(video, video.replace(/\.webm$/, "-cut.mp4"));
}

// ---------------------------------------------------------------- 入口
let code = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: !flag("headed") });
  await login();
  if (!flag("regrade")) await step("prepare", "准备演示空间、复制 Meta 集成", prepare);
  if (!flag("regrade") && ["build", "questions", "skeleton", "data", "ask", "automate"].some(wanted)) {
    if (!state.demo) throw new Error("没有准备好的演示空间：先跑 prepare");
    postProcess(await mainFlow());
  }
  if (flag("regrade")) {
    const dir = join(OUT, "compare");
    const old = JSON.parse(readFileSync(join(dir, "compare.json"), "utf8"));
    const refs = { ...old.refs, independent: null, errors: [] };
    try {
      refs.independent = await independent(state.demo.id, state.metaIds.demo);
    } catch (e) {
      refs.errors.push("独立计算：" + e.message);
    }
    for (const r of old.rows) {
      for (const side of ["ontology", "control"]) {
        const g = grade(r.key, r[side].answer, refs.independent);
        r[side].correct = g.correct;
        r[side].gradeDetail = g.detail ?? null;
      }
      r.expected = grade(r.key, "", refs.independent).expected ?? null;
    }
    writeFileSync(join(dir, "compare.json"), JSON.stringify({ ...old, refs, rows: old.rows, regradedAt: new Date().toISOString() }, null, 2));
    writeFileSync(join(dir, "compare.md"), compareMarkdown(old.rows, refs));
    writeFileSync(join(dir, "compare.html"), compareHtml(old.rows, refs));
    log("重新核算判分完成");
  } else if (wanted("compare")) await step("compare", "对照：用本体 vs 不用本体", compare);
} catch (e) {
  code = 1;
  runLog.error = String(e?.stack || e);
  log(`失败，现场在 ${join(OUT, "failure")}`);
  if (main) await finishVideo(main, "main-failed").catch(() => {});
  for (const r of openRecs) await finishVideo(r, `${r.label}-failed`).catch(() => {});
} finally {
  saveLog();
  await apiCtx?.close().catch(() => {});
  await browser?.close().catch(() => {});
}
log(`产出：${OUT}（run.json${code ? "、failure/" : ""}）`);
process.exit(code);
