// 发布前的应用预览里调 Kumi 的走查（docs/APPS.md「预览里的 SDK」）：真实前端 + 本地执行器 + 脚本模型。
// 会话里模型起静态服务、preview_app → 点「打开预览」→ 预览里的应用以用户身份调 user / assets / tables / agents.chat，
// 页面显示「已连接 Kumi」。420 与 1280 两种宽度截图。随机端口，不碰 3008；临时数据目录。
// 用法：先构建（前端与服务端，可以输出到别的目录），再
//   KUMI_SERVER_JS=<server.js> node --import tsx scripts/app-preview-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、CHROME_PATH、PREVIEW_WALK_OUT（默认 /tmp/kumi-durable/preview-sdk）、
//   LOCAL_EXECUTOR_LEGACY_PROTOCOL=1（用旧协议执行器）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { defaultAgent } from "../shared/types.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = process.env.KUMI_SERVER_JS || "dist/server.js";
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.PREVIEW_WALK_OUT || "/tmp/kumi-durable/preview-sdk";
mkdirSync(out, { recursive: true });

const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};

const rootDir = mkdtempSync(join(tmpdir(), "kumi-preview-walk-sbx-"));
const executor = createLocalExecutor({ rootDir, authToken: "walk", legacyProtocol: process.env.LOCAL_EXECUTOR_LEGACY_PROTOCOL === "1" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorBase = `http://127.0.0.1:${executor.address().port}/`;
const model = await startScriptedModel();

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [SERVER_JS, "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-preview-walk-")), COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", CF_SANDBOX_URL: executorBase, CF_SANDBOX_TOKEN: "walk", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 200 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const pids = [];
const errors = [];
let browser;
try {
  // ---- 准备：所有者、模型连接、一个 Agent、一份资产
  const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: "owner@example.com", name: "王小明", password: "preview-walk-pass-1" }) });
  if (setup.status !== 200) throw new Error("setup 失败：" + (await setup.text()) + logs.slice(-2000));
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  let ws = "";
  const api = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...(ws ? { "x-workspace-id": ws } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  ws = (await api("GET", "/bootstrap")).workspace.id;
  const provider = await api("POST", "/resources", { kind: "provider", name: "演示模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-walk", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
  const agent = await api("POST", "/resources", { kind: "agent", name: "周报写手", data: { ...defaultAgent, prompt: "写周报", providerId: provider.id } });
  await api("POST", "/resources", { kind: "artifact", name: "10 月周报", data: { format: "html", content: "<h1>10 月周报</h1><p>本周完成了预览联调。</p>" } });

  // ---- 会话：模型起服务并预览
  // Kumi 会话的确认方式不能比「权限与执行」更宽松：先放开到「重要操作时询问」
  await api("PUT", "/settings/assistant", { permissions: { approval: "sandbox" } });
  const session = await api("POST", "/sessions", { approvalMode: "sandbox" });
  const proj = join(rootDir, ws, session.id, "projects", "weekly");
  mkdirSync(proj, { recursive: true });
  writeFileSync(
    join(proj, "kumi-app.json"),
    JSON.stringify({
      manifestVersion: 2,
      name: "周报看板",
      agents: { writer: { description: "写周报" } },
      permissions: ["user.read", "assets.read", "data.user", "agents.chat:writer"],
      tables: [{ name: "notes", title: "备注", scope: "user", columns: [{ name: "text", type: "text", required: true }] }],
    }),
  );
  writeFileSync(join(proj, "kumi-sdk.js"), readFileSync("server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js", "utf8"));
  writeFileSync(
    join(proj, "index.html"),
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>周报看板</title>
<style>body{font:14px/1.6 system-ui;margin:0;padding:20px;color:#1f1f1f;background:#fafaf9}h1{font-size:18px;margin:0 0 4px}.card{background:#fff;border:1px solid #e7e5e4;border-radius:8px;padding:12px 14px;margin:12px 0}.k{color:#78716c;font-size:12px}.ok{color:#15803d}.bad{color:#b91c1c}</style>
<h1>周报看板</h1><p id="status" class="k">正在连接 Kumi…</p>
<div class="card"><div class="k">当前用户</div><div id="user">—</div></div>
<div class="card"><div class="k">资产库里的周报</div><div id="assets">—</div></div>
<div class="card"><div class="k">备注（数据表）</div><div id="notes">—</div></div>
<div class="card"><div class="k">周报写手（Agent）</div><div id="chat">—</div></div>
<script type="module">
import { kumi } from "./kumi-sdk.js";
const $ = (id) => document.getElementById(id);
try {
  await kumi.ready();
  $("status").textContent = "已连接 Kumi"; $("status").className = "ok";
  const me = await kumi.user.get();
  $("user").textContent = me.user.name + " · " + me.workspace.name;
  const s = await kumi.assets.search("周报");
  $("assets").textContent = s.results.map((r) => r.name).join("、") || "没有";
  await kumi.tables.notes.insert({ text: "预览里写入的备注" });
  const rows = await kumi.tables.notes.query({});
  $("notes").textContent = rows.rows.length + " 条：" + rows.rows.map((r) => r.text).join("、");
  let t = "";
  const r = await kumi.agents.chat("writer", "写一句周报", { onDelta: (d) => ($("chat").textContent = (t += d)) });
  $("chat").textContent = r.text || t;
  window.done = true;
} catch (e) {
  $("status").textContent = "无法连接 Kumi：" + e.message; $("status").className = "bad";
  window.done = true;
}
</script>`,
  );
  const previewPort = await freePort();
  const steps = [
    { name: "bash", args: { command: `cd projects/weekly && (nohup python3 -m http.server ${previewPort} --bind 0.0.0.0 > ../pv.log 2>&1 < /dev/null & echo $! > ../pv.pid)` } },
    { name: "preview_app", args: { port: previewPort, title: "周报看板", wait_seconds: 15, project: "projects/weekly", agents: { writer: agent.id } } },
  ];
  model.setScript("kumi-walk", (i) => {
    if (/写一句周报/.test(i.lastUser)) return { text: "本周完成了预览联调，下周上线。" };
    if (!/做个周报看板/.test(i.lastUser)) return { text: "周报看板" };
    const n = i.toolResults.length;
    if (n < steps.length) return { calls: [{ id: `c${n}`, ...steps[n] }] };
    return { text: "预览好了，点「打开预览」看看。" };
  });
  const run = await api("POST", `/sessions/${session.id}/runs`, { input: "做个周报看板" });
  for (let i = 0; i < 300; i++) {
    const r = await api("GET", `/runs/${run.runId}`);
    if (!["running", "awaiting_approval"].includes(r.status)) {
      if (r.status !== "completed") throw new Error("运行没有完成：" + JSON.stringify(r));
      break;
    }
    await new Promise((res) => setTimeout(res, 100));
  }
  const pidFile = join(rootDir, ws, session.id, "projects", "pv.pid");
  if (existsSync(pidFile)) pids.push(Number(readFileSync(pidFile, "utf8").trim()));

  // ---- 浏览器：打开会话、点「打开预览」、等应用连上
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  for (const width of [1280, 420]) {
    const ctx = await browser.newContext({ viewport: { width, height: 860 }, locale: "zh-CN" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), ws);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${width}] ${e}`));
    await page.goto(`${base}/#/c/${session.id}`);
    // 预览卡在窄屏不被挤掉：「打开预览」整个在视口与卡片里（420 宽曾被挤出卡片）
    const openBtn = page.getByRole("button", { name: "打开预览" }).first();
    await openBtn.waitFor({ timeout: 30_000 });
    await openBtn.scrollIntoViewIfNeeded();
    const bb = await openBtn.boundingBox();
    const card = await page.locator("[data-preview-card]").first().boundingBox();
    if (!bb || !card || bb.x < 0 || bb.x + bb.width > width + 0.5 || bb.x + bb.width > card.x + card.width + 0.5 || bb.width < 40)
      errors.push(`[${width}] 「打开预览」被挤掉：按钮 ${JSON.stringify(bb)}，卡片 ${JSON.stringify(card)}`);
    await page.locator("[data-preview-card]").first().screenshot({ path: join(out, `kumi-preview-card-${width}.png`) });
    await openBtn.click();
    const frame = page.frameLocator("iframe[title='周报看板']");
    await frame.locator("#status").filter({ hasText: /已连接 Kumi|无法连接 Kumi/ }).waitFor({ timeout: 30_000 });
    await frame.locator("#chat").filter({ hasText: /预览联调|无法/ }).waitFor({ timeout: 30_000 }).catch(() => {});
    // 本地执行器的本机预览经 preview.localhost 嵌入（主应用 CSP 不放 http://127.0.0.1）
    const src = await page.locator("iframe[title='周报看板']").getAttribute("src");
    if (!/^http:\/\/preview\.localhost:\d+\//.test(src ?? "")) errors.push(`[${width}] 预览没有经 preview.localhost 嵌入：${src}`);
    const status = await frame.locator("#status").textContent();
    if (!/已连接 Kumi/.test(status ?? "")) errors.push(`[${width}] 预览里没有连上 Kumi：${status}`);
    const texts = { user: await frame.locator("#user").textContent(), assets: await frame.locator("#assets").textContent(), notes: await frame.locator("#notes").textContent(), chat: await frame.locator("#chat").textContent() };
    if (!/王小明/.test(texts.user)) errors.push(`[${width}] 用户不对：${texts.user}`);
    if (!/10 月周报/.test(texts.assets)) errors.push(`[${width}] 资产没搜到：${texts.assets}`);
    if (!/预览里写入的备注/.test(texts.notes)) errors.push(`[${width}] 数据表不对：${texts.notes}`);
    if (!/预览联调/.test(texts.chat)) errors.push(`[${width}] Agent 没回：${texts.chat}`);
    console.log(width, status, JSON.stringify(texts));
    await page.screenshot({ path: join(out, `kumi-preview-${width}.png`) });
    await ctx.close();
  }
} finally {
  for (const p of pids) {
    try {
      process.kill(p);
    } catch {
      /* 已退出 */
    }
  }
  await browser?.close();
  server.kill();
  executor.close();
  await model.close();
}
if (errors.length) {
  console.error("走查发现问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`走查通过，截图在 ${out}`);
