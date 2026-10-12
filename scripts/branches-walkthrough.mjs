// 会话分支走查（收尾批 E1：分支改 pi-durable 的 fork）：在临时数据目录上启动生产构建，模型是脚本里的假 OpenAI 兼容服务（每次回「回复N」）。
// 两轮对话 → 编辑重发第二问（2 / 2）→ 重新生成（3 / 3）→ ‹ 切到 2 / 3、1 / 3，内容跟着换 → 在切到的分支上接着聊（只延续这条分支）
// → 刷新后还在这条分支上。宽 1280 与 420 各走一遍：切换器整个在窗口里、不超出消息列、不被盖住，页面没有横向滚动；每步截图。
// 用法：npm run build && node scripts/branches-walkthrough.mjs（BRANCH_WALK_OUT 指定截图目录）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.BRANCH_WALK_OUT || join("/tmp/kumi-branches-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 假模型：起标题的请求回「分支走查」，其余回「回复N」；记下每次（非起标题）请求里的对话文字
let n = 0;
const contexts = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    const msgs = j.messages ?? [];
    const title = msgs.some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m)));
    let text = "分支走查";
    if (!title) {
      text = `回复${++n}`;
      contexts.push(msgs.filter((m) => m.role === "user" || m.role === "assistant").map(textOf).filter((t) => /^(第|回复|接着)/.test(t)));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    chunk({ content: text });
    chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-branchwalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", ALLOW_PRIVATE_NETWORK: "true" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
const passed = [];
let browser;
let shots = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  p.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[控制台] ${m.text()}`));
  let width = 1280;
  const shot = async (name) => {
    await p.waitForTimeout(300);
    await p.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${width}-${name}.png`) });
  };
  const step = async (name, fn) => {
    try {
      await fn();
      passed.push(`${width} ${name}`);
      await shot(name);
    } catch (e) {
      errors.push(`[${width} ${name}] ${e.message.split("\n")[0]}`);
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
  const until = async (cond, ms = 15000) => {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error("等待超时");
      await new Promise((r) => setTimeout(r, 80));
    }
  };
  const waitIdle = async (sid) => until(async () => !(await api("GET", `/sessions/${sid}`)).body?.session?.activeRun);
  /** 当前显示的用户消息与回答（按出现顺序） */
  const transcript = async () => (await api("GET", `/sessions/${sid}`)).body.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.content);
  const box = () => p.locator("textarea[data-composer]");
  const switcher = () => p.getByRole("button", { name: "上一个分支" }).last().locator("..");
  /** 切换器的文字（如「2 / 3」） */
  const counter = async () => (await switcher().innerText()).replace(/[‹›\s]/g, "").replace("/", " / ");
  /**
   * 几何：切换器整个在窗口里、在消息列（它所在的用户消息块）里，两个按钮可点（命中的是它自己）；页面没有横向滚动。
   */
  const geometry = async (label) => {
    const g = await p.evaluate(() => {
      const prev = [...document.querySelectorAll('button[aria-label="上一个分支"]')].at(-1);
      const next = [...document.querySelectorAll('button[aria-label="下一个分支"]')].at(-1);
      if (!prev || !next) return { missing: true };
      const box = prev.parentElement.getBoundingClientRect();
      // 用户消息块：往上找到宽度明显大于切换器的那一层
      let col = prev.parentElement;
      while (col && col.getBoundingClientRect().width < box.width * 3) col = col.parentElement;
      const c = col.getBoundingClientRect();
      const hit = (b) => {
        const r = b.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return el === b || b.contains(el);
      };
      return {
        inView: box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight,
        inColumn: box.left >= c.left - 1 && box.right <= c.right + 1,
        hit: hit(prev) && hit(next),
        hscroll: document.documentElement.scrollWidth > window.innerWidth + 1,
        size: [Math.round(prev.getBoundingClientRect().width), Math.round(prev.getBoundingClientRect().height)],
      };
    });
    check(!g.missing, `${label}：没有分支切换器`);
    check(g.inView, `${label}：切换器不完整在窗口里`);
    check(g.inColumn, `${label}：切换器超出消息列`);
    check(g.hit, `${label}：切换按钮被盖住`);
    check(!g.hscroll, `${label}：页面有横向滚动`);
  };
  const scrollToSwitcher = async () => {
    await p.getByRole("button", { name: "上一个分支" }).last().scrollIntoViewIfNeeded();
    await p.getByRole("button", { name: "上一个分支" }).last().hover();
  };

  // ---- 注册、模型连接、Agent
  await p.goto(base);
  await p.locator("input").first().fill("所有者");
  await p.locator('input[type="email"]').fill("owner@example.com");
  await p.locator('input[type="password"]').fill("branch-walk-pass-1");
  await p.locator('button[type="submit"]').click();
  await p.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  const prov = await api("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-branch" }, secret: "sk-walk" });
  check(prov.status === 201, "建模型连接失败：" + JSON.stringify(prov.body));
  const agent = (await api("POST", "/resources", { kind: "agent", name: "分支助手", data: { description: "分支走查", prompt: "你是分支助手。", providerId: prov.body.id, model: "fake-branch", sandboxTools: false, reasoningLevel: "off" } })).body;
  await api("POST", `/agents/${agent.id}/publish`, {});

  let sid = "";
  for (const w of [1280, 420]) {
    width = w;
    await p.setViewportSize({ width: w, height: w === 420 ? 860 : 800 });
    n = 0;
    contexts.length = 0;
    const s = await api("POST", "/sessions", { agentId: agent.id, name: `分支走查 ${w}` });
    check(s.status === 201, "建会话失败：" + JSON.stringify(s.body));
    sid = s.body.id;
    for (const q of ["第一问", "第二问"]) {
      const r = await api("POST", `/sessions/${sid}/runs`, { input: q });
      check(r.status === 201, "发消息失败：" + JSON.stringify(r.body));
      await waitIdle(sid);
    }
    await p.goto(base + `/#/c/${sid}`);
    await p.getByText("回复2").first().waitFor();

    await step("编辑重发第二问-2of2", async () => {
      await p.getByText("第二问", { exact: true }).last().hover();
      await p.getByRole("button", { name: "编辑重发" }).last().click();
      await box().waitFor();
      await box().fill("第二问（改）");
      await box().focus();
      await p.keyboard.press("Enter");
      await p.getByText("回复3").first().waitFor();
      await waitIdle(sid);
      check(JSON.stringify(await transcript()) === JSON.stringify(["第一问", "回复1", "第二问（改）", "回复3"]), "编辑重发后的转录不对：" + JSON.stringify(await transcript()));
      check(JSON.stringify(contexts.at(-1)) === JSON.stringify(["第一问", "回复1", "第二问（改）"]), "新分支的上下文带了旧的第二问：" + JSON.stringify(contexts.at(-1)));
      await scrollToSwitcher();
      check((await counter()) === "2 / 2", "切换器不是 2 / 2：" + (await counter()));
      await geometry("编辑重发后");
    });

    await step("重新生成-3of3", async () => {
      await p.getByRole("button", { name: "重新生成" }).last().click();
      await p.getByText("回复4").first().waitFor();
      await waitIdle(sid);
      check(JSON.stringify(await transcript()) === JSON.stringify(["第一问", "回复1", "第二问（改）", "回复4"]), "重新生成后的转录不对：" + JSON.stringify(await transcript()));
      await scrollToSwitcher();
      await until(async () => (await counter()) === "3 / 3", 5000);
      await geometry("重新生成后");
    });

    await step("上一个分支-2of3", async () => {
      await p.getByRole("button", { name: "上一个分支" }).last().click();
      await p.getByText("回复3").first().waitFor();
      await scrollToSwitcher();
      await until(async () => (await counter()) === "2 / 3", 5000);
      check(!(await p.getByText("回复4").count()), "切走后还显示回复4");
      await geometry("切到 2 / 3");
    });

    await step("上一个分支-1of3", async () => {
      await p.getByRole("button", { name: "上一个分支" }).last().click();
      await p.getByText("回复2").first().waitFor();
      await scrollToSwitcher();
      await until(async () => (await counter()) === "1 / 3", 5000);
      check(await p.getByText("第二问", { exact: true }).count(), "没有显示原来的第二问");
      await geometry("切到 1 / 3");
    });

    await step("在1of3上接着聊", async () => {
      await box().click();
      await p.keyboard.type("接着第一条分支问");
      await p.keyboard.press("Enter");
      await p.getByText("回复5").first().waitFor();
      await waitIdle(sid);
      check(JSON.stringify(contexts.at(-1)) === JSON.stringify(["第一问", "回复1", "第二问", "回复2", "接着第一条分支问"]), "接着聊没有只延续 1 / 3 分支：" + JSON.stringify(contexts.at(-1)));
      await p.getByText("第二问", { exact: true }).last().scrollIntoViewIfNeeded();
      await p.getByText("第二问", { exact: true }).last().hover();
      await until(async () => (await counter()) === "1 / 3", 5000);
      await geometry("接着聊之后");
    });

    await step("刷新后仍在这条分支", async () => {
      await p.reload();
      await p.getByText("回复5").first().waitFor();
      check(!(await p.getByText("回复4").count()), "刷新后跳回了别的分支");
      await p.getByText("第二问", { exact: true }).last().hover();
      check((await counter()) === "1 / 3", "刷新后切换器不是 1 / 3：" + (await counter()));
      await geometry("刷新后");
    });

    await step("下一个分支回到3of3", async () => {
      await p.getByRole("button", { name: "下一个分支" }).last().click();
      await until(async () => (await counter()) === "2 / 3", 5000);
      await p.getByRole("button", { name: "下一个分支" }).last().click();
      await p.getByText("回复4").first().waitFor();
      await until(async () => (await counter()) === "3 / 3", 5000);
      await geometry("回到 3 / 3");
    });
  }
} catch (e) {
  errors.push(`[脚本] ${e.stack ?? e}`);
} finally {
  await browser?.close();
  server.kill();
  model.close();
}
console.log(`截图：${out}`);
console.log(`通过 ${passed.length} 步：\n  ${passed.join("\n  ")}`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：\n  ${errors.join("\n  ")}`);
  console.log(logs.split("\n").slice(-30).join("\n"));
  process.exit(1);
}
