// Agent 编辑页走查：在临时数据目录上启动生产构建，模型是脚本里的假 OpenAI 兼容服务。
// 2026-10-12（单一主助手 Kumi，计划 S1-6）：表单式新建页（#/agents/new 的「描述 → 起草 → 确认卡 → 创建并试用」）已删除，
//   #/agents/new 改成「让 Kumi 新建」的落点（首页、Kumi 会话输入框预填）。原来走新建流程的步骤（没有模型、首屏、示例、起草、
//   确认卡原地改、换一版、上传头像取景、创建并试用、起草生成的默认评估集、起草失败、agent.draft 审计、新建页几何）随之删掉；
//   现在注册后经接口建模型连接与「小红书活动策划助手」（草稿、图片头像、指标计算器、交互卡片、技能构建、60 轮 · 1 小时），再走编辑页。
// 现在覆盖：
//   #/agents/new 落到 Kumi 预填（没有新建表单）；
//   编辑页右栏试用：发一条、等你回答时刷新编辑页试用会话接回（提问还在）、等你回答时底栏计时停住、
//   试用栏底栏的运行状态在 1280×800 / 1280×640 / 420 × 中英日不截断；回答后「用时」的悬停提示写「另等你 N」；
//   会话列表里试用会话带「试用」标记；资产库里的 Agent 用类型图标；编辑页开场问题是芯片；
//   编辑页 4 个页签（高级三组展开，「模型与运行」摘要「最多 60 轮 · 1 小时」）与实测（设置项数、说明文字段数、屏数）；
//   换成表情头像并保存 → 历史版本 v1 里「头像 = 图片」；
//   「高级 · 权限」的「保存记忆」随时可开、一并打开记忆；关掉不动记忆；关掉记忆它跟着关；保存重载一致；
//   「添加能力」里的「内置技能」是开关的视图（勾技能构建 = 打开「技能构建」，反过来一样，保存重载一致）；工作空间没准备好时
//   应用构建与「应用构建」灰着、写明原因；首页去选择模型（?focus=model）聚焦模型；保存校验没过切到出错字段的页签。
// 几何：1280×800、1280×640、420×800 × 中英日：编辑页 4 个页签——不裁切、没有横向滚动、小尺寸头像可读（16px 的图片头像回落成首字）。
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

// ---- 测试图片：真 PNG（左右两种颜色）；头像用 256px 全图 + 64px 缩略图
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
const pngDataUrl = (w, h) => "data:image/png;base64," + png(w, h).toString("base64");

// ---- 假模型：试用里普通消息回一句；带「[提问]」的先问一张表单，回答之后再出方案
const bodies = [];
const textOf = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const msgs = j.messages ?? [];
    const system = textOf(msgs.find((m) => m.role === "system" || m.role === "developer"));
    const user = textOf([...msgs].reverse().find((m) => m.role === "user"));
    let step = { text: "好的，我来看看。这是一次试用回复。" };
    if (user.includes("[提问]") && (j.tools ?? []).some((t) => t.function?.name === "ask_user")) {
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

  // ---- 注册
  await p.goto(base);
  await p.locator("input").first().fill("所有者");
  await p.locator('input[type="email"]').fill("owner@example.com");
  await p.locator('input[type="password"]').fill("agent-create-pass-1");
  await p.locator('button[type="submit"]').click();
  await p.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  const tool = await api("POST", "/resources", { kind: "tool", name: "指标计算器", data: { description: "算转化率、变化率", type: "builtin", builtin: "calculator", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true } });
  check(tool.status === 201, "建指标计算器失败：" + JSON.stringify(tool.body));

  // ---- 加模型、经接口建 Agent（表单式新建页已删除，S1-6）：新建的是草稿（传 ready 会被 400 use_publish 挡回）
  const prov = await api("POST", "/resources", { kind: "provider", name: "DeepSeek Flash", data: { protocol: "openai", baseUrl: modelBase, model: "fake-draft" }, secret: "sk-walk" });
  check(prov.status === 201, "建模型连接失败：" + JSON.stringify(prov.body));
  const created = await api("POST", "/resources", {
    kind: "agent",
    name: "小红书活动策划助手",
    data: {
      prompt: "你负责帮市场团队策划营销活动。\n先问清活动目标、目标人群、预算和时间；信息不全时用表单一次问完。\n渠道以小红书为主：笔记选题、达人合作和投放节奏分开写。",
      description: "为小红书种草活动出方案与预算表",
      providerId: prov.body.id,
      starters: ["帮我策划双 11 大促，预算 30 万", "预算 20 万，怎么分配渠道", "复盘上次会员日活动"],
      toolIds: [tool.body.id],
      interactiveUi: true,
      skillCreator: true,
      memoryEnabled: false,
      memoryWrite: false,
      maxTurns: 60,
      timeoutSeconds: 3600,
      avatar: { type: "image", data: pngDataUrl(256, 256), thumb: pngDataUrl(64, 64) },
    },
  });
  check(created.status === 201, "建 Agent 失败：" + JSON.stringify(created.body));
  const agentId = created.body.id;
  {
    const a = (await api("GET", `/resources/${agentId}`)).body;
    check(a.data.status === "draft", "新建应是草稿：" + a.data.status);
    check(a.data.avatar?.type === "image" && a.data.avatar.thumb, "头像应是图片（256 + 64）");
    const boot = (await api("GET", "/bootstrap")).body.resources.find((r) => r.id === agentId);
    check(boot.data.avatar.thumb && !boot.data.avatar.data, "bootstrap 只带缩略图");
  }

  // S1-6：#/agents/new 不再是表单，落到首页、Kumi 输入框预填「帮我新建一个 Agent，用来」（tests/no-agent-create-cta.test.ts）
  await step("#/agents/new 落到 Kumi 预填，没有新建表单", async () => {
    await p.goto(base + "/#/");
    await p.reload();
    await p.goto(base + "/#/agents/new");
    await p.waitForURL((u) => !new URL(u).hash.startsWith("#/agents/new"), { timeout: 10000 });
    await p.waitForFunction(() => [...document.querySelectorAll("textarea")].some((x) => x.value.startsWith("帮我新建一个 Agent，用来")), null, { timeout: 10000 });
    check(!(await p.getByRole("heading", { name: "你想让这个 Agent 帮你做什么？" }).count()), "不该再有新建表单");
    check(!(await p.locator("[data-agent-create], [data-draft-card]").count()), "不该再有新建页 / 确认卡");
  });
  // 编辑页右栏就是试用（宽屏常驻）
  await step("编辑页右栏是试用，空状态有开场问题", async () => {
    await p.goto(base + `/#/agents/${agentId}`);
    await p.getByRole("tab", { name: "基本", selected: true }).waitFor();
    await p.getByRole("complementary", { name: "试用" }).locator("[data-trial-empty]").waitFor();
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
  await step("侧栏 16px 头像回落成首字", async () => {
    // 侧栏「最近」只列真实会话（试用会话不在里面）、Kumi 的会话画 Kumi 标志：建一个属于这个 Agent 的会话，行首才是它的 16px 头像
    const s = await api("POST", "/sessions", { agentId, name: "小红书选题" });
    check(s.status === 200 || s.status === 201, "建会话失败：" + JSON.stringify(s.body));
    await p.goto(base + "/#/");
    await p.reload();
    await p.locator("aside").getByText("小红书选题").first().waitFor();
    await p.waitForTimeout(300);
    const g = await geometry("首页（侧栏小头像）");
    check(g.tiny >= 1, "侧栏里应有这个 Agent 的 16px 头像");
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
        check(/最多 60 轮 · 1 小时/.test(limits) && !/3600/.test(limits), "模型与运行组摘要应写 最多 60 轮 · 1 小时：" + limits);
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
  // 编辑页「高级 · 权限」的「保存记忆」的规则（shared/agent-memory.ts）：随时可开、打开时一并打开记忆；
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
    // 起点：记忆关（经接口建的时候就关着）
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
    // 起点：技能构建关（建的时候开着的，先关掉存一次）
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

  // ---- 三种窗口 × 三种语言：编辑页 4 个页签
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
