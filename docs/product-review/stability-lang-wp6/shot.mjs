// WP6 下一步按钮的两宽截图：生产构建 + 临时数据目录 + 脚本化假模型。回答结尾声明两个下一步（{{next:…}}），流式中记号不露出来，
// 完成后收成回答下面的按钮；1440 / 390 各截，量几何（不溢出、按钮可聚焦）。
// 用法（cwd = worktree，先 npm run build）：node --import tsx docs/product-review/stability-lang-wp6/shot.mjs <输出目录>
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
const server = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], { cwd: W, env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "wp6-shot-")), COOKIE_SECURE: "false", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }), stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 200 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const model = await startScriptedModel();
model.setScript("shot-model", (i) => {
  if (!i.toolResults.length) return { calls: [{ id: "call_m1", name: i.tools.find((t) => t.startsWith("tool_")), args: { period: "7d" } }] };
  const sid = /^\[step:(s\d+)\]/.exec(i.toolResults[0].content)?.[1] ?? "s1";
  const full = `最近 7 天访问 12,000，比前 7 天多 20%；转化率 2.5%。\n\n{{next:按设备拆开看转化率}}\n{{next:看最近 30 天的走势}}`;
  const parts = full.match(/[\s\S]{1,7}/g);
  return { text: parts[0], chunks: parts.slice(1).map((text) => ({ text, delayMs: 120 })) };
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
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: "zh-CN", storageState: storage });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(base);
    const s = await api(page, "POST", "/sessions", { agentId: agent.id });
    await page.goto(`${base}/#/c/${s.id}`);
    await page.getByLabel("发送给 Agent 的消息").waitFor({ timeout: 20000 });
    await api(page, "POST", `/sessions/${s.id}/runs`, { input: "最近 7 天访问和转化怎么样？" });
    await page.waitForTimeout(700);
    await page.reload();
    // 流式中：截一张（半截记号不露出来）
    await page.getByText("最近 7 天访问", { exact: false }).first().waitFor({ timeout: 30000 });
    const streamingText = await page.locator("[data-streaming] .prose-chat").first().innerText().catch(() => "");
    await page.screenshot({ path: join(OUT, `${w}-1-流式.png`) });
    const next = page.locator("[data-next-steps]");
    await next.waitFor({ timeout: 60000 });
    await page.waitForTimeout(500);
    const answer = page.locator(".prose-chat").filter({ hasText: "最近 7 天访问" }).first();
    await answer.scrollIntoViewIfNeeded();
    const geo = await page.evaluate(() => {
      const r = (el) => (el ? (({ x, y, width, height }) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(width), h: Math.round(height) }))(el.getBoundingClientRect()) : null);
      const prose = [...document.querySelectorAll(".prose-chat")].find((e) => e.textContent.includes("最近 7 天访问"));
      const nav = document.querySelector("[data-next-steps]");
      const btns = [...(nav?.querySelectorAll("button") ?? [])];
      return {
        viewport: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        prose: r(prose),
        text: prose?.innerText,
        nav: r(nav),
        buttons: btns.map((b) => ({ text: b.textContent, box: r(b), overflow: b.scrollWidth > b.clientWidth + 1 })),
        braces: /\{\{|\}\}/.test(document.body.innerText),
      };
    });
    // 键盘：Tab 能走到下一步按钮、焦点可见
    await page.locator("[data-next-steps] button").first().focus();
    const focus = await page.evaluate(() => ({ text: document.activeElement?.textContent, shadow: getComputedStyle(document.activeElement).boxShadow }));
    await page.screenshot({ path: join(OUT, `${w}-2-完成.png`) });
    console.log(JSON.stringify({ width: w, streamingText, geo, focus }));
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
