// 旧页面审计：M0 Task 9 靠这些步骤抓到了 R1–R4 回归（宽弹窗缩窄、相邻工具卡互相压住、
// 资产预览只有半屏高、失败 toast 白底黑字），这里固化成带断言的脚本。
// M3 删除旧页面时一起删除（连同 package.json 里的 audit:legacy）。
//
// 用法：npm run build && npm run audit:legacy
// 环境变量：CHROME_PATH（默认 macOS Chrome）、AUDIT_OUT（默认 /tmp/pi-ui-audit-legacy/<时间戳>）
// 结构与 scripts/ui-walkthrough.mjs 一致：临时数据目录 + 随机端口 + 生产构建，结束时清理；
// 任一断言或步骤失败都以非 0 退出。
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
const dataDir = mkdtempSync(join(tmpdir(), "pi-audit-legacy-"));
const out = process.env.AUDIT_OUT || join("/tmp/pi-ui-audit-legacy", new Date().toISOString().replace(/[:.]/g, "-"));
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
let passed = 0;
/** 断言：失败不中断，记下来最后统一以非 0 退出。 */
const check = (ok, msg) => {
  console.log((ok ? "  ✔ " : "  ✖ ") + msg);
  if (ok) passed++;
  else errors.push("断言失败：" + msg);
};
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  // 保存私网沙箱地址会故意触发一次 400（用来看失败 toast），这一步里的 400 不算页面错误
  let allowHttp400 = false;
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (allowHttp400 && /status of 400/.test(m.text())) return;
    errors.push(m.text());
  });

  let n = 0;
  const shot = async (name) => {
    await page.waitForTimeout(500);
    const file = join(out, `${String(++n).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file });
    console.log("截图", file);
  };
  const step = async (name, fn) => {
    try {
      await fn();
      await shot(name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const esc = async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  };
  /** 换 hash 后强制重载：用 API 造的数据要重新拉 bootstrap 才看得到 */
  const go = async (hash) => {
    await page.goto(base + "/" + hash);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(300);
  };
  const api = (path, method = "GET", body) =>
    page.evaluate(
      async ({ path, method, body }) => {
        const r = await fetch("/api" + path, {
          method,
          headers: { "Content-Type": "application/json", "x-workspace-id": localStorage.getItem("pi-workspace") || "" },
          body: body ? JSON.stringify(body) : undefined,
        });
        return r.json();
      },
      { path, method, body },
    );
  const dialog = () => page.getByRole("dialog");
  /** 宽弹窗（R1）：旧的 .modal-wide 要撑到 720px，且关闭按钮的可访问名称是「关闭」 */
  const checkDialog = async (label, { wide }) => {
    // 用 offsetWidth 量布局宽度：boundingBox 会算进 zoom-in-95 进场动画的缩放
    const width = await dialog().evaluate((el) => el.offsetWidth);
    if (wide) check(width >= 700, `${label}：宽弹窗宽度 ≥ 700px（实测 ${width}px）`);
    const closeLabel = await dialog().evaluate((el) => el.querySelector(":scope > button[aria-label]")?.getAttribute("aria-label"));
    check(closeLabel === "关闭", `${label}：关闭按钮 aria-label 为「关闭」（实测 ${closeLabel ?? "无"}）`);
    // 弹窗在 body 下的 portal 里，不继承 RouteView 的 .legacy-page，要自己保持旧页面的 14px
    const size = await dialog().evaluate((el) => getComputedStyle(el).fontSize);
    check(size === "14px", `${label}：旧弹窗正文基准 14px（实测 ${size}）`);
  };
  const signIn = async (email, password) => {
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.locator('button[type="submit"]').click();
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
  };

  // ---- 初始化账户与演示数据
  await page.goto(base);
  await page.locator("input").first().waitFor();
  await page.locator("input").first().fill("走查员");
  await signIn("walk@example.com", "walkthrough-pass-1");
  const boot = await api("/bootstrap");
  const agent = boot.resources.find((r) => r.kind === "agent");
  for (const [label, body] of [
    [
      "MCP",
      {
        kind: "mcp",
        name: "营销数据 MCP",
        data: { url: "https://93.184.215.14/mcp", transport: "streamable-http", auth: "bearer", description: "示例 MCP", headers: {}, tools: [], enabledTools: [], approval: true, status: "unverified" },
      },
    ],
    [
      "资产",
      {
        kind: "artifact",
        name: "转化漏斗看板",
        data: { format: "html", content: "<!doctype html><html><body><h1>转化漏斗</h1><p>示例资产</p></body></html>", description: "演示用 HTML 资产", agentId: agent.id, sessionId: "" },
      },
    ],
  ]) {
    const r = await api("/resources", "POST", body);
    if (r.error) throw new Error(`创建演示${label}失败：${r.error}`);
  }

  // ---- Agent 编辑器
  await go(`#/agents/${agent.id}`);
  await step("Agent 编辑器", async () => {
    await page.getByText("系统提示词").first().waitFor();
    const size = await page.evaluate(() => ({
      body: getComputedStyle(document.body).fontSize,
      legacy: getComputedStyle(document.querySelector(".legacy-page")).fontSize,
    }));
    check(size.body === "13px" && size.legacy === "14px", `旧页面正文 14px、新代码默认 13px（实测 旧 ${size.legacy} / body ${size.body}）`);
  });
  await step("Agent 编辑器-运行设置-模型下拉", async () => {
    await page.locator('nav[aria-label="Agent 配置分区"]').getByRole("button", { name: "运行设置" }).click();
    await page.getByRole("combobox").first().click();
    await page.getByRole("listbox").waitFor();
  });
  await esc();
  await step("Agent 编辑器-删除确认", async () => {
    await btn("删除 Agent").click();
    await page.getByRole("alertdialog").waitFor();
  });
  await btn("取消").click();

  // ---- 连接-工具：工具表单弹窗与里面的下拉
  await go("#/connections/tools");
  await step("工具-添加工具弹窗", async () => {
    await btn("添加工具").first().click();
    await dialog().waitFor();
    await checkDialog("添加工具", { wide: true });
  });
  await step("工具-弹窗内下拉", async () => {
    await dialog().getByRole("combobox").first().click();
    await page.getByRole("listbox").waitFor();
  });
  await esc();
  await esc();

  // ---- 连接-MCP：「更多」菜单、历史弹窗、删除确认
  await go("#/connections/mcp");
  await step("MCP-更多菜单", async () => {
    await page.getByRole("button", { name: /^更多操作 · 营销数据 MCP/ }).click();
    await page.getByRole("menu").waitFor();
  });
  await step("MCP-历史弹窗", async () => {
    await page.getByRole("menuitem", { name: "历史" }).click();
    await dialog().waitFor();
    await checkDialog("MCP 历史", { wide: true });
  });
  await esc();
  await step("MCP-删除确认", async () => {
    await page.getByRole("button", { name: /^更多操作 · 营销数据 MCP/ }).click();
    await page.getByRole("menuitem", { name: /删除/ }).click();
    await page.getByRole("alertdialog").waitFor();
  });
  await btn("取消").click();

  // ---- 连接-Skills：上传弹窗、查看弹窗、删除确认
  await go("#/connections/skills");
  await step("Skills-上传弹窗", async () => {
    await btn("上传技能").first().click();
    await dialog().waitFor();
    await checkDialog("上传技能", { wide: false });
  });
  await esc();
  await step("Skills-查看弹窗", async () => {
    await btn("查看").first().click();
    await dialog().waitFor();
    await checkDialog("技能查看", { wide: true });
  });
  await esc();
  await step("Skills-删除确认", async () => {
    await page.getByRole("button", { name: /^删除 / }).first().click();
    await page.getByRole("alertdialog").waitFor();
  });
  await btn("取消").click();

  // ---- 连接-记忆：弹窗里的下拉
  await go("#/connections/memory");
  await step("记忆-添加弹窗内下拉", async () => {
    await btn("添加记忆").first().click();
    await dialog().waitFor();
    await dialog().getByRole("combobox").first().click();
    await page.getByRole("listbox").waitFor();
  });
  await esc();
  await esc();

  // ---- 设置页：模型弹窗下拉、失败 toast（R4）
  await go("#/settings/models");
  await step("设置页", async () => {
    await btn("保存执行设置").waitFor();
  });
  await step("设置-添加模型弹窗下拉", async () => {
    await btn("添加模型").first().click();
    await dialog().waitFor();
    await dialog().getByRole("combobox").first().click();
    await page.getByRole("listbox").waitFor();
  });
  await esc();
  await esc();
  await step("设置-失败 toast", async () => {
    allowHttp400 = true;
    await page.getByPlaceholder("https://sandbox.example.com/execute").fill("https://10.0.0.1/execute");
    await btn("保存执行设置").click();
    const toast = page.locator('[data-sonner-toast][data-type="error"]').first();
    await toast.waitFor();
    await page.waitForTimeout(400); // 等进场动画结束再取色
    const bg = await toast.evaluate((el) => getComputedStyle(el).backgroundColor);
    check(!/^rgba?\(255, 255, 255(, 1)?\)$/.test(bg) && bg !== "rgba(0, 0, 0, 0)", `失败 toast 背景不是白色（实测 ${bg}）`);
  });
  allowHttp400 = false;

  // ---- 资产库：预览覆盖层要撑满主区（R3）
  await go("#/assets");
  await step("资产库-预览覆盖层", async () => {
    await btn("查看").first().click();
    await page.locator(".artifact-panel").waitFor();
    const { panel, main } = await page.evaluate(() => ({
      panel: document.querySelector(".artifact-panel").getBoundingClientRect().height,
      main: document.querySelector("main").clientHeight,
    }));
    check(panel >= main - 2, `资产预览覆盖层高度撑满主区（覆盖层 ${Math.round(panel)}px / 主区 ${main}px）`);
  });
  await esc();

  // ---- 旧会话页：一次演示运行后的工具卡片间距（R2）
  await go("#/agents");
  let sessionHash = "";
  await step("会话-演示运行后的工具卡", async () => {
    await btn("运行").first().click();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    sessionHash = new URL(page.url()).hash;
    const box = page.locator("textarea").first();
    await box.fill("帮我诊断一下这周落地页的转化漏斗");
    await box.press("Enter");
    await page.locator(".tool-event").nth(1).waitFor({ timeout: 20000 });
    await page.waitForTimeout(6000);
    await page.evaluate(() => document.querySelectorAll("[data-slot=message-scroller-viewport]").forEach((el) => (el.scrollTop = 0)));
    const gaps = await page.evaluate(() => {
      const cards = [...document.querySelectorAll(".tool-event")].map((el) => el.getBoundingClientRect());
      return cards.slice(1).map((b, i) => Math.round(b.top - cards[i].bottom));
    });
    check(gaps.length > 0 && gaps.every((g) => g >= 6), `相邻工具卡垂直间距 ≥ 6px（实测 ${gaps.join("、") || "无相邻卡片"}）`);
  });

  // ---- 查看者：新建一个 viewer 成员，用他的身份看写操作入口
  const member = await api("/members", "POST", { name: "只读者", email: "viewer@example.com", password: "viewer-pass-123", role: "viewer" });
  if (member.error) throw new Error("创建查看者失败：" + member.error);
  await page.evaluate(() => fetch("/api/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
  await page.goto(base);
  await page.reload();
  await signIn("viewer@example.com", "viewer-pass-123");
  await go(`#/agents/${agent.id}`);
  await step("查看者-Agent 编辑器", async () => {
    await page.getByText("系统提示词").first().waitFor();
    await page.getByRole("combobox", { name: "状态" }).click({ force: true });
    await page.waitForTimeout(300);
    check((await page.getByRole("listbox").count()) === 0, "查看者点「状态」下拉不会打开");
  });
  await esc();
  await step("查看者-记忆开关", async () => {
    await page.locator('nav[aria-label="Agent 配置分区"]').getByRole("button", { name: "记忆" }).click();
    const sw = page.getByRole("switch").first();
    const before = await sw.getAttribute("data-state");
    await sw.click({ force: true });
    await page.waitForTimeout(300);
    check((await sw.getAttribute("data-state")) === before, "查看者点记忆开关不会切换");
  });
  await go("#/connections/tools");
  await step("查看者-工具页", async () => {});
  await go(sessionHash);
  await step("查看者-会话页", async () => {
    await page.locator("textarea").first().waitFor();
  });
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n断言通过 ${passed} 条；截图目录：${out}`);
if (errors.length) {
  console.log("\n失败：");
  for (const e of errors) console.log(" - " + e);
  process.exitCode = 1;
}
