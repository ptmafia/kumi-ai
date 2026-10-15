// 运行排队走查（稳定性走查 P1-3，server/engine/run-queue.ts）：工作空间同时运行的任务满了时，新消息排队而不是报错。
// 生产构建 + 随机端口 + KUMI_SKIP_DOTENV=1 + 临时数据目录 + 假模型（消息里带 [慢] 的慢慢回答 40 秒）+ MAX_RUNS_PER_WORKSPACE=1、
// MAX_QUEUED_PER_WORKSPACE=2。三语各一轮：
//   1. 会话 A 发 [慢]（占住唯一的名额）；
//   2. 首页发一条 → 新会话 B 排队（前面 0 个）；再从首页发一条 → 新会话 C 排队（前面 1 个）：署名后写「排队中，前面还有 1 个」，
//      底栏「排队中」，没有错误卡片；截图 1280 / 420，量几何（不横向滚动、状态行不出正文列）；
//   3. 刷新 C：消息还在、仍写排队中（不丢）；
//   4. 第三条（队列已满，硬上限）：从首页发 → 回到首页、输入框里还是这句话、提示原因；侧栏没有多出空会话；
//   5. 停掉 A：B 自动开始，C 变成「有空位就开始」，之后 C 也自动开始并回答完。
// 用法：npm run build && node scripts/run-queue-walkthrough.mjs
// 环境变量：CHROME_PATH、RUN_QUEUE_WALK_OUT（默认 /tmp/kumi-run-queue-walkthrough）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.RUN_QUEUE_WALK_OUT || "/tmp/kumi-run-queue-walkthrough";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};

// ---- 假模型：[慢] 首字前等 40 秒（被停止时连接断开就结束），其余很快回答
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", async () => {
    const j = JSON.parse(raw || "{}");
    const msgs = j.messages ?? [];
    const last = textOf(msgs[msgs.map((m) => m.role).lastIndexOf("user")]);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (last.includes("[慢]")) for (let i = 0; i < 400 && !res.destroyed; i++) await sleep(100);
    for (const p of ["好的，", "已经看完了。"]) {
      chunk({ content: p });
      await sleep(150);
    }
    chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

const L = {
  zh: { tag: "zh-CN", name: "走查员", slow: "[慢] 先把上个月的投放复盘做完", b: "看下昨天各渠道的花费", c: "再看看本周的转化率", d: "顺便列一下预算剩余", ahead1: "排队中，前面还有 1 个", next: "排队中，有空位就开始", bar: "排队中", full: "排队的任务已经有" },
  en: { tag: "en-US", name: "Tester", slow: "[慢] Finish last month's campaign review first", b: "Show yesterday's spend by channel", c: "Also check this week's conversion rate", d: "And list the remaining budget", ahead1: "Queued · 1 ahead of you", next: "Queued · starts as soon as a slot frees up", bar: "Queued", full: "tasks queued" },
  ja: { tag: "ja-JP", name: "テスター", slow: "[慢] まず先月の広告の振り返りを終わらせて", b: "昨日のチャネル別の費用を見せて", c: "今週のコンバージョン率も確認して", d: "ついでに残りの予算も一覧にして", ahead1: "待機中 · あと 1 件", next: "待機中 · 空きが出たらすぐ開始", bar: "待機中", full: "順番待ちのタスクがすでに" },
};

const errors = [];
const passed = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  for (const [lang, t] of Object.entries(L)) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dataDir = mkdtempSync(join(tmpdir(), `kumi-queue-${lang}-`));
    const app = spawn(process.execPath, ["dist/server.js", "--production"], {
      env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_NETWORK: "true", ALLOW_PRIVATE_INTEGRATIONS: "true", MAX_RUNS_PER_WORKSPACE: "1", MAX_QUEUED_PER_WORKSPACE: "2", RUN_QUEUE_POLL_MS: "500" }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    app.stdout.on("data", (d) => (logs += d));
    app.stderr.on("data", (d) => (logs += d));
    for (let i = 0; i < 200 && !logs.includes(base); i++) await sleep(100);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: t.tag });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`[${lang}] 页面错误：${e}`));
    p.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|429)/.test(m.text()) && errors.push(`[${lang}] 控制台：${m.text()}`));
    let n = 0;
    const shot = async (name) => {
      await p.waitForTimeout(150);
      await p.screenshot({ path: join(out, `${lang}-${String(++n).padStart(2, "0")}-${name}.png`) });
    };
    const api = (method, path, body) =>
      p.evaluate(
        async ({ method, path, body }) => {
          const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
          return { status: r.status, body: await r.json().catch(() => null) };
        },
        { method, path, body },
      );
    const until = async (cond, ms = 20000, what = "") => {
      const end = Date.now() + ms;
      while (!(await cond())) {
        if (Date.now() > end) throw new Error("等待超时：" + what);
        await sleep(100);
      }
    };
    const step = async (name, fn) => {
      try {
        await fn();
        passed.push(`[${lang}] ${name}`);
      } catch (e) {
        errors.push(`[${lang}] ${name}：${e.message.split("\n")[0]}`);
        await shot("失败-" + name).catch(() => {});
      }
    };
    const box = () => p.locator("textarea[data-composer]").first();
    const fromHome = async (text) => {
      await p.goto(base + "/#/");
      await box().waitFor({ timeout: 15000 });
      await box().fill(text);
      await box().press("Enter");
    };
    const sessionIdOfUrl = () => /#\/c\/([^/?]+)/.exec(p.url())?.[1] ?? "";
    const norm = (x) => String(x ?? "").replace(/[\s\u00a0]+/g, " ");
    const byline = () => p.locator("[data-transcript] > section").last().locator("[data-run-activity]").first();
    const geom = async (what) => {
      const bad = await p.evaluate(geometry);
      if (bad.length) throw new Error(`${what}：${bad.join("；")}`);
    };
    try {
      await p.goto(base);
      await p.locator("input").first().fill(t.name);
      await p.locator('input[type="email"]').fill(`queue-${lang}@example.com`);
      await p.locator('input[type="password"]').fill("queue-walk-pass-1");
      await p.locator('button[type="submit"]').click();
      await p.waitForURL(/#\//, { timeout: 15000 });
      await p.waitForTimeout(1200);
      // 模型连接设成工作空间默认（Kumi 用它）
      const prov = await api("POST", "/resources", { kind: "provider", name: "Fake", data: { protocol: "openai", baseUrl: modelBase, model: "fake-main" }, secret: "sk-walk" });
      if (prov.status !== 201) throw new Error("建模型连接失败：" + JSON.stringify(prov.body));
      const def = await api("PATCH", "/settings/default-model", { providerId: prov.body.id });
      if (def.status >= 300) throw new Error("设默认模型失败：" + JSON.stringify(def.body));

      let sa = "";
      let sb = "";
      let sc = "";
      await step("A 占住名额", async () => {
        await fromHome(t.slow);
        await p.waitForURL(/#\/c\//, { timeout: 15000 });
        sa = sessionIdOfUrl();
        await until(async () => (await api("GET", `/sessions/${sa}`)).body?.session?.activeRun, 15000, "A 开始");
      });
      await step("B、C 排队：署名后写排队中与位置，底栏写排队中，没有错误卡片", async () => {
        await fromHome(t.b);
        await p.waitForURL(/#\/c\//, { timeout: 15000 });
        sb = sessionIdOfUrl();
        await until(async () => (await api("GET", `/sessions/${sb}`)).body?.session?.activeRun, 15000, "B 发出（排进队列）");
        await fromHome(t.c);
        await p.waitForURL((u) => /#\/c\//.test(String(u)) && !String(u).includes(sb), { timeout: 15000 });
        sc = sessionIdOfUrl();
        await until(async () => norm(await byline().textContent().catch(() => "")).includes(t.ahead1), 10000, "C 显示前面还有 1 个");
        const text = await p.locator("body").innerText();
        if (!text.includes(t.c)) throw new Error("排队的消息没显示");
        if (!text.includes(t.bar)) throw new Error("底栏没写排队中");
        if (await p.locator('[data-error-kind], [role="alert"]').count()) throw new Error("出现了错误卡片 / 提示");
        await geom("1280 排队中");
        await shot("排队中-1280");
        await p.setViewportSize({ width: 420, height: 800 });
        await p.waitForTimeout(300);
        await geom("420 排队中");
        await shot("排队中-420");
        await p.setViewportSize({ width: 1280, height: 800 });
      });
      await step("刷新后消息还在、仍在排队", async () => {
        await p.reload();
        await until(async () => norm(await byline().textContent().catch(() => "")).includes(t.ahead1), 15000, "刷新后仍显示排队");
        if (!(await p.locator("body").innerText()).includes(t.c)) throw new Error("刷新后消息丢了");
        await shot("刷新后仍在排队");
      });
      await step("队列满了（硬上限）：回到首页、输入还在、提示原因、不留空会话", async () => {
        const before = (await api("GET", "/sessions")).body;
        const count = (before?.items ?? before?.sessions ?? []).length;
        await fromHome(t.d);
        await p.waitForURL(/#\/c\//, { timeout: 15000 }).catch(() => {});
        await until(async () => /#\/$|#\/\?|#\/$/.test(p.url()) || p.url().endsWith("#/"), 15000, "回到首页");
        await until(async () => (await box().inputValue().catch(() => "")) === t.d, 10000, "首页输入框还原");
        const toast = await p.locator("[data-sonner-toast]").first().innerText().catch(() => "");
        if (!toast.includes(t.full)) throw new Error("没有提示原因：" + toast);
        const after = (await api("GET", "/sessions")).body;
        const count2 = (after?.items ?? after?.sessions ?? []).length;
        if (count2 !== count) throw new Error(`会话数从 ${count} 变成 ${count2}（留下了空会话）`);
        await shot("队列满了-回到首页-1280");
        await p.setViewportSize({ width: 420, height: 800 });
        await p.waitForTimeout(300);
        await shot("队列满了-回到首页-420");
        await p.setViewportSize({ width: 1280, height: 800 });
      });
      await step("停掉 A：B 自动开始、C 前移，之后 C 也跑完", async () => {
        await p.goto(base + `/#/c/${sc}`);
        await until(async () => norm(await byline().textContent().catch(() => "")).includes(t.ahead1), 15000, "C 排队中");
        const run = (await api("GET", `/sessions/${sa}`)).body?.session?.activeRun;
        await api("POST", `/runs/${run}/cancel`);
        await until(async () => norm(await byline().textContent().catch(() => "")).includes(t.next), 20000, "C 变成有空位就开始");
        await shot("前面的开始了-C前移");
        await until(async () => !(await api("GET", `/sessions/${sc}`)).body?.session?.activeRun, 60000, "C 跑完");
        await until(async () => (await p.locator("body").innerText()).includes("已经看完了") || (await p.locator("body").innerText()).includes("好的"), 15000, "C 的回答");
        const b = (await api("GET", `/sessions/${sb}`)).body;
        if (b?.session?.activeRun) throw new Error("B 还没结束");
        await shot("C跑完");
      });
    } finally {
      await ctx.close();
      app.kill("SIGTERM");
      await sleep(500);
    }
  }
} finally {
  await browser.close();
  model.close();
}
console.log(JSON.stringify({ out, passed, errors }, null, 2));
if (errors.length) process.exit(1);
