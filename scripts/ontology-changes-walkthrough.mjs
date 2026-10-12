// 本体变更清单走查（计划 M2-5）：生产构建 + 本体走查的准备脚本（ontology-walk-setup.ts）+ 假模型，在真实界面上走一遍并截图：
//   1. 发布一个只有团队维护类型的小公共本体；本体构建助手（换成假模型）提交变更集：口径 1 条（必须评审）、属性 2 条（会自动应用）、设置 1 条；
//   2. 会话里的确认卡「本体变更清单」：分组、前后对比、依据、标记；「修改」后改名称、取消勾选一条 →「修改后执行」；
//   3. 结果卡（已自动应用、必须评审）；工作空间里只有所有者自己能发布：卡片上不给「发起评审」（走查 9 严重 5，请用户在「待处理」里直接通过）；
//   4. 本体概览「待处理」（拦发布的口径、发起评审、直接通过、撤回）；总览公共本体卡「待处理 1 项」；
//   5. en / ja：结果卡与「待处理」，英文里除用户内容外没有汉字。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，检查不横向溢出、对话框在视口里、卡片的按钮看得见。
// 用法：npm run build && node --import tsx scripts/ontology-changes-walkthrough.mjs（环境变量：CHROME_PATH、CHANGES_WALK_OUT）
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
const out = process.env.CHANGES_WALK_OUT || join("/tmp/kumi-changes-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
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
  measures: [{ name: "budget_sum", on: "initiative", agg: "sum", property: "budget", title: "预算合计" }],
  metrics: [{ name: "budget_total", title: "预算合计", description: "所有营销活动的预算加起来", type: "simple", measure: "budget_sum", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" }],
  actions: [],
};
const CHANGES = [
  { op: "update", kind: "metric", name: "budget_total", value: { ...core.metrics[0], title: "预算合计（按周报）", description: "和周报「预算」列一致：所有营销活动的预算加起来，含追加预算" }, reason: "周报里的预算含追加预算", evidence: { reportColumn: "预算", preview: "¥1,102,000", profile: "上传的周报" } },
  { op: "add", kind: "property", type: "initiative", name: "channel", value: { name: "channel", title: "主推渠道", type: "text", description: "这次活动主要在哪个渠道投放，例如 Meta" }, reason: "周报按渠道拆", evidence: { reportColumn: "渠道", coverage: 0.92 } },
  { op: "add", kind: "property", type: "initiative", name: "owner_team", value: { name: "owner_team", title: "负责小组", type: "text", description: "负责这次活动的小组" } },
  { op: "update", kind: "setting", name: "timezone", value: "Asia/Shanghai" },
];

// ---- 假模型：用户说「[变更]」时提交变更集 ----
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const results = after.filter((m) => m.role === "tool").length;
  if (!(j.tools ?? []).length) return { text: "按周报改预算口径" };
  if (user.includes("[变更]")) {
    if (results === 0) return { calls: [{ id: "call_save", name: "save_ontology", args: { summary: "按周报改预算口径，加主推渠道和负责小组", changes: CHANGES } }] };
    return { text: "已写进草稿：主推渠道已自动应用；预算口径必须评审，请在本体页「待处理」里通过。" };
  }
  return { text: "好的。" };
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-changeswalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "changes-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase } });
  let o = "";
  c.stdout.on("data", (d) => (o += d));
  c.stderr.on("data", (d) => (o += d));
  c.on("close", (status) => resolve({ status, o }));
});
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));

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
  /** 几何：不横向溢出；对话框在视口里；清单里没有元素超出右边；selector 指定的按钮在视口里（滚到它之后） */
  const geometry = async (label, visible) => {
    const g = await page.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const dlg = document.querySelector('[role="dialog"]');
      const r = dlg?.getBoundingClientRect();
      const lists = [...document.querySelectorAll("[data-ontology-changes]")];
      const wide = lists.flatMap((l) => [...l.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > Math.min(vw, l.getBoundingClientRect().right) + 1 && !e.closest("[class*=overflow-auto]"))).length;
      let btn = null;
      if (sel) {
        const b = document.querySelector(sel);
        if (b) {
          b.scrollIntoView({ block: "nearest" });
          const br = b.getBoundingClientRect();
          // 被上层盖住的不算看得见
          const top = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
          btn = { bottom: br.bottom, right: br.right, covered: !!top && !b.contains(top) && !top.contains(b) };
        } else btn = { missing: true };
      }
      return { vw, vh, overflow, dialog: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null, wide, btn };
    }, visible ?? null);
    if (g.overflow) errors.push(`[${LANG} ${label}] 页面横向溢出`);
    if (g.dialog && (g.dialog.left < -1 || g.dialog.right > g.vw + 1 || g.dialog.top < -1 || g.dialog.bottom > g.vh + 1)) errors.push(`[${LANG} ${label}] 对话框超出视口 ${JSON.stringify(g.dialog)}`);
    if (g.wide) errors.push(`[${LANG} ${label}] 清单里有 ${g.wide} 个元素超出右边`);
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
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(n.textContent.replace(/[“"][^”"]*[”"]/g, "")) && !n.parentElement.closest("[data-user-content], h3")) bad.push(n.textContent.trim());
      }
      return bad.slice(0, 6);
    }, sel);
  // 卡片标题里的本体名（「公共本体」是新工作空间按创建时的语言起的名字）是用户内容，不算漏翻

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  let sessionId = "";
  await step("01 准备：发布公共本体、构建助手用假模型", async () => {
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(600);
    const cur = await api("GET", "/ontology/core");
    const r = await api("PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    const p = await api("POST", "/ontology/core/publish", { expectedDraftHash: r.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    const { agentId } = (await api("POST", "/ontology/assistant", {})).body;
    const a = (await api("GET", `/resources/${agentId}`)).body;
    const pr = (await api("GET", "/bootstrap")).body.resources.find((x) => x.kind === "provider");
    const u = await api("PUT", `/resources/${agentId}`, { kind: "agent", name: a.name, data: { ...a.data, providerId: pr.id, model: "fake-ontology" } });
    if (u.status >= 300) throw new Error("改助手模型失败 " + JSON.stringify(u.body));
    const s = await api("POST", "/sessions", { agentId });
    sessionId = s.body.id;
    const run = await api("POST", `/sessions/${sessionId}/runs`, { input: "[变更] 按周报把预算口径改一下，再加主推渠道和负责小组" });
    if (run.status >= 300) throw new Error("运行失败 " + JSON.stringify(run.body));
  });

  await step("02 确认卡：本体变更清单", async () => {
    await page.goto(base + `/#/c/${sessionId}`);
    await page.locator("[data-approval] [data-ontology-changes]").waitFor({ timeout: 20000 });
    const text = await page.locator("[data-approval]").innerText();
    for (const want of ["必须评审", "确认后直接生效", "预算合计（按周报）", "理由", "周报列", "口径", "结构", "设置"]) if (!text.includes(want)) errors.push(`[02] 确认卡里没有「${want}」`);
    await allViewports("02-确认卡-本体变更清单", "[data-approval] .sticky button:last-child");
    await page.locator("[data-approval]").getByRole("button", { name: "修改", exact: true }).click();
    await page.locator("[data-approval] [data-ontology-changes] input").first().waitFor();
    await page.locator("[data-approval] [data-ontology-changes] input").first().fill("预算合计（含追加预算）");
    await page.locator('[data-approval] [data-change-item] button[role="checkbox"]').nth(2).click();
    if (!(await page.locator("[data-approval] [data-skipped]").count())) errors.push("[02] 取消勾选后没有划掉");
    await allViewports("03-确认卡-修改与取消勾选", "[data-approval] .sticky button:last-child");
    await page.locator("[data-approval]").getByRole("button", { name: "修改后执行" }).click();
  });

  await step("03 结果卡：只有自己能发布时不给发起评审", async () => {
    await page.locator('[data-card="ontology_changes"]').waitFor({ timeout: 20000 });
    const text = await page.locator('[data-card="ontology_changes"]').innerText();
    if (!text.includes("已自动应用")) errors.push("[03] 结果卡没有「已自动应用」");
    if (!text.includes("预算合计（含追加预算）")) errors.push("[03] 结果卡没有改过的名称");
    if (await page.locator('[data-card="ontology_changes"] [data-change-item]').filter({ hasText: "负责小组" }).count()) errors.push("[03] 取消勾选的条目还在");
    await allViewports("04-结果卡", '[data-card="ontology_changes"] button');
    // 能发布的只有所有者自己：评审找不到别人看，卡片上不给「发起评审」（发起评审对话框由概览「待处理」那一步覆盖）
    if (await page.locator('[data-card="ontology_changes"]').getByRole("button", { name: "发起评审" }).count()) errors.push("[03] 只有自己能发布时卡片上不该有「发起评审」");
  });

  await step("04 本体概览「待处理」与总览公共本体卡", async () => {
    await page.goto(base + "/#/ontology/core");
    await page.locator("[data-ontology-changes-pending]").waitFor({ timeout: 15000 });
    const text = await page.locator("[data-ontology-changes-pending]").innerText();
    if (!/待处理 · 1 项/.test(text)) errors.push(`[04] 待处理数不对：${text.slice(0, 80)}`);
    await page.locator("[data-ontology-changes-pending]").scrollIntoViewIfNeeded();
    await allViewports("06-概览待处理", "[data-ontology-start-review]");
    await page.locator("[data-ontology-start-review]").click();
    await page.getByRole("dialog").waitFor();
    await allViewports("07-概览发起评审对话框");
    await page.keyboard.press("Escape");
    await page.goto(base + "/#/ontology");
    await page.locator("[data-ontology-core-pending]").waitFor({ timeout: 10000 });
    await allViewports("08-总览公共本体卡待处理");
  });

  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 结果卡与待处理`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.goto(base + `/#/c/${sessionId}`);
      await page.reload();
      await page.locator('[data-card="ontology_changes"]').waitFor({ timeout: 20000 });
      if (lang === "en") {
        const han = await hanOutsideUser('[data-card="ontology_changes"]');
        if (han.length) errors.push(`[en] 结果卡里有汉字：${han.join(" | ")}`);
      }
      await allViewports("09-结果卡", '[data-card="ontology_changes"] button');
      await page.goto(base + "/#/ontology/core");
      await page.locator("[data-ontology-changes-pending]").waitFor({ timeout: 15000 });
      if (lang === "en") {
        const han = await hanOutsideUser("[data-ontology-changes-pending]");
        if (han.length) errors.push(`[en] 待处理里有汉字：${han.join(" | ")}`);
      }
      await page.locator("[data-ontology-changes-pending]").scrollIntoViewIfNeeded();
      await allViewports("10-概览待处理", "[data-ontology-start-review]");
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
