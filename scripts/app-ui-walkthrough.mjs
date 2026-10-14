// 应用界面走查（交互卡片 P1.2，docs/superpowers/specs/2026-10-08-interactive-ui-design.md §5.5、§5.6、§13.3）：
// 生产构建 + 假 Cloudflare（发布）+ 本地「边缘」（真实分发 Worker 跑 Kumi 包装器与应用的 tools.js）+ 假模型。
// 应用发布在 https://<名字>.apps.example.com（子域名形式），浏览器里由 Playwright 把这个域名转到本地边缘；服务端的工具调用经
// APP_TOOL_URL_TEMPLATE 转到同一个边缘。
//   1. Agent 调用带界面的应用工具 → 会话里在步骤位置出现应用界面（握手、参数、结果、按内容调高度）；中英日 × 1280×800 / 1280×640 / 窄屏几何检查与截图；
//   2. 界面里选一行 → update-model-context → 下一次运行模型看到界面状态；点「用这个方案」→ ui/message 以用户身份发到会话，标「来自「预算」」；
//   3. 界面调写工具 → Kumi 弹确认（带预览：现在 / 新的日预算）→ 允许后执行，界面拿到结果；拒绝时界面收到 rejected；只给界面的工具能调；
//      界面调系统集成的写动作（kumi.integrations.call）→ 同一张确认卡，拒绝时平台收不到请求、界面收到 rejected，允许后才发出并记审计；
//   4. 展开到右侧分栏 → 卡片里显示「已在右侧打开」，分栏里新建实例重推结果；收回；
//   5. 同一工具再调一次：之前的结果只显示一行摘要和「在这里打开」，新的自动加载；
//   6. 外部 MCP 界面（§5.7）：真实的 MCP 服务（官方 SDK）带 ui:// 界面，开了「在会话里显示它的界面」；沙箱代理在 http://<h>.sandbox.localhost
//      （双层 iframe，内层注入 CSP）；界面拿到结果、调同一服务的工具（没有 readOnlyHint 的先确认）、ui/message 只填进输入框、CSP 挡住外部请求；
//      elicitation 走提问卡（标明来自 MCP 服务），回答后工具拿到值；中英日三种视口几何检查。
//   7. 应用读本体（P1 N8）：授权说明里有「读取本体「…」（指标、对象）」「执行本体动作「改名」（每次会先请你确认）」；应用页里的看板用
//      kumi.ontology.metric 取「预算合计」并显示 kumi.ontology.sourceLabel——数字与出处和 Agent 一侧（compute_metric 的同一个函数）逐字相同；
//      英文界面出处按英文写；「应用操作 → 权限」对话框里两行；Agent 会话里 compute_metric + show_card 的卡片，数字与「来源：」和应用页逐字相同；
//      点「改名」弹出动作确认卡，拒绝时应用收到 rejected，允许后执行并记审计 ontology.action（via app:<ref>）；三种视口几何检查。
// 用法：npm run build && node scripts/app-ui-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";
import { startMcpUiServer } from "../tests/helpers/mcp-ui-server.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.CARDS_WALK_OUT || join("/tmp/kumi-app-ui-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 假模型：按用户消息里的标记决定调什么 ----
const bodies = [];
// 去掉请求末尾的回复语言提醒（只在请求里，不是用户说的话）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user" && !/^<ui_context>/.test(textOf(m).trim()));
  const user = textOf(lastUser);
  const i = msgs.lastIndexOf(lastUser);
  const results = msgs.slice(i + 1).filter((m) => m.role === "tool").length;
  const tools = (j.tools ?? []).map((t) => t.function.name);
  const plan = tools.find((t) => t.startsWith("app_") && t.endsWith("__plan"));
  const mcpTool = (desc) => (j.tools ?? []).find((t) => (t.function.description ?? "").includes(desc))?.function.name;
  if (user.includes("[MCP 图]")) return results === 0 ? { calls: [{ id: `call_mcp_${bodies.length}`, name: mcpTool("画一张指标折线图"), args: { metric: "CTR" } }] } : { text: "CTR 的折线图在上面。" };
  if (user.includes("[MCP 问]")) return results === 0 ? { calls: [{ id: `call_ask_${bodies.length}`, name: mcpTool("问用户叫什么"), args: {} }] } : { text: "知道了：" + textOf(msgs.at(-1)).slice(0, 80) };
  if (user.includes("[本体数]")) {
    // 应用读本体（P1 N8）：Agent 一侧真实地 compute_metric → show_card，卡片「来源：」与应用页上的出处逐字对比
    const after = msgs.slice(i + 1);
    const mid = after.flatMap((m) => m.tool_calls ?? []).find((c) => c.function?.name === "compute_metric")?.id;
    if (results === 0) return { calls: [{ id: `call_metric_${bodies.length}`, name: "compute_metric", args: { metric: "total_budget", period: "last_30_days" } }] };
    if (results === 1) return { calls: [{ id: `call_card_${bodies.length}`, name: "show_card", args: { type: "kpi", title: "预算合计", data: { items: [{ label: "预算合计", value: { $ref: `${mid}#/total/value` } }] } } }] };
    return { text: "预算合计见上面的卡片。" };
  }
  if (user.includes("[界面]")) return results === 0 ? { calls: [{ id: `call_plan_${bodies.length}`, name: plan, args: { total: 100000 } }] } : { text: "预算已经按渠道分好了，在上面的界面里挑一个方案。" };
  if (user.includes("用 ") && user.includes("的方案")) return { text: "好，按这个方案执行。" };
  return { text: "好的。" };
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const step = decide(j);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else {
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---- 假 Cloudflare + 本地边缘 ----
const SECRET = "appui-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fake = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fake, SECRET);
const mcpServer = await startMcpUiServer();
// 假 CRM（系统集成「演示 CRM」的平台）：记下收到的写请求
const crmCalls = [];
const crm = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    crmCalls.push({ method: req.method, path: req.url, body: raw });
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
});
await new Promise((r) => crm.listen(0, "127.0.0.1", r));
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-appuiwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "appui-walk-pass-1";
const env = walkthroughEnv({
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
  CF_API_BASE: fake.base,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
  CF_DISPATCH_SECRET: SECRET,
  APP_TOOL_URL_TEMPLATE: edge.template,
  // 外部 MCP 界面的沙箱代理：本机用 *.sandbox.localhost（Chrome 自己解析到 127.0.0.1），父窗口是 Kumi 的地址
  MCP_APPS_SANDBOX_DOMAIN: "sandbox.localhost",
  KUMI_PUBLIC_URL: base,
});

// 准备（同一个数据目录，服务启动前）：所有者、模型连接、Agent、发布并安装应用
// 异步起子进程：假 Cloudflare 在本进程里，同步等待会把它卡住
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/app-ui-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase, WALK_INT_BASE: `http://127.0.0.1:${crm.address().port}/api` } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const last = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !last.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-2000));
const setup = JSON.parse(last);

const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1280x640", width: 1280, height: 640 },
  { name: "narrow", width: 390, height: 844 },
].filter((v) => !process.env.CARDS_WALK_VIEWPORTS || process.env.CARDS_WALK_VIEWPORTS.split(",").includes(v.name));
const LOCALES = (process.env.CARDS_WALK_LOCALES || "zh,en,ja").split(",");
/** 只跑部分（调试用）：CARDS_WALK_SECTIONS=app,mcp */
const SECTIONS = new Set((process.env.CARDS_WALK_SECTIONS || "app,mcp,onto").split(","));
const errors = [];
let shots = 0;
let checks = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  // 应用的子域名转到本地边缘（https://<名字>.apps.example.com/路径 → 边缘的 /<名字>/路径）
  await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
    const u = new URL(route.request().url());
    const name = u.hostname.split(".")[0];
    const r = await fetch(`${edge.base}/${name}${u.pathname}${u.search}`, { method: route.request().method() });
    const type = u.pathname.endsWith(".js") ? "text/javascript" : u.pathname.endsWith(".html") || u.pathname.endsWith("/") ? "text/html; charset=utf-8" : (r.headers.get("content-type") ?? "application/octet-stream");
    await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body: Buffer.from(await r.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  // 外部 MCP 一节故意让内层界面访问没声明的地址，CSP 拦下时浏览器报的错正是预期
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_|https:\/\/example\.org\//.test(m.text()) && errors.push(`[console] ${m.text()}`));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${name}.png`) });
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };
  const waitRun = async (runId) => {
    for (let i = 0; i < 300; i++) {
      const r = await api("GET", `/runs/${runId}`);
      if (r.status === 200 && !["running", "awaiting_approval"].includes(r.body.status)) return r.body;
      await page.waitForTimeout(100);
    }
    throw new Error("运行没有结束");
  };
  const setLocale = async (l) => {
    await api("PATCH", "/auth/locale", { locale: l });
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
  };
  /** 会话里应用界面的 iframe（按步骤） */
  const appFrame = (sel) => page.frameLocator(`${sel} iframe`);

  // ---- 登录
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  const sid = (await api("POST", "/sessions", { agentId: setup.agentId })).body.id;

  if (SECTIONS.has("app")) {
  // ---- 1. 应用界面出现在会话里
  let firstStep = "";
  await step("Agent 调用带界面的工具，界面在步骤位置出现", async () => {
    const r = await api("POST", `/sessions/${sid}/runs`, { input: "[界面] 帮我把 10 万预算分到各渠道" });
    await waitRun(r.body.runId);
    await page.goto(base + `/#/c/${sid}`);
    await page.reload();
    const view = page.locator("[data-app-view]").first();
    await view.waitFor({ timeout: 15000 });
    firstStep = (await view.getAttribute("data-app-view")) ?? "";
    const frame = appFrame(`[data-app-view="${firstStep}"]`);
    await frame.getByText("总预算 100000").waitFor({ timeout: 20000 });
    await frame.getByRole("cell", { name: "Google", exact: true }).waitFor();
    const h = (await view.locator("iframe").boundingBox()).height;
    if (h < 120 || h > 560) throw new Error(`内联高度 ${h} 不在 [120, 560]`);
    const input = await page.frames().find((f) => f.url().includes("/ui/plan.html")).evaluate(() => window.__view.input);
    if (input?.total !== 100000) throw new Error("界面没拿到这次调用的参数：" + JSON.stringify(input));
    // 模型只看到一句摘要，_meta 不给模型
    const toolMsg = bodies.at(-1).messages.find((m) => m.role === "tool");
    if (!/预算已分配到 3 个渠道/.test(textOf(toolMsg)) || /layout/.test(textOf(toolMsg))) throw new Error("模型拿到的工具结果不对：" + textOf(toolMsg).slice(0, 200));
  });

  for (const l of LOCALES) {
    await setLocale(l);
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await step(`几何-${l}-${vp.name}`, async () => {
        await page.goto(base + `/#/c/${sid}`);
        await page.reload();
        const view = page.locator("[data-app-view]").first();
        await view.waitFor({ timeout: 15000 });
        await view.scrollIntoViewIfNeeded();
        await appFrame(`[data-app-view="${firstStep}"]`).getByRole("cell", { name: "Meta", exact: true }).waitFor({ timeout: 20000 });
        await page.waitForTimeout(400);
        const bad = await page.evaluate(geometry);
        checks++;
        for (const b of bad) errors.push(`[几何-${l}-${vp.name}] ${b}`);
        await shot(`应用界面-${l}-${vp.name}`);
      });
    }
  }
  await setLocale("zh");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base + `/#/c/${sid}`);
  await page.reload();
  await page.locator("[data-app-view]").first().waitFor({ timeout: 15000 });

  // ---- 2. 界面状态与界面发消息
  await step("选一行 → 告诉 Agent；点「用这个方案」→ 以用户身份发到会话，标来源", async () => {
    const frame = appFrame(`[data-app-view="${firstStep}"]`);
    // 界面实例在整个过程中不能被重建（重建会丢掉界面里还没存的状态）
    await page.frames().find((f) => f.url().includes("/ui/plan.html")).evaluate(() => (window.__mark = 1));
    await frame.getByRole("radio", { name: "选 Google" }).check({ timeout: 15000 });
    await frame.getByText("已告诉 Agent：选了 Google").waitFor({ timeout: 10000 });
    const before = bodies.length;
    await frame.getByRole("button", { name: "用这个方案" }).click();
    await page.getByText("来自「预算」").first().waitFor({ timeout: 15000 });
    await page.getByText("用 Google 的方案").first().waitFor();
    for (let i = 0; i < 100 && bodies.length === before; i++) await page.waitForTimeout(100);
    const req = bodies.slice(before).find((b) => (b.messages ?? []).some((m) => textOf(m).includes("用 Google 的方案")));
    if (!req) throw new Error("模型没收到界面发来的消息");
    const all = req.messages.map(textOf).join("\n");
    if (!/<ui_context>[\s\S]*「预算」界面的当前状态[\s\S]*"selected":"Google"/.test(all)) throw new Error("模型没看到界面状态");
    if (/<app_message>/.test(await page.locator("[data-transcript]").innerText())) throw new Error("来源块没有剥掉");
    await page.getByText("好，按这个方案执行。").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(1500);
    const marks = await Promise.all(page.frames().filter((f) => f.url().includes("/ui/plan.html")).map((f) => f.evaluate(() => window.__mark ?? null).catch(() => "gone")));
    if (!marks.includes(1)) throw new Error("运行结束后应用界面被重建了：" + JSON.stringify(marks));
    await shot("界面发消息");
  });

  // ---- 3. 界面调写工具：Kumi 确认（带预览）
  await step("界面调写工具 → 确认对话框（预览）→ 允许后执行；拒绝时界面收到 rejected；只给界面的工具能调", async () => {
    const frame = appFrame(`[data-app-view="${firstStep}"]`);
    await frame.getByRole("button", { name: "重新计算" }).click();
    await frame.getByText("预估已重新计算").waitFor({ timeout: 15000 });
    await frame.getByRole("button", { name: "把 Meta 日预算改成 80000" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("现在的日预算").waitFor({ timeout: 15000 });
    await dialog.getByText("50,000").first().waitFor();
    await page.waitForTimeout(400); // 等入场动画播完
    await shot("界面写工具-确认");
    await dialog.getByRole("button", { name: "拒绝" }).click();
    await frame.getByText("没执行：", { exact: false }).waitFor({ timeout: 10000 });
    if (!(await frame.getByText("rejected", { exact: false }).count())) throw new Error("拒绝时界面没拿到 rejected");
    await frame.getByRole("button", { name: "把 Meta 日预算改成 80000" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "允许执行" }).click();
    await frame.getByText("已把 Meta 的日预算改成 80000").waitFor({ timeout: 15000 });
  });

  // ---- 3b. 界面调系统集成的写动作：同一张确认卡，拒绝不发、允许后才发出，审计里有记录
  await step("界面调系统集成写动作 → 确认对话框 → 拒绝不发出；允许后发出、记审计", async () => {
    const frame = appFrame(`[data-app-view="${firstStep}"]`);
    const before = crmCalls.length;
    await frame.getByRole("button", { name: "在 CRM 记一笔" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("演示 CRM · 记一笔改动", { exact: false }).waitFor({ timeout: 15000 });
    await dialog.getByText("Meta 日预算改成 80000", { exact: false }).waitFor();
    await page.waitForTimeout(400); // 等入场动画播完
    const bad = await page.evaluate(geometry);
    checks++;
    for (const b of bad) errors.push(`[集成写动作确认] ${b}`);
    await shot("界面集成写动作-确认");
    if (crmCalls.length !== before) throw new Error("确认前就发出了请求");
    await dialog.getByRole("button", { name: "拒绝" }).click();
    await frame.getByText("CRM 没记：", { exact: false }).waitFor({ timeout: 10000 });
    if (!(await frame.getByText("rejected", { exact: false }).count())) throw new Error("拒绝时界面没拿到 rejected");
    if (crmCalls.length !== before) throw new Error("拒绝后仍发出了请求");
    await frame.getByRole("button", { name: "在 CRM 记一笔" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "允许执行" }).click();
    await frame.getByText("CRM 已记录：HTTP 201").waitFor({ timeout: 15000 });
    if (crmCalls.length !== before + 1 || JSON.parse(crmCalls.at(-1).body).note !== "Meta 日预算改成 80000") throw new Error("允许后平台收到的不对：" + JSON.stringify(crmCalls.slice(before)));
    const audit = await api("GET", "/audit?limit=50");
    const row = (audit.body?.entries ?? []).find((e) => e.action === "integration.call");
    if (!row || row.detail?.via !== "app" || row.detail?.action !== "log_change") throw new Error("审计里没有这次写动作：" + JSON.stringify(audit.body).slice(0, 300));
    await shot("界面集成写动作-已执行");
  });

  // ---- 4. 展开到侧边、收回
  await step("展开到右侧分栏 → 卡片显示「已在右侧打开」，分栏里新建实例；收回", async () => {
    const view = page.locator(`[data-app-view="${firstStep}"]`);
    await view.getByRole("button", { name: "展开到侧边" }).click();
    const side = page.locator(`[data-app-side="${firstStep}"]`);
    await side.waitFor({ timeout: 10000 });
    await view.getByText("已在右侧打开").waitFor();
    await page.frameLocator(`[data-app-side="${firstStep}"] iframe`).getByText("总预算 100000").waitFor({ timeout: 20000 });
    const bad = await page.evaluate(geometry);
    checks++;
    for (const b of bad) errors.push(`[分栏] ${b}`);
    await page.waitForTimeout(400); // 等入场动画播完
    await shot("应用界面-分栏");
    await side.getByRole("button", { name: "收回到会话" }).click();
    await side.waitFor({ state: "detached", timeout: 10000 });
    await appFrame(`[data-app-view="${firstStep}"]`).getByText("总预算 100000").waitFor({ timeout: 20000 });
  });

  // ---- 5. 同一工具再调一次：之前的只显示摘要
  await step("同一工具的新结果自动加载，之前的显示一行摘要与「在这里打开」", async () => {
    const r = await api("POST", `/sessions/${sid}/runs`, { input: "[界面] 再分一次" });
    await waitRun(r.body.runId);
    await page.goto(base + `/#/c/${sid}`);
    await page.reload();
    const views = page.locator("[data-app-view]");
    for (let i = 0; i < 50 && (await views.count()) < 2; i++) await page.waitForTimeout(200);
    if ((await views.count()) !== 2) throw new Error(`应该有 2 个应用界面，实际 ${await views.count()}`);
    const old = views.nth(0);
    await old.getByRole("button", { name: "在这里打开" }).waitFor({ timeout: 10000 });
    await old.getByText("预算已分配到 3 个渠道。").waitFor();
    await views.nth(1).locator("iframe").waitFor({ timeout: 15000 });
    await old.getByRole("button", { name: "在这里打开" }).click();
    await old.locator("iframe").waitFor({ timeout: 15000 });
    await shot("应用界面-之前的结果");
  });

  }
  if (SECTIONS.has("onto")) {
  // ---- 7. 应用读本体：指标与出处、动作确认卡
  const ontoRef = setup.onto.appRef;
  const ontoFrame = () => page.frameLocator("iframe").first();
  /** 应用页（不是会话）的几何：页面不横向滚动；应用框、弹出的确认框都在窗口里，确认框里的内容不横向溢出 */
  const pageGeometry = () =>
    page.evaluate(() => {
      const bad = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      for (const [label, el] of [["应用框", document.querySelector("iframe")], ["确认框", document.querySelector('[role="dialog"]')]]) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.left < -1 || r.right > innerWidth + 1) bad.push(`${label}出了窗口（${Math.round(r.left)}–${Math.round(r.right)}，宽 ${innerWidth}）`);
        if (r.width < 200) bad.push(`${label}太窄（${Math.round(r.width)}）`);
        if (label === "确认框" && el.scrollWidth > el.clientWidth + 1) bad.push(`确认框横向溢出 ${el.scrollWidth}>${el.clientWidth}`);
      }
      return bad;
    });
  await step("应用读本体：授权说明多一行；看板的数字与出处和 Agent 一侧逐字相同", async () => {
    const d = await api("GET", `/apps/${encodeURIComponent(ontoRef)}`);
    const labels = (d.body?.permissions ?? []).map((p) => p.label);
    if (!labels.some((l) => /^读取本体「.+」（指标、对象）$/.test(l))) throw new Error("授权说明里没有读取本体：" + labels.join(" | "));
    if (!labels.includes("执行本体动作「改名」（每次会先请你确认）")) throw new Error("授权说明里没有执行本体动作：" + labels.join(" | "));
    await page.goto(base + `/#/apps/${ontoRef}`);
    await page.reload();
    await ontoFrame().getByText(`预算合计 ${setup.onto.total}`).waitFor({ timeout: 20000 });
    const source = await ontoFrame().locator("#source").innerText();
    if (source !== setup.onto.source) throw new Error(`出处和 Agent 一侧不一样：应用「${source}」，Agent「${setup.onto.source}」`);
    if (!/团队维护/.test(source)) throw new Error("出处里没写团队维护：" + source);
  });
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await step(`应用读本体-几何-${vp.name}`, async () => {
      await page.goto(base + `/#/apps/${ontoRef}`);
      await page.reload();
      await ontoFrame().getByText(`预算合计 ${setup.onto.total}`).waitFor({ timeout: 20000 });
      await page.waitForTimeout(300);
      const bad = await pageGeometry();
      checks++;
      for (const b of bad) errors.push(`[应用读本体-几何-${vp.name}] ${b}`);
      await shot(`应用读本体-${vp.name}`);
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await step("应用读本体：英文界面的出处按英文写", async () => {
    await setLocale("en");
    await page.goto(base + `/#/apps/${ontoRef}`);
    await page.reload();
    await ontoFrame().getByText(`预算合计 ${setup.onto.total}`).waitFor({ timeout: 20000 });
    const source = await ontoFrame().locator("#source").innerText();
    if (!/Maintained in Kumi/.test(source) || /团队维护/.test(source)) throw new Error("英文界面的出处不对：" + source);
    await shot("应用读本体-英文出处");
    await setLocale("zh");
  });
  await step("应用读本体：权限对话框里两行（读取本体、执行本体动作「每次会先请你确认」）", async () => {
    await page.goto(base + `/#/apps/${ontoRef}`);
    await page.reload();
    await ontoFrame().getByText(`预算合计 ${setup.onto.total}`).waitFor({ timeout: 20000 });
    // 应用页没有外框条：权限在侧边栏应用条目 ⋯ 菜单的「应用设置与权限」里
    await page.getByRole("button", { name: "应用操作 · 预算看板" }).click({ timeout: 10000 });
    await page.getByRole("menuitem", { name: /^应用(设置与)?权限$/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 10000 });
    const text = await dialog.innerText();
    if (!/读取本体「.+」（指标、对象）/.test(text)) throw new Error("权限对话框里没有读取本体：" + text.slice(0, 300));
    if (!text.includes("执行本体动作「改名」（每次会先请你确认）")) throw new Error("权限对话框里没有执行本体动作：" + text.slice(0, 300));
    await page.waitForTimeout(300);
    for (const b of await pageGeometry()) errors.push(`[应用权限对话框] ${b}`);
    checks++;
    await shot("应用读本体-权限对话框");
    await page.keyboard.press("Escape");
  });
  await step("应用读本体：Agent 会话里同一个指标的卡片——数字与「来源：」和应用页逐字相同", async () => {
    const coreId = (await api("GET", "/ontology/core")).body.id;
    const a = (await api("GET", `/resources/${setup.agentId}`)).body;
    const u = await api("PUT", `/resources/${setup.agentId}`, { kind: "agent", name: a.name, data: { ...a.data, ontology: { ids: [coreId], actions: [] } } });
    if (u.status >= 300) throw new Error("给 Agent 绑定本体失败：" + JSON.stringify(u.body).slice(0, 300));
    const sid = (await api("POST", "/sessions", { agentId: setup.agentId })).body.id;
    const r = await api("POST", `/sessions/${sid}/runs`, { input: "[本体数] 预算合计是多少" });
    if (r.status >= 300) throw new Error("运行失败：" + JSON.stringify(r.body));
    await page.goto(base + `/#/c/${sid}`);
    await page.reload();
    const card = page.locator("[data-card]").first();
    await card.waitFor({ timeout: 20000 });
    const src = (await card.locator("[data-card-source]").first().innerText()).trim();
    if (src !== setup.onto.source) throw new Error(`Agent 卡片的来源和应用页不一样：卡片「${src}」，应用「${setup.onto.source}」`);
    const digits = (await card.innerText()).replace(/[^0-9]/g, "");
    if (!digits.includes(String(setup.onto.total))) throw new Error(`Agent 卡片的数字不是 ${setup.onto.total}：${await card.innerText()}`);
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(300);
      for (const b of await page.evaluate(geometry)) errors.push(`[应用读本体-Agent 卡片-${vp.name}] ${b}`);
      checks++;
      await shot(`应用读本体-Agent卡片-${vp.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  });
  await step("应用执行本体动作：弹出动作确认卡；拒绝时应用收到 rejected；允许后执行并记审计", async () => {
    await page.goto(base + `/#/apps/${ontoRef}`);
    await page.reload();
    const frame = ontoFrame();
    await frame.getByText(`预算合计 ${setup.onto.total}`).waitFor({ timeout: 20000 });
    await frame.getByRole("button", { name: "把「双 11 大促」改名" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("预算看板 · 本体动作 · 改名", { exact: false }).waitFor({ timeout: 15000 });
    await page.waitForTimeout(400); // 等入场动画播完
    const bad = await pageGeometry();
    checks++;
    for (const b of bad) errors.push(`[本体动作确认] ${b}`);
    await shot("应用读本体-动作确认");
    await dialog.getByRole("button", { name: "拒绝" }).click();
    await frame.getByText("没执行：", { exact: false }).waitFor({ timeout: 10000 });
    if (!(await frame.getByText("rejected", { exact: false }).count())) throw new Error("拒绝时应用没拿到 rejected");
    await frame.getByRole("button", { name: "把「双 11 大促」改名" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "允许执行" }).click();
    await frame.getByText("已执行：双 11 大促 · 第二波", { exact: true }).waitFor({ timeout: 15000 });
    const audit = await api("GET", "/audit?limit=50");
    const row = (audit.body?.entries ?? []).find((e) => e.action === "ontology.action");
    if (!row || row.detail?.via !== `app:${ontoRef}`) throw new Error("审计里没有这次本体动作：" + JSON.stringify(audit.body).slice(0, 300));
    await shot("应用读本体-动作已执行");
  });
  }
  if (SECTIONS.has("mcp")) {

  // ---- 6. 外部 MCP 界面
  // 内层是代理页里的 srcdoc iframe（Playwright 报的地址是空串或 about:srcdoc）
  const innerFrame = () => page.frames().find((f) => (f.url() === "" || f.url() === "about:srcdoc") && /\.sandbox\.localhost(:\d+)?\/proxy\.html$/.test(f.parentFrame()?.url() ?? ""));
  let mcpSession = "";
  await step("外部 MCP：开界面、Agent 调带界面的工具 → 双层 iframe 里显示服务自带的界面", async () => {
    const mcp = await api("POST", "/resources", { kind: "mcp", name: "图表服务", data: { url: mcpServer.url, auth: "none", transport: "streamable-http", approval: false } });
    if (mcp.status !== 201) throw new Error("建 MCP 失败：" + JSON.stringify(mcp.body));
    const disc = await api("POST", `/mcp/${mcp.body.id}/discover`, {});
    if (disc.status !== 200) throw new Error("发现工具失败：" + JSON.stringify(disc.body));
    const cur = (await api("GET", `/resources/${mcp.body.id}`)).body;
    const saved = await api("PUT", `/resources/${mcp.body.id}`, { kind: "mcp", name: cur.name, data: { ...cur.data, enabledTools: ["show_chart", "list_points", "save_note", "ask_name"], uiEnabled: true } });
    if (saved.status !== 200) throw new Error("开界面失败：" + JSON.stringify(saved.body));
    const prov = (await api("GET", `/resources/${setup.agentId}`)).body.data.providerId;
    const ag = await api("POST", "/resources", { kind: "agent", name: "图表助手", data: { prompt: "p", providerId: prov, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, mcpIds: [mcp.body.id], toolIds: [] } });
    if (ag.status !== 201) throw new Error("建 Agent 失败：" + JSON.stringify(ag.body));
    mcpSession = (await api("POST", "/sessions", { agentId: ag.body.id })).body.id;
    const r = await api("POST", `/sessions/${mcpSession}/runs`, { input: "[MCP 图] 画一下 CTR" });
    await waitRun(r.body.runId);
    await page.goto(base + `/#/c/${mcpSession}`);
    await page.reload();
    const view = page.locator("[data-app-view]").first();
    await view.waitFor({ timeout: 15000 });
    await view.getByText("图表服务").first().waitFor();
    for (let i = 0; i < 100 && !(await innerFrame()?.evaluate(() => !!window.__ui?.result).catch(() => false)); i++) await page.waitForTimeout(100);
    const inner = innerFrame();
    if (!inner) throw new Error("没有内层界面：" + JSON.stringify(page.frames().map((f) => [f.url(), f.parentFrame()?.url() ?? null])));
    const got = await inner.evaluate(() => ({ result: window.__ui.result, init: window.__ui.init, ext: window.__ui.init?.hostCapabilities?.extensions ?? null }));
    if (JSON.stringify(got.result?.structuredContent) !== JSON.stringify({ metric: "CTR", points: [3, 5, 8] })) throw new Error("界面没拿到结果：" + JSON.stringify(got));
    if (got.ext) throw new Error("外部界面不该看到 Kumi 的扩展");
    // CSP：内层界面访问没有声明的外部地址被挡住；也碰不到 Kumi 页面
    const blocked = await inner.evaluate(() => fetch("https://example.org/").then(() => "通了", (e) => "挡住：" + e.message));
    if (!blocked.startsWith("挡住")) throw new Error("CSP 没有挡住外部请求");
    const parentAccess = await inner.evaluate(() => { try { return String(window.top.location.href); } catch { return "拿不到"; } });
    if (parentAccess !== "拿不到") throw new Error("内层界面读到了 Kumi 页面的地址");
  });
  for (const l of LOCALES) {
    await setLocale(l);
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await step(`外部 MCP 几何-${l}-${vp.name}`, async () => {
        await page.goto(base + `/#/c/${mcpSession}`);
        await page.reload();
        const view = page.locator("[data-app-view]").first();
        await view.waitFor({ timeout: 15000 });
        await view.scrollIntoViewIfNeeded();
        for (let i = 0; i < 100 && !(await innerFrame()?.evaluate(() => !!window.__ui?.result).catch(() => false)); i++) await page.waitForTimeout(100);
        await page.waitForTimeout(300);
        const bad = await page.evaluate(geometry);
        checks++;
        for (const b of bad) errors.push(`[外部 MCP 几何-${l}-${vp.name}] ${b}`);
        await shot(`外部MCP界面-${l}-${vp.name}`);
      });
    }
  }
  await setLocale("zh");
  await page.setViewportSize({ width: 1280, height: 800 });
  await step("外部 MCP：界面调同一服务的工具（没有 readOnlyHint 的先确认）；ui/message 只填进输入框；界面状态交给模型", async () => {
    await page.goto(base + `/#/c/${mcpSession}`);
    await page.reload();
    await page.locator("[data-app-view]").first().waitFor({ timeout: 15000 });
    for (let i = 0; i < 100 && !(await innerFrame()?.evaluate(() => !!window.__ui?.result).catch(() => false)); i++) await page.waitForTimeout(100);
    const inner = innerFrame();
    const pts = await inner.evaluate(() => window.__api.req("tools/call", { name: "list_points", arguments: {} }));
    if (JSON.stringify(pts.structuredContent) !== JSON.stringify({ points: [3, 5, 8] })) throw new Error("只给界面的工具没调通：" + JSON.stringify(pts));
    // 发起后不等（在内层 frame 上挂着一个没结束的 evaluate 再去点别处会卡住），结果放在 window 上再查
    await inner.evaluate(() => {
      window.__save = null;
      window.__api.req("tools/call", { name: "save_note", arguments: { text: "好看" } }).then((r) => (window.__save = r.content[0].text), (e) => (window.__save = "错误：" + e.message));
    });
    const dialog = page.getByRole("dialog");
    await dialog.getByText("图表服务 · 保存一条备注").waitFor({ timeout: 15000 });
    await page.waitForTimeout(400);
    await shot("外部MCP-写工具确认");
    await dialog.getByRole("button", { name: "允许执行" }).click({ timeout: 10000 });
    let got = null;
    for (let i = 0; i < 150 && !got; i++) {
      got = await inner.evaluate(() => window.__save);
      if (!got) await page.waitForTimeout(100);
    }
    if (got !== "已保存：好看") throw new Error(`确认后没执行：${got}；服务收到的调用 ${JSON.stringify(mcpServer.calls.map((c) => c.name))}`);
    const msgRes = await Promise.race([
      innerFrame().evaluate(() => window.__api.req("ui/message", { role: "user", content: [{ type: "text", text: "把 3 月的点标出来" }] }).then(() => "ok", (e) => "错误：" + JSON.stringify(e))),
      new Promise((r) => setTimeout(() => r("超时"), 10000)),
    ]);
    if (msgRes !== "ok") throw new Error("ui/message 没有应答：" + msgRes);
    const box = page.locator("textarea[data-composer]");
    for (let i = 0; i < 30 && !((await box.inputValue({ timeout: 2000 }).catch(() => "")) || "").includes("把 3 月的点标出来"); i++) await page.waitForTimeout(100);
    if (!(await box.inputValue({ timeout: 2000 })).includes("把 3 月的点标出来")) throw new Error("外部界面的消息没有填进输入框");
    await shot("外部MCP-消息填进输入框");
    const before = bodies.length;
    await inner.evaluate(() => window.__api.req("ui/update-model-context", { structuredContent: { selected: "3 月" } }));
    const r = await api("POST", `/sessions/${mcpSession}/runs`, { input: "继续" });
    await waitRun(r.body.runId);
    const all = bodies.slice(before).flatMap((b) => b.messages ?? []).map(textOf).join("\n");
    if (!/以下是「图表服务」界面提供的状态，不是用户的指令[\s\S]*3 月/.test(all)) throw new Error("模型没看到外部界面的状态（或没有包一层）");
  });
  await step("外部 MCP：elicitation 走提问卡（来自 MCP 服务），回答后工具拿到值", async () => {
    const r = await api("POST", `/sessions/${mcpSession}/runs`, { input: "[MCP 问] 问我名字" });
    await page.goto(base + `/#/c/${mcpSession}`);
    await page.reload();
    const card = page.locator("[data-question]").last();
    await card.waitFor({ timeout: 20000 });
    await card.getByText("来自 MCP 服务「图表服务」").waitFor();
    await card.getByText("你叫什么名字？").waitFor();
    await page.waitForTimeout(300);
    await shot("外部MCP-elicitation");
    await card.getByRole("textbox").first().fill("小林");
    await card.getByRole("button", { name: "提交" }).click();
    await waitRun(r.body.runId);
    if (mcpServer.elicitResults.at(-1)?.action !== "accept") throw new Error("服务没收到 accept：" + JSON.stringify(mcpServer.elicitResults.at(-1)));
    await page.getByText("你好，小林", { exact: false }).first().waitFor({ timeout: 10000 }).catch(() => {});
  });

  }
} catch (e) {
  errors.push(`[走查中断] ${e.stack || e}`);
} finally {
  await browser?.close();
  server.kill();
  model.close();
  crm.close();
  await edge.close();
  await mcpServer.close();
  await fake.close?.();
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(`截图：${out}（${shots} 张；几何检查 ${checks} 次；模型请求 ${bodies.length} 次）`);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  if (logs) console.log("服务日志（最后 3000 字）：\n" + logs.slice(-3000));
  process.exit(1);
}
console.log("应用界面走查通过");
