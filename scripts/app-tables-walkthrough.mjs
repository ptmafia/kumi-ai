// 应用数据表走查（docs/superpowers/specs/2026-10-09-app-tables-design.md §10）：生产构建 + 假 Cloudflare（发布）+ 本地「边缘」
// （真实分发 Worker 跑应用）+ 本机执行服务（sandbox/local-executor）+ 脚本化的假模型。
//   1. 「应用构建」Agent 用 app-creator 技能：读技能 → 在沙箱里复制模板、写 kumi-app.json（声明共享表 signups）与页面 → publish_app（在会话里确认）；
//   2. 打开应用：页面用 kumi.tables 报名；表上组合唯一 email + session（第六轮走查）：同一邮箱同一场次再报提示「已经报过这一场」，
//      换一场可以报；连点两下提交（两个请求同时到）只进一行；资产库接口同时写同一组合只成功一个（409 unique_violation）；按场次统计；
//   3. 资产库：看到「活动报名 · 报名记录」，表格视图（列类型、「不能重复：「邮箱」 + 「场次」」、筛选、排序、加载更多、抽屉里改一行、导出 CSV）；
//   4. 会话里 @ 这张表问「按场次统计」→「分析助手」用 query_table 统计 → show_card 用 $ref 引用结果，卡片数字核对通过；
//   1280×800 / 1280×640 / 420 宽做几何检查并截图。
// 用法：npm run build && node scripts/app-tables-walkthrough.mjs（环境变量：CHROME_PATH、TABLES_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.TABLES_WALK_OUT || join("/tmp/kumi-app-tables-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 应用的源码（假模型在沙箱里写出来的）----
const MANIFEST = {
  manifestVersion: 2,
  name: "event-signup",
  description: "活动报名登记与按场次统计",
  icon: "icon.svg",
  entry: "/",
  agents: {},
  permissions: ["user.read", "data.shared"],
  tables: [
    {
      name: "signups",
      title: "报名记录",
      scope: "shared",
      rowPolicy: "creator",
      unique: [["email", "session"]],
      columns: [
        { name: "email", title: "邮箱", type: "email", required: true, index: true },
        { name: "name", title: "姓名", type: "text", required: true, maxLength: 50 },
        { name: "company", title: "公司", type: "text", maxLength: 100 },
        { name: "session", title: "场次", type: "single_select", options: ["上午", "下午"], required: true, index: true },
        { name: "guests", title: "同行人数", type: "number", default: 0 },
        { name: "owner", title: "登记人", type: "user", default: "$me" },
      ],
    },
  ],
  tools: [],
  network: [],
  backend: null,
};
const APP_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="./kumi-theme.css"><title>活动报名</title></head>
<body><main class="page page-narrow stack">
<header class="page-header"><div><h1 class="title">活动报名</h1><p id="status" class="muted">正在连接 Kumi…</p></div></header>
<section class="card row" id="stats" aria-label="统计"></section>
<form id="f" class="card stack" hidden>
  <div class="field"><label for="name">姓名</label><input id="name" required></div>
  <div class="field"><label for="email">邮箱</label><input id="email" type="email" required></div>
  <div class="field"><label for="company">公司</label><input id="company"></div>
  <div class="field"><label for="session">场次</label><select id="session"><option>上午</option><option>下午</option></select></div>
  <div class="field"><label for="guests">同行人数</label><input id="guests" type="number" value="0" min="0"></div>
  <p id="err" class="caption" role="alert"></p>
  <div class="row"><span class="spacer"></span><button type="submit">报名</button></div>
</form>
<section class="card stack"><h2 class="heading">报名名单 <span id="count" class="caption muted"></span></h2><ul id="list" class="list"></ul></section>
</main>
<script type="module">
import { kumi, KumiError } from "./kumi-sdk.js";
const $ = (id) => document.getElementById(id);
const signups = kumi.tables.signups;
async function refresh() {
  const [{ groups }, page, total] = await Promise.all([
    signups.aggregate({ groupBy: "session", metrics: [{ op: "count" }, { op: "sum", column: "guests", as: "guests" }] }),
    signups.query({ sort: "-_createdAt", limit: 20 }),
    signups.count(),
  ]);
  $("stats").replaceChildren(...groups.map((g) => Object.assign(document.createElement("span"), { className: "badge", textContent: g.group + " " + g.count + " 人（同行 " + g.guests + "）" })));
  $("count").textContent = "共 " + total + " 人";
  $("list").replaceChildren(...page.rows.map((r) => Object.assign(document.createElement("li"), { textContent: r.name + " · " + r.session + " · " + (page.users[r.owner] || "") })));
}
try {
  await kumi.ready();
  const me = await kumi.user.get();
  $("status").textContent = "你好，" + me.user.name;
  $("f").hidden = false;
  await refresh();
} catch (e) { $("status").textContent = e.message; }
$("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("err").textContent = "";
  try {
    await signups.insert({ name: $("name").value, email: $("email").value, company: $("company").value, session: $("session").value, guests: Number($("guests").value) || 0 });
    $("f").reset();
    await refresh();
    $("err").textContent = "报名成功";
  } catch (err) {
    if (err instanceof KumiError && err.code === "unique_violation") $("err").textContent = "这个邮箱已经报过这一场了（" + err.details.columns.join("+") + "）";
    else if (err instanceof KumiError && err.code === "invalid_row") $("err").textContent = err.message + "（" + err.details.column + "）";
    else $("err").textContent = err.message;
  }
});
</script></body></html>`;

// ---- 假模型：按用户消息里的标记决定调什么 ----
const bodies = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const PROJECT = "projects/event-signup";
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const i = msgs.lastIndexOf(lastUser);
  const after = msgs.slice(i + 1);
  const results = after.filter((m) => m.role === "tool").length;
  const call = (id, name, args) => ({ calls: [{ id, name, args }] });
  // 会话标题（不带工具的请求）
  if (!(j.tools ?? []).length) return { text: user.includes("[表]") ? "报名按场次统计" : user.includes("[做应用]") ? "做活动报名应用" : "会话" };
  if (user.includes("[做应用]")) {
    if (results === 0) return call("call_skill", "load_skill", { name: "app-creator" });
    if (results === 1)
      return call("call_copy", "bash", {
        command: `mkdir -p projects && rm -rf ${PROJECT} && cp -r skills/app-creator/templates/vite-ts ${PROJECT} && mkdir -p ${PROJECT}/dist && cp ${PROJECT}/src/kumi-sdk.js ${PROJECT}/src/kumi-theme.css ${PROJECT}/public/icon.svg ${PROJECT}/dist/ && ls ${PROJECT}/dist`,
      });
    if (results === 2) return call("call_manifest", "write", { path: `${PROJECT}/kumi-app.json`, content: JSON.stringify(MANIFEST, null, 2) });
    if (results === 3) return call("call_html", "write", { path: `${PROJECT}/dist/index.html`, content: APP_HTML });
    if (results === 4) return call("call_publish", "publish_app", { path: `${PROJECT}/dist`, name: "event-signup", title: "活动报名", changes: "首个版本：报名表单、名单与按场次统计（共享数据表 signups）" });
    return { text: "「活动报名」已发布并固定到「工作空间」菜单：报名记录存在共享数据表「报名记录」里，团队可以在资产库查看和导出。" };
  }
  if (user.includes("[表]")) {
    const id = /<ref id="([^"]+)" kind="table"/.exec(user)?.[1];
    if (!id) return { text: "没有看到引用的数据表。" };
    if (results === 0) return call(`call_q${bodies.length}`, "query_table", { id, aggregate: { groupBy: "session", metrics: [{ op: "count" }, { op: "sum", column: "guests", as: "guests" }], sort: "group" } });
    const qid = after.flatMap((m) => m.tool_calls ?? []).find((c) => c.function?.name === "query_table")?.id;
    if (results === 1)
      return call(`call_card${bodies.length}`, "show_card", {
        type: "table",
        title: "各场次报名",
        data: {
          columns: [
            { key: "session", label: "场次", type: "text" },
            { key: "count", label: "报名人数", type: "number" },
            { key: "guests", label: "同行人数", type: "number" },
          ],
          rows: { $ref: `${qid}#/groups`, map: { session: "/group", count: "/count", guests: "/guests" } },
        },
        sources: [{ stepId: qid }],
      });
    return { text: "上面是按场次的报名统计，数字直接来自数据表。" };
  }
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

// ---- 假 Cloudflare + 本地边缘 + 本机执行服务 ----
const SECRET = "tables-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fake = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fake, SECRET);
const sandboxRoot = mkdtempSync(join(tmpdir(), "kumi-tables-sbx-"));
const EXECUTOR_TOKEN = "tables-walk-executor";
const executor = createLocalExecutor({ rootDir: sandboxRoot, authToken: EXECUTOR_TOKEN });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorUrl = `http://127.0.0.1:${executor.address().port}/`;
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-tableswalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "tables-walk-pass-1";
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
  // 平台执行服务：本机的 local-executor 当替身
  CF_SANDBOX_URL: executorUrl,
  CF_SANDBOX_TOKEN: EXECUTOR_TOKEN,
  APP_TOOL_URL_TEMPLATE: edge.template,
  KUMI_PUBLIC_URL: base,
  APP_INVOKE_PER_MINUTE: "1000",
});

const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/app-tables-walk-setup.ts"], {
    env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase },
  });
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
  { name: "420", width: 420, height: 860 },
];
const errors = [];
let shots = 0;
let checks = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", acceptDownloads: true });
  // 应用的子域名转到本地边缘（https://<脚本名>.apps.example.com/路径 → 边缘的 /<脚本名>/路径）
  await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
    const u = new URL(route.request().url());
    const name = u.hostname.split(".")[0];
    const r = await fetch(`${edge.base}/${name}${u.pathname}${u.search}`, { method: route.request().method() });
    const p = u.pathname;
    const type = p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : p.endsWith(".svg") ? "image/svg+xml" : p.endsWith(".html") || p.endsWith("/") ? "text/html; charset=utf-8" : (r.headers.get("content-type") ?? "application/octet-stream");
    await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body: Buffer.from(await r.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_NAME_NOT_RESOLVED/.test(m.text()) && errors.push(`[console] ${m.text()}`));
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
  const waitRun = async (runId, statuses = ["running", "awaiting_approval"]) => {
    for (let i = 0; i < 600; i++) {
      const r = await api("GET", `/runs/${runId}`);
      if (r.status === 200 && !statuses.includes(r.body.status)) return r.body;
      await page.waitForTimeout(100);
    }
    throw new Error("运行没有结束");
  };
  // ---- 登录
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  // ---- 1. Agent 用 app-creator 做一个带数据表的应用
  let appRef = "";
  let buildSid = "";
  await step("做应用：读技能、写 manifest（数据表）、发布要确认", async () => {
    buildSid = (await api("POST", "/sessions", { agentId: setup.builderId })).body.id;
    const r = await api("POST", `/sessions/${buildSid}/runs`, { input: "[做应用] 做一个活动报名表：大家帮客户登记，按上午 / 下午场统计人数" });
    if (r.status >= 300) throw new Error("发起运行失败：" + JSON.stringify(r.body));
    await waitRun(r.body.runId, ["running"]);
    await page.goto(base + `/#/c/${buildSid}`);
    await page.reload();
    const approve = page.locator("[data-approval]").getByRole("button", { name: "允许执行" });
    await approve.waitFor({ timeout: 20000 });
    await shot("做应用-发布前确认");
    await approve.click();
    const done = await waitRun(r.body.runId);
    if (done.status !== "completed") throw new Error("运行没有完成：" + done.status + " " + (done.error ?? ""));
    await page.getByText("已发布并固定到「工作空间」菜单", { exact: false }).first().waitFor({ timeout: 15000 });
    // 模型读到了技能里的数据表说明
    const skillResult = bodies.flatMap((b) => b.messages ?? []).find((m) => m.role === "tool" && textOf(m).includes("存数据：数据表还是键值"));
    if (!skillResult) throw new Error("load_skill 的结果里没有「存数据：数据表还是键值」");
    const apps = (await api("GET", "/apps")).body;
    const app = (Array.isArray(apps) ? apps : apps?.apps ?? []).find((a) => a.name === "活动报名");
    if (!app) throw new Error("应用没有出现在应用列表：" + JSON.stringify(apps).slice(0, 300));
    appRef = app.ref;
    await shot("做应用-会话");
  });

  // ---- 2. 打开应用：报名、重复报名、统计
  const appFrame = () => page.frameLocator("iframe").first();
  await step("应用里用 kumi.tables 报名三次；重复报名提示；按场次统计", async () => {
    if (!appRef) throw new Error("没有应用");
    await page.goto(base + `/#/apps/${appRef}`);
    await page.reload();
    const f = appFrame();
    await f.getByText("你好，", { exact: false }).waitFor({ timeout: 20000 });
    const fill = async (name, email, company, session, guests) => {
      await f.getByLabel("姓名").fill(name);
      await f.getByLabel("邮箱").fill(email);
      await f.getByLabel("公司").fill(company);
      await f.getByLabel("场次").selectOption(session);
      await f.getByLabel("同行人数").fill(String(guests));
      await f.getByRole("button", { name: "报名" }).click();
    };
    await fill("张三", "zhang@example.com", "Acme", "上午", 1);
    await f.getByText("报名成功").waitFor({ timeout: 10000 });
    await fill("李四", "li@example.com", "Beta", "下午", 0);
    await f.getByText("共 2 人").waitFor({ timeout: 10000 });
    await fill("王五", "wang@example.com", "Acme", "上午", 2);
    await f.getByText("共 3 人").waitFor({ timeout: 10000 });
    // 同一邮箱（大小写、空白不同）同一场次：组合唯一挡住
    await fill("张三又来", "  ZHANG@example.com ", "Acme", "上午", 0);
    await f.getByText("这个邮箱已经报过这一场了（email+session）").waitFor({ timeout: 10000 });
    await shot("应用-同一场重复报名");
    // 同一邮箱换一场：可以
    await fill("张三", "zhang@example.com", "Acme", "下午", 0);
    await f.getByText("共 4 人").waitFor({ timeout: 10000 });
    // 连点两下提交：两个 insert 同时发出，只进一行，另一个得到 unique_violation
    await f.getByLabel("姓名").fill("赵六");
    await f.getByLabel("邮箱").fill("zhao@example.com");
    await f.getByLabel("公司").fill("Beta");
    await f.getByLabel("场次").selectOption("下午");
    await f.getByLabel("同行人数").fill("1");
    await f.getByRole("button", { name: "报名" }).dblclick();
    await f.getByText("共 5 人").waitFor({ timeout: 10000 });
    await page.waitForTimeout(1500);
    if ((await f.getByText("共 5 人").count()) !== 1) throw new Error("连点两下提交进了两行");
    if ((await f.locator("#list li", { hasText: "赵六" }).count()) !== 1) throw new Error("名单里赵六不是一行");
    await f.getByText("上午 2 人（同行 3）").waitFor({ timeout: 10000 });
    await f.getByText("下午 3 人（同行 1）").waitFor({ timeout: 10000 });
    await shot("应用-报名与统计");
  });

  // ---- 3. 资产库：表格视图
  let tableAssetId = "";
  await step("资产库里看到数据表并打开", async () => {
    await page.goto(base + "/#/assets");
    await page.reload();
    const item = page.getByText("活动报名 · 报名记录").first();
    await item.waitFor({ timeout: 15000 });
    await item.click();
    await page.waitForURL(/#\/assets\/[^/?]+$/, { timeout: 10000 });
    tableAssetId = page.url().split("#/assets/")[1];
    const grid = page.locator("[data-table-grid]");
    await grid.waitFor({ timeout: 15000 });
    for (const h of ["邮箱", "姓名", "公司", "场次", "同行人数", "登记人"]) await grid.getByRole("columnheader", { name: h }).waitFor();
    await page.getByText("共 5 行", { exact: true }).waitFor();
    const uq = await page.locator('[data-testid="table-unique"]').innerText();
    if (uq !== "不能重复：「邮箱」 + 「场次」") throw new Error("表头的唯一约束说明不对：" + uq);
    // 资产库接口同时写同一组合：只成功一个，另一个 409 unique_violation（数据库唯一索引兜底）
    const both = await Promise.all([0, 1].map((i) => api("POST", `/assets/${tableAssetId}/table/rows`, { row: { email: "race@example.com", name: `并发 ${i}`, session: "上午" } })));
    const codes = both.map((r) => r.status).sort();
    if (codes.join(",") !== "200,409") throw new Error("同时写同一组合应一个成功一个 409：" + JSON.stringify(both.map((r) => [r.status, r.body])));
    const bad = both.find((r) => r.status === 409).body;
    if (bad.code !== "unique_violation" || JSON.stringify(bad.details?.columns) !== '["email","session"]') throw new Error("409 的内容不对：" + JSON.stringify(bad));
    const ok = both.find((r) => r.status === 200).body;
    const del = await api("DELETE", `/assets/${tableAssetId}/table/rows/${encodeURIComponent(ok.row?._id ?? ok._id)}`);
    if (del.status !== 200) throw new Error("删掉并发写入的那一行失败：" + JSON.stringify(del.body));
    // 多写一些行，表格要能滚、要有「加载更多」
    for (let i = 0; i < 55; i++) {
      const r = await api("POST", `/assets/${tableAssetId}/table/rows`, { row: { email: `guest${i}@example.com`, name: `嘉宾 ${i}`, session: i % 2 ? "下午" : "上午", guests: i % 3, company: i % 4 ? "Gamma" : "Delta" } });
      if (r.status !== 200) throw new Error("新增行失败：" + JSON.stringify(r.body));
    }
    await page.reload();
    await page.getByText("共 60 行", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "加载更多" }).waitFor();
  });

  await step("筛选（场次 = 上午）与排序（同行人数）", async () => {
    await page.getByRole("button", { name: /^筛选/ }).click();
    await page.getByRole("combobox", { name: "列" }).click();
    await page.getByRole("option", { name: "场次" }).click();
    await page.getByRole("combobox", { name: "值" }).click();
    await page.getByRole("option", { name: "上午" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "应用", exact: true }).click();
    await page.getByText("30 行符合条件").waitFor({ timeout: 10000 });
    const grid = page.locator("[data-table-grid]");
    await grid.getByRole("button", { name: "同行人数" }).click();
    await page.waitForTimeout(500);
    await grid.getByRole("button", { name: "同行人数" }).click();
    await page.waitForTimeout(500);
    const sorted = await grid.locator("th").nth(4).getAttribute("aria-sort");
    if (sorted !== "descending") throw new Error("排序状态不对：" + sorted);
    const first = await grid.locator("tbody tr").first().locator("td").nth(4).innerText();
    if (first.trim() !== "2") throw new Error("降序的第一行同行人数应是 2：" + first);
    await shot("资产库-筛选与排序");
  });

  await step("抽屉里改一行（王五的同行人数改成 4），表格更新；导出 CSV", async () => {
    await page.locator("[data-table-grid] tbody tr", { hasText: "王五" }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByText("编辑这一行").waitFor({ timeout: 10000 });
    if ((await drawer.getByLabel("邮箱").inputValue()) !== "wang@example.com") throw new Error("编辑表单里的邮箱不对");
    await page.waitForTimeout(400);
    await shot("资产库-编辑一行");
    await drawer.getByLabel("同行人数").fill("4");
    await drawer.getByRole("button", { name: "保存" }).click();
    await page.locator("[data-table-grid] tbody tr", { hasText: "王五" }).locator("td", { hasText: /^4$/ }).waitFor({ timeout: 10000 });
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "导出 CSV" }).click()]);
    const file = join(out, "export.csv");
    await download.saveAs(file);
    const csv = readFileSync(file, "utf8");
    if (!csv.startsWith("﻿邮箱,姓名,公司,场次,同行人数,登记人,")) throw new Error("CSV 表头不对：" + csv.slice(0, 80));
    const lines = csv.trim().split("\r\n");
    if (lines.length !== 31) throw new Error(`CSV 应有 30 行数据（当前筛选），实际 ${lines.length - 1}`);
    if (!lines[1].includes("王五") || !lines[1].includes(",4,")) throw new Error("CSV 没按当前排序：" + lines[1]);
  });

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await step(`资产库几何-${vp.name}`, async () => {
      await page.goto(base + `/#/assets/${tableAssetId}`);
      await page.reload();
      const grid = page.locator("[data-table-grid]");
      await grid.waitFor({ timeout: 15000 });
      await page.waitForTimeout(400);
      const bad = await page.evaluate(() => {
        const out = [];
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const se = document.scrollingElement;
        if (se.scrollWidth > se.clientWidth + 1) out.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
        const grid = document.querySelector("[data-table-grid]");
        const g = grid.getBoundingClientRect();
        if (g.left < 0 || g.right > vw + 1) out.push(`表格区域超出视口 ${Math.round(g.left)}–${Math.round(g.right)} / ${vw}`);
        if (g.bottom > vh + 1) out.push(`表格区域超出视口底部 ${Math.round(g.bottom)} > ${vh}`);
        if (g.height < 160) out.push(`表格区域太矮 ${Math.round(g.height)}`);
        for (const b of document.querySelectorAll("button")) {
          const name = b.textContent.trim();
          if (!["导出 CSV", "新增一行"].includes(name) && !/^筛选/.test(name)) continue;
          const r = b.getBoundingClientRect();
          if (r.left < 0 || r.right > vw + 1 || r.top < 0 || r.bottom > vh) out.push(`按钮「${name}」不在视口里`);
        }
        // 表头吸顶：表格区域滚下去以后表头仍贴在顶部
        grid.scrollTop = 300;
        const head = grid.querySelector("thead").getBoundingClientRect();
        if (Math.abs(head.top - g.top) > 2) out.push(`表头没有吸顶：${Math.round(head.top)} vs ${Math.round(g.top)}`);
        grid.scrollTop = 0;
        return out;
      });
      checks++;
      for (const b of bad) errors.push(`[资产库几何-${vp.name}] ${b}`);
      await shot(`资产库-表格-${vp.name}`);
      await page.locator("[data-table-grid] tbody tr").first().click();
      const drawer = page.getByRole("dialog");
      await drawer.waitFor({ timeout: 10000 });
      await page.waitForTimeout(300);
      const d = await drawer.boundingBox();
      if (d.x < -1 || d.x + d.width > vp.width + 1) errors.push(`[资产库几何-${vp.name}] 抽屉超出视口`);
      await shot(`资产库-抽屉-${vp.name}`);
      await page.keyboard.press("Escape");
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---- 4. 会话里 @ 数据表，Agent 统计并出卡片
  let askSid = "";
  await step("会话里 @ 数据表 → query_table 统计 → 卡片引用结果，核对通过", async () => {
    await page.goto(base + `/#/?agent=${setup.analystId}`);
    await page.reload();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    await box.click();
    await box.pressSequentially("[表] 按场次统计报名人数 @报名");
    await page.getByRole("listbox", { name: "可以引用的资产" }).getByText("活动报名 · 报名记录").waitFor({ timeout: 10000 });
    await page.keyboard.press("Enter");
    await page.getByRole("list", { name: "引用的资产" }).getByText("活动报名 · 报名记录").waitFor({ timeout: 5000 });
    await shot("会话-@数据表");
    const before = bodies.length;
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    askSid = page.url().split("#/c/")[1].split(/[/?]/)[0];
    await page.getByText("上面是按场次的报名统计", { exact: false }).first().waitFor({ timeout: 30000 });
    const req = bodies.slice(before).find((b) => (b.messages ?? []).some((m) => m.role === "user" && textOf(m).includes('kind="table"')));
    if (!req) throw new Error("模型请求里没有数据表引用");
    const u = textOf(req.messages.find((m) => m.role === "user" && textOf(m).includes('kind="table"')));
    if (!/数据表「报名记录」（全空间共享），共 60 行/.test(u) || !/session（场次）：single_select/.test(u)) throw new Error("引用块里没有表结构：" + u.slice(0, 400));
    if (!(req.tools ?? []).some((t) => t.function.name === "query_table")) throw new Error("模型没拿到 query_table");
    const card = page.locator("[data-card]").first();
    await card.waitFor({ timeout: 15000 });
    await card.getByRole("cell", { name: "上午" }).waitFor();
    // 上午 2 + 28、下午 3 + 27：两场都是 30 人
    for (const session of ["上午", "下午"]) await card.getByRole("row", { name: new RegExp(session) }).getByRole("cell", { name: "30", exact: true }).waitFor();
    // 数字核对通过：不是降级的文字版
    if (await card.getByText("这些数字没有找到出处").count()) throw new Error("卡片降级为文字（数字没核对上）");
  });

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await step(`会话几何-${vp.name}`, async () => {
      await page.goto(base + `/#/c/${askSid}`);
      await page.reload();
      const card = page.locator("[data-card]").first();
      await card.waitFor({ timeout: 15000 });
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      const bad = await page.evaluate(geometry);
      checks++;
      for (const b of bad) errors.push(`[会话几何-${vp.name}] ${b}`);
      await shot(`会话-卡片-${vp.name}`);
    });
  }
} finally {
  await browser?.close();
  server.kill();
  model.close();
  executor.close();
  await edge.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(sandboxRoot, { recursive: true, force: true });
}

console.log(`截图 ${shots} 张，几何检查 ${checks} 组：${out}`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  - " + e);
  if (/Error|error/.test(logs)) console.log(logs.split("\n").filter((l) => /error|Error/.test(l)).slice(-20).join("\n"));
  process.exit(1);
}
console.log("全部通过");
process.exit(0);
