// 评审记录走查（方案 A：「待处理」入口不消失，评审可追溯）：生产构建 + 本体走查的准备脚本（ontology-walk-setup.ts）+ 假模型，随机端口。
//   1. 发布一个小公共本体：概览「待处理」空着也显示一行说明（从来没评审过：不给「查看评审记录」）；
//   2. Kumi 搭建模式提交口径改动 → 所有者在确认卡上「允许执行」（确认即评审通过）；
//   3. 概览「待处理」：换成「已记为评审通过」那句 +「查看评审记录」；键盘 Tab 到按钮、回车打开抽屉，抽屉里写谁、何时、在确认卡上确认、
//      改了什么、还没发布、打开确认时的会话；Esc 关上后焦点回到按钮；
//   4. 发布后：评审记录写「在 v2 发布」，版本历史里 v2 一行写「所有者 在确认卡上确认了 1 项改动」；
//   5. 场景本体的概览也有这一行（没有记录的那句）；
//   6. en / ja：同样的空状态与抽屉，英文里除用户内容外没有汉字。
// 每一步在 1280×800 与 420 宽截图并量几何：不横向溢出、抽屉在视口里、抽屉里的内容不超出右边、空状态的标题 / 说明 / 按钮不重叠。
// 用法：npm run build && node --import tsx scripts/ontology-review-history-walkthrough.mjs（环境变量：CHROME_PATH、REVIEW_LOG_WALK_OUT）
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
const out = process.env.REVIEW_LOG_WALK_OUT || join("/tmp/kumi-review-log-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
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
const CHANGES = [{ op: "update", kind: "metric", name: "budget_total", value: { ...core.metrics[0], title: "预算合计（按周报）", description: "和周报「预算」列一致：所有营销活动的预算加起来，含追加预算" }, reason: "周报里的预算含追加预算", evidence: { reportColumn: "预算" } }];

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
    if (results === 0) return { calls: [{ id: "call_save", name: "save_ontology", args: { summary: "按周报改预算口径", changes: CHANGES } }] };
    return { text: "已写进草稿，预算口径已记为评审通过，可以发布了。" };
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-reviewlogwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "review-log-walk-pass-1";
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
  { name: "1280", width: 1280, height: 800 },
  { name: "420", width: 420, height: 860 },
];
const errors = [];
const measures = [];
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
  /** 几何：页面不横向溢出；空状态一行里标题 / 说明 / 按钮互不重叠、都在视口里；抽屉在视口里，抽屉里的记录不超出抽屉右边 */
  const geometry = async (label) => {
    const g = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = (e) => {
        const r = e.getBoundingClientRect();
        return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
      };
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const empty = document.querySelector("[data-ontology-changes-empty]");
      let row = null;
      if (empty) {
        const parts = [empty.querySelector("h2"), empty.querySelector("p"), empty.querySelector("button")].filter(Boolean).map(rect);
        const hit = (a, b) => a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
        const overlap = parts.some((a, i) => parts.some((b, j) => i < j && hit(a, b)));
        const box = rect(empty);
        const outside = parts.some((p) => p.l < box.l - 1 || p.r > box.r + 1);
        row = { box, parts, overlap, outside };
      }
      const dlg = document.querySelector('[role="dialog"]');
      let drawer = null;
      if (dlg) {
        const d = rect(dlg);
        const wide = [...dlg.querySelectorAll("[data-ontology-review-entry] *, [data-ontology-version-reviews] *")].filter((e) => e.getBoundingClientRect().right > d.r + 1).length;
        drawer = { ...d, wide, inView: d.l >= -1 && d.r <= vw + 1 && d.t >= -1 && d.b <= vh + 1 };
      }
      return { vw, vh, overflow, row, drawer };
    });
    measures.push({ lang: LANG, label, ...g });
    if (g.overflow) errors.push(`[${LANG} ${label}] 页面横向溢出`);
    if (g.row?.overlap) errors.push(`[${LANG} ${label}] 空状态里标题 / 说明 / 按钮重叠 ${JSON.stringify(g.row.parts)}`);
    if (g.row?.outside) errors.push(`[${LANG} ${label}] 空状态里的内容超出边框`);
    if (g.drawer && !g.drawer.inView) errors.push(`[${LANG} ${label}] 抽屉超出视口 ${JSON.stringify(g.drawer)}`);
    if (g.drawer?.wide) errors.push(`[${LANG} ${label}] 抽屉里有 ${g.drawer.wide} 个元素超出右边`);
  };
  const allViewports = async (name, before) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (before) await before();
      await geometry(`${name} ${v.name}`);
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
        // 用户内容：本体名、指标名、成员名（所有者）
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(n.textContent.replace(/预算合计（按周报）|预算合计|公共本体|所有者|大促复盘/g, ""))) bad.push(n.textContent.trim());
      }
      return bad.slice(0, 6);
    }, sel);
  const emptyRow = () => page.locator("[data-ontology-changes-empty]");
  const scrollToEmpty = async () => emptyRow().scrollIntoViewIfNeeded();

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  let sessionId = "";
  await step("01 发布公共本体：待处理空着也有一行说明（没有记录）", async () => {
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(600);
    const cur = await api("GET", "/ontology/core");
    const r = await api("PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    const p = await api("POST", "/ontology/core/publish", { expectedDraftHash: r.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    const pr = (await api("GET", "/bootstrap")).body.resources.find((x) => x.kind === "provider");
    const u = await api("PUT", "/settings/assistant", { providerId: pr.id });
    if (u.status >= 300) throw new Error("改 Kumi 模型失败 " + JSON.stringify(u.body));
    await page.goto(base + "/#/ontology/core");
    await emptyRow().waitFor({ timeout: 15000 });
    const text = await emptyRow().innerText();
    if (!text.includes("助手提出的口径、动作等改动需要评审时，会列在这里")) errors.push(`[01] 没有记录时的说明不对：${text}`);
    if (await emptyRow().locator("[data-ontology-review-log-open]").count()) errors.push("[01] 没有记录时不该给「查看评审记录」");
    await allViewports("01-待处理空-没有记录", scrollToEmpty);
  });

  await step("02 确认卡上确认（确认即评审通过）", async () => {
    const s = await api("POST", "/sessions", { build: { kind: "ontology", target: { layer: "core" } } });
    sessionId = s.body.id;
    const run = await api("POST", `/sessions/${sessionId}/runs`, { input: "[变更] 按周报把预算口径改一下" });
    if (run.status >= 300) throw new Error("运行失败 " + JSON.stringify(run.body));
    await page.goto(base + `/#/c/${sessionId}`);
    await page.locator("[data-approval] [data-ontology-changes]").waitFor({ timeout: 20000 });
    await shot("02-确认卡");
    await page.locator("[data-approval-allow]").click();
    await page.locator('[data-card="ontology_changes"]').waitFor({ timeout: 20000 });
  });

  const openLogByKeyboard = async (label) => {
    // 键盘：焦点放到按钮前面的说明，Tab 到「查看评审记录」，回车打开
    const btn = emptyRow().locator("[data-ontology-review-log-open]");
    await btn.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => document.activeElement?.hasAttribute("data-ontology-review-log-open") ?? false);
    if (!focused) errors.push(`[${LANG} ${label}] Tab 到不了「查看评审记录」`);
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement);
      return s.outlineStyle !== "none" || s.boxShadow !== "none";
    });
    if (!ring) errors.push(`[${LANG} ${label}] 「查看评审记录」获得焦点时没有可见的焦点样式`);
    await page.keyboard.press("Enter");
    await page.locator("[data-ontology-review-log]").waitFor({ timeout: 10000 });
  };
  const closeLog = async (label) => {
    await page.keyboard.press("Escape");
    await page.locator("[data-ontology-review-log]").waitFor({ state: "detached", timeout: 5000 });
    await page.waitForTimeout(200);
    const back = await page.evaluate(() => document.activeElement?.hasAttribute("data-ontology-review-log-open") ?? false);
    if (!back) errors.push(`[${LANG} ${label}] 关掉评审记录后焦点没回到「查看评审记录」`);
  };

  await step("03 待处理空 + 有记录：查看评审记录（键盘）", async () => {
    await page.goto(base + "/#/ontology/core");
    await emptyRow().waitFor({ timeout: 15000 });
    const text = await emptyRow().innerText();
    if (!text.includes("已记为评审通过")) errors.push(`[03] 有记录时的说明不对：${text}`);
    await allViewports("03-待处理空-有记录", scrollToEmpty);
    await scrollToEmpty();
    await openLogByKeyboard("03");
    const log = await page.locator("[data-ontology-review-log]").innerText();
    for (const want of ["通过", "在确认卡上确认", "指标 · 预算合计（按周报）", "所有者", "还没发布", "打开确认时的会话"]) if (!log.includes(want)) errors.push(`[03] 评审记录里没有「${want}」：${log.slice(0, 200)}`);
    await allViewports("04-评审记录抽屉-还没发布");
    await closeLog("03");
  });

  await step("04 发布后：评审记录写在哪个版本发布，版本历史写谁确认的", async () => {
    const cur = await api("GET", "/ontology/core");
    const p = await api("POST", "/ontology/core/publish", { expectedDraftHash: cur.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    await page.goto(base + "/#/ontology/core");
    await page.reload();
    await emptyRow().waitFor({ timeout: 15000 });
    await scrollToEmpty();
    await emptyRow().locator("[data-ontology-review-log-open]").click();
    await page.locator("[data-ontology-review-log]").waitFor({ timeout: 10000 });
    const log = await page.locator("[data-ontology-review-log]").innerText();
    if (!log.includes(`在 v${p.body.v ?? 2} 发布`) && !/在 v\d+ 发布/.test(log)) errors.push(`[04] 发布后评审记录没写版本：${log.slice(0, 200)}`);
    await allViewports("05-评审记录抽屉-已发布");
    await page.keyboard.press("Escape");
    await page.locator("[data-ontology-versions]").scrollIntoViewIfNeeded();
    await page.locator("[data-ontology-versions]").getByRole("button", { name: "版本历史" }).click();
    await page.locator("[data-ontology-version-reviews]").first().waitFor({ timeout: 10000 });
    const line = await page.locator("[data-ontology-version-reviews]").first().innerText();
    if (!/所有者 在确认卡上确认了 1 项改动/.test(line)) errors.push(`[04] 版本历史的评审一行不对：${line}`);
    await allViewports("06-版本历史-评审一行");
    await page.keyboard.press("Escape");
  });

  await step("05 场景本体：待处理空着也有一行说明", async () => {
    const sc = await api("POST", "/ontology/scenarios", { name: "大促复盘", slug: "promo", description: "双 11 复盘", uses: ["initiative"] });
    if (sc.status >= 300) throw new Error("建场景失败 " + JSON.stringify(sc.body));
    await page.goto(base + `/#/ontology/${sc.body.id}`);
    await emptyRow().waitFor({ timeout: 15000 });
    const text = await emptyRow().innerText();
    if (!text.includes("会列在这里")) errors.push(`[05] 场景没有记录时的说明不对：${text}`);
    await allViewports("07-场景-待处理空", scrollToEmpty);
  });

  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 待处理空与评审记录`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.goto(base + "/#/ontology/core");
      await page.reload();
      await emptyRow().waitFor({ timeout: 15000 });
      if (lang === "en") {
        const han = await hanOutsideUser("[data-ontology-changes-empty]");
        if (han.length) errors.push(`[en] 待处理空状态里有汉字：${han.join(" | ")}`);
      }
      await allViewports("08-待处理空-有记录", scrollToEmpty);
      await scrollToEmpty();
      await openLogByKeyboard(`${lang} 08`);
      if (lang === "en") {
        const han = await hanOutsideUser('[role="dialog"]');
        if (han.length) errors.push(`[en] 评审记录里有汉字：${han.join(" | ")}`);
      }
      await allViewports("09-评审记录抽屉");
      await closeLog(`${lang} 09`);
      await page.locator("[data-ontology-versions]").scrollIntoViewIfNeeded();
      await page.locator("[data-ontology-versions] button").last().click();
      await page.locator("[data-ontology-version-reviews]").first().waitFor({ timeout: 10000 });
      if (lang === "en") {
        const han = await hanOutsideUser("[data-ontology-version-reviews]");
        if (han.length) errors.push(`[en] 版本历史的评审一行有汉字：${han.join(" | ")}`);
      }
      await allViewports("10-版本历史");
      await page.keyboard.press("Escape");
    });
  }
} finally {
  await browser?.close();
  server.kill();
  model.close();
}
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, errors, measures }, null, 2));
console.log(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.log("问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log("走查通过");
