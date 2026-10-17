// 个人记忆走查（docs/superpowers/specs/2026-10-12-personal-memory-design.md）：生产构建 + 假模型，在真实界面上走一遍并截图：
//   1. 对话 1（Agent「投放分析」）：用户说「我负责小红书和抖音的投放，周报喜欢用表格，先给结论」；
//   2. 推进时钟 30 分钟（memory-walk-advance.ts 把会话的最后活动时间往前拨 31 分钟），走查服务里的定时任务真实整理：
//      断言生成了 3 条左右的「关于你」，会话 1 再打开时有「已更新记忆」；
//   3. 另一个 Agent「周报助手」的新对话 2 问「帮我写本周投放周报」：断言发给模型的上下文里有这些偏好，并且有对话 1 的摘要；
//   4. 个性化页：查看、删除一条（确认框）；关掉「参考已保存的记忆」后新对话不再带「关于你」。
// 每一步在 1280×800 与 420 宽截图，检查不横向溢出、按钮看得见没被挡住。
// 用法：npm run build && node --import tsx scripts/memory-walkthrough.mjs（环境变量：CHROME_PATH、MEMORY_WALK_OUT，默认 /tmp/kumi-memory/shots）
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.MEMORY_WALK_OUT || "/tmp/kumi-memory/shots";
mkdirSync(out, { recursive: true });

// 假模型：后台整理（系统提示词以「你在后台默默整理」开头）回 JSON；起标题回标题；其余对话回一句话。记下每个请求体，走查据此检查注入的上下文
const bodies = [];
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => x?.text ?? "").join("") : "");
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const system = textOf(j.messages?.find((m) => m.role === "system")?.content);
    const last = stripReminder(textOf([...(j.messages ?? [])].reverse().find((m) => m.role === "user")?.content));
    let text = "好的。";
    if (system.startsWith("你在后台默默整理"))
      text = JSON.stringify({
        summary: "用户负责小红书和抖音的投放，讨论了投放周报的写法：用表格、先给结论。",
        keywords: ["小红书", "抖音", "投放", "周报"],
        memories: [
          { action: "add", category: "role", content: "用户负责小红书和抖音的投放", confidence: 0.9 },
          { action: "add", category: "preference", content: "用户的周报喜欢用表格", confidence: 0.85 },
          { action: "add", category: "preference", content: "用户希望回答先给结论", confidence: 0.8 },
        ],
      });
    else if (system.includes("write titles")) text = last.includes("周报") && last.includes("帮我写") ? "本周投放周报" : "小红书抖音投放分工";
    else if (last.includes("周报")) text = "好的，本周投放周报先给结论，再用表格列出小红书和抖音的表现。";
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    chunk({ content: text });
    chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;
const chatBodies = () => bodies.filter((b) => {
  const sys = textOf(b.messages?.[0]?.content);
  return !sys.startsWith("你在后台默默整理") && !sys.includes("write titles");
});

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-memorywalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "memory-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const runScript = (file, extra) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", "tsx", file], { env: { ...env, ...extra } });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.stderr.on("data", (d) => (o += d));
    c.on("close", (status) => resolve({ status, o }));
  });
const prep = await runScript("scripts/memory-walk-setup.ts", { WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase });
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));
const { workspaceId, analystId, writerId } = JSON.parse(prep.o.trim().split("\n").at(-1));

const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const VIEWPORTS = [
  { name: "1280", width: 1280, height: 800 },
  { name: "420", width: 420, height: 860 },
];
const errors = [];
let shots = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${name}.png`) });
  /** 横向溢出；visible 选择器的元素在窗口里、没被别的元素挡住 */
  const geometry = async (label, visible) => {
    const g = await page.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const res = [];
      for (const s of sel ?? []) {
        const b = document.querySelector(s);
        if (!b) {
          res.push({ s, missing: true });
          continue;
        }
        b.scrollIntoView({ block: "nearest" });
        const br = b.getBoundingClientRect();
        const top = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
        res.push({ s, bottom: br.bottom, right: br.right, left: br.left, covered: !!top && !b.contains(top) && !top.contains(b) });
      }
      return { vw, vh, overflow, res };
    }, visible ?? []);
    if (g.overflow) errors.push(`[${label}] 页面横向溢出`);
    for (const r of g.res) {
      if (r.missing) errors.push(`[${label}] 找不到 ${r.s}`);
      else if (r.bottom > g.vh + 1 || r.right > g.vw + 1 || r.left < -1 || r.covered) errors.push(`[${label}] ${r.s} 看不见 ${JSON.stringify(r)}`);
    }
  };
  const allViewports = async (name, visible) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(400);
      await geometry(`${name} ${v.name}`, visible);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message).split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };
  const talk = async (agentId, input) => {
    const s = await api("POST", "/sessions", { agentId });
    if (s.status !== 201) throw new Error("建会话失败 " + JSON.stringify(s.body));
    const r = await api("POST", `/sessions/${s.body.id}/runs`, { input });
    if (r.status !== 201) throw new Error("发消息失败 " + JSON.stringify(r.body));
    for (let i = 0; i < 300; i++) {
      const run = await api("GET", `/runs/${r.body.runId}`);
      if (!["running", "awaiting_approval"].includes(run.body?.status)) break;
      await page.waitForTimeout(100);
    }
    return s.body.id;
  };

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  let session1 = "";
  await step("01 对话 1：说自己负责什么、周报喜欢什么样", async () => {
    session1 = await talk(analystId, "我负责小红书和抖音的投放，周报喜欢用表格，先给结论");
    await page.goto(base + `/#/c/${session1}`);
    await page.getByText("我负责小红书和抖音的投放").first().waitFor({ timeout: 15000 });
    await allViewports("01-对话1");
  });

  await step("02 推进时钟 30 分钟：后台整理出「关于你」", async () => {
    const adv = await runScript("scripts/memory-walk-advance.ts", { WALK_WORKSPACE: workspaceId, WALK_SESSION: session1 });
    if (adv.status !== 0) throw new Error("推进时钟失败：" + adv.o.slice(-1000));
    let items = [];
    // 走查服务的定时任务空闲时每 30 秒看一次
    for (let i = 0; i < 70 && items.length < 3; i++) {
      await page.waitForTimeout(1000);
      items = (await api("GET", "/me/memory")).body?.items ?? [];
    }
    if (items.length < 2 || items.length > 4) throw new Error(`「关于你」应有 3 条左右，实际 ${items.length}：${JSON.stringify(items.map((x) => x.content))}`);
    const text = items.map((x) => x.content).join("\n");
    for (const want of ["小红书和抖音", "表格", "先给结论"]) if (!text.includes(want)) errors.push(`[02] 「关于你」里没有「${want}」`);
    // 会话 1 再打开：输入框上方「已更新记忆」
    await page.goto(base + "/#/");
    await page.waitForTimeout(300);
    await page.goto(base + `/#/c/${session1}`);
    await page.locator("[data-memory-notice]").waitFor({ timeout: 15000 });
    const notice = await page.locator("[data-memory-notice]").innerText();
    if (!/已更新记忆（3 条）/.test(notice)) errors.push(`[02] 提示写的是「${notice}」`);
    await allViewports("02-已更新记忆", ["[data-memory-notice] button"]);
  });

  await step("03 另一个 Agent 的新对话：上下文里有「关于你」与对话 1 的摘要", async () => {
    const n = chatBodies().length;
    const sid = await talk(writerId, "帮我写本周投放周报");
    const req = chatBodies()[n];
    if (!req) throw new Error("假模型没收到对话 2 的请求");
    const sys = textOf(req.messages[0].content);
    if (!sys.includes("## 关于用户（个人记忆）")) errors.push("[03] 系统提示词里没有「关于用户」一节");
    for (const want of ["用户的周报喜欢用表格", "用户希望回答先给结论", "用户负责小红书和抖音的投放"]) if (!sys.includes(want)) errors.push(`[03] 系统提示词里没有「${want}」`);
    const all = req.messages.map((m) => textOf(m.content)).join("\n");
    if (!all.includes("往期对话参考")) errors.push("[03] 第一条消息没有带往期对话参考");
    if (!/「小红书抖音投放分工」（\d{4}-\d{2}-\d{2}）：用户负责小红书和抖音的投放/.test(all)) errors.push("[03] 往期对话参考里没有对话 1 的标题、日期与摘要：" + all.slice(-400));
    await page.goto(base + `/#/c/${sid}`);
    await page.getByText("先给结论，再用表格").first().waitFor({ timeout: 15000 });
    // 隐藏的参考消息不显示在会话里
    if (await page.getByText("往期对话参考").count()) errors.push("[03] 往期对话参考显示在了会话里");
    await allViewports("03-对话2");
  });

  await step("04 个性化：查看、删除一条；关掉开关后不再注入", async () => {
    await page.goto(base + "/#/settings/personalization");
    await page.locator("[data-memory-item]").first().waitFor({ timeout: 15000 });
    const before = await page.locator("[data-memory-item]").count();
    const first = await page.locator("[data-memory-item]").first().innerText();
    if (!/来自「小红书抖音投放分工」/.test(first)) errors.push(`[04] 条目没写来源对话：${first}`);
    await allViewports("04-个性化", ['[aria-label="删除这条记忆"]', '[role="switch"][aria-label="参考已保存的记忆"]']);
    await page.locator('[aria-label="删除这条记忆"]').first().click();
    await page.getByRole("alertdialog").waitFor({ timeout: 5000 });
    await allViewports("05-删除确认", ['[role="alertdialog"] button:last-child']);
    await page.getByRole("alertdialog").getByRole("button", { name: "删除" }).click();
    await page.waitForTimeout(800);
    const after = await page.locator("[data-memory-item]").count();
    if (after !== before - 1) errors.push(`[04] 删除后条数 ${before} → ${after}`);
    await page.locator('[role="switch"][aria-label="参考已保存的记忆"]').click();
    await page.waitForTimeout(600);
    if ((await page.locator('[role="switch"][aria-label="参考已保存的记忆"]').getAttribute("aria-checked")) !== "false") errors.push("[04] 开关没关上");
    await allViewports("06-关掉记忆");
    const n = chatBodies().length;
    await talk(writerId, "再帮我写一份下周的投放计划");
    const req = chatBodies()[n];
    if (!req) throw new Error("假模型没收到对话 3 的请求");
    if (textOf(req.messages[0].content).includes("关于用户")) errors.push("[04] 关掉开关后系统提示词里还有「关于用户」");
  });

  await step("05 数据与存储：工作空间的个人记忆开关", async () => {
    await page.goto(base + "/#/settings/data");
    await page.locator("#personal-memory").waitFor({ timeout: 15000 });
    await page.locator("#personal-memory").scrollIntoViewIfNeeded();
    await allViewports("07-数据与存储", ['#personal-memory [role="switch"]']);
  });
} finally {
  await browser?.close();
  server.kill();
  model.close();
}
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, errors }, null, 2));
console.log(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.log("问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log("走查通过");
