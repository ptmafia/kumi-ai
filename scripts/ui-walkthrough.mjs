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
  /** 页面里用 fetch 调后端 API：带上会话 cookie 与工作空间头，不经过 UI。 */
  const apiCall = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, {
          method,
          credentials: "same-origin",
          headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("pi-workspace") || "" },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return r.json();
      },
      { method, path, body },
    );

  await page.goto(base);
  await step("初始化账户", async () => {
    await page.locator("input").first().waitFor();
  });
  await page.locator("input").first().fill("走查员");
  await page.locator('input[type="email"]').fill("walk@example.com");
  await page.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page.locator('button[type="submit"]').click();

  await step("首页", async () => {
    await page.getByText("好，走查员", { exact: false }).first().waitFor({ timeout: 15000 });
  });

  const composer = () => page.getByLabel("发送给 Agent 的消息");

  await step("开场问题", async () => {
    await page.getByRole("button", { name: /诊断本周落地页的转化漏斗/ }).click();
    const val = await composer().inputValue();
    if (val !== "诊断本周落地页的转化漏斗")
      throw new Error(`点开场问题卡片后输入框内容应为"诊断本周落地页的转化漏斗"，实测"${val}"`);
  });

  await step("会话-完成", async () => {
    await composer().press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    await page.getByText("这是演示模式", { exact: false }).first().waitFor({ timeout: 20000 });
  });

  await step("步骤折叠", async () => {
    await page.reload();
    await page.getByText("完成 2 个步骤", { exact: false }).first().waitFor({ timeout: 15000 });
  });

  // F1（补充说明 A）：折叠状态下的摘要行已经写着「完成 2 个步骤 · 技能 … · 工具 … · 0.0s」，
  // 断言「展开后出现 landing-page-diagnosis」在不展开的情况下也会通过，验证不了任何东西。
  // 改成断言只在展开之后才成立的两件事：①「收起步骤」按钮此前不在 DOM 里（StepGroup 折叠分支
  // 直接不渲染它，见 src/features/conversation/Steps.tsx 第 98 行），点开才出现；②点开前摘要
  // 按钮的 aria-expanded 是 "false"（折叠分支硬编码 aria-expanded={false}，见同文件第 84 行）。
  await step("步骤展开", async () => {
    const summary = page.getByRole("button", { name: /完成 2 个步骤/ });
    const before = await summary.getAttribute("aria-expanded");
    if (before !== "false") throw new Error(`展开前摘要按钮 aria-expanded 应为 "false"，实测 ${before}`);
    await summary.click();
    await page.getByRole("button", { name: "收起步骤" }).waitFor({ timeout: 5000 });
  });

  let sessionId = "";
  await step("审批", async () => {
    // 补充说明 B：先打印 /bootstrap 里这个工具资源的 data，核对审批字段的实际名称，不凭 brief 假设。
    const boot = await apiCall("GET", "/bootstrap");
    const tool = boot.resources.find((r) => r.kind === "tool" && r.name === "示例营销指标");
    if (!tool) throw new Error("/bootstrap 里找不到工具资源「示例营销指标」");
    console.log("  工具资源「示例营销指标」data：", JSON.stringify(tool.data));
    if (typeof tool.data.approval !== "boolean")
      throw new Error(`工具资源 data 里没有布尔型的 approval 字段，实测键：${Object.keys(tool.data).join("、")}`);
    const updated = await apiCall("PUT", "/resources/" + tool.id, {
      kind: "tool",
      name: tool.name,
      data: { ...tool.data, approval: true },
    });
    if (updated.error) throw new Error("更新工具审批属性失败：" + updated.error);

    await page.getByRole("button", { name: "新对话" }).click();
    // 等首页真正渲染出来再填输入框：点击后路由切换是异步的（hashchange），
    // 不等待的话 composer() 可能还命中上一个会话页的输入框，把这句话发进第一个会话里。
    await page.getByText("好，走查员", { exact: false }).first().waitFor({ timeout: 15000 });
    await composer().fill("再诊断一次");
    await composer().press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    sessionId = new URL(page.url()).hash.split("/").pop();
    await page.getByText("需要你确认", { exact: false }).first().waitFor({ timeout: 20000 });
  });

  await step("审批中刷新", async () => {
    await page.reload();
    await page.getByText("需要你确认", { exact: false }).first().waitFor({ timeout: 15000 });
  });

  await step("允许执行", async () => {
    // 「第二次」指整个走查时间线上第二次出现这句话（第一次在步骤 3 的会话里）；
    // 这是另一个会话，页面上只会有一份，等它出现即可，不必是 nth(1)。
    await page.getByRole("button", { name: "允许执行" }).click();
    await page.getByText("这是演示模式", { exact: false }).first().waitFor({ timeout: 20000 });
    // 光等文字出现只保证流式输出已经开始（这句话在回复最前面），不保证这一轮已经跑完；
    // 输入框主按钮回到「发送」（而不是「停止运行」）才是这一轮真正结束的标志。
    await page.getByRole("button", { name: "发送" }).waitFor({ timeout: 10000 });
  });

  await step("资产分栏", async () => {
    const detail = await apiCall("GET", "/sessions/" + sessionId);
    if (detail.error) throw new Error("读取会话详情失败：" + detail.error);
    const created = await apiCall("POST", "/resources", {
      kind: "artifact",
      name: "走查资产",
      data: {
        format: "html",
        content: "<!doctype html><html><head><title>走查资产</title></head><body><h1>走查资产</h1></body></html>",
        description: "",
        agentId: detail.session.agentId,
        sessionId: detail.session.id,
      },
    });
    if (created.error) throw new Error("创建走查资产失败：" + created.error);
    await page.reload();
    await page.getByRole("button", { name: "打开" }).first().click();
    await page.locator('iframe[sandbox="allow-scripts"]').waitFor({ timeout: 10000 });
  });

  await step("全部会话", async () => {
    await page.goto(base + "/#/sessions");
    await page.getByText("全部会话").first().waitFor({ timeout: 15000 });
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
