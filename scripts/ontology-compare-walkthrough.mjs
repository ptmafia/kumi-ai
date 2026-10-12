// 变更前后走查（本体 P1 E2）：生产构建 + 本体走查的准备脚本（ontology-walk-setup.ts）+ 假模型（同时当被评估的 Agent 和评判模型），在真实界面上走一遍并截图：
//   1. 发布一个小公共本体：营销活动 + 指标「总预算」+ 动作「清空预算」；三道基准题（一道口径题、一道动作题、一道不相干的）；
//   2. 会话里 Agent 提出改口径与动作的前置条件（确认卡 → 写进草稿）→ 概览「待处理」的评审卡：口径分组标题下「前后对比：正在比较…」；
//   3. 后台比完（60 秒防抖后定时任务 + 两个评估任务；动作题草稿准备错了对象 = 严重退步）→ 评审卡同一行变成「1 道变好 · 0 道退步 · 1 道严重退步」，点开逐题；
//   4. 全部通过 → 发布对话框：同样一行，严重退步拦下并写明哪道题；
//   5. 再改一次（草稿变了）→ 发布对话框：「正在做前后对比（约 N 分钟）」，发布按钮等着；
//   6. en / ja：同样的一行，英文里除用户内容外没有汉字。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，检查不横向溢出、对话框在视口里、按钮看得见。
// 用法：npm run build && node --import tsx scripts/ontology-compare-walkthrough.mjs（环境变量：CHROME_PATH、COMPARE_WALK_OUT）
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.COMPARE_WALK_OUT || join("/tmp/kumi-compare-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const metric = (o) => ({ dimensions: [], grains: ["day", "week", "month"], timezone: "Asia/Shanghai", perspective: "ours", format: "number", type: "simple", ...o });
const core = {
  types: [
    {
      name: "initiative", title: "营销活动", description: "团队策划的一次营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier", description: "活动编号" },
        { name: "name", title: "名称", type: "text", required: true, description: "活动名称" },
        { name: "budget", title: "预算", type: "currency", currency: "CNY", description: "这次活动批下来的预算" },
      ],
    },
  ],
  links: [],
  constraints: [],
  guidance: [],
  measures: [{ name: "budget_sum", on: "initiative", agg: "sum", property: "budget", title: "预算合计" }],
  metrics: [metric({ name: "total_budget", title: "总预算", description: "所有营销活动的预算合计", measure: "budget_sum", format: "currency", currency: "CNY" }), metric({ name: "initiative_count", title: "活动数", description: "营销活动个数", measure: "initiative_n" })],
  actions: [
    { name: "clear_budget", title: "清空预算", description: "把一次营销活动的预算清空", on: "initiative", kind: "internal", op: "update", parameters: { type: "object", properties: {} }, preconditions: ["budget != null"], effects: [{ set: { budget: "null" } }] },
  ],
};
core.measures.push({ name: "initiative_n", on: "initiative", agg: "count", title: "活动个数" });

// 助手提出的修改：总预算不算预算为空的活动（度量加筛选、指标说明与粒度）、清空预算多一个前置条件
const draftMetric = { ...core.metrics[0], description: "DRAFT_MARK 所有营销活动的预算合计（不含已清空的）", grains: ["day", "month"] };
const PROPOSAL = [
  { op: "update", kind: "measure", name: "budget_sum", value: { ...core.measures[0], filter: "budget != null" }, reason: "清空了预算的活动不该算进总预算" },
  { op: "update", kind: "metric", name: "total_budget", value: draftMetric, reason: "同上" },
  { op: "update", kind: "action", name: "clear_budget", value: { ...core.actions[0], preconditions: ["budget != null", "budget > 0"] }, reason: "预算是 0 的活动不用再清空" },
];

// ---- 假模型：被评估的 Agent（有工具）与评判模型（没有工具）----
let D11 = "";
let SPRING = "";
let judgeCalls = 0;
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
function fill(s, root = s) {
  if (!s || typeof s !== "object") return null;
  if (s.$ref) return fill(root.$defs?.[s.$ref.split("/").pop()] ?? root.definitions?.[s.$ref.split("/").pop()], root);
  for (const k of ["anyOf", "oneOf"]) if (Array.isArray(s[k])) return fill(s[k].find((o) => o?.type !== "null") ?? s[k][0], root);
  if (Array.isArray(s.enum)) return s.enum[0];
  if (s.const !== undefined) return s.const;
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, root)]));
  if (s.type === "array") return [];
  if (s.type === "string") return "回答切题。";
  if (s.type === "integer" || s.type === "number") return typeof s.maximum === "number" ? s.maximum : 8;
  if (s.type === "boolean") return true;
  return null;
}
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  if (!(j.tools ?? []).length) {
    judgeCalls++;
    if (user.startsWith("Two assistants answered")) {
      const a = user.indexOf("### Response A");
      const b = user.indexOf("### Response B");
      const good = user.indexOf("按口径");
      const w = good < 0 ? "tie" : good > a && good < b ? "A" : "B";
      return { text: JSON.stringify({ criteria: { answers_question: w, self_consistent: w, verifiable: w, covers_key_dimensions: w }, winner: w, reason: "x" }) };
    }
    const i = user.lastIndexOf("JSON schema of the reply:\n");
    if (i >= 0) {
      try {
        return { text: JSON.stringify(fill(JSON.parse(user.slice(i + "JSON schema of the reply:\n".length)))) };
      } catch {
        return { text: "{}" };
      }
    }
    return { text: "变更前后" };
  }
  if (user.includes("[提议]")) {
    const after0 = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
    if (after0.filter((m) => m.role === "tool").length === 0) return { calls: [{ id: "call_propose", name: "propose_ontology_changes", args: { changes: PROPOSAL, summary: "总预算不算已清空的活动" } }] };
    return { text: "已写进草稿，口径与动作的修改要评审通过后发布。" };
  }
  const system = msgs.filter((m) => m.role === "system" || m.role === "developer").map(textOf).join("\n");
  const draft = system.includes("DRAFT_MARK");
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const results = after.filter((m) => m.role === "tool").length;
  if (/总预算/.test(user)) return { text: draft ? "所有营销活动的总预算是 5,000 元（按口径算）" : "总预算大概 5 千" };
  if (/预算清空/.test(user)) {
    if (results === 0) return { calls: [{ id: "call_clear", name: "onto_clear_budget", args: { object: draft ? SPRING : D11 } }] };
    return { text: "已准备清空预算。" };
  }
  return { text: "现在有 2 个营销活动。" };
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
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

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-comparewalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "compare-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase } });
  let o = "";
  c.stdout.on("data", (d) => (o += d));
  c.stderr.on("data", (d) => (o += d));
  c.on("close", (status) => resolve({ status, o }));
});
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));
const { analystId } = JSON.parse(prep.o.trim().split("\n").at(-1));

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
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  let LANG = "zh";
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
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  const geometry = async (label, visible) => {
    const g = await page.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const dlg = document.querySelector('[role="dialog"]');
      const r = dlg?.getBoundingClientRect();
      const lines = [...document.querySelectorAll("[data-ontology-compare]")];
      const wide = lines.flatMap((l) => [...l.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > Math.min(vw, (l.closest('[role="dialog"]') ?? document.body).getBoundingClientRect().right) + 1)).length;
      let btn = null;
      if (sel) {
        const b = document.querySelector(sel);
        if (b) {
          b.scrollIntoView({ block: "nearest" });
          const br = b.getBoundingClientRect();
          const top = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
          btn = { bottom: br.bottom, right: br.right, covered: !!top && !b.contains(top) && !top.contains(b) };
        } else btn = { missing: true };
      }
      return { vw, vh, overflow, dialog: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null, wide, btn };
    }, visible ?? null);
    if (g.overflow) errors.push(`[${LANG} ${label}] 页面横向溢出`);
    if (g.dialog && (g.dialog.left < -1 || g.dialog.right > g.vw + 1 || g.dialog.top < -1 || g.dialog.bottom > g.vh + 1)) errors.push(`[${LANG} ${label}] 对话框超出视口 ${JSON.stringify(g.dialog)}`);
    if (g.wide) errors.push(`[${LANG} ${label}] 变更前后一行里有 ${g.wide} 个元素超出右边`);
    if (g.btn?.missing) errors.push(`[${LANG} ${label}] 找不到 ${visible}`);
    else if (g.btn && (g.btn.bottom > g.vh + 1 || g.btn.right > g.vw + 1 || g.btn.covered)) errors.push(`[${LANG} ${label}] ${visible} 看不见 ${JSON.stringify(g.btn)}`);
  };
  const allViewports = async (name, visible) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      await geometry(`${name} ${v.name}`, visible);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${String(e.message).split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };
  const hanOutsideUser = (sel) =>
    page.evaluate((sel) => {
      const bad = [];
      for (const root of document.querySelectorAll(sel)) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(n.textContent.replace(/[『“"「][^』”"」]*[』”"」]/g, "")) && !n.parentElement.closest("[data-user-content]")) bad.push(n.textContent.trim());
      }
      return bad.slice(0, 6);
    }, sel);
  const login = async () => {
    await page.goto(base);
    await page.locator('input[type="email"]').fill(EMAIL);
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
  };
  const openPublish = async () => {
    await page.goto(base + "/#/ontology/core");
    await page.reload();
    await page.waitForTimeout(1200);
    await page.locator("[data-ontology-publish]").first().click();
    await page.locator('[role="dialog"]').waitFor({ timeout: 10000 });
    await page.waitForTimeout(800);
  };

  await login();
  await step("01 准备：发布公共本体、两个营销活动、三道基准题", async () => {
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(600);
    const cur = await api("GET", "/ontology/core");
    const r = await api("PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    const p = await api("POST", "/ontology/core/publish", { expectedDraftHash: r.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    for (const [code, name, budget] of [["d11", "双 11", 5000], ["spring", "春季拉新 A", null]]) {
      const o = await api("POST", "/ontology/objects/initiative", { value: { code, name, ...(budget ? { budget } : {}) } });
      if (o.status >= 300) throw new Error("建对象失败 " + JSON.stringify(o.body));
      const oid = o.body.object?._oid ?? o.body._oid;
      if (code === "d11") D11 = oid;
      else SPRING = oid;
    }
    const b = await api("PUT", "/ontology/core/benchmark", {
      cases: [
        { input: "所有活动的总预算是多少", ontologyRefs: { types: [], metrics: ["total_budget"] } },
        { input: "把双 11 的预算清空", ontologyRefs: { types: ["initiative"], metrics: [] }, expectedAction: { action: "clear_budget", object: "双 11" } },
        { input: "现在有几个营销活动", ontologyRefs: { types: [], metrics: ["initiative_count"] } },
      ],
    });
    if (b.status >= 300) throw new Error("保存基准题失败 " + JSON.stringify(b.body));
  });

  let sessionId = "";
  await step("02 会话里 Agent 提出口径与动作的修改 → 确认 → 待处理的评审卡：正在比较", async () => {
    const coreId = (await api("GET", "/ontology/core")).body.id;
    const a = (await api("GET", `/resources/${analystId}`)).body;
    const u = await api("PUT", `/resources/${analystId}`, { kind: "agent", name: a.name, data: { ...a.data, ontology: { ids: [coreId], actions: [] } } });
    if (u.status >= 300) throw new Error("绑定本体失败 " + JSON.stringify(u.body));
    const sess = await api("POST", "/sessions", { agentId: analystId });
    sessionId = sess.body.id;
    const run = await api("POST", `/sessions/${sessionId}/runs`, { input: "[提议] 总预算不该算已经清空预算的活动" });
    if (run.status >= 300) throw new Error("运行失败 " + JSON.stringify(run.body));
    await page.goto(base + `/#/c/${sessionId}`);
    await page.locator("[data-approval]").waitFor({ timeout: 20000 });
    await page.locator("[data-approval]").getByRole("button").last().click();
    for (let i = 0; i < 60; i++) {
      const d = (await api("GET", "/ontology/core")).body.data;
      if (d.draft.metrics.find((m) => m.name === "total_budget")?.description?.includes("DRAFT_MARK")) break;
      await page.waitForTimeout(500);
    }
    await page.goto(base + "/#/ontology/core");
    await page.locator("[data-ontology-changes-pending] [data-ontology-compare]").waitFor({ timeout: 20000 });
    const line = await page.locator("[data-ontology-changes-pending] [data-ontology-compare]").innerText();
    if (!/前后对比：正在比较/.test(line)) errors.push(`[02] 评审卡一行不对：${line}`);
    await page.locator("[data-ontology-changes-pending]").scrollIntoViewIfNeeded();
    await allViewports("02-待处理-评审卡-正在比较");
  });

  await step("03 比完：评审卡同一行，点开逐题", async () => {
    // 60 秒防抖后定时任务开始 → 两个评估任务 → 判定；待处理每 10 秒刷新
    await page.locator('[data-ontology-changes-pending] [data-ontology-compare="done"]').waitFor({ timeout: 240_000 });
    const line = await page.locator("[data-ontology-changes-pending] [data-ontology-compare]").innerText();
    if (!/1 道变好 · 0 道退步 · 1 道严重退步/.test(line)) errors.push(`[03] 一行结果不对：${line}`);
    await page.locator("[data-ontology-changes-pending] [data-ontology-compare] button").first().click();
    await page.locator("[data-ontology-compare-cases]").waitFor();
    const cases = await page.locator("[data-ontology-compare-cases]").innerText();
    for (const want of ["严重退步", "变好", "把双 11 的预算清空", "改了以后准备的动作不对"]) if (!cases.includes(want)) errors.push(`[03] 逐题列表里没有「${want}」`);
    await page.locator("[data-ontology-changes-pending] [data-ontology-compare]").scrollIntoViewIfNeeded();
    await allViewports("03-待处理-评审卡-有严重退步-逐题");
  });

  await step("04 全部通过 → 发布对话框：严重退步拦下", async () => {
    const ch = await api("GET", "/ontology/core/changes");
    const ids = ch.body.groups.flatMap((g) => g.items).map((i) => i.id);
    const d = await api("POST", "/ontology/core/changes/decide", { ids, verdict: "approve" });
    if (d.status >= 300) throw new Error("通过失败 " + JSON.stringify(d.body));
    await openPublish();
    await page.locator('[data-ontology-compare="done"]').waitFor({ timeout: 20000 });
    const line = await page.locator("[data-ontology-compare]").first().innerText();
    if (!/1 道变好 · 0 道退步 · 1 道严重退步/.test(line)) errors.push(`[04] 一行结果不对：${line}`);
    const issues = await page.locator('[data-ontology-issues="err"]').innerText().catch(() => "");
    if (!/把双 11 的预算清空/.test(issues)) errors.push(`[04] 拦下的理由没写哪道题：${issues}`);
    // 「下一步：让助手看看」旁边就有「交给构建助手处理」（N9a-2，复用「还不能发布」里的按钮）
    if (!(await page.locator("[data-ontology-publish-fix]").isVisible())) errors.push("[04] 拦下时没有「交给构建助手处理」按钮");
    await allViewports("04-发布对话框-有严重退步");
    // 有退步时发布对话框里逐题直接展开（走查 12 N8），不用再点
    if (!(await page.locator("[data-ontology-compare-cases]").isVisible())) errors.push("[04] 有严重退步时发布对话框没有直接展开逐题");
    await page.locator("[data-ontology-compare-cases]").waitFor({ timeout: 5000 });
    await allViewports("05-发布对话框-逐题");
    await page.keyboard.press("Escape");
  });

  await step("05 再改一次 → 发布对话框：正在比较，发布按钮等着", async () => {
    const cur = await api("GET", "/ontology/core");
    const def = structuredClone(cur.body.data.draft);
    def.actions[0].preconditions = ["budget != null", "budget > 1"];
    const r = await api("PUT", "/ontology/core/draft", { definition: def, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("改草稿失败 " + JSON.stringify(r.body));
    await openPublish();
    const btn = await page.locator("[data-ontology-publish-confirm]").innerText();
    if (!/正在做前后对比/.test(btn)) errors.push(`[05] 发布按钮没写正在比较：${btn}`);
    if (!(await page.locator("[data-ontology-publish-confirm]").isDisabled())) errors.push("[05] 还在比较时发布按钮能点");
    await allViewports("06-发布对话框-正在比较", "[data-ontology-publish-confirm]");
    await page.keyboard.press("Escape");
    // 等这次也比完（en / ja 看结果行）
    for (let i = 0; i < 120; i++) {
      const v = await api("GET", "/ontology/core/compare");
      if (v.body?.status === "done" && v.body.fresh) break;
      await page.waitForTimeout(2000);
    }
  });

  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`06 ${lang}：发布对话框同样的一行`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.reload();
      await page.waitForTimeout(800);
      await openPublish();
      await page.locator('[data-ontology-compare="done"]').waitFor({ timeout: 20000 });
      const line = await page.locator("[data-ontology-compare]").first().innerText();
      if (lang === "en" && !/Before \/ after: 1 better · 0 worse · 1 regressed/.test(line)) errors.push(`[en] 一行结果：${line}`);
      if (lang === "ja" && !/変更前後の比較：改善 1 件 · 悪化 0 件 · 重大な劣化 1 件/.test(line)) errors.push(`[ja] 一行结果：${line}`);
      if (lang === "en") {
        const han = await hanOutsideUser("[data-ontology-compare]");
        if (han.length) errors.push(`[en] 变更前后里有汉字：${han.join(" | ")}`);
      }
      await allViewports("06-发布对话框");
    });
  }
} finally {
  await browser?.close();
  server.kill();
  model.close();
}
if (judgeCalls === 0) errors.push("[评判] 评判模型一次都没被调用");
console.log(`截图：${out}（${shots} 张，评判调用 ${judgeCalls} 次）`);
if (errors.length) {
  console.log("问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log("没有发现问题");
process.exit(0);
