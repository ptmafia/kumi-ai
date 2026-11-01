// 自动规则的响应走查（本体 P1 N6）：生产构建 + 本体走查的准备脚本 + 假模型，在真实界面上走一遍并截图：
//   1. 发布一个小公共本体：营销活动（预算、状态）+ 动作「调整预算」「暂停营销活动」（可在自动规则里自动执行，反向动作是「恢复营销活动」）；两个营销活动；
//   2. 建两条规则（ontology-rule-respond-walk-rules.ts，直接调服务层；对话入口是 N7）：大预算的「先加预算」（准备动作）、「自动暂停」（自动执行）；
//      走查服务里的定时任务真实检查、响应；
//   3. 铃铛：通知写这次做了什么，点开去自动规则的会话；
//   4. 准备动作的会话：自动规则的说明 + 两张确认卡（写过期时间、没有「以后自动允许」）→ 允许执行一张 → 写回「已执行」、预算已改；
//   5. 自动执行的会话：说明 + 每个对象的「撤回」→ 撤回 → 出现反向动作的确认卡（不直接执行）；
//   6. 试运行（设计 2026-11-01）：「自动加预算」的会话写「试运行，本来会自动执行」、确认卡等人；自动规则抽屉里「试运行中」+「开始自动执行」→ 确认框 → 开始后不再是试运行。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，检查不横向溢出、按钮看得见、没被挡住。
// 用法：npm run build && node --import tsx scripts/ontology-rule-respond-walkthrough.mjs（环境变量：CHROME_PATH、RULE_WALK_OUT）
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.RULE_WALK_OUT || join("/tmp/kumi-rule-respond-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const core = {
  types: [
    {
      name: "initiative", title: "营销活动", description: "团队策划的一次营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier", description: "活动编号" },
        { name: "name", title: "名称", type: "text", required: true, description: "活动名称" },
        { name: "budget", title: "预算", type: "currency", currency: "CNY", description: "这次活动批下来的预算" },
        { name: "status", title: "状态", type: "single_select", options: [{ value: "active", label: "进行中" }, { value: "paused", label: "已暂停" }], description: "活动在不在跑" },
      ],
    },
  ],
  links: [],
  constraints: [],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [
    {
      name: "set_budget", title: "调整预算", on: "initiative", kind: "internal", op: "update", description: "改一次营销活动的预算",
      parameters: { type: "object", properties: { amount: { type: "number", title: "新预算", minimum: 1, maximum: 1000000 } }, required: ["amount"] },
      effects: [{ set: { budget: "{{params.amount}}" } }],
      inverse: "set_budget", automatable: true,
    },
    {
      name: "pause_initiative", title: "暂停营销活动", on: "initiative", kind: "internal", op: "update", description: "先停下这个营销活动",
      parameters: { type: "object", properties: {} }, preconditions: ["status != 'paused'"], effects: [{ set: { status: "'paused'" } }], inverse: "resume_initiative", automatable: true,
    },
    {
      name: "resume_initiative", title: "恢复营销活动", on: "initiative", kind: "internal", op: "update", description: "恢复一个暂停的营销活动",
      parameters: { type: "object", properties: {} }, preconditions: ["status == 'paused'"], effects: [{ set: { status: "'active'" } }], inverse: "pause_initiative",
    },
  ],
};

// 假模型：这条走查里不请 Agent 分析，只回一句话
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    chunk({ content: "好的。" });
    chunk({}, "stop");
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-rulewalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "rule-walk-pass-1";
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
const { workspaceId, userId } = JSON.parse(prep.o.trim().split("\n").at(-1));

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
  const geometry = async (label, visible) => {
    const g = await page.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const boxes = [...document.querySelectorAll("[data-rule-note], [data-approval]")];
      const wide = boxes.flatMap((l) => [...l.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > Math.min(vw, l.getBoundingClientRect().right) + 1 && !e.closest("[class*=overflow-auto]"))).length;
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
    if (g.wide) errors.push(`[${label}] 说明或确认卡里有 ${g.wide} 个元素超出右边`);
    if (g.btn?.missing) errors.push(`[${label}] 找不到 ${visible}`);
    else if (g.btn && (g.btn.bottom > g.vh + 1 || g.btn.right > g.vw + 1 || g.btn.covered)) errors.push(`[${label}] ${visible} 看不见 ${JSON.stringify(g.btn)}`);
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
      errors.push(`[${name}] ${String(e.message).split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  let notes = [];
  let ruleIds = {};
  await step("01 准备：发布公共本体、两个营销活动、两条规则；等定时任务检查", async () => {
    const cur = await api("GET", "/ontology/core");
    const r = await api("PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    const p = await api("POST", "/ontology/core/publish", { expectedDraftHash: r.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    for (const v of [{ code: "d11", name: "双 11 大促", budget: 5000, status: "active" }, { code: "d12", name: "双 12 年终", budget: 4500, status: "active" }]) {
      const o = await api("POST", "/ontology/objects/initiative", { value: v });
      if (o.status >= 300) throw new Error("建对象失败 " + JSON.stringify(o.body));
    }
    const rules = await runScript("scripts/ontology-rule-respond-walk-rules.ts", { WALK_WORKSPACE: workspaceId, WALK_USER: userId });
    if (rules.status !== 0) throw new Error("建规则失败：" + rules.o.slice(-1500));
    ruleIds = JSON.parse(rules.o.trim().split("\n").at(-1));
    for (let i = 0; i < 90; i++) {
      notes = ((await api("GET", "/notifications")).body?.items ?? (await api("GET", "/notifications")).body ?? []).filter?.((x) => x.kind === "ontology_rule") ?? [];
      if (notes.length >= 3) break;
      await page.waitForTimeout(1000);
    }
    if (notes.length < 3) throw new Error("定时任务没有触发三条规则：" + JSON.stringify(notes).slice(0, 300));
  });

  await step("02 铃铛：通知写这次做了什么", async () => {
    await page.goto(base + "/#/");
    await page.waitForTimeout(800);
    await page.locator('button[aria-label^="通知"]').first().click();
    await page.getByText("去确认").first().waitFor({ timeout: 10000 });
    const text = await page.locator('ul[aria-label="通知"]').innerText();
    for (const want of ["准备了 2 个「调整预算」，去确认", "已自动执行 2 个「暂停营销活动」"]) if (!text.includes(want)) errors.push(`[02] 通知里没有「${want}」：${text.slice(0, 200)}`);
    await allViewports("02-铃铛");
    await page.keyboard.press("Escape");
  });

  const sessionOf = (title) => notes.find((n) => n.data?.title === title)?.data?.sessionId;
  await step("03 准备动作的会话：说明 + 两张确认卡（写过期时间、没有「以后自动允许」）", async () => {
    const sid = sessionOf("大预算活动先加预算");
    if (!sid) throw new Error("通知里没有会话链接");
    await page.goto(base + `/#/c/${sid}`);
    await page.locator("[data-rule-note]").first().waitFor({ timeout: 15000 });
    await page.locator("[data-approval]").first().waitFor({ timeout: 15000 });
    if ((await page.locator("[data-approval]").count()) !== 2) errors.push(`[03] 确认卡不是 2 张`);
    const card = await page.locator("[data-approval]").first().innerText();
    if (!card.includes("前没处理会过期，不执行")) errors.push("[03] 确认卡没写过期时间");
    if (card.includes("以后自动允许")) errors.push("[03] 挂起的确认不该有「以后自动允许」");
    await allViewports("03-准备动作的会话", "[data-approval] button:last-child");
    await page.locator("[data-approval]").first().getByRole("button", { name: "允许执行" }).click();
    await page.getByText(/已执行：调整预算/).waitFor({ timeout: 15000 });
    await allViewports("04-允许执行之后");
    const rows = (await api("GET", "/ontology/objects/initiative")).body.rows ?? [];
    if (!rows.some((x) => x.budget === 6000)) errors.push(`[03] 预算没改成 6000：${JSON.stringify(rows.map((x) => [x.name, x.budget]))}`);
  });

  await step("05 自动执行的会话：说明 + 撤回 → 反向动作的确认卡", async () => {
    const sid = sessionOf("大预算活动自动暂停");
    if (!sid) throw new Error("通知里没有会话链接");
    await page.goto(base + `/#/c/${sid}`);
    await page.locator("[data-rule-undo]").first().waitFor({ timeout: 15000 });
    const note = await page.locator("[data-rule-note]").first().innerText();
    if (!note.includes("已自动执行")) errors.push("[05] 说明里没有「已自动执行」");
    await allViewports("05-自动执行的会话", "[data-rule-undo]");
    await page.locator("[data-rule-undo]").first().click();
    await page.locator("[data-approval]").first().waitFor({ timeout: 15000 });
    const card = await page.locator("[data-approval]").first().innerText();
    if (!card.includes("恢复营销活动")) errors.push("[05] 撤回的确认卡不是「恢复营销活动」");
    const rows = (await api("GET", "/ontology/objects/initiative")).body.rows ?? [];
    if (rows.some((x) => x.status !== "paused")) errors.push("[05] 撤回不该直接执行");
    await allViewports("06-撤回的确认卡", "[data-approval] button:last-child");
  });

  await step("07 试运行的会话：说明写「试运行，本来会自动执行」，确认卡等人、预算没被直接改", async () => {
    const sid = sessionOf("大预算活动自动加预算");
    if (!sid) throw new Error("通知里没有会话链接");
    await page.goto(base + `/#/c/${sid}`);
    await page.locator("[data-rule-note]").first().waitFor({ timeout: 15000 });
    await page.locator("[data-approval]").first().waitFor({ timeout: 15000 });
    const note = await page.locator("[data-rule-note]").first().innerText();
    if (!note.includes("试运行：本来会自动执行 2 个")) errors.push(`[07] 说明里没有「试运行：本来会自动执行 2 个」：${note.slice(0, 200)}`);
    const rows = (await api("GET", "/ontology/objects/initiative")).body.rows ?? [];
    if (rows.some((x) => x.budget === 5500)) errors.push("[07] 试运行不该直接改预算");
    await allViewports("07-试运行的会话", "[data-approval] button:last-child");
  });

  await step("08 自动规则抽屉：试运行中 +「开始自动执行」→ 确认框 → 开始后不再是试运行", async () => {
    await page.goto(base + `/#/ontology/core?rules=${ruleIds.trial}`);
    const row = page.locator(`[data-rule="${ruleIds.trial}"]`);
    await row.waitFor({ timeout: 15000 });
    const text = await row.innerText();
    if (!text.includes("试运行中")) errors.push(`[08] 状态不是「试运行中」：${text.slice(0, 200)}`);
    if (!/本来会自动执行 2 次/.test(text)) errors.push(`[08] 没写「本来会自动执行 2 次」：${text.slice(0, 300)}`);
    if (!text.includes("试运行中：先准备好等你确认")) errors.push("[08] 规则句子没写试运行");
    await allViewports("08-抽屉里的试运行", `[data-rule="${ruleIds.trial}"] [data-rule-start-auto]`);
    await row.locator("[data-rule-start-auto]").click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ timeout: 5000 });
    const d = await dialog.innerText();
    if (!/每次最多 5 个、每天最多 10 次/.test(d)) errors.push(`[08] 确认框没写清上限：${d.slice(0, 200)}`);
    await allViewports("09-开始自动执行的确认框", '[role="alertdialog"] button:last-child');
    await dialog.getByRole("button", { name: "开始自动执行" }).click();
    await page.getByText("已开始自动执行").first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    const after = await row.innerText();
    if (after.includes("试运行中") || (await row.locator("[data-rule-start-auto]").count())) errors.push(`[08] 开始后还显示试运行：${after.slice(0, 200)}`);
    if (!after.includes("每次最多 5 个")) errors.push("[08] 开始后规则句子没换成自动执行的上限");
    await allViewports("10-开始自动执行之后");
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
