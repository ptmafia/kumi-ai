// 卡片流式骨架的两宽截图（feat/card-speed）：生产构建 + 临时数据目录 + 脚本化假模型（参数慢慢流出），1440 / 390 各截骨架与卡片。
// 用法（cwd = worktree）：node --import tsx /tmp/cs-shot/shot.mjs <输出目录>
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
const W = process.cwd();
const { chromium } = await import(join(W, "node_modules/playwright-core/index.mjs"));
const { walkthroughEnv } = await import(join(W, "scripts/walkthrough-env.mjs"));
const { startScriptedModel } = await import(join(W, "tests/helpers/scripted-model.ts"));
const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], { cwd: W, env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "cs-shot-")), COOKIE_SECURE: "false", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }), stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 200 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const model = await startScriptedModel();
const rows = [["双11 Meta 主推", "Meta"], ["品牌词 · 搜索", "Google Ads"], ["相似人群 · 再营销", "Meta"], ["新品种草 · 达人", "Meta"], ["秋季清仓", "Google Ads"]];
let runNo = 0;
model.setScript("shot-model", (i) => {
  if (!i.toolResults.length) return { calls: [{ id: `call_m${++runNo}`, name: i.tools.find((t) => t.startsWith("tool_")), args: { period: "7d" } }] };
  if (i.toolResults.length === 1) {
    const sid = /^\[step:(s\d+)\]/.exec(i.toolResults[0].content)?.[1] ?? "s1";
    const args = {
      type: "table",
      title: "上周各广告活动的花费与转化",
      subtitle: "10/5–10/11 · 按花费排序",
      data: {
        columns: [{ key: "name", label: "广告活动", type: "text" }, { key: "ch", label: "渠道", type: "text" }, { key: "spend", label: "花费", type: "number" }, { key: "conv", label: "转化", type: "number" }, { key: "rate", label: "转化率", type: "percent" }],
        rows: rows.map(([name, ch]) => ({ name, ch, spend: { $ref: `${sid}#/current/sessions` }, conv: { $ref: `${sid}#/current/conversions` }, rate: { $ref: `${sid}#/current/rate` } })),
      },
      sources: [{ stepId: sid }],
    };
    return { text: "上周花得最多的是双11 Meta 主推，转化率都在 2.5% 左右。", calls: [{ id: `call_card${runNo}`, name: "show_card", args, argsChunks: 70, argsDelayMs: 150 }] };
  }
  return { text: "要不要按天拆开看看？" };
});

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const errors = [];
try {
  const page0 = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await page0.goto(base);
  await page0.locator("input").first().waitFor();
  await page0.locator("input").first().fill("走查员");
  await page0.locator('input[type="email"]').fill("walk@example.com");
  await page0.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page0.locator('button[type="submit"]').click();
  await page0.getByText("好，走查员", { exact: false }).first().waitFor({ timeout: 20000 });
  const api = (page, method, path, body) =>
    page.evaluate(async ({ method, path, body }) => {
      const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body !== undefined ? JSON.stringify(body) : undefined });
      return r.json();
    }, { method, path, body });
  const provider = await api(page0, "POST", "/resources", { kind: "provider", name: "Shot", data: { protocol: "openai", baseUrl: model.base, model: "shot-model", contextWindow: 16000, maxRetries: 0 }, secret: "k" });
  const tool = await api(page0, "POST", "/resources", { kind: "tool", name: "示例营销指标", data: { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true } });
  const agent = await api(page0, "POST", "/resources", { kind: "agent", name: "投放分析", data: { prompt: "你是投放分析助手", providerId: provider.id, model: "shot-model", toolIds: [tool.id], memoryEnabled: false, status: "draft" } });
  const storage = await page0.context().storageState();
  for (const [w, h] of (process.env.ONLY ? [[1440, 900]] : [[1440, 900], [390, 844]])) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: "zh-CN", storageState: storage });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(base);
    const s = await api(page, "POST", "/sessions", { agentId: agent.id });
    await page.goto(`${base}/#/c/${s.id}`);
    const composer = page.getByLabel("发送给 Agent 的消息");
    await composer.waitFor({ timeout: 20000 });
    // 首页输入框发给 Kumi 主助手；这里要这个 Agent 回答：按 API 发起运行，页面重新打开会话跟上正在跑的运行
    await api(page, "POST", `/sessions/${s.id}/runs`, { input: "上周各广告活动花了多少、转化怎么样？" });
    await page.waitForTimeout(800);
    await page.reload();
    const sk = page.locator("[data-card-placeholder]");
    await sk.first().waitFor({ timeout: 30000 }).catch(async (e) => { await page.screenshot({ path: join(OUT, `${w}-fail.png`) }); console.log(await page.locator("main").innerText()); throw e; });
    const geo = [];
    // 骨架刚出来（只有标题）、几行写出来、行写完了在核对
    for (const [name, wait] of (process.env.ONLY ? [["1-骨架出现", 0]] : [["1-骨架出现", 0], ["2-骨架几行", 3500], ["3-骨架行齐", -1]])) {
      if (wait >= 0) await page.waitForTimeout(wait);
      else await page.waitForFunction(() => document.querySelectorAll("[data-card-placeholder] tbody tr").length >= 5 && [...document.querySelectorAll("[data-card-placeholder] tbody tr")].at(-1).textContent.includes("秋季"), null, { timeout: 30000, polling: 50 }).catch(() => {});
      if (!(await sk.count())) break;
      await sk.first().scrollIntoViewIfNeeded();
      const box = await sk.first().boundingBox();
      const tb = await page.getByText("上周花得最多", { exact: false }).first().boundingBox();
      console.error("SK", await page.getByText("上周花得最多", { exact: false }).first().evaluate((el) => { const g = el.closest(".group"); return { p: el.getBoundingClientRect().height, g: g?.getBoundingClientRect().height, gHtml: g?.outerHTML.slice(0, 600) }; }));
      geo.push({ name, box, gapFromText: Math.round(box.y - (tb.y + tb.height)), busy: await sk.first().getAttribute("aria-busy"), dom: await sk.first().evaluate((el) => { const out = []; let e = el; for (let i = 0; i < 4 && e; i++) { out.push(`${e.tagName}.${e.className}`.slice(0, 120) + " prev=" + (e.previousElementSibling ? `${e.previousElementSibling.tagName}.${String(e.previousElementSibling.className).slice(0, 80)}` : "-")); e = e.parentElement; } return out; }) });
      await page.screenshot({ path: join(OUT, `${w}-${name}.png`) });
    }
    const card = page.locator('section[data-card="table"]');
    await card.first().waitFor({ timeout: 60000 });
    await card.first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    const box = await card.first().boundingBox();
    const tb2 = await page.getByText("上周花得最多", { exact: false }).first().boundingBox();
    console.error("CARD", await page.getByText("上周花得最多", { exact: false }).first().evaluate((el) => { const g = el.closest(".group"); return { p: el.getBoundingClientRect().height, g: g?.getBoundingClientRect().height, gHtml: g?.outerHTML.slice(0, 600) }; }));
    geo.push({ name: "4-卡片", box, gapFromText: Math.round(box.y - (tb2.y + tb2.height)), dom: await card.first().evaluate((el) => { const out = []; let e = el; for (let i = 0; i < 5 && e; i++) { out.push(`${e.tagName}.${e.className}`.slice(0, 120) + " prev=" + (e.previousElementSibling ? `${e.previousElementSibling.tagName}.${String(e.previousElementSibling.className).slice(0, 80)}` : "-")); e = e.parentElement; } return out; }) });
    await page.screenshot({ path: join(OUT, `${w}-4-卡片.png`) });
    // 骨架里有没有露出数字
    console.log(JSON.stringify({ width: w, geo }));
    await ctx.close();
  }
} catch (e) {
  errors.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  await model.close();
  server.kill("SIGTERM");
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
