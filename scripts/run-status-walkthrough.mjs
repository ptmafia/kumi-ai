// 运行中与等待走查（docs/ui-patterns.md「运行中与等待」，计划 docs/superpowers/plans/2026-10-09-run-status.md）：
// 在临时数据目录上启动生产构建，模型是脚本里的假 OpenAI 兼容服务，按用户消息里的标记控时：
//   [慢首字] 首字前等 2.5 秒、中途停顿 1.5 秒 · [工具] 调一个 1.5 秒的工具再回答 · [慢工具 N] 调一个 N 毫秒的工具 ·
//   [推理] 先推理 5.2 秒 · [确认] 调要确认的工具 · [失败] 模型报错 · [停止] 慢慢输出（中途点停止）· [子] 交给子 Agent · @ 点名另一个 Agent ·
//   [循环] 每轮都发同一批 6 个计算器调用（收尾轮 tool_choice none 才回答）· [上限] 每轮算一个新数（最大轮数 3）· [上限硬] 收尾轮也不肯停
// 检查：
//   1. 署名在发送瞬间出现（含 @ 点名、子 Agent 的状态行）；第一个字前后，署名与回复的上边缘不动（逐帧采样）；
//   2. 操作行流式中就占好高度，完成时位置与高度不变；步骤组折叠是连续的（逐帧高度单调、没有大跳）；CLS ≈ 0；
//   3. 全屏只有一处在循环动画（署名，或文字末尾的停顿点）；等你确认、失败、停止后没有任何循环动画；
//   4. 3 秒后有计时、15 秒说明、60 秒换一句；推理结束留「思考了 N 秒」；失败「没能完成」、停止「已停止」；
//   5. 未读点：运行在你离开时结束 → 两个标签页的侧栏都有点、标题有「1 个新结果」；打开会话 → 两个标签页都清掉；另一台设备刷新后一致；
//   6. 减少动态效果：运行中没有任何循环动画，文字信息不变；
//   7. 1280×800 / 1280×640 / 420×800 × 中英日：没有横向滚动，署名与状态行不出正文列，底栏运行状态不出输入框、不压发送键；截图；
//   8. 录屏（webm）与关键帧；
//   第四轮真实模型走查后加的：15 / 60 秒说明在窗口里看得见（不只读屏）；等你确认时底栏计时停住、悬停写「另等你 N」，
//   结束行「用时」不算等你的时间；侧栏收起成图标栏时，有新结果的按钮带墨靛点、名字里写数量。
//   10. 运行保护（docs/ui-patterns.md「运行中与等待」的「平台干预」）：重复调用的步骤标「重复调用，已复用结果」、提示「已提醒收尾」「已要求收尾」、
//       达到最大轮数给出总结 →「已达到上限 · 已给出总结 · 用时」，收尾也不肯停 →「已停止」+「已达到最大轮数」；刷新后都还在。
//   11. 第五轮真实模型走查：[只说要问] 只说「我用一张表单问齐」就结束 → 平台补一轮隐藏提醒 → 提问卡出现；会话里只有「已提醒提问」，看不到提醒原文。
//   12. 第六轮真实模型走查：[自行处理] 计算器第一次参数不对失败、第二次成功 → 底栏写「1 个已自行处理」、不写「个失败」；步骤列表里那一步仍标失败。
// 用法：npm run build && node scripts/run-status-walkthrough.mjs
//   RUN_STATUS_RECORD_ONLY=1：只录一段完整流程（不做断言），用来在旧构建上录「改之前」（在旧构建的目录里执行）。
// 环境变量：CHROME_PATH、RUN_STATUS_WALK_OUT（默认 /tmp/kumi-run-status-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync, mkdtempSync, renameSync, readdirSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const RECORD_ONLY = process.env.RUN_STATUS_RECORD_ONLY === "1";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.RUN_STATUS_WALK_OUT || join("/tmp/kumi-run-status-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假模型与假工具 ------------------------------------------------------------------------------
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const isTitle = (j) => (j.messages ?? []).some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m)));
const ANSWER = ["本周总 PV 13.1 万，", "比上周多 5.6%，", "增长主要来自自然搜索。\n\n", "需要注意的三点：\n\n", "1. 付费社交的转化率继续下滑。\n", "2. 移动端跳出率升到 58%。\n", "3. 周三有一次流量尖峰。"];
const SHORT = ["好的，", "已经处理完了。"];
let callSeq = 0;
const server = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", async () => {
    const url = req.url ?? "";
    if (url.startsWith("/tool/")) {
      const body = raw ? JSON.parse(raw) : {};
      const ms = Number(body.ms ?? (url.startsWith("/tool/slow") ? 17000 : 1500));
      await sleep(ms);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, rows: 7 }));
    }
    const j = JSON.parse(raw || "{}");
    const msgs = j.messages ?? [];
    const lastUserIdx = msgs.map((m) => m.role).lastIndexOf("user");
    const last = textOf(msgs[lastUserIdx]);
    const afterTool = msgs.slice(lastUserIdx + 1).some((m) => m.role === "tool");
    const tools = (j.tools ?? []).map((t) => ({ name: t.function?.name, desc: t.function?.description ?? "" }));
    const toolBy = (word) => tools.find((t) => t.desc.includes(word))?.name;
    if (last.includes("[失败]") && !isTitle(j)) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "模型拒绝了这次请求（走查）", type: "invalid_request_error" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    const end = () => {
      res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    };
    const call = (name, args) => {
      chunk({ role: "assistant" });
      chunk({ tool_calls: [{ index: 0, id: `call_${++callSeq}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
      chunk({}, "tool_calls");
      end();
    };
    const stream = async (parts, { first = 300, gap = 160, pauseAt = -1, pause = 0 } = {}) => {
      chunk({ role: "assistant" });
      await sleep(first);
      for (let i = 0; i < parts.length; i++) {
        if (i === pauseAt) await sleep(pause);
        chunk({ content: parts[i] });
        await sleep(gap);
      }
      chunk({}, "stop");
      end();
    };
    if (isTitle(j)) return stream(["运行状态走查"], { first: 0, gap: 0 });
    // 运行保护：收尾轮（tool_choice none）才回答；[上限硬] 连收尾轮也照样调工具
    const calls = (list) => {
      chunk({ role: "assistant" });
      list.forEach(([name, args], index) => chunk({ tool_calls: [{ index, id: `call_${++callSeq}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }));
      chunk({}, "tool_calls");
      end();
    };
    const calc = toolBy("计算器");
    // [只说要问]：只说「我先问清几个信息」就结束；平台补的隐藏提醒（原文，stripReminder 之前）来了才真的调 ask_user，答完给方案
    const rawText = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
    if (msgs.some((m) => m.role === "user" && rawText(m).includes("[只说要问]"))) {
      const nudged = msgs.some((m) => m.role === "user" && /（提醒：你说要先问清信息/.test(rawText(m)));
      if (afterTool) return stream(["按你的回答：", "预算按小红书 60% / 抖音 40% 分。"], { first: 300, gap: 200 });
      if (nudged) return call("ask_user", { title: "活动的几个关键信息", form: { type: "object", properties: { budget: { type: "number", title: "总预算" } } } });
      return stream(["已经知道：要做双十一活动。", "还缺几项信息，我用一张表单问齐。"], { first: 300, gap: 200 });
    }
    // [自行处理]：第一次调用参数不对（失败），第二次改对（成功），然后慢慢回答（留时间看底栏）
    if (last.includes("[自行处理]")) {
      const done = msgs.slice(lastUserIdx + 1).filter((m) => m.role === "tool").length;
      if (done === 0) return call(calc, { a: 120, b: 3, operation: "开方" });
      if (done === 1) return call(calc, { a: 120, b: 3, operation: "divide" });
      return stream(["第一次参数写错了，", "改过之后算出来是 40。"], { first: 5000, gap: 400 });
    }
    if (last.includes("[循环]")) {
      if (j.tool_choice === "none") return stream(["按已有结果：", "转化率 4%，环比 +10%，客单价 40 元。"], { first: 300, gap: 200 });
      return calls([[calc, { a: 120, b: 3, operation: "divide" }], [calc, { a: 40, b: 1000, operation: "rate" }], [calc, { a: 55, b: 50, operation: "change" }], [calc, { a: 7, b: 8, operation: "multiply" }], [calc, { a: 1, b: 2, operation: "add" }], [calc, { a: 9, b: 4, operation: "subtract" }]]);
    }
    if (last.includes("[上限]") || last.includes("[上限硬]")) {
      if (j.tool_choice === "none" && !last.includes("[上限硬]")) return stream(["总结：已经算完前 3 组。", "下一步建议：把剩下的数据分批再算。"], { first: 300, gap: 200 });
      return calls([[calc, { a: ++callSeq, b: 1, operation: "add" }]]);
    }
    if (j.model === "fake-sub") return stream(["三个标题：", "一周数据，一页看懂。"], { first: 2500, gap: 300 });
    if (j.model === "fake-y") return stream(["三步完成，", "手机下单更省心。"], { first: 1800, gap: 300 });
    if (!afterTool) {
      const slow = /\[慢工具 (\d+)\]/.exec(last);
      if (slow) return call(toolBy("慢工具"), { ms: Number(slow[1]) });
      if (last.includes("[工具]")) {
        await sleep(800);
        return call(toolBy("快工具"), { ms: 1500 });
      }
      if (last.includes("[确认]")) return call(toolBy("要确认"), { ms: 300 });
      if (last.includes("[子]")) return call("call_agent", { name: "子助手", input: "写三个落地页标题" });
      if (last.includes("[推理]")) {
        chunk({ role: "assistant" });
        chunk({ reasoning_content: "先看过去 8 周的边际转化……" });
        await sleep(5200);
        for (const p of ["按边际转化，", "建议自然搜索 30%、付费搜索 50%、付费社交 20%。"]) {
          chunk({ content: p });
          await sleep(200);
        }
        chunk({}, "stop");
        return end();
      }
      if (last.includes("[停止]")) return stream(ANSWER.concat(ANSWER), { first: 400, gap: 600 });
      const think = /\[慢首字 (\d+)\]/.exec(last);
      if (think) return stream(SHORT, { first: Number(think[1]), gap: 200 });
      if (last.includes("[慢首字]")) return stream(ANSWER, { first: 2500, gap: 220, pauseAt: 3, pause: 1600 });
    }
    return stream(afterTool ? ANSWER : SHORT, { first: 600, gap: 200, pauseAt: afterTool ? 3 : -1, pause: 1300 });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const fakePort = server.address().port;
const modelBase = `http://127.0.0.1:${fakePort}/v1`;

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-runstatus-"));
const app = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", ALLOW_PRIVATE_NETWORK: "true" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
app.stdout.on("data", (d) => (logs += d));
app.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await sleep(100);

const errors = [];
const passed = [];
const notes = [];
let browser;
let n = 0;

// 每个页面：累计布局偏移（不含输入后 500ms 内的），与逐帧采样器
const INIT = () => {
  window.__cls = 0;
  window.__shifts = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        if (!e.hadRecentInput) {
          window.__cls += e.value;
          window.__shifts.push({ t: Math.round(e.startTime), v: e.value, src: (e.sources ?? []).map((s) => s.node?.nodeName + "." + (s.node?.className?.baseVal ?? s.node?.className ?? "").toString().slice(0, 40)) });
        }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {
    /* 旧浏览器 */
  }
};

try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", recordVideo: { dir: join(out, "video"), size: { width: 1280, height: 800 } } });
  await ctx.addInitScript(INIT);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  p.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[控制台] ${m.text()}`));
  const shot = async (name, page = p) => {
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (name, fn) => {
    try {
      await fn();
      passed.push(name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
      // 失败的一步可能留着在跑的运行：停掉，免得后面的消息变成插话
      if (sidRef.id) {
        await p.locator('[aria-label="停止运行"]').click().catch(() => {});
        await idle(sidRef.id).catch(() => {});
      }
    }
  };
  const sidRef = { id: "" };
  const check = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  const api = (method, path, body, page = p) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const until = async (cond, ms = 20000, what = "") => {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error("等待超时 " + what);
      await sleep(60);
    }
  };
  const box = (page = p) => page.locator("textarea[data-composer]");
  const idle = async (sid, page = p) => {
    await until(async () => !(await api("GET", `/sessions/${sid}`, undefined, page)).body?.session?.activeRun, 120000, "运行结束");
    await until(async () => !(await page.locator('[aria-label="停止运行"]').count()), 10000, "停止键消失");
  };
  const send = async (text, page = p) => {
    await box(page).fill(text);
    await box(page).press("Enter");
  };
  // 文档坐标（滚动容器内容里的位置，不受贴底滚动影响）
  const docRects = (page = p) =>
    page.evaluate(() => {
      const turn = [...document.querySelectorAll("[data-transcript] > section")].at(-1);
      const sc = document.querySelector("[data-transcript]")?.parentElement;
      const y = (el) => (el ? Math.round((el.getBoundingClientRect().top + (sc?.scrollTop ?? 0)) * 10) / 10 : null);
      const hgt = (el) => (el ? Math.round(el.getBoundingClientRect().height * 10) / 10 : null);
      const by = turn?.querySelector("[data-agent-byline]");
      const prose = turn ? [...turn.querySelectorAll(".prose-chat")].at(-1) : null;
      const actions = turn ? [...turn.querySelectorAll("[data-message-actions]")].at(-1) : null;
      const group = turn?.querySelector("[data-step-group-ids]");
      return {
        bylineY: y(by),
        bylineText: by?.textContent ?? "",
        live: by?.hasAttribute("data-live") ?? false,
        userY: y(turn?.querySelector("[data-content]")),
        replyY: y(prose),
        actionsY: y(actions),
        actionsH: hgt(actions),
        actionsState: actions?.getAttribute("data-message-actions") ?? null,
        groupH: hgt(group),
        afterGroupY: group ? y(group.nextElementSibling) : null,
        cls: window.__cls,
      };
    });
  // 正在循环的动画，按「所在位置」分组：署名（头像 + 光扫是同一处）、文字末尾的停顿点、其他
  const loops = (page = p) =>
    page.evaluate(() => {
      const list = document
        .getAnimations()
        .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity)
        .map((a) => a.effect.target)
        .filter(Boolean);
      const loci = new Set(list.map((el) => el.closest("[data-agent-byline]") ?? el));
      return { count: loci.size, what: [...loci].map((el) => (el.hasAttribute?.("data-agent-byline") ? "署名" : el.className?.toString().slice(0, 40) || el.nodeName)) };
    });
  const sampleStart = (page = p) =>
    page.evaluate(() => {
      window.__samples = [];
      const sc = document.querySelector("[data-transcript]")?.parentElement;
      const tick = () => {
        const turn = [...document.querySelectorAll("[data-transcript] > section")].at(-1);
        const y = (el) => (el ? el.getBoundingClientRect().top + (sc?.scrollTop ?? 0) : null);
        const prose = turn ? [...turn.querySelectorAll(".prose-chat")].at(-1) : null;
        const group = turn?.querySelector("[data-step-group-ids]");
        const actions = turn ? [...turn.querySelectorAll("[data-message-actions]")].at(-1) : null;
        window.__samples.push({ t: performance.now(), turns: document.querySelectorAll("[data-transcript] > section").length, by: y(turn?.querySelector("[data-agent-byline]")), reply: y(prose), replyBottom: prose ? prose.getBoundingClientRect().bottom + (sc?.scrollTop ?? 0) : null, text: prose?.textContent?.length ?? 0, groupH: group?.getBoundingClientRect().height ?? null, actions: y(actions), actionsH: actions?.getBoundingClientRect().height ?? null, state: actions?.getAttribute("data-message-actions") ?? null });
        if (window.__sampling) requestAnimationFrame(tick);
      };
      window.__sampling = true;
      requestAnimationFrame(tick);
    });
  const sampleStop = (page = p) => page.evaluate(() => ((window.__sampling = false), window.__samples));
  const frames = async (name, ms, every = 120, page = p) => {
    const dir = join(out, "frames-" + name);
    mkdirSync(dir, { recursive: true });
    const end = Date.now() + ms;
    let i = 0;
    while (Date.now() < end) {
      await page.screenshot({ path: join(dir, `${String(i++).padStart(3, "0")}.png`) });
      await sleep(every);
    }
  };

  // ---- 注册、模型连接、工具、四个 Agent ------------------------------------------------------------
  await p.goto(base);
  await p.locator("input").first().fill("所有者");
  await p.locator('input[type="email"]').fill("owner@example.com");
  await p.locator('input[type="password"]').fill("run-status-pass-1");
  await p.locator('button[type="submit"]').click();
  await p.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  const prov = await api("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-main", supportsReasoning: true }, secret: "sk-walk" });
  check(prov.status === 201, "建模型连接失败：" + JSON.stringify(prov.body));
  const mkTool = async (name, desc, path, approval = false) =>
    (await api("POST", "/resources", { kind: "tool", name, data: { description: desc, type: "http", url: `http://127.0.0.1:${fakePort}${path}`, method: "POST", schema: { type: "object", properties: { ms: { type: "number" } } }, approval } })).body;
  const fast = await mkTool("报表查询", "快工具：查询报表", "/tool/fast");
  const slowT = await mkTool("全量导出", "慢工具：导出全部数据", "/tool/slow");
  const confirmT = await mkTool("修改预算", "要确认：修改广告预算", "/tool/fast", true);
  const calcT = (await api("POST", "/resources", { kind: "tool", name: "计算器", data: { description: "计算器：两数运算", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" }, operation: { type: "string" } }, required: ["a", "b", "operation"] }, headers: {}, approval: false } })).body;
  const mk = async (name, model, extra = {}) => {
    const r = await api("POST", "/resources", { kind: "agent", name, data: { description: `${name}：负责这一块`, prompt: `你是${name}。`, providerId: prov.body.id, model, sandboxTools: false, reasoningLevel: "off", ...extra } });
    check(r.body?.id, "建 Agent 失败：" + JSON.stringify(r.body));
    await api("POST", `/agents/${r.body.id}/publish`, {});
    return r.body;
  };
  const SUB = await mk("子助手", "fake-sub", { color: "violet" });
  const Y = await mk("文案助手", "fake-y", { color: "teal" });
  const X = await mk("分析助手", "fake-main", { toolIds: [fast?.id, slowT?.id, confirmT?.id, calcT?.id].filter(Boolean), subAgentIds: [SUB.id] });
  const Z = await mk("限额助手", "fake-main", { toolIds: [calcT?.id].filter(Boolean), maxTurns: 3, color: "teal" });

  // 分析助手自己的会话（单一主助手 S1-3：首页 ?agent= 只是给第一条 @ 它，会话属于 Kumi、后面的轮次由 Kumi 回答；
  // 这里要每一轮都由分析助手回答（子 Agent、工具都在它身上），所以直接建在它名下）
  const created = await api("POST", "/sessions", { agentId: X.id });
  check(created.status === 201, "建分析助手的会话失败：" + JSON.stringify(created.body));
  const sid = created.body.id;
  await p.goto(base + `/#/c/${sid}`);
  await p.reload();
  await box().waitFor();
  await send("你好");
  sidRef.id = sid;
  // 地址先变、运行后建：等回复出来再等空闲，免得下一条变成插话
  await p.getByText("已经处理完了").first().waitFor({ timeout: 20000 });
  await idle(sid);

  if (RECORD_ONLY) {
    // 改之前 / 改之后同一段流程：慢首字 → 工具 → 流式 → 完成
    await send("[工具] 这周的流量怎么样？");
    await sleep(9000);
    await idle(sid);
    await send("[慢首字] 再总结一下");
    await sleep(8000);
    await idle(sid);
    notes.push("只录屏模式：没有做断言");
  } else {
    // ---- 1. 第一个字前后：署名立刻出现、不动；回复上边缘不动；操作行预留 ----------------------------
    await step("首字前后-署名与回复不动-操作行预留", async () => {
      await sampleStart();
      // 页面里盯着：停顿呼吸点出现的那一刻记下在循环的动画（截帧期间也不会错过）
      await p.evaluate(() => {
        window.__stall = null;
        const id = setInterval(() => {
          if (!document.querySelector("[data-stall-dot]")) return;
          const list = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity).map((a) => a.effect.target).filter(Boolean);
          const loci = new Set(list.map((el) => el.closest("[data-agent-byline]") ?? el));
          window.__stall = { count: loci.size, what: [...loci].map((el) => (el.hasAttribute?.("data-agent-byline") ? "署名" : el.className?.toString().slice(0, 40) || el.nodeName)) };
          clearInterval(id);
        }, 50);
      });
      const t0 = Date.now();
      await send("[慢首字] 这周的流量怎么样？和上周比一下。");
      await until(async () => (await docRects()).live, 1500, "署名带状态");
      const before = await docRects();
      notes.push(`发送到署名出现 ${Date.now() - t0}ms：${before.bylineText}`);
      check(/正在思考/.test(before.bylineText), "首字前署名后面没有「正在思考…」：" + before.bylineText);
      check(before.bylineText.includes("分析助手"), "署名不是分析助手");
      const l = await loops();
      check(l.count === 1 && l.what[0] === "署名", "首字前循环动画不止署名一处：" + JSON.stringify(l));
      await frames("首字前后", 3200);
      await until(async () => (await docRects()).replyY !== null, 6000, "第一个字");
      // 停顿 1.6 秒时末尾有呼吸点，且这时只有它在动
      await until(async () => await p.evaluate(() => !!window.__stall), 8000, "停顿时的呼吸点");
      const l2 = await p.evaluate(() => window.__stall);
      check(l2.count === 1 && /stall-dot/.test(l2.what[0]), "停顿时循环动画不是只有末尾的点：" + JSON.stringify(l2));
      await idle(sid);
      await sleep(400);
      // 只看新的这一轮（发送前的样本是上一轮）
      const all = await sampleStop();
      // 逐帧样本落盘：偶发失败时能看到是哪一帧、正文多长（fix/run-status-flaky 就是靠它找到原因的）
      writeFileSync(join(out, "samples-首字前后.json"), JSON.stringify(all));
      const turns = Math.max(...all.map((x) => x.turns));
      const s = all.filter((x) => x.turns === turns);
      const bys = s.filter((x) => x.by !== null).map((x) => x.by);
      const firstBy = bys[0];
      check(bys.every((y) => Math.abs(y - firstBy) < 0.6), `署名移动过：${Math.min(...bys)}–${Math.max(...bys)}`);
      const replies = s.filter((x) => x.reply !== null && x.text > 0).map((x) => x.reply);
      check(replies.length > 3 && replies.every((y) => Math.abs(y - replies[0]) < 0.6), `回复上边缘移动过：${Math.min(...replies)}–${Math.max(...replies)}`);
      const act = s.filter((x) => x.actions !== null);
      const reserved = act.filter((x) => x.state === "reserved");
      const done = act.filter((x) => x.state === "true");
      check(reserved.length > 0 && done.length > 0, "没有采到预留与完成两种操作行");
      const lastRes = reserved.at(-1);
      // 比的是操作行相对正文底边的位置，不是绝对位置：服务端脱敏缓冲会扣住末尾一段没遇到空白的文字（server/redact.ts），
      // 到文本块结束才和完成一起发出；那一帧正文可能多出一行，操作行跟着下移是正文变长，不是「完成时操作行变了」。
      // 负载高时最后一个增量与完成落在同一帧的概率变大，以前比绝对 y 就偶发失败（fix/run-status-flaky）。正文本身动没动由上面的回复上边缘与 CLS 管。
      const gap = (x) => x.actions - x.replyBottom;
      check(Math.abs(gap(done[0]) - gap(lastRes)) < 0.6 && Math.abs(done[0].actionsH - lastRes.actionsH) < 0.6, `完成时操作行相对正文的位置或高度变了：${JSON.stringify(lastRes)} → ${JSON.stringify(done[0])}`);
      const after = await docRects();
      notes.push(`首字前后：署名 y=${firstBy}，回复 y=${replies[0]}，操作行 ${lastRes.actionsH}px 预留 → ${done[0].actionsH}px；CLS=${after.cls.toFixed(4)}`);
      check(after.cls < 0.02, "CLS 太大：" + after.cls);
      check((await loops()).count === 0, "完成后还有循环动画");
      await shot("完成后");
    });

    // ---- 2. 工具：状态行「正在调用」、步骤行静态点、折叠连续 -------------------------------------------
    await step("工具-状态行与步骤组平滑折叠", async () => {
      const cls0 = (await docRects()).cls;
      await sampleStart();
      await send("[工具] 查一下本周的报表");
      await until(async () => /正在调用 报表查询/.test((await docRects()).bylineText), 8000, "正在调用");
      check((await p.locator('[data-step-status="running"] .animate-spin').count()) === 0, "步骤行还在转圈");
      const l = await loops();
      check(l.count === 1 && l.what[0] === "署名", "调用工具时循环动画不止署名：" + JSON.stringify(l));
      await check((await p.locator("[data-run-status]").innerText()).includes("运行中"), "底栏没有运行状态");
      await shot("调用工具");
      await idle(sid);
      await sleep(400);
      const s = await sampleStop();
      const hs = s.map((x) => x.groupH).filter((h) => h !== null);
      const max = Math.max(...hs);
      const fin = hs.at(-1);
      // 从最高到最后：中间至少有 3 帧在两者之间（是过渡，不是一下子换掉），相邻帧变化不超过 24px
      const iMax = hs.lastIndexOf(max);
      const tail = hs.slice(iMax);
      const between = tail.filter((h) => h < max - 1 && h > fin + 1).length;
      let jump = 0;
      for (let i = 1; i < tail.length; i++) jump = Math.max(jump, Math.abs(tail[i] - tail[i - 1]));
      notes.push(`步骤组折叠：${max}px → ${fin}px，过渡中 ${between} 帧，相邻帧最大变化 ${jump.toFixed(1)}px`);
      check(between >= 3, "步骤组折叠不是连续过渡");
      check(jump <= 24, "步骤组折叠有跳变：" + jump);
      const cls = (await docRects()).cls - cls0;
      notes.push(`工具这一轮的 CLS 增量 ${cls.toFixed(4)}`);
      check(cls < 0.05, "CLS 太大：" + cls);
    });

    // ---- 3. 推理 -----------------------------------------------------------------------------------
    await step("推理-正在深入思考-思考了N秒", async () => {
      await send("[推理] 下个月的预算怎么分？");
      await until(async () => /正在深入思考/.test((await docRects()).bylineText), 8000, "正在深入思考");
      // 推理 5.2 秒：计时从第 3 秒起可见 2 秒多（以前推理 3.2 秒，「· 3 秒」只露 0.2 秒，轮询慢一点就错过）
      await until(async () => /· [345] 秒/.test((await docRects()).bylineText), 8000, "3 秒后的计时");
      await shot("推理中-带计时");
      await idle(sid);
      await p.locator("[data-reasoning-line]").last().waitFor();
      const t = await p.locator("[data-reasoning-line]").last().innerText();
      check(/思考了 [56] 秒/.test(t), "推理时长不对：" + t);
      await p.reload();
      await box().waitFor();
      check(/思考了 [56] 秒/.test(await p.locator("[data-reasoning-line]").last().innerText()), "刷新后「思考了 N 秒」不见了");
      await shot("推理结束-思考了N秒");
    });

    // ---- 4. 子 Agent 与 @ 点名 ---------------------------------------------------------------------
    await step("子Agent-状态行写子Agent在工作", async () => {
      await send("[子] 给落地页写三个标题");
      await until(async () => /子助手正在工作/.test((await docRects()).bylineText), 10000, "子助手正在工作");
      check((await loops()).count === 1, "子 Agent 工作时循环动画不止一处");
      await shot("子Agent工作中");
      await idle(sid);
    });
    await step("@点名-发送瞬间署名就是被点名的Agent", async () => {
      await box().focus();
      await p.keyboard.type("@wenan");
      await p.locator("[data-reference-picker]").waitFor();
      await sleep(400);
      await p.keyboard.press("Enter");
      await p.locator("[data-mention-token]").waitFor();
      try {
        await p.keyboard.type("首屏标题来一句");
        await p.keyboard.press("Enter");
        await until(async () => (await docRects()).live, 2000, "署名");
        const r = await docRects();
        check(r.bylineText.includes("文案助手") && /正在思考/.test(r.bylineText), "首字前署名不是被点名的文案助手：" + r.bylineText);
        check((await p.locator("[data-agent-byline]").last().getAttribute("data-agent-byline")) === "mentioned", "署名没有标点名");
        await shot("@点名-首字前");
        await idle(sid);
        // 发送后自动改回主 Agent（2026-10-09 @ Agent 方案 A）
        check(!(await p.locator("[data-mention-token]").count()), "发送后输入框开头还有点名");
      } finally {
        // 后面的步骤都要主 Agent 的工具：万一没改回，按输入框开头的 × 改回
        await idle(sid).catch(() => {});
        if (await p.locator("[data-mention-token]").count()) await p.locator("[data-mention-token] button").click().catch(() => {});
        await p.locator("[data-mention-token]").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
      }
    });

    // 15 / 60 秒说明是否真的看得见：在窗口里、不是读屏专用、有字、不透明、没被盖住
    const hintBox = () =>
      p.evaluate(() => {
        const el = document.querySelector("[data-run-hint]");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const hit = document.elementFromPoint(r.left + Math.min(40, r.width / 2), r.top + r.height / 2);
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vh: innerHeight, vw: innerWidth, opacity: Number(cs.opacity), visibility: cs.visibility, srOnly: !!el.closest(".sr-only"), text: el.textContent, onTop: !!hit && el.contains(hit) };
      });
    const hintVisible = async () => {
      const b = await hintBox();
      return !!b && !b.srOnly && b.visibility === "visible" && b.opacity > 0.5 && b.text.length > 10 && b.top >= 0 && b.bottom <= b.vh && b.left >= 0 && b.right <= b.vw && b.onTop;
    };

    // ---- 5. 等你确认：静止 ----------------------------------------------------------------------------
    await step("等你确认-一切静止", async () => {
      await send("[确认] 把日预算从 800 改到 1200");
      await p.locator("[data-approval]").first().waitFor({ timeout: 10000 });
      await until(async () => /等待你确认/.test((await docRects()).bylineText), 5000, "等待你确认");
      await sleep(300);
      const l = await loops();
      check(l.count === 0, "等你确认时还有循环动画：" + JSON.stringify(l));
      check(!(await docRects()).live, "等你确认时头像还在呼吸");
      check((await p.locator("[data-run-status]").innerText()).includes("等你确认"), "底栏没有写「等你确认」（UX 审查 #23）");
      // 等你确认时计时停住（不算等你的时间），悬停提示写「另等你 N」
      const frozen = await p.locator("[data-run-status]").innerText();
      await sleep(2500);
      check((await p.locator("[data-run-status]").innerText()) === frozen, `等你确认时底栏计时还在走：${frozen} → ${await p.locator("[data-run-status]").innerText()}`);
      check(/另等你 \d/.test((await p.locator("[data-run-status]").getAttribute("title")) ?? ""), "悬停提示没有写另等你");
      await shot("等你确认");
      await p.locator("[data-approval]").getByRole("button", { name: /允许/ }).first().click();
      await idle(sid);
      const dur = p.locator("[data-run-duration]").last();
      await dur.waitFor({ timeout: 8000 });
      let durTitle = "";
      for (let i = 0; i < 30 && !/另等你/.test(durTitle); i++) {
        durTitle = (await dur.getAttribute("title")) ?? "";
        if (!/另等你/.test(durTitle)) await sleep(100);
      }
      const run = (await api("GET", `/sessions/${sid}`)).body.runs.at(-1);
      check(/另等你/.test(durTitle), `结束行「用时」的悬停提示没有写另等你（title=${JSON.stringify(durTitle)}，用时「${(await dur.innerText()).trim()}」，runs.waitedMs=${run.waitedMs}，结束行 ${await p.locator("[data-run-duration]").count()} 个）`);
      check(run.waitedMs >= 2000, "runs.waitedMs 没有记下等你的时间：" + run.waitedMs);
    });

    // ---- 6. 失败、停止 -------------------------------------------------------------------------------
    await step("失败-没能完成-静止", async () => {
      await send("[失败] 看一下 Meta 广告的花费");
      await idle(sid);
      await until(async () => /没能完成/.test(await p.locator("[data-agent-byline]").last().innerText()), 8000, "没能完成");
      check((await loops()).count === 0, "失败后还有循环动画");
      await shot("失败");
    });
    await step("停止-已停止-静止", async () => {
      await send("[停止] 把每个渠道都详细分析一遍");
      await until(async () => (await p.locator("[data-streaming]").count()) > 0, 8000, "开始输出");
      await sleep(1200);
      await p.locator('[aria-label="停止运行"]').click();
      await idle(sid);
      await until(async () => /已停止/.test(await p.locator("[data-agent-byline]").last().innerText()), 8000, "已停止");
      check((await loops()).count === 0, "停止后还有循环动画");
      await shot("已停止");
    });

    // ---- 7. 长等待 + 三种尺寸 × 中英日几何（一个 64 秒的工具在后台跑） --------------------------------
    await step("长等待-计时-15秒与60秒说明-几何", async () => {
      const t0 = Date.now();
      // 模型 90 秒才出第一个字：「正在思考… · N 秒」、15 秒说明、60 秒换一句；中间换三种尺寸 × 三种语言量几何
      await send("[慢首字 90000] 把最近 90 天的数据好好想一想");
      await until(async () => /正在思考/.test((await docRects()).bylineText), 3000, "正在思考");
      await until(async () => /· ([3-9]|1[0-4]) 秒/.test((await docRects()).bylineText), 8000, "3 秒后的计时");
      // 15 秒说明出现的那一刻，同一次读取里看署名计时（说明与计时共用一个时钟，必须已经到 15 秒）；
      // 以前先等说明、再单独读一次署名，中间隔着另一次往返，又和产品里两个各走各的定时器叠在一起，偶发「· 14 秒」
      let at15 = null;
      await until(async () => {
        at15 = await p.evaluate(() => {
          const hint = document.querySelector("[data-run-hint]");
          const by = [...document.querySelectorAll("[data-agent-byline]")].at(-1);
          return hint ? { hint: hint.textContent ?? "", by: by?.textContent ?? "" } : null;
        });
        return !!at15;
      }, 20000, "15 秒说明");
      check(/完成后侧栏会标出来/.test(at15.hint), "15 秒说明不对");
      // 上限 19：轮询间隔与一次往返在负载下最多几百毫秒，留到 4 秒的余量
      check(/· 1[5-9] 秒/.test(at15.by), "说明出现时署名计时不对（应 ≥ 15 秒）：" + at15.by);
      await until(hintVisible, 3000, "15 秒说明在窗口里看得见").catch(async () => check(false, "15 秒说明不在窗口里看得见的地方：" + JSON.stringify(await hintBox())));
      await shot("15秒说明");
      const SIZES = [
        [1280, 800],
        [1280, 640],
        [420, 800],
      ];
      try {
        for (const lang of ["zh", "en", "ja"]) {
          await api("PATCH", "/auth/locale", { locale: lang });
          await p.evaluate((l) => localStorage.setItem("kumi-locale", l), lang);
          for (const [w, h] of SIZES) {
            await p.setViewportSize({ width: w, height: h });
            await p.goto(base + `/#/c/${sid}`);
            await p.reload();
            await box().waitFor();
            await p.locator("[data-agent-byline][data-live]").waitFor({ timeout: 8000 });
            await sleep(300);
            const g = await p.evaluate(() => {
              const r = (el) => el?.getBoundingClientRect();
              const col = r(document.querySelector("[data-transcript]"));
              const by = [...document.querySelectorAll("[data-agent-byline]")].at(-1);
              const status = by?.querySelector("[data-run-activity]");
              const root = r(document.querySelector("[data-composer-root]"));
              const bar = document.querySelector("[data-run-status]");
              const stop = document.querySelector("[data-composer-root] [aria-label]:last-of-type");
              const br = r(bar);
              const buttons = [...document.querySelectorAll("[data-composer-root] button")].filter((b) => r(b).width > 0);
              const sr = r(buttons.at(-1));
              return {
                lang: document.documentElement.lang,
                scrollW: document.documentElement.scrollWidth,
                vw: innerWidth,
                byOut: by ? r(by).right > col.right + 1 || r(by).left < col.left - 1 : true,
                statusVisible: status ? r(status).width > 20 : false,
                barIn: br ? br.left >= root.left - 1 && br.right <= root.right + 1 : false,
                barOverSend: br && sr ? br.right > sr.left + 0.5 : false,
                barText: bar?.textContent ?? "",
                stop: !!stop,
              };
            });
            const label = `${lang} ${w}×${h}`;
            check(g.lang.startsWith(lang), `${label}：语言没有切过去`);
            check(g.scrollW <= g.vw, `${label}：页面横向滚动`);
            check(!g.byOut, `${label}：署名出了正文列`);
            check(g.statusVisible, `${label}：状态行被挤没了`);
            check(g.barIn && !g.barOverSend, `${label}：底栏运行状态出了输入框或压住停止键（${g.barText}）`);
            await shot(`几何-${lang}-${w}x${h}`);
          }
        }
      } finally {
        await api("PATCH", "/auth/locale", { locale: "zh" });
        await p.evaluate(() => localStorage.setItem("kumi-locale", "zh"));
        await p.setViewportSize({ width: 1280, height: 800 });
        await p.goto(base + `/#/c/${sid}`);
        await p.reload();
        await box().waitFor();
      }
      const wait = 61000 - (Date.now() - t0);
      if (wait > 0) await sleep(wait);
      await until(async () => /1 分多钟/.test((await p.locator("[data-run-hint]").innerText().catch(() => "")) || ""), 8000, "60 秒说明");
      await until(hintVisible, 3000, "60 秒说明在窗口里看得见").catch(async () => check(false, "60 秒说明不在窗口里看得见的地方：" + JSON.stringify(await hintBox())));
      check((await p.locator("[data-run-hint]").getAttribute("data-run-hint")) === "long", "60 秒说明的标记不对");
      check(/1 分 0\d 秒/.test((await docRects()).bylineText), "60 秒后计时写法不对：" + (await docRects()).bylineText);
      check(/运行中 · 1 分/.test(await p.locator("[data-run-status]").innerText()), "底栏总时长不对");
      await shot("60秒说明");
      await p.locator('[aria-label="停止运行"]').click();
      await idle(sid);
    });

    // ---- 8. 未读点：两个标签页、另一台设备 ---------------------------------------------------------------
    await step("未读点-离开时完成-两个标签页与另一台设备一致", async () => {
      const b = await ctx.newPage();
      await b.goto(base + "/#/");
      await b.locator("[data-slot=recent-head]").waitFor();
      await send("[慢工具 7000] 再导出一次");
      await until(async () => (await docRects()).live, 3000, "开始");
      await p.goto(base + "/#/");
      await idle(sid);
      const row = (page) => page.locator(`[data-slot=recent-head] ~ div button[title*="运行状态走查"], [data-slot=recent-head] ~ div button`).filter({ has: page.locator("[data-session-unread]") });
      await until(async () => (await row(p).count()) > 0, 15000, "A 标签页的未读点");
      await until(async () => (await row(b).count()) > 0, 15000, "B 标签页的未读点");
      check(/1 个新结果/.test(await p.title()), "标题没有写 1 个新结果：" + (await p.title()));
      await shot("未读点-A");
      // 侧栏收起成图标栏：「新结果」按钮带墨靛点，名字里写数量（第四轮走查：收起时完全没有提示）
      await p.getByRole("button", { name: "收起侧栏" }).first().click();
      const railBtn = p.getByRole("button", { name: "1 个新结果" });
      await railBtn.waitFor({ timeout: 5000 });
      check((await railBtn.locator("[data-rail-unread]").count()) === 1, "图标栏的新结果按钮上没有点");
      await shot("未读点-收起的图标栏");
      await p.getByRole("button", { name: "展开侧栏" }).first().click();
      await p.locator("[data-slot=recent-head]").waitFor();
      await shot("未读点-B", b);
      const other = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", storageState: await ctx.storageState() });
      const d = await other.newPage();
      await d.goto(base + "/#/");
      await until(async () => (await row(d).count()) > 0, 15000, "另一台设备的未读点");
      await row(p).first().click();
      await p.waitForURL(/#\/c\//);
      await until(async () => (await p.locator("[data-session-unread]").count()) === 0, 5000, "A 打开后清掉");
      await until(async () => (await b.locator("[data-session-unread]").count()) === 0, 5000, "B 同步清掉");
      check(!/新结果/.test(await p.title()), "打开后标题还有新结果");
      await sleep(500);
      await d.reload();
      await d.locator("[data-slot=recent-head]").waitFor();
      await sleep(800);
      check((await d.locator("[data-session-unread]").count()) === 0, "另一台设备刷新后还有未读点");
      await shot("未读点-打开后B", b);
      await other.close();
      await b.close();
      // 在会话里、页面可见时运行结束：不出现未读点
      await send("你好");
      await idle(sid);
      await sleep(1500);
      const v = await api("GET", "/sessions?kind=conversation&archived=0&limit=30");
      check(!v.body.items.find((s) => s.id === sid)?.unread, "在会话里看着运行结束，仍然标了未读");
    });

    // ---- 9. 减少动态效果 ----------------------------------------------------------------------------
    await step("减少动态效果-没有循环动画-文字不变", async () => {
      const rm = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", reducedMotion: "reduce", storageState: await ctx.storageState() });
      const r = await rm.newPage();
      await r.goto(base + `/#/c/${sid}`);
      await r.reload();
      await box(r).waitFor();
      await send("[慢首字] 再说一遍", r);
      await until(async () => /正在思考/.test((await docRects(r)).bylineText), 3000, "正在思考");
      const l = await loops(r);
      check(l.count === 0, "减少动态效果时还有循环动画：" + JSON.stringify(l));
      await shot("减少动态效果-思考中", r);
      await idle(sid, r);
      await rm.close();
    });

    // ---- 10. 运行保护：重复调用、达到上限 -----------------------------------------------------------
    const lastTurnText = () => p.locator("[data-transcript] > section").last().innerText();
    await step("运行保护-重复调用复用结果-提醒收尾-收尾轮回答", async () => {
      await send("[循环] 把这几个数都算一下");
      await idle(sid);
      await until(async () => /客单价 40 元/.test(await lastTurnText()), 8000, "最终回答");
      const text = await lastTurnText();
      // UX 审查 #7：提醒收尾是平台内部机制，只在展开的运行详情里；转录里只有用户关心的结果，主语是回答者
      check(!/已提醒收尾|提醒 \S+ 收尾/.test(text), "「提醒收尾」不该进转录");
      check(/在重复同样的操作，已请它用现有结果回答/.test(text), "没有收尾提示");
      check(!/Agent 在重复|请 Agent/.test(text), "运行保护提示的主语应是回答者名");
      check(/12 个重复调用已复用结果/.test(text), "步骤摘要没写复用：" + text.slice(0, 300));
      check(!/已停止|没能完成/.test(await p.locator("[data-agent-byline]").last().innerText()), "完成的运行不该写停止");
      await shot("重复调用-提醒收尾");
      // 展开步骤看「重复调用，已复用结果」
      await p.locator("[data-transcript] > section").last().locator("[data-step-group-ids] button[aria-expanded=false]").first().click();
      await until(async () => (await p.locator("[data-step-reused]").count()) >= 12, 5000, "复用标记");
      await p.locator("[data-step-reused]").first().scrollIntoViewIfNeeded();
      await shot("重复调用-步骤复用标记");
      await p.reload();
      await box().waitFor();
      await until(async () => /在重复同样的操作，已请它用现有结果回答/.test(await lastTurnText()), 8000, "刷新后提示还在");
      check(!/已提醒收尾|提醒 \S+ 收尾/.test(await lastTurnText()), "刷新后「提醒收尾」也不该进转录");
      await shot("重复调用-刷新后");
    });
    await step("运行保护-达到最大轮数-给出总结-已达到上限", async () => {
      await p.goto(base + `/#/?agent=${Z.id}`);
      await p.reload();
      await box().waitFor();
      await send("[上限] 一组一组算下去");
      await p.waitForURL(/#\/c\//, { timeout: 15000 });
      const zid = p.url().split("#/c/")[1].split(/[/?]/)[0];
      sidRef.id = zid;
      await idle(zid);
      await until(async () => /已达到上限 · 已给出总结 · 用时/.test(await p.locator("[data-agent-byline]").last().innerText()), 8000, "已达到上限 · 已给出总结");
      check(/下一步建议/.test(await lastTurnText()), "没有总结");
      check(/步骤数到了上限，\S+ 先用现有结果给出总结/.test(await lastTurnText()), "没有收尾提示");
      check((await loops()).count === 0, "结束后还有循环动画");
      await shot("达到上限-已给出总结");
      await p.reload();
      await box().waitFor();
      await until(async () => (await p.locator('[data-run-ended="limited"]').count()) > 0, 8000, "刷新后结束行还在");
      // 收尾轮也不肯停：照旧「已停止」+「已达到最大轮数」
      await send("[上限硬] 继续算");
      await idle(zid);
      await until(async () => /已停止/.test(await p.locator("[data-agent-byline]").last().innerText()), 8000, "已停止");
      check(/已达到最大轮数$|已达到最大轮数\n/m.test(await lastTurnText()), "没有「已达到最大轮数」");
      await shot("达到上限-收尾失败-已停止");
      for (const [lang, want] of [["en", /Limit reached · summary given/], ["ja", /上限に到達 · まとめを出力/]]) {
        await api("PATCH", "/auth/locale", { locale: lang });
        await p.evaluate((l) => localStorage.setItem("kumi-locale", l), lang);
        await p.reload();
        await box().waitFor();
        const ended = p.locator('[data-run-ended="limited"]');
        await until(async () => (await ended.count()) > 0, 8000, "结束行 " + lang);
        check(want.test(await ended.first().innerText()), `${lang} 结束行没翻译：` + (await ended.first().innerText()));
        await ended.first().scrollIntoViewIfNeeded();
        await shot("达到上限-" + lang);
      }
      await api("PATCH", "/auth/locale", { locale: "zh" });
      await p.evaluate(() => localStorage.setItem("kumi-locale", "zh"));
    });
    // 第五轮真实模型走查：说要提问却没调 ask_user → 平台补一轮隐藏提醒 → 提问卡出现；会话里看不到提醒，
    // 「提醒 X 提问」是平台内部机制（UX 审查 #7），只在展开的运行详情里
    await step("运行保护-说要提问却没问-提醒后发出提问卡", async () => {
      await p.goto(base + `/#/?agent=${Z.id}`);
      await p.reload();
      await box().waitFor();
      await send("[只说要问] 帮我策划双十一活动");
      await p.waitForURL(/#\/c\//, { timeout: 15000 });
      const qid = p.url().split("#/c/")[1].split(/[/?]/)[0];
      sidRef.id = qid;
      await p.locator("[data-question]").first().waitFor({ timeout: 15000 });
      const text = await lastTurnText();
      check(!/已提醒提问|提醒 \S+ 提问/.test(text), "「提醒提问」不该进转录：" + text.slice(0, 300));
      check(/我用一张表单问齐/.test(text), "原来那句还在");
      check(!/提醒：你说要先问清信息/.test(await p.locator("[data-transcript]").innerText()), "隐藏提醒不该显示在会话里");
      await shot("说要提问-提醒后的提问卡");
      await p.locator("[data-question]").getByRole("button", { name: "跳过，让 Agent 自己判断" }).click();
      await idle(qid);
      await until(async () => /小红书 60%/.test(await lastTurnText()), 8000, "跳过后给出方案");
      await p.reload();
      await box().waitFor();
      await until(async () => /小红书 60%/.test(await lastTurnText()), 8000, "刷新后回答还在");
      check(!/已提醒提问|提醒 \S+ 提问/.test(await lastTurnText()), "刷新后「提醒提问」也不该进转录");
      check(!/提醒：你说要先问清信息/.test(await p.locator("[data-transcript]").innerText()), "刷新后也看不到隐藏提醒");
      await shot("说要提问-刷新后");
    });
    // 第六轮真实模型走查：失败后同一个工具又成功了 → 底栏「1 个已自行处理」，不算失败；步骤列表照实
    await step("状态栏-失败后自己处理了-已自行处理", async () => {
      await p.goto(base + `/#/?agent=${Z.id}`);
      await p.reload();
      await box().waitFor();
      await send("[自行处理] 算一下 120 除以 3");
      await p.waitForURL(/#\/c\//, { timeout: 15000 });
      const rid = p.url().split("#/c/")[1].split(/[/?]/)[0];
      sidRef.id = rid;
      await until(async () => /已自行处理/.test((await p.locator("[data-run-status]").innerText().catch(() => "")) ?? ""), 15000, "底栏的已自行处理");
      const bar = await p.locator("[data-run-status]").innerText();
      check(/1 个已自行处理/.test(bar), "底栏没写 1 个已自行处理：" + bar);
      check(!/个失败/.test(bar), "自己处理了的失败不该算进「个失败」：" + bar);
      check((await p.locator('[data-run-status-part="recovered"] button').count()) === 0, "已自行处理不该能点");
      await shot("状态栏-已自行处理");
      await idle(rid);
      await until(async () => /算出来是 40/.test(await lastTurnText()), 8000, "最终回答");
      check((await p.locator('[data-transcript] > section').last().locator('[data-step-status="error"]').count()) >= 1, "步骤列表里失败的那一步应仍标失败");
      // UX 审查 #4：自己处理了的失败不计入摘要的失败数，摘要写「1 个已自行处理」（与底栏同一说法）
      check(!/个失败/.test(await lastTurnText()) && /1 个已自行处理/.test(await lastTurnText()), "收起的步骤摘要应写 1 个已自行处理、不写失败：" + (await lastTurnText()).slice(0, 200));
      await shot("状态栏-已自行处理-步骤照实");
    });
  }

  await p.close();
  await ctx.close();
  const vids = readdirSync(join(out, "video")).filter((f) => f.endsWith(".webm"));
  if (vids[0]) renameSync(join(out, "video", vids[0]), join(out, RECORD_ONLY ? "before.webm" : "after.webm"));
} catch (e) {
  errors.push(`[走查中断] ${e.stack ?? e}`);
} finally {
  await browser?.close();
  app.kill();
  server.close();
}

console.log(`通过 ${passed.length} 项：\n  ${passed.join("\n  ")}`);
if (notes.length) console.log(`记录：\n  ${notes.join("\n  ")}`);
console.log(`截图与录屏：${out}`);
if (errors.length) {
  console.log(`失败 ${errors.length} 项：\n  ${errors.join("\n  ")}`);
  console.log(logs.slice(-3000));
  process.exit(1);
}
