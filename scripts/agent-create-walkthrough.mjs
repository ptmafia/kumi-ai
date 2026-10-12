// 新建 Agent（方案 B）走查（docs/superpowers/specs/2026-10-09-agent-create-design.md §6）：在临时数据目录上启动生产构建，
// 模型是脚本里的假 OpenAI 兼容服务（看到 submit_agent_draft 工具就按系统提示词要求的语言交一份草稿）。走一遍：
//   没有模型（描述框还在、起草不可用、「先添加模型」+「手动填写」、指令为空不让创建）→ 加模型 →
//   点示例 → 起草 → 摘要卡原地改（名称、指令、去掉 / 加上能力、开场问题）→ 补一句要求换一版（改过要确认）→
//   上传头像（取景、五档预览）→ 创建并试用（存成草稿、落到试用、输入框有焦点）→ 编辑页 4 个页签（高级三组展开）→
//   换成表情头像并保存 → 历史版本里有「头像」→ 起草失败给「重试 / 手动填写」→ 第一次用的人看得懂（首屏只有一个问题、一个输入框、示例）。
// 第四轮真实模型走查后加的：起草默认只选只读能力，会写的（其他 Agent）在「可以再加」里、默认不选；保存到资产库、记忆不默认开；
//   「权限」行（编辑页「高级 · 权限」那一组）：模型要全开、描述没需要就全关，原地改；运行限制默认 200 轮、6 小时；
//   取消新建问「放弃这个新 Agent？」；试用里等你回答时刷新编辑页，试用会话接回（提问还在）；等你回答时底栏计时停住、
//   试用栏底栏的运行状态在 1280×800 / 1280×640 / 420 不截断；回答后「用时」的悬停提示写「另等你 N」。
// 编辑页「高级 · 权限」的「保存记忆」与新建页同一条规则：随时可开、一并打开记忆；关掉不动记忆；关掉记忆它跟着关；保存重载一致。
// 2026-10-10：起草按意图初始化——确认卡上有提示词模板、运行（档位与理由；连接不支持推理时不显示推理）、评估用例，能改能去掉；
//   创建后模板与档位写进配置，评估用例写进这个 Agent 的默认评估集（标「起草生成，可修改」），质量页签里看得到。
// 2026-10-09：「添加能力」里的「内置技能」是开关的视图（勾技能构建 = 打开「技能构建」，反过来一样，保存重载一致）；开关按结果命名
//   （代码执行/ 技能构建 / 应用构建 / 集成构建）；工作空间没准备好时应用构建与「应用构建」灰着、写明原因。
// 几何：1280×800、1280×640、420×800 × 中英日：新建页（描述、确认卡、头像弹层）与编辑页 4 个页签——不裁切、没有横向滚动、
// 弹层在窗口里、小尺寸头像可读（侧栏 16px 的图片头像回落成首字）。
// 实测改前改后：编辑页每个页签的设置项数、说明文字段数、屏数（滚动高度 ÷ 可视高度）。
// 用法：npm run build && node scripts/agent-create-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.AGENT_CREATE_WALK_OUT || join("/tmp/kumi-agent-create-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 测试图片：400×300 的真 PNG（左右两种颜色，取景能看出差别）
function png(w, h) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const warm = x < w / 2;
      raw[i] = warm ? 236 : 70;
      raw[i + 1] = warm ? 150 : 110;
      raw[i + 2] = warm ? 90 : 200;
    }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const photo = join(out, "avatar-source.png");
writeFileSync(photo, png(400, 300));
const svg = join(out, "evil.svg");
writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');

// ---- 假模型
const bodies = [];
const textOf = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const DRAFTS = {
  zh: (refined, system = "") => ({
    name: refined ? "小红书活动策划助手" : "活动策划助手",
    description: refined ? "为小红书种草活动出方案与预算表" : "根据目标和预算产出活动方案与预算表",
    instructions:
      "你负责帮市场团队策划营销活动。\n先问清活动目标、目标人群、预算和时间；信息不全时用表单一次问完。\n方案要包含：活动主题、时间线、渠道组合、预算拆分、预期指标。\n预算拆分做成表格，用指标计算器算转化率和变化率。\n数据和假设分开写；拿不到的数据直说，不编。" +
      (refined ? "\n渠道以小红书为主：笔记选题、达人合作和投放节奏分开写。" : ""),
    emoji: refined ? "📕" : "📣",
    color: refined ? "violet" : "teal",
    // 「落地页诊断」是其他 Agent（会交出工作）：描述没提到交给它，服务端把它挪进「可以再加」
    capabilities: [{ handle: "T1", reason: "算预算和转化率" }, { handle: "Z9", reason: "目录里没有" }, ...(/(A\d+) 落地页诊断/.exec(system) ? [{ handle: /(A\d+) 落地页诊断/.exec(system)[1], reason: "诊断活动落地页" }] : [])],
    // 模型想把权限全开：描述里没有对应需要，服务端全部关掉
    permissions: { memoryWrite: true, sandboxTools: true, skillCreator: true, appCreator: true, integrationCreator: true },
    starters: ["帮我策划双 11 大促", "预算 20 万，怎么分配渠道", "复盘上次会员日活动"],
    interactiveCards: true,
    suggestions: [{ name: "Google Sheets", reason: "把预算表写进表格" }],
    // 按意图初始化（2026-10-10）：模板（一个合规、一个名字要修）、运行档位、评估用例；模型连接不支持推理，reasoning 不收
    templates: [
      { name: "campaign-plan", description: "按预算出活动方案", content: "给 $1 策划一次活动，预算 $2", params: [{ name: "活动" }, { name: "预算" }] },
      { name: "Weekly Review", description: "活动周复盘", content: "复盘本周活动：$1", params: [{ name: "活动名" }] },
    ],
    reasoning: { level: "medium", reason: "不支持推理的连接不该收" },
    runLimit: { tier: "analysis", reason: "出方案要读数据、算预算，一小时够用。" },
    evalCases: [
      { input: "帮我策划双 11 大促，预算 30 万", expected: "有主题、时间线、渠道组合与预算拆分" },
      { input: "策划一次活动", expected: "先问清目标、人群、预算和时间，不编数字" },
      { input: "预算 20 万，怎么分配到小红书和抖音", expected: "给出拆分表并说明依据" },
    ],
  }),
  en: () => ({
    name: "Campaign planner",
    description: "Turns goals and budgets into campaign plans",
    instructions: "You help the marketing team plan campaigns.\nFirst clarify the goal, audience, budget and dates; ask for everything in one form.\nThe plan covers theme, timeline, channel mix, budget split and expected metrics.\nKeep data separate from assumptions and say so when data is missing.",
    emoji: "📣",
    color: "blue",
    capabilities: [{ handle: "T1", reason: "Budget math" }],
    starters: ["Plan our Black Friday campaign", "Split a $20k budget across channels"],
    interactiveCards: true,
    templates: [{ name: "campaign-plan", description: "Plan a campaign for a budget", content: "Plan a campaign for $1 with a budget of $2", params: [{ name: "Campaign" }, { name: "Budget" }] }],
    runLimit: { tier: "analysis", reason: "Planning reads data and does budget math; an hour is enough." },
    evalCases: [
      { input: "Plan our Black Friday campaign with $30k", expected: "Theme, timeline, channel mix, budget split" },
      { input: "Plan a campaign", expected: "Ask for goal, audience, budget and dates first" },
      { input: "Split $20k across Meta and Google", expected: "A split table with reasons" },
    ],
    suggestions: [{ name: "Google Sheets", reason: "Write the budget sheet" }],
  }),
  ja: () => ({
    name: "キャンペーン企画",
    description: "目標と予算からキャンペーン案を作ります",
    instructions: "あなたはマーケティングチームのキャンペーン企画を手伝います。\nまず目標、ターゲット、予算、期間を確認してください。足りない情報はフォームで一度に聞きます。\n企画にはテーマ、スケジュール、チャネル構成、予算配分、目標指標を含めます。\nデータと仮定は分けて書き、データがないときはそう伝えてください。",
    emoji: "📣",
    color: "teal",
    capabilities: [{ handle: "T1", reason: "予算の計算" }],
    starters: ["年末セールを企画して", "予算 200 万円の配分は？"],
    interactiveCards: true,
    templates: [{ name: "campaign-plan", description: "予算からキャンペーンを企画", content: "$1 のキャンペーンを予算 $2 で企画して", params: [{ name: "キャンペーン" }, { name: "予算" }] }],
    runLimit: { tier: "analysis", reason: "データを読み予算を計算するので 1 時間で足ります。" },
    evalCases: [
      { input: "年末セールを予算 300 万円で企画して", expected: "テーマ、スケジュール、チャネル構成、予算配分" },
      { input: "キャンペーンを企画して", expected: "目標、ターゲット、予算、期間を先に確認する" },
      { input: "予算 200 万円の配分は？", expected: "根拠付きの配分表" },
    ],
    suggestions: [{ name: "Google Sheets", reason: "予算表を書き込む" }],
  }),
};
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const msgs = j.messages ?? [];
    const system = textOf(msgs.find((m) => m.role === "system" || m.role === "developer"));
    const user = textOf([...msgs].reverse().find((m) => m.role === "user"));
    const drafting = (j.tools ?? []).some((t) => t.function?.name === "submit_agent_draft");
    let step = { text: "好的，我来看看。这是一次试用回复。" };
    if (drafting) {
      if (user.includes("让起草失败")) step = { text: "我不太确定。" };
      else {
        const lang = system.includes("in English") ? "en" : system.includes("in Japanese") ? "ja" : "zh";
        step = { tool: { name: "submit_agent_draft", args: DRAFTS[lang](user.includes("<refine>"), system) } };
      }
    } else if (user.includes("[提问]") && (j.tools ?? []).some((t) => t.function?.name === "ask_user")) {
      // 试用里先问一张表单，回答之后再出方案
      const answered = msgs.slice(msgs.map((m) => m.role).lastIndexOf("user") + 1).some((m) => m.role === "tool");
      step = answered ? { text: "收到预算，这是方案。" } : { tool: { name: "ask_user", args: { title: "这次活动的预算是多少？", form: { type: "object", properties: { budget: { type: "number", title: "预算" } }, required: ["budget"] } } } };
    } else if (/起标题|write titles|タイトル/.test(system)) step = { text: "活动策划" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.tool) {
      chunk({ tool_calls: [{ index: 0, id: `call_${bodies.length}`, type: "function", function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-agentcreatewalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", ALLOW_PRIVATE_NETWORK: "true", AGENT_DRAFT_PER_MINUTE: "200" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
const passed = [];
const measures = {};
let browser;
let n = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  p.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|429|502)/.test(m.text()) && errors.push(`[控制台] ${m.text()}`));
  const shot = async (name) => {
    await p.waitForTimeout(300);
    await p.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (name, fn) => {
    try {
      await fn();
      passed.push(name);
      await shot(name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };
  const check = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  const api = (method, path, body) =>
    p.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const setLang = async (lang) => {
    await p.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
  };
  /**
   * 几何：页面与主要滚动区没有横向滚动；看得见的按钮、输入框、芯片不超出窗口；按钮文字没有被裁掉（scrollWidth > clientWidth）；
   * 弹层完整在窗口里；侧栏 16px 的头像如果是图片头像要回落成首字。
   */
  const geometry = async (label, popupSel) => {
    const g = await p.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
      };
      const main = document.querySelector("[data-agent-create], [role=tabpanel]");
      const scrollers = [...document.querySelectorAll(".overflow-y-auto")].filter(visible);
      const hscroll = scrollers.filter((s) => s.scrollWidth - s.clientWidth > 1 && getComputedStyle(s).overflowX !== "auto" && getComputedStyle(s).overflowX !== "scroll").map((s) => s.className.slice(0, 40));
      const scope = main?.closest("main") ?? document.body;
      const outside = [...scope.querySelectorAll("button, input, textarea, [data-capability-chips] > span, [data-starter-chips] > span")]
        .filter(visible)
        .filter((el) => !el.closest("[role=tablist], .scroll-fade-x, [aria-hidden=true]"))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.right > vw + 1 || r.left < -1;
        })
        .map((el) => el.getAttribute("aria-label") || el.textContent.trim().slice(0, 20));
      const clipped = [...scope.querySelectorAll("button")]
        .filter(visible)
        .filter((b) => !b.closest("[role=tablist], .truncate") && !b.querySelector(".truncate") && getComputedStyle(b).whiteSpace === "nowrap" && b.scrollWidth > b.clientWidth + 1)
        .map((b) => b.getAttribute("aria-label") || b.textContent.trim().slice(0, 20));
      const pop = sel ? document.querySelector(sel) : null;
      const pr = pop?.getBoundingClientRect();
      const tiny = [...document.querySelectorAll('[data-avatar]')].filter(visible).filter((a) => a.getBoundingClientRect().width <= 16.5);
      const tinyImages = tiny.filter((a) => a.getAttribute("data-avatar") === "image").length;
      const tinyEmpty = tiny.filter((a) => !a.textContent.trim() && !a.querySelector("svg, img")).length;
      return { vw, vh, scrollW: document.documentElement.scrollWidth, hscroll, outside, clipped, pop: pr && { top: pr.top, bottom: pr.bottom, left: pr.left, right: pr.right }, tinyImages, tinyEmpty, tiny: tiny.length };
    }, popupSel ?? null);
    check(g.scrollW <= g.vw, `${label}：页面有横向滚动（${g.scrollW} > ${g.vw}）`);
    check(!g.hscroll.length, `${label}：滚动区有横向滚动：${g.hscroll.join("、")}`);
    check(!g.outside.length, `${label}：控件超出窗口：${g.outside.join("、")}`);
    check(!g.clipped.length, `${label}：按钮文字被裁掉：${g.clipped.join("、")}`);
    check(!g.tinyImages, `${label}：16px 的头像还在画图片（应回落成首字）`);
    check(!g.tinyEmpty, `${label}：16px 的头像是空的`);
    if (popupSel) {
      check(g.pop, `${label}：没有找到弹层 ${popupSel}`);
      check(g.pop.top >= 0 && g.pop.bottom <= g.vh + 1 && g.pop.left >= 0 && g.pop.right <= g.vw + 1, `${label}：弹层被窗口裁掉 ${JSON.stringify(g.pop)}（窗口 ${g.vw}×${g.vh}）`);
    }
    return g;
  };
  const card = () => p.locator("[data-draft-card]");
  const createBtn = () => p.getByRole("button", { name: "创建并试用" });

  // ---- 注册（没有模型连接）
  await p.goto(base);
  await p.locator("input").first().fill("所有者");
  await p.locator('input[type="email"]').fill("owner@example.com");
  await p.locator('input[type="password"]').fill("agent-create-pass-1");
  await p.locator('button[type="submit"]').click();
  await p.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  await api("POST", "/resources", { kind: "tool", name: "指标计算器", data: { description: "算转化率、变化率", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true } });

  await step("没有模型-描述框还在、起草不可用", async () => {
    await p.goto(base + "/#/agents/new");
    await p.getByRole("heading", { name: "你想让这个 Agent 帮你做什么？" }).waitFor();
    await p.locator("[data-no-model]").waitFor();
    await p.getByRole("textbox", { name: "你想让这个 Agent 帮你做什么？" }).fill("每周汇总渠道花费和转化");
    check(await p.getByRole("button", { name: "起草", exact: true }).isDisabled(), "没有模型时「起草」应不可点");
    check(await p.locator("[data-no-model]").getByRole("button", { name: "先添加模型" }).count(), "所有者应看到「先添加模型」");
    await geometry("没有模型");
  });
  await step("没有模型-手动填写、指令为空不让创建", async () => {
    await p.locator("[data-no-model]").getByRole("button", { name: "手动填写" }).click();
    await card().waitFor();
    await card().getByText("手动填写").waitFor();
    // 描述框里写过的话先放进指令；清空它再创建
    await card().getByRole("button", { name: "展开修改" }).click();
    await p.locator("textarea#agent-create-prompt").fill("");
    await p.locator("#agent-create-name").fill("渠道周报");
    await createBtn().click();
    await card().getByText("写一句话或选一个示例").first().waitFor();
    check(p.url().endsWith("#/agents/new"), "指令为空时不应创建");
  });
  await step("没有模型-离开要确认（问的是放弃这个新 Agent）", async () => {
    await p.getByRole("button", { name: "返回 Agent 列表" }).click();
    const dlg = p.getByRole("alertdialog");
    await dlg.getByText("放弃这个新 Agent？").waitFor();
    check(!(await dlg.getByText("放弃未保存的更改？").count()), "还没创建，不该问「放弃未保存的更改？」");
    await dlg.getByRole("button", { name: "放弃", exact: true }).click();
    await p.waitForURL((u) => u.hash === "#/agents");
  });

  // ---- 加模型
  const prov = await api("POST", "/resources", { kind: "provider", name: "DeepSeek Flash", data: { protocol: "openai", baseUrl: modelBase, model: "fake-draft" }, secret: "sk-walk" });
  check(prov.status === 201, "建模型连接失败：" + JSON.stringify(prov.body));
  // 一个已发布的其他 Agent：起草会推荐它，但描述没提到交给它，所以在「可以再加」里
  const helperAgent = await api("POST", "/resources", { kind: "agent", name: "落地页诊断", data: { prompt: "你负责诊断落地页的转化问题。", providerId: prov.body.id, description: "定位转化下降的页面和环节" } });
  check(helperAgent.status === 201, "建落地页诊断失败");
  check((await api("POST", `/agents/${helperAgent.body.id}/publish`, {})).status === 200, "发布落地页诊断失败");

  await step("第一次用的人：首屏只有一个问题、一个输入框和示例", async () => {
    // 模型是经接口加的：整页刷新拿新的 bootstrap
    await p.goto(base + "/#/agents/new");
    await p.reload();
    await p.getByRole("heading", { name: "你想让这个 Agent 帮你做什么？" }).waitFor();
    const f = await p.evaluate(() => {
      const root = document.querySelector("[data-agent-create]");
      const inView = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.top < window.innerHeight && r.bottom > 0;
      };
      return {
        headings: [...root.querySelectorAll("h2")].filter(inView).length,
        inputs: [...root.querySelectorAll("textarea, input")].filter(inView).length,
        examples: root.querySelectorAll("[data-examples] button").length,
        text: root.innerText,
      };
    });
    check(f.headings === 1 && f.inputs === 1, `首屏应只有一个问题和一个输入框：${JSON.stringify({ h: f.headings, i: f.inputs })}`);
    check(f.examples === 6, `应有 6 个场景示例，实测 ${f.examples}`);
    for (const jargon of ["prompt", "token", "MCP", "系统提示词", "temperature"]) check(!f.text.toLowerCase().includes(jargon.toLowerCase()), `首屏不该出现「${jargon}」`);
    measures.createFirstScreen = { questions: f.headings, inputs: f.inputs, examples: f.examples };
  });
  await step("点示例填进输入框", async () => {
    await p.locator("[data-examples] button").filter({ hasText: "活动策划" }).click();
    const v = await p.getByRole("textbox", { name: "你想让这个 Agent 帮你做什么？" }).inputValue();
    check(v.startsWith("帮我策划营销活动"), "示例没有填进输入框：" + v);
  });
  await step("起草-确认卡", async () => {
    await p.getByRole("button", { name: "起草", exact: true }).click();
    await card().waitFor({ timeout: 20000 });
    check((await p.locator("#agent-create-name").inputValue()) === "活动策划助手", "名称不对");
    const chips = await p.locator("[data-capability-chips] > span").allInnerTexts();
    check(chips.some((c) => c.includes("指标计算器")), "推荐的能力里应有「指标计算器」：" + chips.join("|"));
    check(chips.length === 2, "工具 1 个 + 默认开着的交互卡片（保存到资产库、记忆不再默认开），越界的已过滤：" + chips.join("|"));
    const more = await p.locator("[data-capability-more] button").allInnerTexts();
    check(more.length === 1 && more[0].includes("落地页诊断"), "其他 Agent 应在「可以再加」里、默认不选：" + more.join("|"));
    const perm = await card().locator("[data-permission-summary]").innerText();
    check(perm === "需要确认的操作都先问你", "模型要全开的权限应被关掉，只剩「需要确认的操作都先问你」：" + perm);
    await p.locator("[data-suggestions]").getByText("建议连接 Google Sheets").waitFor();
    await p.getByText(/起草推荐的 1 个能力不在这个工作空间里/).waitFor();
    await geometry("确认卡");
  });
  await step("确认卡-取消问「放弃这个新 Agent？」", async () => {
    await p.locator('header[aria-label="新建 Agent"]').getByRole("button", { name: "取消", exact: true }).click();
    const dlg = p.getByRole("alertdialog");
    await dlg.getByText("放弃这个新 Agent？").waitFor();
    await dlg.getByText("还没有创建，草稿里的内容离开后不会保留。").waitFor();
    check(!(await dlg.getByText(/对「.*」的修改还没有保存/).count()), "不该说「对 X 的修改还没有保存」");
    await shot("取消新建-确认");
    await dlg.getByRole("button", { name: "取消", exact: true }).click();
    await card().waitFor();
  });
  await step("确认卡-原地改", async () => {
    await p.locator("#agent-create-name").fill("双 11 活动策划");
    await card().getByRole("button", { name: "展开修改" }).click();
    const prompt = p.locator("textarea#agent-create-prompt");
    await prompt.fill((await prompt.inputValue()) + "\n活动结束后一周内给出复盘。");
    // 「可以再加」点一下加上；「+ 添加」里勾上记忆、再从芯片上移除
    await card().getByRole("button", { name: "添加「落地页诊断」" }).click();
    await card().getByRole("button", { name: "添加", exact: true }).first().click();
    await p.getByRole("checkbox", { name: "记忆", exact: true }).click();
    await p.keyboard.press("Escape");
    await card().getByRole("button", { name: "移除「记忆」" }).click();
    const chips = await p.locator("[data-capability-chips] > span").allInnerTexts();
    check(chips.some((c) => c.includes("落地页诊断")) && !chips.some((c) => c.trim() === "记忆" || c.includes("「记忆」")), "能力芯片没有按操作变化：" + chips.join("|"));
    check(!(await p.locator("[data-capability-more]").count()), "加上之后「可以再加」里就没有了");
    // 「权限」行原地改：开「代码执行」与「技能构建」（开关按结果命名）
    await card().getByRole("button", { name: "修改权限" }).click();
    const pop = p.locator("[data-slot=popover-content]");
    await pop.getByRole("switch", { name: "代码执行", exact: true }).click();
    await pop.getByRole("switch", { name: "代码执行前确认" }).waitFor();
    await pop.getByRole("switch", { name: "技能构建", exact: true }).click();
    check(!!(await pop.getByRole("switch", { name: "应用构建", exact: true }).count()), "新建页「调整」里有「应用构建」");
    check(!(await pop.getByRole("switch", { name: "自动运行", exact: true }).count()), "自动运行不在新建页开");
    // 第五轮走查：「保存记忆」不再灰掉——打开时一并打开记忆（芯片出现），关掉不动记忆
    const memSwitch = pop.getByRole("switch", { name: "保存记忆", exact: true });
    check(await memSwitch.isEnabled(), "「保存记忆」应能直接打开");
    await pop.getByText("打开时会一并打开「记忆」").waitFor();
    await memSwitch.click();
    await p.locator("[data-capability-chips]").getByText("记忆", { exact: true }).waitFor();
    check((await memSwitch.getAttribute("aria-checked")) === "true", "打开后应是开着的");
    await memSwitch.click();
    await geometry("权限弹层", "[data-slot=popover-content]");
    // 第一项（保存记忆）整行在窗口里，没被顶边裁掉
    const first = await memSwitch.locator("xpath=ancestor::label[1]").boundingBox();
    check(first && first.y >= 0 && first.y + first.height <= (p.viewportSize()?.height ?? 800), "权限弹层第一项被裁掉：" + JSON.stringify(first));
    await shot("权限-原地改");
    await p.keyboard.press("Escape");
    await card().getByRole("button", { name: "移除「记忆」" }).click();
    const perm = await card().locator("[data-permission-summary]").innerText();
    check(perm === "需要确认的操作都先问你 · 代码执行 · 技能构建", "权限摘要没有跟着变：" + perm);
    await p.locator("[data-starter-chips] button").filter({ hasText: "帮我策划双 11 大促" }).click();
    await p.getByRole("textbox", { name: "开场问题 1" }).fill("帮我策划双 11 大促，预算 30 万");
    await p.keyboard.press("Enter");
    await p.locator("[data-starter-chips]").getByText("帮我策划双 11 大促，预算 30 万").waitFor();
  });
  await step("补一句要求换一版（改过要先确认）", async () => {
    await p.getByRole("textbox", { name: "补充要求" }).fill("更偏向小红书");
    await p.getByRole("button", { name: "换一版" }).click();
    await p.getByRole("alertdialog").getByText("换一版会替换你在卡片上的修改。").waitFor();
    await p.getByRole("alertdialog").getByRole("button", { name: "换一版" }).click();
    await p.waitForFunction(() => document.querySelector("#agent-create-name")?.value === "小红书活动策划助手", null, { timeout: 20000 });
    const last = bodies.filter((b) => (b.tools ?? []).some((t) => t.function?.name === "submit_agent_draft")).at(-1);
    const user = textOf((last.messages ?? []).filter((m) => m.role === "user").at(-1));
    check(user.includes("<refine>") && user.includes("<previous>"), "换一版应带上补充要求与上一版");
  });
  await step("头像-上传图片取景", async () => {
    await card().getByRole("button", { name: "更换头像" }).click();
    const pop = p.locator("[data-slot=popover-content]");
    await pop.getByRole("radio", { name: "上传图片" }).click();
    await pop.locator("[data-avatar-file]").setInputFiles(svg);
    await pop.getByText("只支持 PNG、JPG、WebP 图片").waitFor();
    await pop.locator("[data-avatar-file]").setInputFiles(photo);
    await pop.locator("[data-avatar-crop] img").waitFor();
    const crop = pop.locator("[data-avatar-crop]");
    const b = await crop.boundingBox();
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.down();
    await p.mouse.move(b.x + b.width / 2 + 40, b.y + b.height / 2, { steps: 4 });
    await p.mouse.up();
    await pop.getByRole("slider", { name: "缩放" }).fill("1.6");
    check((await pop.locator("[data-avatar-previews] > *").count()) === 5, "应有五档预览");
    await geometry("头像弹层", "[data-slot=popover-content]");
  });
  await step("头像-使用", async () => {
    await p.locator("[data-slot=popover-content]").getByRole("button", { name: "使用", exact: true }).click();
    await card().locator('[data-avatar="image"]').waitFor();
  });
  await step("换一版之后再改能力与权限", async () => {
    await card().getByRole("button", { name: "添加「落地页诊断」" }).click();
    await card().getByRole("button", { name: "移除「落地页诊断」" }).waitFor();
    await card().getByRole("button", { name: "修改权限" }).click();
    await p.locator("[data-slot=popover-content]").getByRole("switch", { name: "技能构建", exact: true }).click();
    await p.keyboard.press("Escape");
    await card().locator("[data-permission-summary]").getByText("需要确认的操作都先问你 · 技能构建").waitFor();
  });
  // 2026-10-10：按意图初始化的几项（提示词模板、运行、评估用例）都在卡片上、能改能去掉
  await step("确认卡-按意图初始化的几项", async () => {
    const tpl = card().locator("[data-draft-templates]");
    await tpl.getByText("/campaign-plan").waitFor();
    await tpl.getByText("/weekly-review").waitFor();
    await card().locator("[data-draft-run]").getByText("出方案要读数据、算预算，一小时够用。").waitFor();
    check(!(await card().getByRole("combobox", { name: "思考等级" }).count()), "连接不支持推理时不显示推理深度");
    await card().locator("[data-draft-evals]").getByText(/3 条 · 起草生成，可修改/).waitFor();
    await geometry("确认卡（按意图初始化）");
    await shot("确认卡-按意图初始化");
    // 去掉一个模板
    await tpl.getByRole("button", { name: "移除「/weekly-review」" }).click();
    check(!(await tpl.getByText("/weekly-review").count()), "模板没去掉");
    // 评估用例：打开对话框删掉一条、改一条
    await card().locator("[data-draft-evals]").getByRole("button", { name: "查看与修改" }).click();
    const dlg = p.getByRole("dialog");
    await dlg.locator("[data-eval-case]").first().waitFor();
    await shot("确认卡-评估用例对话框");
    await dlg.getByRole("button", { name: "删除用例 3" }).click();
    await dlg.getByRole("textbox", { name: "用例 1 期望要点" }).fill("有主题、时间线、渠道组合、预算拆分与预期 ROI");
    await dlg.getByRole("button", { name: "完成" }).click();
    await card().locator("[data-draft-evals]").getByText(/2 条 · 起草生成，可修改/).waitFor();
  });
  let agentId = "";
  await step("创建并试用-存成草稿、落到试用", async () => {
    await createBtn().click();
    await p.waitForURL((u) => /^#\/agents\/agent_/.test(u.hash), { timeout: 15000 });
    agentId = new URL(p.url()).hash.split("/")[2].split("?")[0];
    await p.getByRole("tab", { name: "基本", selected: true }).waitFor();
    const trial = p.getByRole("complementary", { name: "试用" });
    await trial.locator("[data-trial-empty]").waitFor();
    await p.waitForFunction(() => !!document.activeElement?.closest('[aria-label="试用"]') && document.activeElement.tagName === "TEXTAREA", null, { timeout: 5000 });
    const a = (await api("GET", `/resources/${agentId}`)).body;
    check(a.data.status === "draft", "新建应是草稿");
    check(a.name === "小红书活动策划助手", "名称不对：" + a.name);
    check(a.data.avatar?.type === "image" && a.data.avatar.data.startsWith("data:image/") && a.data.avatar.thumb, "头像应是图片（256 + 64）");
    check(a.data.toolIds.length === 1 && a.data.interactiveUi === true && a.data.skillCreator === true && a.data.artifactEnabled === false && a.data.subAgentIds.length === 1, "能力不对：" + JSON.stringify({ t: a.data.toolIds, s: a.data.skillCreator, art: a.data.artifactEnabled, sub: a.data.subAgentIds }));
    check(a.data.soloMode === false && a.data.autoApprove.length === 0 && a.data.sandboxTools === false && a.data.memoryWrite === false, "权限不对：" + JSON.stringify({ solo: a.data.soloMode, auto: a.data.autoApprove, sb: a.data.sandboxTools }));
    check(a.data.maxTurns === 60 && a.data.timeoutSeconds === 3600, "运行限制应是起草挑的「分析」档（60 轮、1 小时）：" + JSON.stringify([a.data.maxTurns, a.data.timeoutSeconds]));
    check(a.data.promptTemplates.length === 1 && a.data.promptTemplates[0].name === "campaign-plan" && a.data.promptTemplates[0].params?.length === 2, "提示词模板应只剩 campaign-plan：" + JSON.stringify(a.data.promptTemplates));
    check(a.data.reasoningLevel === "off", "连接不支持推理，不该写推理深度：" + a.data.reasoningLevel);
    const policy = (await api("GET", `/evals/agents/${agentId}/policy`)).body;
    check(!!policy.defaultSetId, "评估用例应写进这个 Agent 的默认评估集");
    const set = (await api("GET", `/evals/sets/${policy.defaultSetId}`)).body;
    check(set.data.cases.length === 2 && set.data.cases.every((c) => c.tags?.includes("draft")) && set.data.cases[0].expectedOutput.includes("预期 ROI"), "评估集里的用例不对：" + JSON.stringify(set.data.cases));
    check(a.data.starters.length === 3 && a.data.description.includes("小红书"), "开场问题或介绍不对");
    const boot = (await api("GET", "/bootstrap")).body.resources.find((r) => r.id === agentId);
    check(boot.data.avatar.thumb && !boot.data.avatar.data, "bootstrap 只带缩略图");
  });
  await step("试用-发一条", async () => {
    const trial = p.getByRole("complementary", { name: "试用" });
    await trial.locator("[data-trial-empty] button").first().click();
    await trial.getByLabel("发送给 Agent 的消息").press("Enter");
    await trial.getByText("这是一次试用回复").waitFor({ timeout: 20000 });
  });
  await step("试用-等你回答时刷新，试用会话接回", async () => {
    const trial = p.getByRole("complementary", { name: "试用" });
    await trial.getByLabel("发送给 Agent 的消息").fill("[提问] 帮我策划一次会员日活动");
    await trial.getByLabel("发送给 Agent 的消息").press("Enter");
    await trial.locator("[data-question]").waitFor({ timeout: 20000 });
    await trial.locator("[data-run-status]").waitFor();
    const before = await trial.locator("[data-run-status]").innerText();
    await p.waitForTimeout(2500);
    check((await trial.locator("[data-run-status]").innerText()) === before, `等你回答时计时应停住：${before} → ${await trial.locator("[data-run-status]").innerText()}`);
    await p.reload();
    const again = p.getByRole("complementary", { name: "试用" });
    await again.locator("[data-question]").waitFor({ timeout: 15000 });
    check(!(await again.locator("[data-trial-empty]").count()), "刷新后试用栏不该是空的");
    await again.getByText("帮我策划一次会员日活动").first().waitFor();
    await again.locator("[data-run-status]").waitFor();
    check(/1 项等你处理|1 项待处理/.test(await again.locator("[data-run-status]").innerText()), "刷新后底栏应写 1 项等你处理");
  });
  // 试用栏底栏的运行状态：三种尺寸下各段不截断、不出输入框、不压停止键（第四轮走查：1280 宽时「运行中 · 1 …」「1 项等…」）
  for (const lang of ["zh", "en", "ja"])
  for (const [w, h] of [
    [1280, 800],
    [1280, 640],
    [420, 800],
  ])
    await step(`试用栏底栏运行状态-${lang}-${w}x${h}`, async () => {
      await setLang(lang);
      await p.setViewportSize({ width: w, height: h });
      await p.reload();
      // 窄屏的试用区是「试用」按钮打开的覆盖层（role=dialog）
      const label = { zh: "试用", en: "Try it", ja: "試用" }[lang];
      if (w < 768) await p.getByRole("button", { name: label, exact: true }).first().click();
      const trial = p.locator(`aside[aria-label="${label}"]`);
      await trial.locator("[data-run-status]").waitFor({ timeout: 15000 });
      await p.waitForTimeout(300);
      const g = await trial.evaluate((root) => {
        const r = (el) => el.getBoundingClientRect();
        const bar = root.querySelector("[data-run-status]");
        const composer = root.querySelector("[data-composer-root]");
        const stop = [...root.querySelectorAll("[data-composer-root] button")].filter((b) => b.getBoundingClientRect().width > 0).at(-1);
        const parts = [...bar.querySelectorAll("[data-run-status-part] > :last-child")].map((el) => {
          const shown = [...el.querySelectorAll("span")].find((x) => getComputedStyle(x).display !== "none") ?? el;
          return { text: shown.textContent, clipped: shown.scrollWidth > shown.clientWidth + 1 || r(shown).width < 8 };
        });
        return { parts, title: bar.getAttribute("title"), inside: r(bar).left >= r(composer).left - 1 && r(bar).right <= r(composer).right + 1, overStop: stop ? r(bar).right > r(stop).left + 0.5 : false };
      });
      check(g.parts.length >= 2 && g.parts.every((x) => !x.clipped), `${w}×${h}：底栏运行状态被截断：${JSON.stringify(g.parts)}`);
      check(g.parts.some((x) => /\d/.test(x.text)) && /1/.test(g.parts.at(-1).text), `${lang} ${w}×${h}：数字看不见：${JSON.stringify(g.parts)}`);
      check(g.inside && !g.overStop, `${w}×${h}：底栏运行状态出了输入框或压住停止键`);
      check((g.title ?? "").length > g.parts.map((x) => x.text).join(" · ").length - 1, `${lang} ${w}×${h}：悬停提示应是完整的一句：${g.title}`);
      await shot(`试用栏底栏-${lang}-${w}x${h}`);
      measures[`trialStatus-${lang}-${w}x${h}`] = g.parts.map((x) => x.text).join(" · ");
    });
  await step("试用-回答之后完成，「用时」悬停写另等你", async () => {
    await setLang("zh");
    await p.setViewportSize({ width: 1280, height: 800 });
    await p.reload();
    const trial = p.getByRole("complementary", { name: "试用" });
    const q = trial.locator("[data-question]").last();
    await q.waitFor({ timeout: 15000 });
    await q.locator("input").first().fill("50000");
    await q.getByRole("button", { name: /提交|发送|确定/ }).last().click();
    await trial.getByText("收到预算，这是方案。").waitFor({ timeout: 20000 });
    const dur = trial.locator("[data-run-duration]").last();
    await dur.waitFor({ timeout: 10000 });
    check(/另等你/.test((await dur.getAttribute("title")) ?? ""), "「用时」的悬停提示应写另等你：" + (await dur.getAttribute("title")));
  });
  await step("会话列表里试用会话带「试用」标记", async () => {
    await p.goto(base + "/#/sessions?kind=debug");
    await p.getByText("试用 · 小红书活动策划助手").first().waitFor();
    await p.getByText("试用", { exact: true }).first().waitFor();
    check(!(await p.getByText("调试", { exact: true }).count()), "界面上不应再出现「调试」");
  });
  await step("资产库里的 Agent 用类型图标，不放头像（fix/asset-type-icons）", async () => {
    await p.goto(base + "/#/assets");
    const row = p.locator("li[data-row]").filter({ hasText: "小红书活动策划助手" });
    await row.locator("svg.lucide-bot").waitFor();
    check(!(await row.locator("[data-avatar]").count()), "资产库的 Agent 行不应显示头像");
  });
  await step("编辑页开场问题是芯片", async () => {
    await p.goto(base + `/#/agents/${agentId}`);
    const chips = p.locator("#agent-field-starters [data-starter-chips]");
    await chips.getByRole("button", { name: "删除开场问题 3" }).click();
    await chips.getByRole("button", { name: "添加" }).click();
    await p.getByRole("textbox", { name: "开场问题 3" }).fill("复盘双 11 的渠道效果");
    await p.keyboard.press("Enter");
    await chips.getByText("复盘双 11 的渠道效果").waitFor();
    await p.locator('header[aria-label="编辑器页头"]').getByRole("button", { name: "保存", exact: true }).click();
    await p.getByText("Agent 已保存").waitFor();
    const a = (await api("GET", `/resources/${agentId}`)).body;
    check(a.data.starters.at(-1) === "复盘双 11 的渠道效果", "开场问题没保存：" + JSON.stringify(a.data.starters));
  });
  await step("编辑页-质量里有起草生成的默认评估集", async () => {
    await p.goto(base + `/#/agents/${agentId}?tab=quality`);
    const line = p.locator("[data-default-eval-set]");
    await line.waitFor({ timeout: 10000 });
    check(/2 条/.test(await line.innerText()) && /起草生成，可修改/.test(await line.innerText()), "默认评估集一行不对：" + (await line.innerText()));
    await shot("编辑页-质量-默认评估集");
    await line.getByRole("button", { name: "查看与修改" }).click();
    await p.locator("[data-draft-case]").first().waitFor();
    await shot("评估集-起草生成的用例");
  });
  await step("侧栏 16px 头像回落成首字", async () => {
    await p.goto(base + "/#/");
    await p.waitForTimeout(500);
    await geometry("首页（侧栏小头像）");
  });

  // ---- 编辑页 4 个页签与实测
  const measureTab = async (tab) =>
    p.evaluate(() => {
      const panel = document.querySelector("[role=tabpanel]");
      const settings = panel.querySelectorAll('input:not([type=file]):not([type=search]), textarea, [role=switch], [role=combobox], [aria-label="更换头像"], [data-capability-list], [id="agent-field-autoApprove"], [id="agent-field-subAgentIds"]').length;
      const notes = [...panel.querySelectorAll("p")].filter((x) => x.className.includes("text-caption") && x.className.includes("text-ink-3") && x.textContent.trim().length > 8).length;
      return { settings, notes, screens: Math.round((panel.scrollHeight / panel.clientHeight) * 10) / 10 };
    });
  for (const [tab, label] of [
    ["basic", "基本"],
    ["capabilities", "能力"],
    ["advanced", "高级"],
    ["quality", "质量"],
  ])
    await step(`编辑页-${label}`, async () => {
      await p.goto(base + `/#/agents/${agentId}?tab=${tab}`);
      await p.getByRole("tab", { name: new RegExp(`^${label}`), selected: true }).waitFor();
      await p.waitForTimeout(300);
      if (tab === "advanced") {
        measures.advancedCollapsed = await measureTab(tab);
        for (const g of ["权限", "模型与运行", "提示词模板"]) {
          const b = p.getByRole("button", { name: new RegExp(`^${g}`) });
          if ((await b.getAttribute("aria-expanded")) === "false") await b.click();
        }
        await p.getByRole("switch", { name: "自动运行", exact: true }).waitFor();
        await p.getByRole("spinbutton", { name: "最大轮数" }).waitFor();
        const limits = await p.getByRole("button", { name: /^模型与运行/ }).innerText();
        check(/最多 60 轮 · 1 小时/.test(limits) && !/3600/.test(limits), "模型与运行组摘要应写起草挑的「分析」档 最多 60 轮 · 1 小时：" + limits);
        await p.getByText("现在是 1 小时。", { exact: false }).first().waitFor();
        await p.getByText("等你确认或回答的时间不算", { exact: false }).first().waitFor();
      }
      if (tab === "capabilities") {
        await p.getByRole("button", { name: "添加能力" }).click();
        await p.getByRole("dialog").getByText("添加能力").first().waitFor();
        await shot("编辑页-添加能力对话框");
        await p.keyboard.press("Escape");
      }
      measures[tab] = await measureTab(tab);
      await geometry(`编辑页 ${label}`);
    });
  await step("编辑页-换成表情头像并保存，进历史版本", async () => {
    await p.goto(base + `/#/agents/${agentId}`);
    await p.getByRole("button", { name: "更换头像" }).click();
    const pop = p.locator("[data-slot=popover-content]");
    await pop.getByRole("radio", { name: "表情与图标" }).click();
    await pop.getByRole("searchbox").fill("图表");
    await pop.getByRole("button", { name: "📊" }).click();
    await pop.getByRole("radio", { name: "紫色" }).click();
    await pop.getByRole("button", { name: "使用", exact: true }).click();
    await p.locator('header[aria-label="编辑器页头"]').getByRole("button", { name: "保存", exact: true }).click();
    await p.getByText("Agent 已保存").waitFor();
    const a = (await api("GET", `/resources/${agentId}`)).body;
    check(a.data.avatar?.type === "emoji" && a.data.avatar.value === "📊" && a.data.color === "violet", "表情头像没有保存：" + JSON.stringify(a.data.avatar));
    await p.locator('header[aria-label="编辑器页头"]').getByRole("button", { name: "历史版本" }).click();
    const drawer = p.getByRole("dialog");
    await drawer.getByRole("button", { name: /^v1\D/ }).click();
    await drawer.getByRole("cell", { name: "头像", exact: true }).waitFor();
    await drawer.getByRole("cell", { name: "图片", exact: true }).waitFor();
  });
  await p.keyboard.press("Escape");
  // 编辑页「高级 · 权限」的「保存记忆」与新建页「调整」同一条规则（shared/agent-memory.ts）：随时可开、打开时一并打开记忆；
  // 关掉它不动记忆；在「能力」里关掉记忆，它跟着关；保存、重新载入后一致
  await step("编辑页-保存记忆随时可开，与记忆联动", async () => {
    const memWrite = () => p.getByRole("switch", { name: "保存记忆", exact: true });
    const memOn = () => p.getByRole("switch", { name: "记忆", exact: true });
    const checked = async (sw) => (await sw.getAttribute("aria-checked")) === "true";
    const openAdvanced = async () => {
      await p.getByRole("tab", { name: "高级" }).click();
      const b = p.getByRole("button", { name: /^权限/ });
      if ((await b.getAttribute("aria-expanded")) === "false") await b.click();
      await memWrite().waitFor();
    };
    const openCaps = async () => {
      await p.getByRole("tab", { name: /^能力/ }).click();
      await memOn().waitFor();
    };
    const save = async () => {
      await p.locator('header[aria-label="编辑器页头"]').getByRole("button", { name: "保存", exact: true }).click();
      await p.getByText("Agent 已保存").last().waitFor();
      await p.waitForTimeout(300);
      return (await api("GET", `/resources/${agentId}`)).body.data;
    };
    await p.goto(base + `/#/agents/${agentId}?tab=capabilities`);
    await memOn().waitFor();
    // 起点：记忆关（新建时去掉了记忆芯片）
    if (await checked(memOn())) {
      await memOn().click();
      await save();
    }
    await openAdvanced();
    check(await memWrite().isEnabled(), "记忆关着时「保存记忆」不应灰掉");
    await p.getByText("打开时会一并打开「记忆」").waitFor();
    check(!(await p.getByText("先在「能力」里开启", { exact: false }).count()), "不应再让人去「能力」里先开记忆");
    await memWrite().click();
    check(await checked(memWrite()), "打开后应是开着的");
    await shot("编辑页-打开保存记忆");
    await openCaps();
    check(await checked(memOn()), "打开保存记忆应一并打开记忆");
    await shot("编辑页-能力里记忆跟着开");
    // 关掉保存记忆，记忆不动
    await openAdvanced();
    await memWrite().click();
    await openCaps();
    check(await checked(memOn()), "关掉保存记忆不应动记忆");
    // 再打开、保存、重新载入：两个都开
    await openAdvanced();
    await memWrite().click();
    let d = await save();
    check(d.memoryEnabled === true && d.memoryWrite === true, "保存后应两个都开：" + JSON.stringify([d.memoryEnabled, d.memoryWrite]));
    await p.reload();
    await openAdvanced();
    check(await checked(memWrite()), "重新载入后保存记忆应开着");
    // 在「能力」里关掉记忆：保存记忆跟着关
    await openCaps();
    check(await checked(memOn()), "重新载入后记忆应开着");
    await memOn().click();
    await openAdvanced();
    check(!(await checked(memWrite())), "关掉记忆后保存记忆应跟着关");
    await p.getByText("打开时会一并打开「记忆」").waitFor();
    d = await save();
    check(d.memoryEnabled === false && d.memoryWrite === false, "保存后应两个都关：" + JSON.stringify([d.memoryEnabled, d.memoryWrite]));
    await p.reload();
    await openAdvanced();
    check(!(await checked(memWrite())), "重新载入后保存记忆应关着");
    await openCaps();
    check(!(await checked(memOn())), "重新载入后记忆应关着");
  });
  // 2026-10-10：起草按意图初始化——确认卡上有提示词模板、运行（档位与理由；连接不支持推理时不显示推理）、评估用例，能改能去掉；
//   创建后模板与档位写进配置，评估用例写进这个 Agent 的默认评估集（标「起草生成，可修改」），质量页签里看得到。
// 2026-10-09：「添加能力」里的「内置技能」是开关的视图（取代 K-21）——勾技能构建 = 打开「技能构建」，反过来也一样；
  // 工作空间没准备好时应用构建不能勾、写明原因（所有者有「去设置」）；「高级」里「应用构建」同样灰着；保存重载一致
  await step("编辑页-内置技能与开关双向联动", async () => {
    const checked = async (el) => (await el.getAttribute("aria-checked")) === "true";
    const boot = (await api("GET", "/bootstrap")).body.settings;
    const appReady = boot.sandboxReady === true && boot.publish?.available === true && boot.publish?.enabled === true;
    const openPicker = async () => {
      await p.getByRole("tab", { name: /^能力/ }).click();
      await p.getByRole("button", { name: "添加能力" }).click();
      await p.locator("[data-builtin-skills]").waitFor();
    };
    const closePicker = async () => {
      await p.getByRole("dialog").getByRole("button", { name: "完成" }).click();
      await p.getByRole("dialog").waitFor({ state: "detached" });
    };
    const openAdvanced = async () => {
      await p.getByRole("tab", { name: "高级" }).click();
      const b = p.getByRole("button", { name: /^权限/ });
      if ((await b.getAttribute("aria-expanded")) === "false") await b.click();
      await p.getByRole("switch", { name: "技能构建", exact: true }).waitFor();
    };
    await p.goto(base + `/#/agents/${agentId}?tab=capabilities`);
    const saveNow = async () => {
      await p.locator('header[aria-label="编辑器页头"]').getByRole("button", { name: "保存", exact: true }).click();
      await p.getByText("Agent 已保存").last().waitFor();
      await p.waitForTimeout(300);
    };
    // 起点：技能构建关（新建时开着的，先关掉存一次）
    await openAdvanced();
    if (await checked(p.getByRole("switch", { name: "技能构建", exact: true }))) {
      await p.getByRole("switch", { name: "技能构建", exact: true }).click();
      await saveNow();
    }
    await openPicker();
    const group = p.locator("[data-builtin-skills]");
    for (const name of ["技能构建", "应用构建", "集成构建", "交互卡片技能"]) await group.getByRole("checkbox", { name }).waitFor();
    const skillBox = group.getByRole("checkbox", { name: "技能构建" });
    check(!(await checked(skillBox)), "技能构建关着时技能构建不该勾着");
    const appBox = group.getByRole("checkbox", { name: "应用构建" });
    if (!appReady) {
      check(await appBox.isDisabled(), "工作空间没准备好时应用构建不能勾");
      await group.locator("[data-app-gap]").first().waitFor();
      const gap = await group.locator("[data-app-gap]").first().innerText();
      check(/平台还没有开通执行服务|工作空间还没开通应用发布/.test(gap), "应写明工作空间缺什么");
      // 执行服务由平台开通（所有者也改不了）：写明找平台管理员、不给去设置；缺应用发布时才给去设置
      if (/平台还没有开通执行服务/.test(gap)) check(/平台管理员/.test(gap) && !(await group.getByRole("button", { name: /去设置/ }).count()), "执行服务没开通时应提示找平台管理员、不给去设置");
      else await group.getByRole("button", { name: /去设置/ }).first().waitFor();
    }
    await group.scrollIntoViewIfNeeded();
    await shot("编辑页-添加能力-内置技能");
    // 勾技能构建 → 「高级 · 权限」的技能构建开了
    await skillBox.click();
    check(await checked(skillBox), "勾上后应是勾着的");
    await closePicker();
    await p.locator('[data-builtin-row="skillCreator"]').waitFor();
    await shot("编辑页-已添加里的内置技能");
    await openAdvanced();
    check(await checked(p.getByRole("switch", { name: "技能构建", exact: true })), "勾技能构建应打开「技能构建」");
    if (!appReady) {
      check(await p.getByRole("switch", { name: "应用构建", exact: true }).isDisabled(), "工作空间没准备好时「应用构建」不能打开");
      await p.locator("#agent-field-appCreator [data-app-gap]").waitFor();
    }
    await p.locator("#agent-field-appCreator").scrollIntoViewIfNeeded();
    await shot("编辑页-高级-应用构建");
    // 反过来：关掉技能构建 → 技能构建不勾
    await p.getByRole("switch", { name: "技能构建", exact: true }).click();
    await openPicker();
    check(!(await checked(p.locator("[data-builtin-skills]").getByRole("checkbox", { name: "技能构建" }))), "关掉「技能构建」后技能构建应不勾");
    await p.locator("[data-builtin-skills]").getByRole("checkbox", { name: "技能构建" }).click();
    await closePicker();
    // 保存、重新载入：两边一致
    await saveNow();
    check((await api("GET", `/resources/${agentId}`)).body.data.skillCreator === true, "保存后 skillCreator 应开着");
    await p.reload();
    await openAdvanced();
    check(await checked(p.getByRole("switch", { name: "技能构建", exact: true })), "重新载入后技能构建应开着");
    await openPicker();
    check(await checked(p.locator("[data-builtin-skills]").getByRole("checkbox", { name: "技能构建" })), "重新载入后技能构建应勾着");
    await closePicker();
  });
  // 抽屉关掉后焦点回到「历史版本」按钮：等它落定再测聚焦
  await p.waitForTimeout(600);
  await step("首页去选择模型-打开基本页签并聚焦模型", async () => {
    await p.goto(base + `/#/agents/${agentId}?tab=advanced`);
    await p.goto(base + `/#/agents/${agentId}?tab=basic&focus=model`);
    await p.getByRole("tab", { name: "基本", selected: true }).waitFor();
    await p.waitForFunction(() => document.activeElement?.id === "agent-field-providerId", null, { timeout: 5000 });
  });
  await step("保存校验没过-切到出错字段的页签", async () => {
    await p.goto(base + `/#/agents/${agentId}?tab=quality`);
    await p.getByRole("tab", { name: "高级" }).click();
    const limits = p.getByRole("button", { name: /^模型与运行/ });
    if ((await limits.getAttribute("aria-expanded")) === "false") await limits.click();
    await p.getByRole("spinbutton", { name: "最大轮数" }).fill("0");
    await p.getByRole("tab", { name: "基本" }).click();
    await p.locator('header[aria-label="编辑器页头"]').getByRole("button", { name: "保存", exact: true }).click();
    await p.getByRole("tab", { name: "高级", selected: true }).waitFor();
    await p.waitForFunction(() => document.activeElement?.id === "agent-field-maxTurns", null, { timeout: 5000 });
    await p.getByRole("spinbutton", { name: "最大轮数" }).fill("60");
  });
  await step("起草失败-给重试与手动填写", async () => {
    await p.goto(base + "/#/agents/new");
    await p.getByRole("alertdialog").getByRole("button", { name: "放弃", exact: true }).click({ timeout: 3000 }).catch(() => {});
    await p.getByRole("textbox", { name: "你想让这个 Agent 帮你做什么？" }).fill("让起草失败：随便做点什么");
    await p.getByRole("button", { name: "起草", exact: true }).click();
    const alert = p.locator("[data-draft-error]");
    await alert.waitFor({ timeout: 20000 });
    await alert.getByText("模型没有按要求返回结果").waitFor();
    await alert.getByRole("button", { name: "手动填写" }).click();
    await card().waitFor();
    await card().locator("[data-prompt-preview]").getByText("让起草失败").waitFor();
  });
  const audit = (await api("GET", "/audit?action=agent.draft")).body?.entries ?? [];
  if (!audit.some((e) => e.detail?.outcome === "ok") || !audit.some((e) => e.detail?.outcome === "failed")) errors.push("审计里应有成功与失败的起草记录");

  // ---- 三种窗口 × 三种语言
  const sizes = [
    [1280, 800],
    [1280, 640],
    [420, 800],
  ];
  for (const lang of ["zh", "en", "ja"]) {
    await setLang(lang);
    for (const [w, h] of sizes) {
      await p.setViewportSize({ width: w, height: h });
      const tag = `${lang}-${w}x${h}`;
      await step(`几何-${tag}-描述`, async () => {
        await p.goto(base + "/#/agents");
        await p.goto(base + "/#/agents/new");
        await p.reload();
        await p.locator("[data-agent-create=describe]").waitFor();
        await p.locator("[data-examples] button").first().click();
        await geometry(`${tag} 描述`);
      });
      await step(`几何-${tag}-确认卡`, async () => {
        await p.locator("[data-agent-create] [data-slot=button]").filter({ has: p.locator(".lucide-sparkles") }).first().click();
        await card().waitFor({ timeout: 20000 });
        await geometry(`${tag} 确认卡`);
        await card().locator("[aria-haspopup=dialog]").first().click();
        await geometry(`${tag} 头像弹层`, "[data-slot=popover-content]");
        await p.keyboard.press("Escape");
        // 权限弹层：「调整」滚到窗口底部附近再打开（弹层往上翻），第一项不被顶边裁掉（第五轮走查）
        const adjust = card().locator("[data-permission-line] button");
        await adjust.scrollIntoViewIfNeeded();
        await adjust.evaluate((el) => el.scrollIntoView({ block: "end" }));
        await adjust.click();
        await geometry(`${tag} 权限弹层`, "[data-slot=popover-content]");
        const first = await p.locator("[data-slot=popover-content] label").first().boundingBox();
        check(first && first.y >= 0 && first.y + first.height <= h + 1, `${tag} 权限弹层第一项被裁掉：${JSON.stringify(first)}`);
        await shot(`权限弹层-${tag}`);
        await p.keyboard.press("Escape");
      });
      for (const tab of ["basic", "capabilities", "advanced", "quality"])
        await step(`几何-${tag}-编辑页-${tab}`, async () => {
          await p.goto(base + `/#/agents/${agentId}?tab=${tab}`);
          await p.getByRole("alertdialog").getByRole("button").last().click({ timeout: 1500 }).catch(() => {});
          await p.locator("[role=tabpanel]").waitFor();
          const closed = p.locator('[role=tabpanel] button[aria-controls^="agent-advanced-"][aria-expanded=false]');
          if (tab === "advanced") while (await closed.count()) await closed.first().click();
          await p.waitForTimeout(200);
          await geometry(`${tag} 编辑页 ${tab}`);
        });
    }
  }
  await setLang("zh");
} catch (e) {
  errors.push(`[脚本] ${e.message}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  model.close();
}
writeFileSync(join(out, "measures.json"), JSON.stringify(measures, null, 2));
console.log(`截图：${out}`);
console.log(`实测：${JSON.stringify(measures)}`);
console.log(`通过 ${passed.length} 步`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  " + e);
  process.exit(1);
}
console.log("全部通过");
