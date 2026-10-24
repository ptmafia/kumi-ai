// 应用创建与持续迭代的端到端走查（docs/superpowers/specs/2026-10-07-app-creation-design.md；单一主助手批 2：
// docs/superpowers/specs/2026-10-12-single-assistant-design.md §4.6）。生产构建 + 假 Cloudflare（发布）+ 本地「边缘」+
// 本机执行服务（sandbox/local-executor）+ 脚本化的假模型（Kumi 的请求系统提示词里有「你是 Kumi」）。
//   前置条件引导（「新建应用」→ 缺什么、所有者「去设置」）→ 应用页「新建应用」回首页：输入框预选「做应用」标签 + 预填「帮我新建一个应用」→
//   发出第一条：会话在 Kumi 的应用搭建里，页头「正在做应用」+「结束搭建」→ Kumi 按 app-creator：复制模板、写 kumi-app.json 与
//   dist/index.html、起服务 preview_app、publish_app → 会话里确认发布 → 页头「应用已发布」→ 从资产发布 → 阶段与接着改 →
//   应用设置页的版本：回到 v1（确认）→ 应用设置页「更多」里存为团队模板 → 模板详情起步（Kumi 做，进制作中）→ 日文界面 → 查看者没有入口。
//   不再自动建「应用构建助手」；可见文字里没有「构建助手」「新建 Agent」「绑定到 Agent」「选一个 Agent」。
//   发布前打开预览：420 下预览卡「打开预览」完整可见（几何）、窄屏预览盖住整个会话区；预览里的应用「已连接 Kumi」并显示 kumi.user.get() 的结果。
// 用法：npm run build && node --import tsx scripts/app-creation-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、APP_WALK_OUT（默认 /tmp/kumi-app-walkthrough/<时间戳>）、
//   APP_WALK_SHOTS（关键画面的副本，默认 /tmp/kumi-single/s2）
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.APP_WALK_OUT || join("/tmp/kumi-app-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
const keyShots = process.env.APP_WALK_SHOTS || "/tmp/kumi-single/s2";
mkdirSync(out, { recursive: true });
mkdirSync(keyShots, { recursive: true });

const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};

// ---- Kumi 在沙箱里写出来的应用 ----
const PROJECT = "projects/weekly-report";
const MANIFEST = { manifestVersion: 2, name: "weekly-report", description: "销售周报看板", icon: "icon.svg", entry: "/", agents: {}, permissions: ["user.read"], tools: [], network: [], backend: null };
const APP_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="./kumi-theme.css"><title>销售周报</title></head>
<body><main class="page page-narrow stack"><header class="page-header"><h1 class="title">销售周报</h1></header>
<p id="status" class="muted">正在连接 Kumi…</p><p id="user" class="muted"></p>
<section class="card stack"><p>本周新签 12 单，环比 +20%。</p></section></main>
<script type="module">
import { kumi } from "./kumi-sdk.js";
const $ = (id) => document.getElementById(id);
try {
  await kumi.ready();
  $("status").textContent = "已连接 Kumi";
  const me = await kumi.user.get();
  $("user").textContent = "当前用户：" + me.user.name;
} catch (e) { $("status").textContent = "无法连接 Kumi：" + e.message; }
</script></body></html>`;
const previewPort = await freePort();

// ---- 假模型：Kumi 的请求（系统提示词里有「你是 Kumi」）按 app-creator 一步步做；标题请求（不带工具）给标题 ----
const bodies = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const STEPS = ["c_skill", "c_copy", "c_manifest", "c_html", "c_serve", "c_preview", "c_publish"];
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  if (!(j.tools ?? []).length) return { text: user.includes("销售周报") ? "做销售周报应用" : "做应用" };
  const isKumi = msgs.some((m) => (m.role === "system" || m.role === "developer") && textOf(m).includes("你是 Kumi"));
  if (!isKumi || !user.includes("帮我新建一个应用")) return { text: "好的，我先看看。" };
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const done = new Set(after.flatMap((m) => m.tool_calls ?? []).map((c) => c.id));
  const tools = new Set((j.tools ?? []).map((t) => t.function?.name));
  const next = STEPS.find((id) => !done.has(id) && !(id === "c_skill" && !tools.has("load_skill")));
  const call = (name, args) => ({ calls: [{ id: next, name, args }] });
  switch (next) {
    case "c_skill":
      return call("load_skill", { name: "app-creator" });
    case "c_copy":
      return call("bash", {
        command: `mkdir -p projects && rm -rf ${PROJECT} && cp -r skills/app-creator/templates/vite-ts ${PROJECT} && mkdir -p ${PROJECT}/dist && cp ${PROJECT}/src/kumi-sdk.js ${PROJECT}/src/kumi-theme.css ${PROJECT}/public/icon.svg ${PROJECT}/dist/ && ls ${PROJECT}/dist`,
      });
    case "c_manifest":
      return call("write", { path: `${PROJECT}/kumi-app.json`, content: JSON.stringify(MANIFEST, null, 2) });
    case "c_html":
      return call("write", { path: `${PROJECT}/dist/index.html`, content: APP_HTML });
    case "c_serve":
      return call("bash", { command: `cd ${PROJECT}/dist && (nohup python3 -m http.server ${previewPort} --bind 0.0.0.0 > ../../pv.log 2>&1 < /dev/null & echo $! > ../../pv.pid)` });
    case "c_preview":
      return call("preview_app", { port: previewPort, title: "销售周报", wait_seconds: 15, project: PROJECT });
    case "c_publish":
      return call("publish_app", { path: `${PROJECT}/dist`, name: "weekly-report", title: "销售周报", changes: "首个版本：本周签单与环比" });
    default:
      return { text: "「销售周报」已发布并固定到「工作空间」菜单，之后随时可以在这里接着改。" };
  }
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

// ---- 假 Cloudflare + 本地边缘 + 本机执行服务 ----
const SECRET = "app-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fake = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fake, SECRET);
const sandboxRoot = mkdtempSync(join(tmpdir(), "kumi-appwalk-sbx-"));
const EXECUTOR_TOKEN = "app-walk-executor";
const executor = createLocalExecutor({ rootDir: sandboxRoot, authToken: EXECUTOR_TOKEN });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorUrl = `http://127.0.0.1:${executor.address().port}/`;
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-appwalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({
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
    // 平台执行服务：本机的 local-executor 当替身
    CF_SANDBOX_URL: executorUrl,
    CF_SANDBOX_TOKEN: EXECUTOR_TOKEN,
    APP_TOOL_URL_TEMPLATE: edge.template,
    KUMI_PUBLIC_URL: base,
  }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const FORBIDDEN = ["构建助手", "新建 Agent", "绑定到 Agent", "选一个 Agent"];
const errors = [];
const pids = [];
let browser;
let n = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const mk = async (label, locale = "zh-CN", storageState) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale, ...(storageState ? { storageState } : {}) });
    // 应用的子域名转到本地边缘（https://<脚本名>.apps.example.com/路径 → 边缘的 /<脚本名>/路径）
    await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
      const u = new URL(route.request().url());
      const r = await fetch(`${edge.base}/${u.hostname.split(".")[0]}${u.pathname}${u.search}`, { method: route.request().method() });
      const p = u.pathname;
      const type = p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : p.endsWith(".svg") ? "image/svg+xml" : p.endsWith(".html") || p.endsWith("/") ? "text/html; charset=utf-8" : (r.headers.get("content-type") ?? "application/octet-stream");
      await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body: Buffer.from(await r.arrayBuffer()) });
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${label}] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_NAME_NOT_RESOLVED/.test(m.text()) && errors.push(`[${label}] ${m.text()}`));
    return page;
  };
  const owner = await mk("owner");
  const shot = async (page, name) => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  /** 关键画面：1280 与 420 各一张，副本放到 keyShots（app-NN-名字-宽度.png）；ready 在换宽度后等画面就绪 */
  const keyShot = async (page, id, name, ready = async () => {}) => {
    for (const width of [1280, 420]) {
      await page.setViewportSize({ width, height: 860 });
      await ready();
      await page.waitForTimeout(500);
      const file = join(out, `app-${id}-${name}-${width}.png`);
      await page.screenshot({ path: file });
      copyFileSync(file, join(keyShots, `app-${id}-${name}-${width}.png`));
    }
    await page.setViewportSize({ width: 1280, height: 860 });
  };
  /** 可见文字里不能有「构建助手」「新建 Agent」「绑定到 Agent」「选一个 Agent」 */
  const noBuilderCopy = async (page, where) => {
    const text = await page.evaluate(() => document.body.innerText);
    for (const w of FORBIDDEN) if (text.includes(w)) errors.push(`[${where}] 可见文字里出现「${w}」`);
  };
  const step = async (page, name, fn) => {
    try {
      await fn();
      await noBuilderCopy(page, name);
      await shot(page, name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(page, name + "-失败").catch(() => {});
    }
  };
  const api = (page, method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );

  // ---- 所有者建号；模型连接给 Kumi 用
  await owner.goto(base);
  await owner.locator("input").first().fill("所有者");
  await owner.locator('input[type="email"]').fill("owner@example.com");
  await owner.locator('input[type="password"]').fill("app-walk-pass-1");
  await owner.locator('button[type="submit"]').click();
  await owner.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  const provider = await api(owner, "POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-app", contextWindow: 32000, maxRetries: 0 }, secret: "sk-walk" });
  if (provider.status >= 300) throw new Error("建模型连接失败：" + JSON.stringify(provider.body));
  const assistant = await api(owner, "PUT", "/settings/assistant", { providerId: provider.body.id });
  if (assistant.status >= 300) throw new Error("Kumi 用假模型失败：" + JSON.stringify(assistant.body));
  const ws = await owner.evaluate(() => localStorage.getItem("kumi-workspace"));

  // ---- 前置条件：没开发布 → 点「新建应用」逐条说明，所有者有「去设置」（执行服务由平台开通，这里已开通，不在清单里）
  await step(owner, "新建应用-前置条件引导", async () => {
    await owner.goto(base + "/#/apps/mine");
    await owner.getByRole("button", { name: "新建应用" }).first().click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByText("新建应用之前还差这些").waitFor({ timeout: 10000 });
    await dlg.getByText("工作空间还没有开启应用发布").waitFor();
    if (await dlg.getByText("执行服务", { exact: false }).count()) throw new Error("平台已开通执行服务，不应列为缺项");
    if ((await dlg.getByRole("button", { name: "去设置" }).count()) !== 1) throw new Error("所有者应有一个「去设置」");
    if (!/#\/apps/.test(owner.url())) throw new Error("前置条件没满足时不该离开应用页");
  });
  await step(owner, "去设置-跳到应用发布", async () => {
    await owner.getByRole("dialog").getByRole("button", { name: "去设置" }).first().click();
    await owner.waitForURL(/#\/settings\/publish/, { timeout: 10000 });
  });
  await api(owner, "PATCH", "/settings/publish", { enabled: true });

  // ---- 新建应用：回首页，输入框上方预选「做应用」标签（可移除）、占位说明换成应用搭建的说明、预填；发出后进 Kumi 的应用搭建会话
  const composer = owner.locator("[data-composer-root] textarea");
  const appChip = (page) => page.locator('[data-composer-chip="build"][data-build-capability="app"]');
  await step(owner, "新建应用-首页做应用标签", async () => {
    await owner.goto(base + "/#/apps/mine");
    await owner.getByRole("button", { name: "新建应用" }).first().click();
    const chip = appChip(owner);
    await chip.waitFor({ timeout: 10000 });
    if (/#\/apps/.test(owner.url())) throw new Error("没有回到首页：" + owner.url());
    if (await owner.locator("[data-home-build-intent]").count()) throw new Error("首页不该再有搭建意图那一行");
    const label = (await chip.innerText()).trim();
    if (label !== "新建应用") throw new Error("标签文字不对：" + label);
    await chip.getByRole("button", { name: "取消「新建应用」" }).waitFor();
    await composer.waitFor();
    const ph = await composer.getAttribute("placeholder");
    if (!ph?.includes("告诉 Kumi 你要做什么，它会一步步问你")) throw new Error("占位说明不对：" + ph);
    const v = await composer.inputValue();
    if (v !== "帮我新建一个应用") throw new Error("输入框没有预填「帮我新建一个应用」：" + v);
    await keyShot(owner, "01", "新建应用-首页做应用标签", () => chip.waitFor());
    // 「+」菜单里「让 Kumi 搭」一组，「做应用」在里面
    await owner.getByRole("button", { name: /^添加附件、引用资产/ }).first().click();
    await owner.getByText("让 Kumi 搭", { exact: true }).waitFor({ timeout: 5000 });
    const opt = owner.locator('[data-build-option="app"]');
    await opt.waitFor();
    if (!(await opt.innerText()).includes("新建应用")) throw new Error("「+」菜单里没有「新建应用」");
    await owner.keyboard.press("Escape");
    await chip.waitFor();
  });
  let sid = "";
  let publishUrl = "";
  await step(owner, "应用搭建会话-正在做应用", async () => {
    await composer.click();
    await composer.press("End");
    await composer.pressSequentially("：做一个销售周报看板");
    await composer.press("Enter");
    await owner.waitForURL(/#\/c\//, { timeout: 15000 });
    sid = owner.url().split("#/c/")[1].split(/[/?]/)[0];
    const s = (await api(owner, "GET", `/sessions/${sid}`)).body?.session;
    const kumi = (await api(owner, "GET", "/bootstrap")).body.resources.find((r) => r.kind === "agent" && r.id === s?.agentId);
    if (!s?.build || s.build.kind !== "app" || !s.build.active) throw new Error("会话不在应用搭建里：" + JSON.stringify(s?.build));
    if (!kumi || kumi.name !== "Kumi") throw new Error("会话不是 Kumi 的：" + s?.agentId);
    await owner.locator("[data-build-badge]").filter({ hasText: "正在新建应用" }).waitFor({ timeout: 15000 });
    await owner.locator("[data-build-end]").filter({ hasText: "结束搭建" }).waitFor();
    // 首页「新建应用」开始的会话也进「我的 → 制作中」，名字是要做的应用（去掉入口预填；走查 walk-final3）
    const builds = (await api(owner, "GET", "/apps/builds")).body ?? [];
    const mine = builds.find((b) => b.sessionId === sid);
    if (!mine) throw new Error("首页「新建应用」开始的会话没进「制作中」：" + JSON.stringify(builds).slice(0, 300));
    if (mine.title !== "做一个销售周报看板") throw new Error("「制作中」的名字应是要做的应用：" + mine.title);
    const named = (await api(owner, "GET", `/sessions/${sid}`)).body?.session;
    if (named?.name !== "做一个销售周报看板" || named?.build?.target?.name !== "做一个销售周报看板") throw new Error("应用搭建会话的名字应是要做的应用：" + JSON.stringify({ name: named?.name, target: named?.build?.target }));
  });

  // ---- Kumi 按 app-creator 做：bash / 写文件 / 预览 / 发布（发布要确认；其余要确认的一并允许）
  // 发布确认卡：摘要写明「新建应用「销售周报」」（approvalSummary.ts publish_app）
  const publishCard = owner.locator("[data-approval]").filter({ hasText: "新建应用「销售周报」" });
  await step(owner, "发布确认卡", async () => {
    const pending = owner.locator("[data-approval]").filter({ has: owner.locator("[data-approval-allow]") });
    for (let i = 0; i < 40; i++) {
      await pending.first().waitFor({ timeout: 30000 });
      if (await publishCard.count()) break;
      await pending.first().locator("[data-approval-allow]").click();
      await owner.waitForTimeout(400);
    }
    await publishCard.waitFor({ timeout: 5000 });
    // 发布前：页头仍是「正在做应用」
    await keyShot(owner, "02", "应用搭建会话-正在做应用", async () => {
      await owner.locator("[data-build-badge]").filter({ hasText: "正在新建应用" }).waitFor({ timeout: 10000 });
      await publishCard.scrollIntoViewIfNeeded();
    });
    // 模型按顺序做完了复制模板、写 manifest 与页面、起服务、预览
    const ids = bodies.flatMap((b) => b.messages ?? []).flatMap((m) => m.tool_calls ?? []).map((c) => c.id);
    for (const id of ["c_copy", "c_manifest", "c_html", "c_serve", "c_preview"]) if (!ids.includes(id)) throw new Error("发布前没走到 " + id);
    const last = bodies.filter((b) => (b.tools ?? []).length).at(-1);
    const results = last.messages.filter((m) => m.role === "tool").map(textOf);
    const preview = results.find((t) => /"preview":\s*true/.test(t));
    if (!preview) throw new Error("preview_app 没有成功：" + results.slice(-2).join(" | ").slice(0, 400));
    if (!/"kumiApp"/.test(preview)) throw new Error("preview_app 没认出 kumi-app.json：" + preview.slice(0, 300));
  });
  const pidFile = join(sandboxRoot, ws ?? "", sid, "projects", "pv.pid");
  if (existsSync(pidFile)) pids.push(Number(readFileSync(pidFile, "utf8").trim()));

  // ---- 发布前的预览：预览卡「打开预览」在 420 下完整可见；打开后窄屏上下分栏（预览在上、会话在下，确认卡点得到）；预览里的应用连上 Kumi 并调 kumi.user.get()
  const previewCard = owner.locator("[data-preview-card]").filter({ hasText: "销售周报" }).first();
  const previewOpen = previewCard.locator("[data-preview-open]");
  const previewFrame = owner.frameLocator("iframe[title='销售周报']");
  // 分栏右上角的关闭（预览卡在打开时也有一个「关闭预览」，UX 审查 #21，这里只量分栏的那个）
  const closePreview = owner.locator("aside").getByRole("button", { name: "关闭预览" });
  const checkConnected = async () => {
    await previewFrame.locator("#status").filter({ hasText: /已连接 Kumi|无法连接 Kumi/ }).waitFor({ timeout: 30000 });
    const status = await previewFrame.locator("#status").textContent();
    if (!/已连接 Kumi/.test(status ?? "")) throw new Error("预览里没有连上 Kumi：" + status);
    await previewFrame.locator("#user").filter({ hasText: "当前用户：所有者" }).waitFor({ timeout: 15000 });
  };
  await step(owner, "预览卡-打开预览-420", async () => {
    await owner.setViewportSize({ width: 420, height: 860 });
    await previewOpen.scrollIntoViewIfNeeded();
    await owner.waitForTimeout(400);
    const bad = await previewOpen.evaluate((btn) => {
      const out = [];
      const b = btn.getBoundingClientRect();
      const c = btn.closest("[data-preview-card]").getBoundingClientRect();
      if (b.width < 8 || b.height < 8) out.push(`按钮太小 ${Math.round(b.width)}×${Math.round(b.height)}`);
      if (b.left < 0 || b.right > window.innerWidth + 0.5 || b.top < 0 || b.bottom > window.innerHeight + 0.5) out.push(`按钮超出视口 ${Math.round(b.left)},${Math.round(b.top)}–${Math.round(b.right)},${Math.round(b.bottom)}`);
      if (b.left < c.left - 0.5 || b.right > c.right + 0.5 || b.top < c.top - 0.5 || b.bottom > c.bottom + 0.5) out.push("按钮超出预览卡");
      // 没被裁掉：沿途有 overflow 裁剪的祖先时，按钮要完整落在它里面
      for (let el = btn.parentElement; el; el = el.parentElement) {
        const s = getComputedStyle(el);
        if (!/(hidden|auto|scroll|clip)/.test(s.overflow + s.overflowX + s.overflowY)) continue;
        const r = el.getBoundingClientRect();
        if (b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5) out.push(`按钮被裁掉（${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}）`);
      }
      // 没被盖住：左右两端、上下两边与中心点到的都是按钮本身（避开圆角：圆角外的点命中的是父元素）
      const mx = (b.left + b.right) / 2;
      const my = (b.top + b.bottom) / 2;
      const pts = [[b.left + 3, my], [b.right - 3, my], [mx, b.top + 2], [mx, b.bottom - 2], [mx, my]];
      for (const [x, y] of pts) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || !btn.contains(hit)) out.push(`按钮在 (${Math.round(x)},${Math.round(y)}) 被 ${hit?.tagName.toLowerCase()}.${String(hit?.className ?? "").split(" ")[0]} 盖住`);
      }
      return out;
    });
    if (bad.length) throw new Error("「打开预览」显示不全：" + bad.join("；"));
    const file = join(out, "app-04-预览卡-打开预览-420.png");
    await owner.screenshot({ path: file });
    copyFileSync(file, join(keyShots, "app-04-预览卡-打开预览-420.png"));
  });
  await step(owner, "预览-窄屏上下分栏-已连接Kumi-420", async () => {
    await previewOpen.click();
    await closePreview.waitFor({ timeout: 10000 });
    await owner.waitForTimeout(500);
    // 门槛 F03：窄屏预览在上、会话在下——「关闭预览」可见可点；会话区还在，发布确认卡滚到可见时「拒绝」「允许」没被预览盖住
    const geo = await closePreview.evaluate((btn) => {
      const aside = btn.closest("aside");
      const panel = aside.parentElement;
      const area = panel.parentElement;
      const p = panel.getBoundingClientRect();
      const a = area.getBoundingClientRect();
      const b = btn.getBoundingClientRect();
      const out = [];
      if (p.width < window.innerWidth - 1) out.push(`窄屏预览面板没占满宽度 ${Math.round(p.width)} / ${window.innerWidth}`);
      if (Math.abs(p.top - a.top) > 1) out.push(`预览面板不在会话区顶上：面板顶 ${Math.round(p.top)}，会话区顶 ${Math.round(a.top)}`);
      if (p.height < 200) out.push(`预览面板太矮 ${Math.round(p.height)}px`);
      if (a.bottom - p.bottom < 240) out.push(`预览下面留给会话的高度只有 ${Math.round(a.bottom - p.bottom)}px`);
      if (b.left < 0 || b.right > window.innerWidth || b.top < 0 || b.bottom > window.innerHeight) out.push("「关闭预览」不在视口里");
      const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      if (!hit || !btn.contains(hit)) out.push("「关闭预览」被盖住");
      return out;
    });
    for (const [label, loc] of [
      ["拒绝", publishCard.getByRole("button", { name: "拒绝" }).first()],
      ["允许", publishCard.locator("[data-approval-allow]").first()],
    ]) {
      if (!(await loc.count())) {
        geo.push(`发布确认卡上找不到「${label}」`);
        continue;
      }
      await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      const h = await loc.evaluate((btn) => {
        const r = btn.getBoundingClientRect();
        if (r.bottom <= 0 || r.top >= window.innerHeight) return "不在视口里";
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return hit && btn.contains(hit) ? "" : `被 ${hit?.tagName.toLowerCase()} 盖住`;
      });
      if (h) geo.push(`发布确认卡「${label}」${h}`);
    }
    if (geo.length) throw new Error(geo.join("；"));
    await checkConnected();
    const file = join(out, "app-05-预览-已连接Kumi-420.png");
    await owner.screenshot({ path: file });
    copyFileSync(file, join(keyShots, "app-05-预览-已连接Kumi-420.png"));
    await closePreview.click();
    await closePreview.waitFor({ state: "detached", timeout: 5000 });
    // 关掉回到会话：发布确认卡与「打开预览」都还在
    await publishCard.waitFor({ timeout: 5000 });
    await publishCard.scrollIntoViewIfNeeded();
    await previewOpen.waitFor();
  });
  await step(owner, "预览-已连接Kumi-1280", async () => {
    await owner.setViewportSize({ width: 1280, height: 860 });
    await previewOpen.scrollIntoViewIfNeeded();
    await previewOpen.click();
    await closePreview.waitFor({ timeout: 10000 });
    await checkConnected();
    // 宽屏是右侧分栏：会话区还在左边
    const left = await publishCard.boundingBox();
    if (!left || left.width < 200) throw new Error("宽屏打开预览后会话区被挤没了");
    const file = join(out, "app-05-预览-已连接Kumi-1280.png");
    await owner.waitForTimeout(400);
    await owner.screenshot({ path: file });
    copyFileSync(file, join(keyShots, "app-05-预览-已连接Kumi-1280.png"));
    await closePreview.click();
    await closePreview.waitFor({ state: "detached", timeout: 5000 });
  });

  await step(owner, "应用已发布", async () => {
    await publishCard.locator("[data-approval-allow]").click();
    await owner.getByText("已发布并固定到「工作空间」菜单", { exact: false }).first().waitFor({ timeout: 30000 });
    await owner.locator("[data-build-badge]").filter({ hasText: "应用已发布" }).waitFor({ timeout: 15000 });
    if (await owner.locator("[data-build-end]").count()) throw new Error("发布后不该再有「结束搭建」");
    const s = (await api(owner, "GET", `/sessions/${sid}`)).body?.session;
    if (s.build?.active || s.build?.outcome !== "published") throw new Error("发布后会话的搭建标记不对：" + JSON.stringify(s.build));
    const list = (await api(owner, "GET", "/apps")).body;
    const made = list.find((a) => a.name === "销售周报" || a.name === "weekly-report");
    if (!made) throw new Error("应用没有出现在应用列表：" + JSON.stringify(list).slice(0, 300));
    publishUrl = made.url ?? "";
    await keyShot(owner, "03", "应用已发布", () => owner.locator("[data-build-badge]").filter({ hasText: "应用已发布" }).waitFor());
  });
  if (publishUrl && !fake.scripts.get(publishUrl.match(/https:\/\/([^.]+)\./)?.[1] ?? "")) errors.push("[应用已发布] 假 Cloudflare 上没有这个应用的脚本：" + publishUrl);
  const boot = await api(owner, "GET", "/bootstrap");
  if (boot.body.resources.some((r) => r.kind === "agent" && /构建助手/.test(r.name))) errors.push("[构建助手] 不应再自动建出「应用构建助手」");

  // ---- 从资产发布：HTML 页面 → 应用（「⋯ → 从模板或资产创建…」，一致性审查附录 A-12 收进菜单）
  await api(owner, "POST", "/resources", { kind: "artifact", name: "销售看板", data: { format: "html", content: "<!doctype html><h1>销售看板 v1</h1>", description: "", agentId: "", sessionId: "" } });
  await step(owner, "从资产发布", async () => {
    await owner.goto(base + "/#/apps/mine");
    await owner.locator("[data-apps-more]").click();
    await owner.getByRole("menuitem", { name: "从模板或资产创建…" }).click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByRole("radio", { name: "从资产发布" }).click();
    await dlg.getByRole("radiogroup", { name: "选择资产" }).getByRole("radio", { name: /销售看板/ }).click();
    await dlg.locator("input").last().fill("sales-board");
    await dlg.getByRole("button", { name: "发布" }).click();
    await dlg.waitFor({ state: "detached", timeout: 15000 });
    await owner.getByRole("listitem").filter({ hasText: "sales-board" }).first().waitFor({ timeout: 10000 });
  });
  const apps = (await api(owner, "GET", "/apps")).body;
  const app = apps.find((a) => a.name === "sales-board");
  if (!app?.hasSource) errors.push("[从资产发布] 应该保存了源码");
  await step(owner, "我的-阶段与接着改", async () => {
    const card = owner.getByRole("listitem").filter({ hasText: "sales-board" });
    await card.getByText("仅自己可见").waitFor();
    await card.getByRole("button", { name: "接着改" }).click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByText("会在新会话里接着改", { exact: false }).waitFor({ timeout: 10000 });
    // 「接着改」对话框专用形态（main f9ed4959）：不再列应用让人选，标题写的就是这个应用
    if (!(await dlg.getByRole("heading", { name: "接着改「sales-board」" }).count())) throw new Error("「接着改」对话框不是这个应用");
  });
  await owner.keyboard.press("Escape");

  // ---- 应用页：版本历史与回滚（要确认）
  const srcAsset = (await api(owner, "GET", "/assets?kind=page&flat=1")).body.items.find((a) => a.name === "销售看板");
  await api(owner, "PUT", `/resources/${srcAsset.id}`, { kind: "artifact", name: "销售看板", data: { format: "html", content: "<!doctype html><h1>销售看板 v2</h1>", description: "", agentId: "", sessionId: "" } });
  await api(owner, "POST", `/assets/${srcAsset.id}/publish`, { name: "sales-board" });
  await step(owner, "应用页-版本历史", async () => {
    await owner.goto(base + `/#/apps/${encodeURIComponent(app.ref)}`);
    // 应用页没有外框条：操作在侧边栏应用条目的 ⋯ 菜单里（docs/ui-patterns.md「应用页与应用菜单」）
    await owner.getByRole("button", { name: `应用操作 · ${app.name}` }).click({ timeout: 15000 });
    await owner.getByRole("menuitem", { name: "接着改" }).waitFor();
    await owner.getByRole("menuitem", { name: /^版本历史/ }).click();
    // 到应用设置页的「版本」一块（#/apps/<ref>/settings#versions）
    await owner.waitForFunction(() => location.hash.endsWith("/settings#versions"));
    const list = owner.locator("#versions").getByRole("list", { name: "版本" });
    await list.getByText("v2").first().waitFor({ timeout: 10000 });
    await list.getByText("当前版本").waitFor();
  });
  await step(owner, "回滚-确认", async () => {
    await owner.locator("#versions li").filter({ hasText: "v1" }).getByRole("button", { name: "回到这个版本" }).click();
    await owner.getByRole("alertdialog").getByText("回到 v1？").waitFor({ timeout: 5000 });
  });
  await step(owner, "回滚-完成", async () => {
    await owner.getByRole("alertdialog").getByRole("button", { name: "回到这个版本" }).click();
    await owner.getByText("已回到 v1 的内容，现在是 v3").waitFor({ timeout: 15000 });
    const d = (await api(owner, "GET", `/apps/${encodeURIComponent(app.ref)}`)).body;
    if (d.version !== 3) throw new Error("回滚后应是 v3，实际 v" + d.version);
    const script = fake.scripts.get(app.url.match(/https:\/\/([^.]+)\./)[1]);
    const body = script ? Buffer.from(Object.values(script.assets)[0] ?? "").toString() : "";
    if (script && !body.includes("v1")) throw new Error("线上内容没有回到 v1");
  });

  // ---- 存为团队模板 → 资产库里能看到 → 从模板起步（Kumi 在应用搭建里做，进「制作中」）
  await step(owner, "存为团队模板", async () => {
    await owner.goto(base + `/#/apps/${encodeURIComponent(app.ref)}`);
    await owner.getByRole("button", { name: `应用操作 · ${app.name}` }).click({ timeout: 15000 });
    await owner.getByRole("menuitem", { name: "应用设置与权限" }).click();
    // 应用设置页「更多」一块
    await owner.locator("#more").getByRole("button", { name: "存为团队模板…" }).click({ timeout: 15000 });
    const dlg = owner.getByRole("dialog").filter({ has: owner.locator("textarea") });
    await dlg.locator("textarea").fill("销售团队的看板起点：换成自己的指标即可");
    await dlg.getByRole("button", { name: "保存" }).click();
    await owner.getByText("已存为团队模板").first().waitFor({ timeout: 10000 });
  });
  const tpl = (await api(owner, "GET", "/assets?kind=template&flat=1")).body.items[0];
  await step(owner, "模板详情-用这个模板做应用", async () => {
    if (!tpl) throw new Error("资产库里没有模板");
    await owner.goto(base + `/#/assets/${tpl.id}`);
    await owner.getByText("销售团队的看板起点", { exact: false }).waitFor({ timeout: 10000 });
    await owner.getByRole("button", { name: "用这个模板新建应用" }).click();
    const dlg = owner.getByRole("dialog");
    const radio = dlg.getByRole("radiogroup", { name: "团队模板" }).getByRole("radio").first();
    await radio.waitFor({ timeout: 10000 });
    if ((await radio.getAttribute("aria-checked")) !== "true") throw new Error("模板没有预选");
  });
  await step(owner, "从模板开始制作-Kumi 应用搭建", async () => {
    await owner.getByRole("dialog").getByRole("button", { name: "开始制作" }).click();
    await owner.waitForURL(/#\/c\//, { timeout: 15000 });
    const tsid = owner.url().split("#/c/")[1].split(/[/?]/)[0];
    const s = (await api(owner, "GET", `/sessions/${tsid}`)).body?.session;
    if (s.build?.kind !== "app" || !s.build.active) throw new Error("从模板开始的会话不在应用搭建里：" + JSON.stringify(s.build));
    await owner.locator("[data-build-badge]").filter({ hasText: "正在新建应用" }).waitFor({ timeout: 15000 });
  });
  await step(owner, "我的-制作中", async () => {
    await owner.goto(base + "/#/apps/mine");
    const list = owner.getByRole("list", { name: "制作中" });
    await list.getByRole("listitem").first().waitFor({ timeout: 10000 });
    await list.getByRole("button", { name: "回到会话" }).first().waitFor();
  });

  // ---- 日文界面
  const state = await owner.context().storageState();
  const ja = await mk("ja", "ja-JP", state);
  await step(ja, "日文-从模板或资产创建", async () => {
    await ja.goto(base + "/#/apps/mine");
    // 首次打开会按浏览器语言对齐账号语言并刷新一次：等页面稳定再改
    await ja.waitForLoadState("networkidle");
    await ja.waitForTimeout(1000);
    await api(ja, "PATCH", "/auth/locale", { locale: "ja" });
    await ja.reload();
    await ja.getByRole("heading", { name: "作成中" }).waitFor({ timeout: 15000 });
    await ja.locator("[data-apps-more]").click({ timeout: 15000 });
    await ja.getByRole("menuitem", { name: "テンプレートやアセットから作成…" }).click();
    const dlg = ja.getByRole("dialog");
    await dlg.getByRole("radio", { name: "既存のアプリを修正" }).waitFor({ timeout: 10000 });
    await dlg.getByRole("radio", { name: "テンプレートから" }).waitFor();
  });
  await step(ja, "日文-新建应用-做应用标签", async () => {
    await ja.keyboard.press("Escape");
    await ja.getByRole("button", { name: "アプリを作成" }).first().click();
    const chip = appChip(ja);
    await chip.waitFor({ timeout: 10000 });
    const label = (await chip.innerText()).trim();
    if (!label || /做应用|新建应用/.test(label)) throw new Error("日文标签没翻译：" + label);
    await chip.getByRole("button", { name: `「${label}」を外す` }).waitFor();
    const box = ja.locator("[data-composer-root] textarea");
    const ph = await box.getAttribute("placeholder");
    if (!ph?.includes("作りたいものを伝えてください")) throw new Error("日文占位说明不对：" + ph);
    const v = await box.inputValue();
    if (v !== "新しいアプリを作成したい") throw new Error("日文预填不对：" + v);
    // 移除标签：回到普通提问
    await chip.getByRole("button", { name: `「${label}」を外す` }).click();
    await chip.waitFor({ state: "detached", timeout: 5000 });
  });
  await api(ja, "PATCH", "/auth/locale", { locale: "zh" });

  // ---- 查看者：没有创建入口
  const invite = await api(owner, "POST", "/members", { email: "viewer@example.com", role: "viewer" });
  const viewer = await mk("viewer");
  await step(viewer, "查看者-没有创建入口", async () => {
    await viewer.goto(base + "/" + new URL(invite.body.inviteUrl).hash);
    await viewer.getByPlaceholder("你的名字").fill("Viewer");
    await viewer.locator('input[type="password"]').fill("app-walk-pass-2");
    await viewer.locator('button[type="submit"]').click();
    await viewer.waitForTimeout(1500);
    await viewer.goto(base + "/#/apps/mine");
    await viewer.getByRole("heading", { name: "探索应用" }).waitFor({ timeout: 10000 });
    for (const name of ["新建应用", "更多新建方式"]) if (await viewer.getByRole("button", { name }).count()) throw new Error(`查看者不应看到「${name}」`);
  });
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  for (const p of pids) {
    try {
      process.kill(p);
    } catch {
      /* 已退出 */
    }
  }
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  model.close();
  executor.close();
  await edge.close();
  await fake.close();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(sandboxRoot, { recursive: true, force: true });
}
console.log("截图：" + out + "；关键画面：" + keyShots);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  if (/Error|error/.test(logs)) console.log(logs.split("\n").filter((l) => /error|Error/.test(l)).slice(-20).join("\n"));
  process.exitCode = 1;
} else console.log("应用创建走查通过");
