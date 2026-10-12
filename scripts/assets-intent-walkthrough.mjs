// 按意图读取工作空间资产端到端走查：在临时数据目录上启动生产构建，模型是脚本里起的假 OpenAI 兼容服务（流式 /chat/completions）。
// 准备（assets-intent-walk-setup.ts）建几页文档和一张数据表 → 新会话里不 @，直接问「上次那份双 11 复盘里说的预算是多少」→
// 模型请求里有「可能相关的资产」提示与系统提示里的「工作空间资产」一节 → 模型 search_assets → read_reference → 带出处的回答 →
// 步骤显示「搜索资产」「读取「双 11 复盘」」、展开后有资产链接 → 应用里用 kumi.assets 搜索并读取一页文档 → Agent 编辑页「读取工作空间资产」开关 → 日文界面 → 关掉开关后只能读 @ 的内容。
// 420 与 1280 两种宽度截图。
// 用法：npm run build && node scripts/assets-intent-walkthrough.mjs（截图目录用 ASSETS_WALK_OUT 指定，默认 /tmp/kumi-assets/shots）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.ASSETS_WALK_OUT || "/tmp/kumi-assets/shots";
mkdirSync(out, { recursive: true });
const QUESTION = "上次那份双 11 复盘里说的预算是多少";
const ANSWER = "根据「双 11 复盘」，大促总预算是 120 万元，其中直播 45 万元、搜索 30 万元。";

// ---- 假模型：看到问题先 search_assets，拿到结果读第一项，读到正文后带出处回答
const bodies = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const allText = (j) => (j.messages ?? []).map(textOf).join("\n---\n");
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const msgs = j.messages ?? [];
    const last = msgs.at(-1);
    let step = { text: "" };
    if (msgs.some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m)))) step = { text: "双 11 预算" };
    else if (last?.role === "tool") {
      let r = {};
      try {
        r = JSON.parse(textOf(last).replace(/\[step:[^\]\s]+\]\n?/g, ""));
      } catch {
        r = { error: textOf(last) };
      }
      if (Array.isArray(r.results)) step = r.results[0] ? { tool: "read_reference", args: { id: r.results[0].id } } : { text: "工作空间里没有找到相关内容。" };
      else if (typeof r.content === "string") step = { text: /120 万/.test(r.content) ? ANSWER : `读到了「${r.name}」，但里面没有预算。` };
      else step = { text: `没能读取：${textOf(last).slice(0, 80)}` };
    } else if (allText(j).includes("双 11")) step = (j.tools ?? []).some((t) => t.function?.name === "search_assets") ? { tool: "search_assets", args: { query: "双 11 复盘" } } : { text: "我看不到工作空间里的内容，请 @ 那份复盘。" };
    else step = { text: "好的。" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.tool) {
      chunk({ tool_calls: [{ index: 0, id: `call_${bodies.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] });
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

// ---- 假 Cloudflare + 本地边缘：发布「资料速读」应用（用 kumi.assets 搜索并读取一页文档）
const SECRET = "assets-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-assets-walk" };
const fake = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fake, SECRET);
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-assetswalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "assets-walk-pass-1";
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
  KUMI_PUBLIC_URL: base,
});

const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/assets-intent-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const lastLine = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !lastLine.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-2000));
const setup = JSON.parse(lastLine);

const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const WIDTHS = [
  { name: "1280", width: 1280, height: 800 },
  { name: "420", width: 420, height: 860 },
];
const errors = [];
let browser;
let n = 0;
let checks = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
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
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text()}`));
  const shot = async (name) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  /** 两种宽度各截一张，截完回到 1280 */
  const shotBoth = async (name, before) => {
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w.width, height: w.height });
      if (before) await before(w);
      await shot(`${name}-${w.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  const step = async (name, fn) => {
    try {
      await fn();
      checks++;
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n").slice(0, 8).join(" | ")}`);
      await shot(name + "-失败").catch(() => {});
    }
  };
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const until = async (cond, ms = 15000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error("等待超时");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const idle = async (sid) => {
    for (let i = 0; i < 300; i++) {
      const d = await api("GET", `/sessions/${sid}`);
      if (d.status === 200 && !d.body?.session?.activeRun) return d.body;
      await page.waitForTimeout(100);
    }
    throw new Error("对话没有结束");
  };
  /** 展开收起的步骤组（「N 个步骤」） */
  const openSteps = async () => {
    // 收起时只有摘要那一行（在打开的折叠区里、aria-expanded=false）；展开后它在收起的折叠区里（inert）
    const summary = page.locator('[data-step-group-ids] [data-collapse="open"] > div > div > button[aria-expanded="false"]').last();
    if (await summary.count()) await summary.click();
  };
  /** 展开后的一步（不含收起时那一行摘要） */
  const stepRow = (text) => page.locator("li[data-step-status] > button").filter({ hasText: text }).first();

  // ---- 登录
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });

  // ---- 1. 资产库里有几页文档和一张表
  await step("资产库-文档与数据表", async () => {
    await page.goto(base + "/#/assets");
    for (const name of ["双 11 复盘", "双 11 预热方案", "品牌手册", "预算管理 · 年度预算表"]) await page.getByText(name, { exact: true }).first().waitFor({ timeout: 10000 });
    await shotBoth("资产库");
  });

  // ---- 2. 新会话里不 @，直接问
  let sid = "";
  let used = [];
  await step("会话-不@直接问", async () => {
    await page.goto(base + `/#/?agent=${setup.agentId}`);
    await page.reload();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    await box.fill(QUESTION);
    const before = bodies.length;
    await box.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    sid = page.url().split("#/c/")[1].split(/[/?]/)[0];
    await until(() => bodies.length > before);
    await idle(sid);
    used = bodies.slice(before).filter((b) => !(b.messages ?? []).some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m))));
    if (used.length < 3) throw new Error(`模型请求只有 ${used.length} 次`);
  });

  // ---- 3. 断言：提示、系统提示、search_assets → read_reference、带出处的回答
  await step("会话-提示与工具顺序", async () => {
    const first = used[0];
    const sys = textOf((first.messages ?? []).find((m) => m.role === "system" || m.role === "developer"));
    if (!/## 工作空间资产[\s\S]*search_assets/.test(sys)) throw new Error("系统提示词里没有「工作空间资产」一节");
    const hints = allText(first);
    if (!new RegExp(`<asset_hints>[\\s\\S]*\\[页面\\] 双 11 复盘（id: ${setup.recapId}）`).test(hints)) throw new Error("第一次请求里没有「可能相关的资产」提示：" + hints.slice(-400));
    if (hints.includes("<references>")) throw new Error("这次没有 @，不应有引用块");
    const names = (first.tools ?? []).map((t) => t.function?.name);
    if (!names.includes("search_assets") || !names.includes("read_reference") || !names.includes("query_table")) throw new Error("工具列表不对：" + names.join(", "));
    if (names.includes("search_references")) throw new Error("开着读取工作空间资产时不应再有 search_references");
    const calls = used.flatMap((b) => (b.messages ?? []).filter((m) => m.role === "assistant").flatMap((m) => (m.tool_calls ?? []).map((c) => c.function.name)));
    const order = [...new Set(calls)];
    if (order[0] !== "search_assets" || order[1] !== "read_reference") throw new Error("工具顺序应是 search_assets → read_reference：" + order.join(" → "));
    const tools = used.flatMap((b) => (b.messages ?? []).filter((m) => m.role === "tool").map(textOf));
    if (!tools.some((x) => x.includes(`"id": "${setup.recapId}"`) && x.includes('"results"'))) throw new Error("search_assets 的结果里没有双 11 复盘");
    if (!tools.some((x) => x.includes("大促总预算是 120 万元"))) throw new Error("read_reference 没有读到正文");
    await page.getByText(ANSWER).first().waitFor({ timeout: 10000 });
    if (await page.getByText("asset_hints", { exact: false }).count()) throw new Error("提示是隐藏消息，界面不应显示");
  });

  await step("会话-步骤名与资产链接", async () => {
    await openSteps();
    await stepRow(/搜索资产「双 11 复盘」：\d+\s个结果/).waitFor({ timeout: 5000 });
    const read = stepRow("读取「双 11 复盘」");
    await read.waitFor({ timeout: 5000 });
    await read.click({ timeout: 5000 }).catch(async (e) => {
      const info = await page.locator("button").filter({ hasText: "读取「双 11 复盘」" }).evaluateAll((els) => els.map((el) => ({ html: el.outerHTML.slice(0, 160), r: el.getBoundingClientRect().toJSON(), inert: !!el.closest("[inert]") })));
      throw new Error(e.message.split("\n")[0] + " " + JSON.stringify(info));
    });
    const link = page.locator(`a[data-step-asset="${setup.recapId}"]`).filter({ visible: true }).first();
    await link.waitFor({ timeout: 5000 });
    if ((await link.getAttribute("href")) !== `#/assets/${setup.recapId}`) throw new Error("资产链接不对");
    await shotBoth("会话-搜索资产与读取资产", async () => {
      await link.scrollIntoViewIfNeeded();
    });
    // 窄屏：链接不被遮挡（在视口内、可点）
    await page.setViewportSize({ width: 420, height: 860 });
    await link.scrollIntoViewIfNeeded();
    const box = await link.boundingBox();
    if (!box || box.x < 0 || box.x + Math.min(box.width, 40) > 420) throw new Error("420 宽时资产链接超出视口：" + JSON.stringify(box));
    await page.setViewportSize({ width: 1280, height: 800 });
    await link.click();
    await page.waitForURL(new RegExp(`#/assets/${setup.recapId}`), { timeout: 10000 });
    await page.getByText("双 11 复盘").first().waitFor({ timeout: 10000 });
    await shotBoth("点资产链接打开复盘");
  });

  // ---- 3b. 应用里用 SDK 搜索并读取一页文档（kumi.assets.search → read，以打开应用的人的权限）
  await step("应用-SDK搜索并读取文档", async () => {
    await page.goto(base + `/#/apps/${setup.appRef}`);
    await page.reload();
    const f = page.frameLocator("iframe").first();
    await f.getByText(/找到 \d+ 个你能查看的页面/).waitFor({ timeout: 20000 });
    await f.getByText("双 11 复盘 · 更新于", { exact: false }).first().waitFor({ timeout: 5000 });
    await f.getByText("大促总预算是 120 万元", { exact: false }).waitFor({ timeout: 10000 });
    if (await f.getByText("读取失败", { exact: false }).count()) throw new Error("应用里读取失败");
    await shotBoth("应用-用SDK搜索并读取文档");
  });

  // ---- 4. Agent 编辑页「高级 → 权限」的开关
  await step("Agent编辑-读取工作空间资产开关", async () => {
    await page.goto(base + `/#/agents/${setup.agentId}?tab=advanced`);
    await page.reload();
    const perm = page.getByRole("button", { name: /^权限/ }).first();
    await perm.waitFor({ timeout: 10000 });
    if ((await perm.getAttribute("aria-expanded")) !== "true") await perm.click();
    const sw = page.getByRole("switch", { name: "读取工作空间资产" });
    await sw.waitFor({ timeout: 5000 });
    if ((await sw.getAttribute("aria-checked")) !== "true" && (await sw.getAttribute("data-state")) !== "checked") throw new Error("默认应开着");
    await page.getByText("按你说的话，在你有权查看的页面、文件、数据表、应用和对话里查找并读取，不用 @。", { exact: false }).first().waitFor();
    await shotBoth("Agent编辑-读取工作空间资产", async () => {
      await sw.scrollIntoViewIfNeeded();
    });
  });

  // ---- 5. 日文界面：步骤名三语
  await step("日文-步骤名", async () => {
    await api("PATCH", "/auth/locale", { locale: "ja" });
    await page.goto(base + `/#/c/${sid}`);
    await page.reload();
    await page.getByText(ANSWER).first().waitFor({ timeout: 15000 });
    await openSteps();
    await stepRow(/アセットを検索「双\s11\s复盘」[：:]\s?\d+\s件/).waitFor({ timeout: 5000 });
    await stepRow(/「双\s11\s复盘」を読み込み/).waitFor({ timeout: 5000 });
    await shotBoth("日文-会话步骤");
    await api("PATCH", "/auth/locale", { locale: "en" });
    await page.reload();
    await page.getByText(ANSWER).first().waitFor({ timeout: 15000 });
    await openSteps();
    await stepRow(/Search assets for "双 11 复盘": \d+\sresults/).waitFor({ timeout: 5000 });
    await api("PATCH", "/auth/locale", { locale: "zh" });
  });

  // ---- 6. 关掉开关：只能读 @ 的内容
  await step("关掉开关-只读@的内容", async () => {
    const a = await api("GET", `/resources/${setup.agentId}`);
    const r = await api("PUT", `/resources/${setup.agentId}`, { kind: "agent", name: a.body.name, data: { ...a.body.data, workspaceAssets: false } });
    if (r.status !== 200) throw new Error("保存 Agent 失败：" + JSON.stringify(r.body).slice(0, 200));
    await page.goto(base + `/#/?agent=${setup.agentId}`);
    await page.reload();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    await box.fill(QUESTION);
    const before = bodies.length;
    await box.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    const sid2 = page.url().split("#/c/")[1].split(/[/?]/)[0];
    await until(() => bodies.length > before);
    await idle(sid2);
    const req = bodies.slice(before).find((b) => allText(b).includes(QUESTION));
    if (!req) throw new Error("没有收到问题");
    if (allText(req).includes("<asset_hints>\n")) throw new Error("关掉后不应有提示");
    if ((req.tools ?? []).some((t) => t.function?.name === "search_assets" || t.function?.name === "read_reference")) throw new Error("关掉后没 @ 时不应有读取工具");
    await page.getByText("请 @ 那份复盘", { exact: false }).first().waitFor({ timeout: 10000 });
    await shotBoth("关掉开关后");
  });
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  model.close();
  await edge.close?.();
  await fake.close?.();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(`截图：${out}（${n} 张，模型请求 ${bodies.length} 次，通过 ${checks} 组检查）`);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("按意图读取工作空间资产走查通过");
