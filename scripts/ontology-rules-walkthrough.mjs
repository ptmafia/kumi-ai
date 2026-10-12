// 自动规则的对话入口与界面走查（本体 P1 N7）：生产构建 + 本体走查的准备脚本 + 假模型，三种语言各走一遍并截图：
//   1. 对绑定了本体的「投放分析」说一句「预算到 4000 以上的营销活动提醒我」→ 确认卡 ontology_rule（一句话、试跑、现在符合的、来源）；
//   2. 「修改」：勾「同时请「投放分析」分析」→「修改后执行」，规则建成；
//   3. 新建一个预算 5000 的营销活动、让规则马上到点（ontology-rules-walk-due.ts），走查服务里的定时任务真实检查 → 铃铛里的通知带「看看」「静默 7 天」「不再提醒我」；
//   4. 「看看」打开自动规则的会话：页头一行「由自动规则「…」建立 · 这次 1 个：…」→「暂停这条规则」；侧栏「最近」里带「自动规则」标记；
//   5. 本体概览「管理」多一行「自动规则」（现状一句话）→ 抽屉：分组、句子、状态、本月计数；展开看运行记录与能改的数字；开关恢复；
//   6. 通知上「静默 7 天」→ 抽屉写「静默到 …」。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，检查不横向溢出、按钮看得见没被挡住；英文界面检查卡片与抽屉里没有漏翻的中文。
// 用法：npm run build && node --import tsx scripts/ontology-rules-walkthrough.mjs（环境变量：CHROME_PATH、RULES_WALK_OUT）
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { translate } from "../shared/i18n/index.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.RULES_WALK_OUT || join("/tmp/kumi-rules-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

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
  measures: [],
  metrics: [],
  actions: [],
};
const TITLE = { zh: "大预算活动", en: "Big-budget initiatives", ja: "大型予算の施策" };

// ---- 假模型：「[规则]」开头的话调 create_rule；之后回一句话；自动规则请它分析时也回一句话 ----
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const results = after.filter((m) => m.role === "tool").length;
  const m = /^\[规则:(zh|en|ja)\]/.exec(user);
  if (m && results === 0 && (j.tools ?? []).some((t) => t.function?.name === "create_rule"))
    return { calls: [{ id: "call_rule", name: "create_rule", args: { title: TITLE[m[1]], when: { type: "initiative", where: "budget >= 4000" }, then: [{ notify: ["creator"] }] } }] };
  if (m) return { text: "OK." };
  return { text: "1. Budget is above the line. 2. Check pacing." };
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-ruleswalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "rules-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const runScript = (file, extra) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", "tsx", file], { env: { ...env, ...extra } });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.stderr.on("data", (d) => (o += d));
    c.on("close", (status) => resolve({ status, o }));
  });
const prep = await runScript("scripts/ontology-walk-setup.ts", { WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase });
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));
const { workspaceId, analystId } = JSON.parse(prep.o.trim().split("\n").at(-1));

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
let LANG = "zh";
const T = (s, p) => translate(LANG, s, p);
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
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "", "x-locale": localStorage.getItem("kumi-locale") || "zh" }, body: body === undefined ? undefined : JSON.stringify(body) });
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
      const boxes = [...document.querySelectorAll("[data-ontology-rule-preview], [data-rules-drawer], [data-automation-line], [data-rule-notice-actions], [data-ontology-rules]")];
      const wide = boxes.flatMap((l) => [...l.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > Math.min(vw, l.getBoundingClientRect().right) + 1 && !e.closest("[class*=overflow-auto], [class*=overflow-y-auto]"))).length;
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
      return { vw, vh, overflow, wide, btn };
    }, visible ?? null);
    if (g.overflow) errors.push(`[${label}] 页面横向溢出`);
    if (g.wide) errors.push(`[${label}] 有 ${g.wide} 个元素超出右边`);
    if (g.btn?.missing) errors.push(`[${label}] 找不到 ${visible}`);
    else if (g.btn && (g.btn.bottom > g.vh + 1 || g.btn.right > g.vw + 1 || g.btn.covered)) errors.push(`[${label}] ${visible} 看不见 ${JSON.stringify(g.btn)}`);
  };
  const allViewports = async (name, visible, before) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (before) await before();
      await geometry(`${LANG} ${name} ${v.name}`, visible);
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
  /** 英文界面：卡片、抽屉里不该有中文（用户写的内容除外） */
  const hanOutsideUser = (sel) =>
    page.evaluate((sel) => {
      const bad = [];
      for (const root of document.querySelectorAll(sel)) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(n.textContent) && !n.parentElement.closest("[data-user-content]")) bad.push(n.textContent.trim());
      }
      return bad.slice(0, 6);
    }, sel);

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  await step("00 准备：发布公共本体、两个营销活动、给「投放分析」绑定本体", async () => {
    const cur = await api("GET", "/ontology/core");
    const r = await api("PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    const p = await api("POST", "/ontology/core/publish", { expectedDraftHash: r.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    for (const v of [{ code: "d11", name: "双 11 大促", budget: 5000 }, { code: "d12", name: "双 12 年终", budget: 3000 }]) {
      const o = await api("POST", "/ontology/objects/initiative", { value: v });
      if (o.status >= 300) throw new Error("建对象失败 " + JSON.stringify(o.body));
    }
    const coreId = (await api("GET", "/ontology/core")).body.id;
    const a = (await api("GET", `/resources/${analystId}`)).body;
    const u = await api("PUT", `/resources/${analystId}`, { kind: "agent", name: a.name, data: { ...a.data, ontology: { ids: [coreId], actions: [] } } });
    if (u.status >= 300) throw new Error("绑定失败 " + JSON.stringify(u.body));
  });

  for (const lang of ["zh", "en", "ja"]) {
    LANG = lang;
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    let sessionId = "";
    let ruleId = "";
    let notice = null;

    await step("01 说一句话 → 自动规则的确认卡", async () => {
      const s = await api("POST", "/sessions", { agentId: analystId });
      sessionId = s.body.id;
      const run = await api("POST", `/sessions/${sessionId}/runs`, { input: `[规则:${lang}] 预算到 4000 以上的营销活动提醒我` });
      if (run.status >= 300) throw new Error("运行失败 " + JSON.stringify(run.body));
      await page.goto(base + `/#/c/${sessionId}`);
      await page.reload();
      await page.locator("[data-approval] [data-ontology-rule-preview]").waitFor({ timeout: 20000 });
      const text = await page.locator("[data-approval]").innerText();
      for (const sel of ["[data-rule-sentence]", "[data-rule-backtest]", "[data-rule-current]"]) if (!(await page.locator(`[data-approval] ${sel}`).count())) errors.push(`[${lang} 01] 确认卡里没有 ${sel}`);
      if (!text.includes(T("读 Kumi 里的数据，不调用广告平台"))) errors.push(`[${lang} 01] 确认卡没写数据来源`);
      if (lang === "en") {
        const han = await hanOutsideUser("[data-approval] [data-ontology-rule-preview]");
        if (han.length) errors.push(`[en 01] 确认卡里有中文：${han.join(" | ")}`);
      }
      await allViewports("01-确认卡", "[data-approval] .sticky button:last-child");
    });

    await step("02 修改：同时请 Agent 分析 → 修改后执行", async () => {
      await page.locator("[data-approval] button[aria-pressed]").first().click();
      await page.locator("[data-approval] [data-rule-editor]").waitFor();
      await page.locator('[data-approval] [data-rule-editor] button[role="checkbox"]').first().click();
      await allViewports("02-确认卡-修改", "[data-approval] .sticky button:last-child");
      await page.locator("[data-approval] .sticky button:last-child").click();
      await page.locator("[data-approval]").waitFor({ state: "detached", timeout: 20000 });
      const ov = await api("GET", "/ontology/core/rules");
      const r = (ov.body?.rules ?? []).find((x) => x.title === TITLE[lang]);
      if (!r) throw new Error("规则没建成 " + JSON.stringify(ov.body).slice(0, 300));
      ruleId = r.id;
      await allViewports("03-建好之后的会话");
    });

    await step("03 到点检查 → 铃铛里的通知与按钮", async () => {
      const o = await api("POST", "/ontology/objects/initiative", { value: { code: `n_${lang}`, name: { zh: "新品首发", en: "New launch", ja: "新商品ローンチ" }[lang], budget: 5000 } });
      if (o.status >= 300) throw new Error("建对象失败 " + JSON.stringify(o.body));
      const due = await runScript("scripts/ontology-rules-walk-due.ts", { WALK_WORKSPACE: workspaceId, WALK_RULE: ruleId });
      if (due.status !== 0) throw new Error("让规则到点失败：" + due.o.slice(-1000));
      for (let i = 0; i < 90 && !notice?.data?.sessionId; i++) {
        const list = (await api("GET", "/notifications")).body;
        notice = (list?.items ?? list ?? []).find?.((n) => n.kind === "ontology_rule" && n.data?.ruleId === ruleId) ?? null;
        if (!notice?.data?.sessionId) await page.waitForTimeout(1000);
      }
      if (!notice) throw new Error("没有收到提醒");
      if (!notice.data.sessionId) errors.push(`[${lang} 03] 通知没有会话链接（请 Agent 分析没跑）`);
      await page.goto(base + "/#/");
      await page.reload();
      await page.waitForTimeout(800);
      const openBell = async () => {
        await page.locator(`button[aria-label^="${T("通知")}"]:visible`).first().click();
        await page.locator("[data-rule-notice-actions]").first().waitFor({ timeout: 10000 });
      };
      await allViewports("04-铃铛-通知按钮", "[data-rule-notice-actions] button:last-child", async () => {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
        await openBell();
      });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      await openBell();
      if (lang === "en") {
        const han = await hanOutsideUser("[data-rule-notice-actions]");
        if (han.length) errors.push(`[en 03] 通知按钮里有中文：${han.join(" | ")}`);
      }
    });

    await step("04 看看 → 自动规则的会话：页头一行与「暂停这条规则」；侧栏标记", async () => {
      await page.locator('[data-rule-notice-actions] [data-rule-notice-action="open"]:visible').first().click();
      await page.locator("[data-automation-line]").waitFor({ timeout: 15000 });
      const line = await page.locator("[data-automation-line]").innerText();
      if (!line.includes(TITLE[lang])) errors.push(`[${lang} 04] 页头没写规则名：${line}`);
      if (!(await page.locator("[data-session-automation]").count())) errors.push(`[${lang} 04] 侧栏「最近」没有「自动规则」标记`);
      await allViewports("05-自动规则会话-页头", "[data-automation-pause]");
      await page.locator("[data-automation-pause]").click();
      await page.waitForTimeout(800);
      const st = (await api("GET", "/ontology/core/rules")).body.rules.find((x) => x.id === ruleId)?.status;
      if (st !== "paused") errors.push(`[${lang} 04] 页头暂停后状态是 ${st}`);
      await allViewports("06-自动规则会话-已暂停");
    });

    await step("05 概览「管理」的「自动规则」一行 → 抽屉（分组、运行记录、数字）→ 开关恢复", async () => {
      await page.goto(base + "/#/ontology/core");
      await page.locator("[data-ontology-rules]").waitFor({ timeout: 15000 });
      await page.locator("[data-ontology-rules]").scrollIntoViewIfNeeded();
      // 上一步在会话页头「暂停这条规则」的提示（右下角）几秒内自己收掉，收掉之前会盖住这一行的「查看」——等它收了再量（不该一直留着）
      await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 8000 }).catch(() => errors.push(`[${lang} 05] 提示 8 秒还没收`));
      await allViewports("07-概览-自动规则一行", "[data-ontology-rules-open]");
      await page.locator("[data-ontology-rules-open]").click();
      await page.locator("[data-rules-drawer]").waitFor();
      await page.locator(`[data-rule="${ruleId}"] button[aria-expanded]`).first().click();
      await page.locator(`[data-rule="${ruleId}"] [data-rule-runs] li`).first().waitFor({ timeout: 10000 });
      if (lang === "en") {
        const han = await hanOutsideUser("[data-rules-drawer]");
        if (han.length) errors.push(`[en 05] 抽屉里有中文：${han.join(" | ")}`);
      }
      await allViewports("08-抽屉-展开运行记录", `[data-rule="${ruleId}"] [data-rule-toggle]`);
      await page.locator(`[data-rule="${ruleId}"] [data-rule-toggle]`).click();
      await page.waitForTimeout(800);
      const st = (await api("GET", "/ontology/core/rules")).body.rules.find((x) => x.id === ruleId)?.status;
      if (st !== "active") errors.push(`[${lang} 05] 开关恢复后状态是 ${st}`);
      await page.keyboard.press("Escape");
    });

    await step("06 通知上「静默 7 天」→ 抽屉写静默到", async () => {
      await page.locator(`button[aria-label^="${T("通知")}"]:visible`).first().click();
      await page.locator('[data-rule-notice-action="snooze"]:visible').first().waitFor({ timeout: 10000 });
      await page.locator('[data-rule-notice-action="snooze"]:visible').first().click();
      await page.waitForTimeout(800);
      await page.keyboard.press("Escape");
      const st = (await api("GET", "/ontology/core/rules")).body.rules.find((x) => x.id === ruleId)?.status;
      if (st !== "snoozed") errors.push(`[${lang} 06] 通知静默后状态是 ${st}`);
      await page.goto(base + `/#/ontology/core?rules=${ruleId}`);
      await page.locator(`[data-rules-drawer] [data-rule="${ruleId}"]`).waitFor({ timeout: 15000 });
      await allViewports("09-抽屉-通知静默之后");
      await page.keyboard.press("Escape");
    });
  }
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
