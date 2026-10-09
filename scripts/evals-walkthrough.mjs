// Agent 评估端到端走查（docs/superpowers/specs/2026-10-07-agent-eval-design.md）：在临时数据目录上启动生产构建。
// 评判模型是脚本里起的假 OpenAI 兼容服务（流式 /chat/completions，按请求里的 JSON schema 回合法结果），走真实的模型连接调用链路。
// 不可用提示 → 加模型 → 真实对话 → 评估运行记录 → 结果详情 → 加入评估集 → 评估集重跑与对比 → Agent 自动评估设置 → 会话里评估这次回答 → 日文界面。
// 用法：npm run build && node scripts/evals-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.EVAL_WALK_OUT || join("/tmp/kumi-evals-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 假评判模型（OpenAI chat completions，流式）
function fill(s, root = s) {
  if (!s || typeof s !== "object") return null;
  if (s.$ref) return fill(root.$defs?.[s.$ref.split("/").pop()] ?? root.definitions?.[s.$ref.split("/").pop()], root);
  for (const k of ["anyOf", "oneOf"]) if (Array.isArray(s[k])) return fill(s[k].find((o) => o?.type !== "null") ?? s[k][0], root);
  if (Array.isArray(s.enum)) return s.enum[0];
  if (s.const !== undefined) return s.const;
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, root)]));
  if (s.type === "array") return [];
  if (s.type === "string") return "回答切题，信息完整。";
  if (s.type === "integer" || s.type === "number") return typeof s.maximum === "number" ? s.maximum : 8;
  if (s.type === "boolean") return true;
  return null;
}
let judgeCalls = 0;
const judge = createHttp((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    judgeCalls++;
    const j = JSON.parse(body || "{}");
    const last = [...(j.messages ?? [])].reverse().find((m) => m.role === "user");
    const text = typeof last?.content === "string" ? last.content : (last?.content ?? []).map((c) => c.text ?? "").join("");
    const i = text.lastIndexOf("JSON schema of the reply:\n");
    let reply = "ok";
    if (i >= 0) {
      try {
        reply = JSON.stringify(fill(JSON.parse(text.slice(i + "JSON schema of the reply:\n".length))));
      } catch {
        reply = "{}";
      }
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant", content: reply });
    chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => judge.listen(0, "127.0.0.1", r));
const judgeBase = `http://127.0.0.1:${judge.address().port}/v1`;

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-evalwalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
let browser;
let n = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const mk = async (label, locale = "zh-CN", storageState) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale, ...(storageState ? { storageState } : {}) });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${label}] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|503)/.test(m.text()) && errors.push(`[${label}] ${m.text()}`));
    return page;
  };
  const page = await mk("owner");
  const shot = async (p, name) => {
    await p.waitForTimeout(500);
    await p.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (p, name, fn) => {
    try {
      await fn();
      await shot(p, name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(p, name + "-失败");
    }
  };
  const api = (p, method, path, body) =>
    p.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const chat = async (agentId, text) => {
    const s = await api(page, "POST", "/sessions", { agentId });
    const sid = s.body.id ?? s.body.session?.id;
    await api(page, "POST", `/sessions/${sid}/runs`, { input: text });
    for (let i = 0; i < 200; i++) {
      const d = await api(page, "GET", `/sessions/${sid}`);
      if (!d.body.session.activeRun) return sid;
      await page.waitForTimeout(100);
    }
    throw new Error("对话没有结束");
  };

  await page.goto(base);
  await page.locator("input").first().fill("所有者");
  await page.locator('input[type="email"]').fill("owner@example.com");
  await page.locator('input[type="password"]').fill("eval-walk-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });

  await step(page, "没有模型-不可用提示", async () => {
    await page.goto(base + "/#/evals");
    await page.getByText("评估暂不可用：还没有模型连接").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "去添加模型" }).waitFor();
  });

  const prov = await api(page, "POST", "/resources", { kind: "provider", name: "评判模型", data: { protocol: "openai", baseUrl: judgeBase, model: "judge-1" }, secret: "sk-walk" });
  if (prov.status !== 200 && prov.status !== 201) errors.push("[建模型连接] " + JSON.stringify(prov.body));
  const boot = await api(page, "GET", "/bootstrap");
  const agent = boot.body.resources.find((r) => r.kind === "agent");
  await chat(agent.id, "退货多久能到账？");
  const sid2 = await chat(agent.id, "怎么修改收货地址？");

  let runUrl = "";
  await step(page, "开始评估-运行记录", async () => {
    await page.goto(base + "/#/evals");
    await page.reload();
    await page.getByText("评判模型：评判模型", { exact: false }).waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "开始评估" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("radio", { name: "运行记录" }).waitFor();
  });
  await step(page, "评估任务详情", async () => {
    await page.getByRole("dialog").getByRole("button", { name: "开始评估" }).click();
    await page.waitForURL(/#\/evals\/runs\//, { timeout: 15000 });
    runUrl = page.url();
    await page.getByText("已完成").first().waitFor({ timeout: 30000 });
    await page.getByRole("list", { name: "逐条结果" }).getByRole("listitem").first().waitFor();
  });
  await step(page, "存为评估报告", async () => {
    await page.getByRole("button", { name: "存为报告" }).click();
    await page.getByText("已存为评估报告").first().waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "查看" }).first().click();
    await page.waitForURL(/#\/assets\//, { timeout: 10000 });
    // 页面资产在沙箱 iframe 里（srcdoc），读不到里面的 DOM：检查正文
    await page.locator('iframe[sandbox="allow-scripts"]').first().waitFor({ timeout: 10000 });
    const srcdoc = (await page.locator('iframe[sandbox="allow-scripts"]').first().getAttribute("srcdoc")) ?? "";
    if (!srcdoc.includes("评估报告")) throw new Error("报告正文不对");
    await page.goto(runUrl);
    await page.getByText("已完成").first().waitFor({ timeout: 15000 });
  });
  await step(page, "展开结果-理由与加入评估集", async () => {
    await page.getByRole("list", { name: "逐条结果" }).getByRole("button").first().click();
    await page.getByText("评判理由").waitFor();
    await page.getByRole("button", { name: "加入评估集" }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("combobox", { name: "评估集" }).click();
    await page.getByRole("option", { name: "新建评估集…" }).click();
    await dlg.getByRole("textbox", { name: "新评估集的名字" }).fill("客服回归");
    await dlg.getByRole("button", { name: "加入", exact: true }).click();
    await page.getByText("已加入评估集").first().waitFor({ timeout: 10000 });
  });
  const sets = (await api(page, "GET", "/assets?kind=evalset&flat=1")).body.items;
  await step(page, "评估集详情", async () => {
    if (!sets.length) throw new Error("没有建出评估集");
    await page.goto(base + `/#/evals/sets/${sets[0].id}`);
    await page.getByRole("list", { name: "用例" }).getByRole("listitem").first().waitFor({ timeout: 10000 });
  });
  await step(page, "评估集重跑", async () => {
    for (let round = 0; round < 2; round++) {
      await page.goto(base + `/#/evals/sets/${sets[0].id}`);
      await page.getByRole("button", { name: "开始评估" }).click({ timeout: 10000 });
      await page.getByRole("dialog").getByRole("button", { name: "开始评估" }).click();
      await page.waitForURL(/#\/evals\/runs\//, { timeout: 15000 });
      await page.getByText("已完成").first().waitFor({ timeout: 60000 });
    }
    await page.getByText("上一次：", { exact: false }).waitFor();
  });
  await step(page, "质量概览", async () => {
    await page.goto(base + "/#/evals");
    await page.getByRole("region", { name: "各 Agent 最近 7 天的质量" }).getByRole("button").first().click();
    await page.getByText("最近 30 天通过率").waitFor({ timeout: 10000 });
  });
  await step(page, "Agent-自动评估设置", async () => {
    await page.goto(base + `/#/agents/${agent.id}?tab=quality`);
    await page.getByRole("switch", { name: "自动评估" }).click({ timeout: 15000 });
    await page.getByRole("button", { name: "保存评估设置" }).click();
    await page.getByText("评估设置已保存").first().waitFor({ timeout: 10000 });
    await page.getByRole("switch", { name: "自动评估" }).scrollIntoViewIfNeeded();
  });
  // 加载失败（503 只由下面拦截的请求产生；GET 遇到 503 会自动重试一次，所以拦截一直生效到 restore）：
  // 显示原因与「重试」，不一直「正在加载…」、不显示误导的「还没有评估集」；恢复后点「重试」能加载出来
  const failUntilRestored = async (pattern) => {
    await page.route(pattern, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "服务暂时不可用" }) }));
    return () => page.unroute(pattern);
  };
  await step(page, "加载失败-Agent 评估设置", async () => {
    await page.goto(base + "/#/");
    const restore = await failUntilRestored("**/api/evals/status");
    await page.goto(base + `/#/agents/${agent.id}?tab=quality`);
    const alert = page.getByRole("alert").filter({ hasText: "服务暂时不可用" });
    await alert.waitFor({ timeout: 15000 });
    await alert.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-加载失败-Agent 评估设置-错误.png`) });
    await restore();
    await alert.getByRole("button", { name: "重试" }).click();
    await page.getByRole("switch", { name: "自动评估" }).waitFor({ timeout: 10000 });
  });
  await step(page, "加载失败-评估集列表", async () => {
    await page.goto(base + "/#/");
    const restore = await failUntilRestored("**/api/assets?kind=evalset*");
    await page.goto(base + "/#/evals/sets");
    const alert = page.getByRole("alert").filter({ hasText: "服务暂时不可用" });
    await alert.waitFor({ timeout: 15000 });
    if (await page.getByText("还没有评估集").count()) throw new Error("加载失败时不应显示「还没有评估集」");
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-加载失败-评估集列表-错误.png`) });
    await restore();
    await alert.getByRole("button", { name: "重试" }).click();
    await page.getByRole("list", { name: "评估集" }).getByRole("listitem").first().waitFor({ timeout: 10000 });
  });
  await step(page, "会话-评估这次回答", async () => {
    await page.goto(base + `/#/c/${sid2}`);
    await page.getByRole("button", { name: "评估…" }).last().click({ timeout: 15000 });
    await page.getByRole("menuitem", { name: "评估这次回答" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "开始评估" }).click();
    await page.waitForURL(/#\/evals\/runs\//, { timeout: 15000 });
    await page.getByText("已完成").first().waitFor({ timeout: 30000 });
  });
  const ja = await mk("ja", "ja-JP", await page.context().storageState());
  await step(ja, "日文-评估页", async () => {
    await ja.goto(base + "/#/evals/runs");
    await ja.waitForLoadState("networkidle");
    await ja.waitForTimeout(800);
    await api(ja, "PATCH", "/auth/locale", { locale: "ja" });
    await ja.goto(runUrl);
    await ja.reload();
    await ja.getByText("合格率").first().waitFor({ timeout: 15000 });
    await api(ja, "PATCH", "/auth/locale", { locale: "zh" });
  });
  if (judgeCalls === 0) errors.push("[评判] 评判模型一次都没被调用");
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  judge.close();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(`截图：${out}（评判调用 ${judgeCalls} 次）`);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("评估走查通过");
