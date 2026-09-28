// 端到端走查：在临时数据目录上启动生产构建，用本机 Chrome 走一遍主要页面并逐屏截图。
// 用法：npm run build && npm run walkthrough
// 环境变量：CHROME_PATH（默认 macOS Chrome）、WALKTHROUGH_OUT（默认 /tmp/pi-ui-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright-core";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
if (!existsSync(CHROME)) throw new Error(`找不到浏览器：${CHROME}（用 CHROME_PATH 指定）`);

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "pi-walkthrough-"));
const out = process.env.WALKTHROUGH_OUT || join("/tmp/pi-ui-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 100 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

let browser;
const errors = [];
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  let n = 0;
  const shot = async (name) => {
    await page.waitForTimeout(600);
    const file = join(out, `${String(++n).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file });
    console.log("截图", file);
  };
  const step = async (name, fn) => {
    try {
      await fn();
      await shot(name);
    } catch (e) {
      errors.push(`[${name}] ${e.message}`);
      await shot(name + "-失败");
    }
  };

  await page.goto(base);
  await step("初始化账户", async () => {
    await page.locator("input").first().waitFor();
  });
  await page.locator("input").first().fill("走查员");
  await page.locator('input[type="email"]').fill("walk@example.com");
  await page.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page.locator('button[type="submit"]').click();
  await step("首页", async () => {
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });
  });
  for (const [hash, name] of [
    ["#/agents", "Agent 列表"],
    ["#/connections/tools", "连接-工具"],
    ["#/connections/mcp", "连接-MCP"],
    ["#/connections/skills", "连接-Skills"],
    ["#/connections/memory", "连接-记忆"],
    ["#/assets", "资产库"],
    ["#/settings/models", "设置-模型"],
    ["#agents", "旧链接重定向"],
  ])
    await step(name, async () => {
      await page.goto(base + "/" + hash);
      await page.waitForLoadState("networkidle");
    });
  await step("旧链接已规范化", async () => {
    if (!page.url().endsWith("#/agents")) throw new Error("旧链接 #agents 没有被改写为 #/agents：" + page.url());
  });
  await step("演示会话", async () => {
    await page.goto(base + "/#/agents");
    await page.getByRole("button", { name: "运行", exact: true }).first().click();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    const box = page.locator("textarea").first();
    await box.fill("帮我诊断一下这周落地页的转化漏斗");
    await box.press("Enter");
    await page.waitForTimeout(8000);
  });
  await step("搜索弹窗", async () => {
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByPlaceholder("搜索会话和 Agent…").fill("落地页");
  });
  await page.keyboard.press("Escape");
  await step("工作空间菜单", async () => {
    await page.getByText("Martech 工作空间").first().click();
  });
  await page.keyboard.press("Escape");
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n截图目录：${out}`);
if (errors.length) {
  console.log("\n页面错误：");
  for (const e of errors) console.log(" - " + e);
  process.exitCode = 1;
}
