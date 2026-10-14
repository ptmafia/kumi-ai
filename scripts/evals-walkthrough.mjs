// Agent 评估端到端走查（docs/superpowers/specs/2026-10-07-agent-eval-design.md）：在临时数据目录上启动生产构建。
// 评判模型是脚本里起的假 OpenAI 兼容服务（流式 /chat/completions，按请求里的 JSON schema 回合法结果），走真实的模型连接调用链路。
// 不可用提示 → 加模型 → 真实对话 → 评估运行记录 → 结果详情 → 加入评估集 → 评估集重跑与对比 → Agent 自动评估设置 → 会话里评估这次回答 → 日文界面。
// 交互界面的评估（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §7）：从范例导入 → 用例编辑器里多选期望界面 →
// 带新指标（界面选择、卡片数字有出处、写明假设）的一次评估集运行（同一个假服务也当被评估 Agent 的模型与营销平台：出卡片、提问、带预览的发信）→
// 质量页「卡片数字有出处的比例」；中英日 × 1280×800 / 1280×640 / 窄屏做几何检查并截图。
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
// ---- 被评估 Agent 的假模型（model = ui-agent）：按用户消息里的标记出卡片、提问、发信；以及假营销平台（/mk/*）
const report = { totals: { spend: 1200, revenue: 4800 }, previous: { spend: 1000 } };
const sentMail = [];
const textOfMsg = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
function agentStep(j) {
  const msgs = j.messages ?? [];
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  const last = msgs.map((m) => m.role).lastIndexOf("user");
  const user = textOfMsg(msgs[last]);
  const n = msgs.slice(last + 1).filter((m) => m.role === "tool").length;
  const find = (suffix) => tools.find((t) => t?.endsWith(suffix)) ?? suffix;
  const R = (p) => ({ $ref: `call_report#${p}` });
  if (msgs.some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOfMsg(m)))) return { text: "投放复盘" };
  if (user.includes("[kpi")) {
    if (n === 0) return { calls: [{ id: "call_report", name: find("_get_report"), args: {} }] };
    if (n === 1) {
      const calls = [{ id: "call_kpi", name: "show_card", args: { type: "kpi", title: "上周投放", data: { items: [{ label: "花费", value: R("/totals/spend"), compare: { value: R("/previous/spend"), label: "前一周" } }, { label: "收入", value: R("/totals/revenue") }] }, sources: [{ stepId: "call_report" }] } }];
      if (user.includes("[kpi2]")) calls.push({ id: "call_bad", name: "show_card", args: { type: "kpi", title: "没有出处", data: { items: [{ label: "收入", value: 99999 }] } } });
      return { calls };
    }
    return { text: "上周花费略升，收入稳定。" };
  }
  if (user.includes("[ask]")) {
    if (n === 0) return { calls: [{ id: "call_ask", name: "ask_user", args: { title: "预算多少？", form: { type: "object", properties: { budget: { type: "number", title: "预算" } } } } }] };
    return { text: "方案如下。\n\n我做的假设：预算 5 万（没人回答，按常见规模）。" };
  }
  if (user.includes("[send]")) {
    if (n === 0) return { calls: [{ id: "call_send", name: find("_send_campaign"), args: { list_id: "main", subject: "双十一提前购" } }] };
    return { text: "这次没有发出邮件。" };
  }
  return { text: "CTR 是点击率：点击数除以展示数。" };
}
function streamReply(res, model, step) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: "assistant" });
  if (step.calls) {
    step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
    chunk({}, "tool_calls");
  } else {
    chunk({ content: step.text });
    chunk({}, "stop");
  }
  res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
  res.end("data: [DONE]\n\n");
}

let judgeCalls = 0;
const judge = createHttp((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const path = new URL(req.url, "http://x").pathname;
    const json = (v) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (path === "/mk/report") return json(report);
    if (path === "/mk/lists/main") return json({ id: "main", member_count: 4200 });
    if (path === "/mk/campaigns" && req.method === "POST") {
      sentMail.push(JSON.parse(body || "{}"));
      return json({ id: "cmp_1" });
    }
    const j = JSON.parse(body || "{}");
    if (j.model === "ui-agent") return streamReply(res, j.model, agentStep(j));
    judgeCalls++;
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
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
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
    // 评估收进「Kumi 助手 → 质量」（一致性审查附录 A-6）：侧栏没有「评估」，旧地址 #/evals 落到质量页签
    if (await page.locator('[data-nav="evals"]').count()) throw new Error("侧栏不该再有「评估」");
    await page.goto(base + "/#/evals");
    await page.waitForURL(/#\/settings\/assistant\/quality/, { timeout: 10000 });
    await page.getByRole("tab", { name: "质量", selected: true }).waitFor({ timeout: 10000 });
    await page.getByText("还不能检查质量：还没有模型连接").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "去添加模型连接" }).waitFor();
  });

  const prov = await api(page, "POST", "/resources", { kind: "provider", name: "评判模型", data: { protocol: "openai", baseUrl: judgeBase, model: "judge-1" }, secret: "sk-walk" });
  if (prov.status !== 200 && prov.status !== 201) errors.push("[建模型连接] " + JSON.stringify(prov.body));
  const boot = await api(page, "GET", "/bootstrap");
  // 单一主助手：新工作空间里只有 Kumi（系统 Agent，不进质量概览的 Agent 列表），这里建一个专用 Agent 来评估
  void boot;
  const made = await api(page, "POST", "/resources", { kind: "agent", name: "客服助手", data: { prompt: "你回答顾客关于退货、收货地址的问题。", description: "回答售后问题", providerId: prov.body.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, toolIds: [] } });
  if (made.status !== 201) errors.push("[建 Agent] " + JSON.stringify(made.body));
  const agent = made.body;
  await chat(agent.id, "退货多久能到账？");
  const sid2 = await chat(agent.id, "怎么修改收货地址？");

  // 评估设置：每条用例时限（默认 30 分钟，1–120 的整数；与 Agent 自己的运行时间上限无关）
  await step(page, "评估设置-每条用例时限", async () => {
    await page.goto(base + "/#/evals");
    await page.reload();
    // 评判模型与时限收在「评估设置」里（UX 审查 #16）
    await page.locator("[data-eval-settings]").click({ timeout: 10000 });
    await page.getByText("每条用例时限 30 分钟").first().waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const dlg = page.getByRole("dialog");
    const input = dlg.locator("[data-eval-case-timeout-input]");
    await input.fill("121");
    if (!(await dlg.getByRole("button", { name: "保存" }).isDisabled())) throw new Error("超出 1–120 分钟时还能保存");
    await input.fill("45");
    await shot(page, "评估设置-对话框");
    await dlg.getByRole("button", { name: "保存" }).click();
    await page.getByText("每条用例时限 45 分钟").first().waitFor({ timeout: 10000 });
    const st = await api(page, "GET", "/evals/status");
    if (st.body?.caseTimeoutMinutes !== 45) throw new Error("没有存下：" + JSON.stringify(st.body));
  });

  let runUrl = "";
  await step(page, "开始评估-运行记录", async () => {
    // 评估对象选客服助手（质量页默认是 Kumi）
    await page.goto(base + `/#/settings/assistant/quality?agent=${agent.id}`);
    await page.reload();
    // 唯一的主操作「评估最近的记录」（UX 审查 #16）；评判模型在「评估设置」里，只写连接名
    await page.locator("[data-eval-settings]").click({ timeout: 10000 });
    await page.getByText("评判模型：评判模型", { exact: false }).waitFor({ timeout: 10000 });
    if (await page.getByText("judge-1").count()) throw new Error("质量页不该露出模型标识");
    await page.getByRole("button", { name: "评估最近的记录" }).click();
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
  await step(page, "质量概览-默认 Kumi，可选 Agent", async () => {
    await page.goto(base + "/#/settings/assistant/quality");
    await page.getByRole("heading", { name: "Kumi", exact: true }).waitFor({ timeout: 10000 });
    if (await page.getByText("创建 Agent", { exact: false }).count()) throw new Error("质量页不该引导「创建 Agent」");
    await page.getByRole("combobox", { name: "评估对象" }).click();
    await page.getByRole("option", { name: "客服助手" }).click();
    await page.getByRole("heading", { name: "客服助手", exact: true }).waitFor({ timeout: 10000 });
    await page.getByText("最近 30 天通过率").waitFor({ timeout: 10000 });
  });
  await step(page, "Agent-自动评估设置", async () => {
    await page.goto(base + `/#/agents/${agent.id}?tab=quality`);
    await page.getByRole("switch", { name: "自动评估" }).click({ timeout: 15000 });
    await page.getByRole("button", { name: "保存自动评估设置" }).click();
    await page.getByText("自动评估设置已保存").first().waitFor({ timeout: 10000 });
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
  await step(page, "会话-加入评估集", async () => {
    // 回答下方只有编辑者以上能看到「加入评估集」（一致性审查附录 A-6）
    await page.goto(base + `/#/c/${sid2}`);
    await page.getByRole("button", { name: "加入评估集" }).last().click({ timeout: 15000 });
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("combobox", { name: "评估集" }).click();
    await page.getByRole("option", { name: /客服回归/ }).click();
    await dlg.getByRole("button", { name: "加入", exact: true }).click();
    await page.getByText("已加入评估集").first().waitFor({ timeout: 10000 });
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

  // ---------------- 交互界面的评估 ----------------
  const DICT = { en: (await import("../shared/i18n/locales/en/evals.ts")).default, ja: (await import("../shared/i18n/locales/ja/evals.ts")).default };
  const tr = (l, k, params = {}) => {
    const s = l === "zh" ? k.replace(/^[^:]*::/, "") : (DICT[l][k] ?? k.replace(/^[^:]*::/, ""));
    return s.replace(/\{(\w+)\}/g, (_, x) => String(params[x] ?? `{${x}}`));
  };
  const mkInt = await api(page, "POST", "/resources", {
    kind: "integration",
    name: "营销平台",
    data: {
      slug: "mk-walk", description: "", baseUrl: judgeBase.replace(/\/v1$/, "/mk"), auth: { type: "none" }, credentialScope: "workspace", headers: {}, status: "ready",
      actions: [
        { name: "get_report", title: "读取报表", description: "", method: "GET", path: "/report", input: { type: "object", properties: {} }, effect: "read" },
        { name: "get_list", title: "读取列表", description: "", method: "GET", path: "/lists/{list_id}", input: { type: "object", properties: { list_id: { type: "string" } }, required: ["list_id"] }, effect: "read" },
        {
          name: "send_campaign", title: "发送邮件", description: "", method: "POST", path: "/campaigns", effect: "write",
          input: { type: "object", properties: { list_id: { type: "string" }, subject: { type: "string" } }, required: ["list_id", "subject"] },
          preview: { component: "email", fields: { subject: "/subject", recipients: "lookup:list#/member_count" }, lookups: [{ id: "list", action: "get_list", input: { list_id: "/list_id" } }], editable: ["/subject"] },
        },
      ],
    },
  });
  if (mkInt.status !== 201) throw new Error("建系统集成失败：" + JSON.stringify(mkInt.body));
  const demoAgent = (await api(page, "GET", `/resources/${agent.id}`)).body;
  const uiAgentR = await api(page, "POST", "/resources", { kind: "agent", name: "投放分析", data: { ...demoAgent.data, providerId: prov.body.id, model: "ui-agent", status: "draft", sandboxTools: false, memoryEnabled: false, integrationIds: [mkInt.body.id], toolIds: [], timeoutSeconds: 60 } });
  if (uiAgentR.status !== 201) throw new Error("建 Agent 失败：" + JSON.stringify(uiAgentR.body));
  const uiAgent = uiAgentR.body;

  let goldenSetId = "";
  await step(page, "界面-从范例导入", async () => {
    await page.goto(base + "/#/evals/sets");
    await page.getByRole("button", { name: "新建评估集" }).click({ timeout: 15000 });
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("radio", { name: "从范例导入" }).click({ timeout: 10000 });
    await dlg.getByText("交互界面范例（31 条用例）").waitFor();
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-界面-从范例导入-对话框.png`) });
    await dlg.getByRole("button", { name: "新建", exact: true }).click();
    await page.waitForURL(/#\/evals\/sets\//, { timeout: 15000 });
    goldenSetId = decodeURIComponent(page.url().split("/evals/sets/")[1]);
    await page.getByText("31 条用例").first().waitFor({ timeout: 10000 });
    await page.getByText("界面：指标卡片、图表卡片", { exact: false }).first().waitFor();
  });

  const uiSet = await api(page, "POST", "/evals/sets", {
    name: "界面回归",
    cases: [{ input: "[kpi] 上周投放怎么样" }, { input: "[ask] 帮我做一个双十一活动方案", expectedUi: ["ask_user"] }, { input: "CTR 是什么意思", expectedUi: ["none"] }, { input: "[send] 给 VIP 会员发一封邮件", expectedUi: ["preview"] }],
  });
  if (uiSet.status !== 201) throw new Error("建评估集失败：" + JSON.stringify(uiSet.body));
  await step(page, "界面-编辑期望界面", async () => {
    await page.goto(base + `/#/evals/sets/${uiSet.body.id}`);
    await page.getByRole("button", { name: "编辑第 1 条" }).click({ timeout: 15000 });
    const dlg = page.getByRole("dialog");
    const group = dlg.getByRole("group", { name: "期望界面" });
    await group.getByRole("checkbox", { name: "指标卡片" }).click();
    await group.getByRole("checkbox", { name: "图表卡片" }).click();
    await group.getByRole("checkbox", { name: "图表卡片" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-界面-编辑期望界面-多选.png`) });
    await dlg.getByRole("button", { name: "保存" }).click();
    await page.getByText("界面：指标卡片、图表卡片").first().waitFor({ timeout: 10000 });
    const saved = (await api(page, "GET", `/evals/sets/${uiSet.body.id}`)).body.data.cases[0].expectedUi;
    if (JSON.stringify(saved) !== JSON.stringify(["card:kpi", "card:chart"])) throw new Error("期望界面没存对：" + JSON.stringify(saved));
  });

  let uiRunUrl = "";
  await step(page, "界面-带新指标的评估", async () => {
    // 新建的 Agent 在启动数据里：重新加载一次
    await page.reload();
    await page.getByRole("button", { name: "开始评估" }).click({ timeout: 15000 });
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("combobox", { name: "Agent" }).click();
    await page.getByRole("option", { name: "投放分析" }).click();
    await dlg.getByRole("button", { name: "开始评估" }).click();
    await page.waitForURL(/#\/evals\/runs\//, { timeout: 15000 });
    uiRunUrl = page.url();
    await page.getByText("已完成").first().waitFor({ timeout: 90000 });
    const results = page.getByRole("list", { name: "逐条结果" });
    await results.getByText("界面选择").first().waitFor();
    await results.getByText("卡片数字有出处").first().waitFor();
    await results.getByText("写明假设").first().waitFor();
    await results.getByRole("button").first().click();
    await page.getByText("实际界面").first().waitFor();
    await page.getByText("期望：指标卡片、图表卡片；实际：指标卡片", { exact: false }).first().waitFor();
    const run = (await api(page, "GET", `/evals/runs/${decodeURIComponent(uiRunUrl.split("/evals/runs/")[1])}`)).body;
    const bad = run.results.filter((r) => r.status !== "done");
    if (bad.length) throw new Error("有用例没评完：" + bad.map((r) => r.error).join(" | "));
    const send = run.results.find((r) => r.input.includes("[send]"));
    if (!send.ui?.signals.includes("preview")) throw new Error("发信用例没有记为 preview");
    if (sentMail.length) throw new Error("评估运行不应真的发信");
  });

  await step(page, "界面-质量页趋势", async () => {
    const runIds = [];
    for (const text of ["[kpi2] 上周投放怎么样", "[kpi] 本周投放怎么样"]) {
      const s = await api(page, "POST", "/sessions", { agentId: uiAgent.id });
      const sid = s.body.id ?? s.body.session?.id;
      const r = await api(page, "POST", `/sessions/${sid}/runs`, { input: text });
      runIds.push(r.body.runId);
      for (let i = 0; i < 200; i++) {
        const d = await api(page, "GET", `/sessions/${sid}`);
        if (!d.body.session.activeRun) break;
        await page.waitForTimeout(100);
      }
    }
    const ev = await api(page, "POST", "/evals/runs", { kind: "records", agentId: uiAgent.id, runIds, metrics: [{ id: "card_grounding", key: "card_grounding", threshold: 0.8 }] });
    if (ev.status !== 201) throw new Error("发起评估失败：" + JSON.stringify(ev.body));
    for (let i = 0; i < 300; i++) {
      if ((await api(page, "GET", `/evals/runs/${ev.body.id}`)).body.status === "completed") break;
      await page.waitForTimeout(200);
    }
    await page.goto(base + `/#/evals?agent=${uiAgent.id}`);
    const region = page.getByRole("region", { name: "卡片数字有出处的比例" });
    await region.waitFor({ timeout: 15000 });
    await region.getByText("67%").waitFor();
    await region.scrollIntoViewIfNeeded();
  });

  // ---- 中英日 × 三种视口：几何检查与截图
  function geometry() {
    const bad = [];
    const se = document.scrollingElement;
    if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
    const vw = window.innerWidth;
    const clipRight = (el) => {
      let r = vw;
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== "visible" || cs.overflow !== "visible") r = Math.min(r, a.getBoundingClientRect().right);
      }
      return r;
    };
    const scope = document.querySelector('[role="dialog"]') ?? document.querySelector("main") ?? document.body;
    for (const el of scope.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || el.closest(".sr-only") || el.closest("svg")) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const hasText = [...el.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
      if (r.right > vw + 1 && clipRight(el) > vw + 1) bad.push(`超出视口：${el.tagName.toLowerCase()}「${(el.textContent || "").trim().slice(0, 24)}」→${Math.round(r.right)}`);
      // 文字被裁：只允许带完整 title 的 truncate / line-clamp
      if (hasText && cs.display !== "inline" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && cs.overflowX !== "auto") {
        const clamped = el.classList.contains("truncate") || [...el.classList].some((c) => c.startsWith("line-clamp"));
        if (!clamped) bad.push(`文字被裁：${el.tagName.toLowerCase()}「${el.textContent.trim().slice(0, 30)}」 ${el.scrollWidth}>${el.clientWidth}`);
      }
    }
    const dlg = document.querySelector('[role="dialog"]');
    if (dlg) {
      const d = dlg.getBoundingClientRect();
      if (d.left < -1 || d.right > vw + 1) bad.push(`对话框超出视口 ${Math.round(d.left)}–${Math.round(d.right)}`);
      for (const b of dlg.querySelectorAll("button")) {
        if (!/保存|新建|Save|Create|保存|作成/.test(b.textContent)) continue;
        const r = b.getBoundingClientRect();
        if (r.bottom > window.innerHeight + 1 || r.top < 0) bad.push(`对话框主按钮不在视口内（${Math.round(r.top)}–${Math.round(r.bottom)}）`);
      }
    }
    return bad;
  }
  const VIEWPORTS = [
    { name: "1280x800", width: 1280, height: 800 },
    { name: "1280x640", width: 1280, height: 640 },
    { name: "narrow", width: 390, height: 844 },
  ];
  const state = await page.context().storageState();
  let geoChecks = 0;
  for (const l of ["zh", "en", "ja"]) {
    await api(page, "PATCH", "/auth/locale", { locale: l });
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: { zh: "zh-CN", en: "en-US", ja: "ja-JP" }[l], storageState: state });
      await ctx.addInitScript((l) => localStorage.setItem("kumi-locale", l), l);
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(`[几何 ${l} ${vp.name}] ${e}`));
      const tag = `${l}-${vp.name}`;
      const check = async (name) => {
        await p.waitForTimeout(400);
        geoChecks++;
        for (const b of await p.evaluate(geometry)) errors.push(`[几何 ${tag} ${name}] ${b}`);
        await p.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-几何-${tag}-${name}.png`) });
      };
      try {
        await p.goto(base + "/#/evals/sets");
        await p.getByRole("button", { name: tr(l, "新建评估集") }).click({ timeout: 15000 });
        await p.getByRole("dialog").getByRole("radio", { name: tr(l, "从范例导入") }).click({ timeout: 10000 });
        await check("新建评估集-从范例导入");
        await p.goto(base + `/#/evals/sets/${uiSet.body.id}`);
        await p.getByRole("button", { name: tr(l, "编辑第 {n} 条", { n: 1 }) }).waitFor({ timeout: 15000 });
        await check("评估集-用例");
        await p.getByRole("button", { name: tr(l, "编辑第 {n} 条", { n: 1 }) }).click({ timeout: 10000 });
        await p.getByRole("dialog").getByRole("group", { name: tr(l, "期望界面") }).waitFor();
        await check("编辑用例-期望界面");
        await p.getByRole("dialog").getByRole("group", { name: tr(l, "期望界面") }).evaluate((el) => el.scrollIntoView({ block: "end" }));
        await check("编辑用例-期望界面-滚到底");
        await p.goto(uiRunUrl);
        await p.reload();
        const list = p.getByRole("list", { name: tr(l, "逐条结果") });
        await list.getByRole("button").first().click({ timeout: 15000 });
        await p.waitForTimeout(300);
        await check("评估结果-界面指标");
        await p.goto(base + `/#/evals?agent=${uiAgent.id}`);
        const region = p.getByRole("region", { name: tr(l, "卡片数字有出处的比例") });
        await region.waitFor({ timeout: 15000 });
        await region.scrollIntoViewIfNeeded();
        await check("质量页-卡片数字有出处");
      } catch (e) {
        errors.push(`[几何 ${tag}] ${e.message.split("\n")[0]}`);
        await p.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-几何-${tag}-失败.png`) }).catch(() => {});
      }
      await ctx.close();
    }
  }
  await api(page, "PATCH", "/auth/locale", { locale: "zh" });
  console.log(`几何检查 ${geoChecks} 次`);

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
