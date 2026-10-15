// 走查：MCP 详情「工具」页按工具的确认方式（走查 2026-10-15 P3-2，server/engine/mcp-approval.ts、McpToolsPanel）。
// 用法：npm run build && node scripts/walkthrough-mcp-readonly.mjs
// 在临时数据目录上启动生产构建 + 一个假的 MCP 服务（两个声明只读、一个写类、一个自相矛盾的「只读 + 破坏性」，带超长描述）。
// 截图（1280 / 420，中英日）：工具页 → 打开某个工具的确认方式下拉 → 改成「每次确认」后「只读」标签消失、保存按钮可用；
// 逐屏量几何：无横向滚动、行尾下拉不超出抽屉、下拉菜单不超出视口；键盘：Tab 到下拉、方向键在菜单里移动、Esc 关闭。
// 环境变量：CHROME_PATH、WALKTHROUGH_OUT（默认 /tmp/kumi-mcp-readonly）、KUMI_DIST（默认 dist）、PORT（默认随机）
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createServer as createHttp } from "node:http";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DIST = process.env.KUMI_DIST || "dist";
if (!existsSync(join(DIST, "server.js"))) throw new Error("先运行 npm run build");
const out = process.env.WALKTHROUGH_OUT || "/tmp/kumi-mcp-readonly";
mkdirSync(out, { recursive: true });

const freePort = async () => {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
};
const TOOLS = [
  { name: "search_docs", description: "按关键词搜索文档库，返回标题与摘要。", inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "read_wiki_contents_for_a_very_long_repository_name", description: "读取一个仓库的 Wiki 全文（目录、每一节的正文与引用的代码片段）。仓库很大时会分页返回，模型按需继续读下一页；只读，不改任何内容。", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "create_issue", description: "在仓库里新建一个 Issue。", inputSchema: { type: "object", properties: {} } },
  { name: "purge_cache", description: "清空服务端缓存（服务声明只读又声明有破坏性）。", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, destructiveHint: true } },
];
const mcp = createHttp(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  if (b.id == null) {
    res.writeHead(202);
    return res.end();
  }
  let result = {};
  if (b.method === "initialize") result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "docs", version: "1" } };
  else if (b.method === "tools/list") result = { tools: TOOLS };
  else if (b.method === "tools/call") result = { content: [{ type: "text", text: "ok" }] };
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
});
await new Promise((r) => mcp.listen(0, "127.0.0.1", r));
const MCP_URL = `http://127.0.0.1:${mcp.address().port}/mcp`;

const port = Number(process.env.PORT) || (await freePort());
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [join(DIST, "server.js"), "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-mcp-ro-")), COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const problems = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
/** 几何：无横向滚动；行尾下拉在抽屉里；打开的菜单在视口里 */
async function geometry(page, tag) {
  const g = await page.evaluate(() => {
    const vw = window.innerWidth;
    const sheet = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
    const triggers = [...document.querySelectorAll('[role="dialog"] [role="combobox"]')].map((e) => e.getBoundingClientRect());
    const menu = document.querySelector('[role="listbox"]')?.getBoundingClientRect();
    return { vw, scroll: document.scrollingElement.scrollWidth, sheet: sheet && { l: sheet.left, r: sheet.right }, triggers: triggers.map((r) => ({ l: r.left, r: r.right, w: r.width })), menu: menu && { l: menu.left, r: menu.right, b: menu.bottom, vh: window.innerHeight } };
  });
  if (g.scroll > g.vw) problems.push(`${tag}：横向滚动 ${g.scroll} > ${g.vw}`);
  for (const t of g.triggers) if (g.sheet && (t.l < g.sheet.l - 0.5 || t.r > g.sheet.r + 0.5)) problems.push(`${tag}：下拉超出抽屉 ${JSON.stringify(t)} / ${JSON.stringify(g.sheet)}`);
  if (g.menu && (g.menu.l < 0 || g.menu.r > g.vw || g.menu.b > g.menu.vh)) problems.push(`${tag}：菜单超出视口 ${JSON.stringify(g.menu)}`);
  return g;
}
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push("页面错误：" + e));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body !== undefined ? JSON.stringify(body) : undefined });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  await page.goto(base);
  await page.locator("input").first().fill("Nathan");
  await page.locator('input[type="email"]').fill("walk@example.com");
  await page.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 });
  await page.waitForTimeout(1500);
  const made = await api("POST", "/resources", { kind: "mcp", name: "文档检索", data: { url: MCP_URL, auth: "none", description: "团队文档与 Wiki" } });
  if (made.status !== 201) throw new Error("建 MCP 失败：" + JSON.stringify(made));
  const id = made.body.id ?? made.body.resource?.id;
  const disc = await api("POST", `/mcp/${id}/discover`);
  if (disc.status !== 200) throw new Error("连接测试失败：" + JSON.stringify(disc));
  const cur = disc.body.resource ?? disc.body;
  const put = await api("PUT", `/resources/${id}`, { kind: "mcp", name: "文档检索", data: { ...cur.data, enabledTools: TOOLS.map((t) => t.name) } });
  if (put.status !== 200) throw new Error("勾选工具失败：" + JSON.stringify(put));

  for (const [w, h] of [
    [1280, 860],
    [420, 860],
  ]) {
    for (const lang of ["zh", "en", "ja"]) {
      if (w === 1280 && lang !== "zh") continue;
      await page.setViewportSize({ width: w, height: h });
      // 账号上的语言会盖掉本机的：标成「亲手选的」
      await page.evaluate((l) => {
        localStorage.setItem("kumi-locale", l);
        localStorage.setItem("kumi-locale-explicit", "1");
      }, lang);
      await page.goto(base + "/#/connections/mcp");
      await page.reload();
      await page.waitForTimeout(1200);
      // 行上的「选择工具」直接打开抽屉的「工具」页
      await page.getByRole("button", { name: /选择工具|Select tools|ツールを選択/ }).first().click();
      await page.waitForTimeout(800);
      const tag = `${w}-${lang}`;
      await geometry(page, tag + " 工具页");
      await page.screenshot({ path: join(out, `${tag}-1-工具页.png`) });
      // 键盘：Tab 到第一个下拉，方向键打开菜单并移动，Esc 关闭
      const trigger = page.locator('[role="dialog"] [role="combobox"]').first();
      await trigger.focus();
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(300);
      if (!(await page.locator('[role="listbox"]').count())) problems.push(`${tag}：方向键没有打开下拉菜单（被列表的方向键接管了？）`);
      await geometry(page, tag + " 下拉打开");
      await page.screenshot({ path: join(out, `${tag}-2-下拉打开.png`) });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      if (lang === "zh") {
        await trigger.click();
        await page.getByRole("option", { name: "每次确认" }).click();
        await page.waitForTimeout(300);
        await geometry(page, tag + " 改成每次确认");
        await page.screenshot({ path: join(out, `${tag}-3-改成每次确认.png`) });
      }
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      // 有未保存改动时会问要不要放弃：点「放弃」
      const discard = page.getByRole("button", { name: /放弃|Discard|破棄/ });
      if (await discard.count()) await discard.first().click();
      await page.waitForTimeout(300);
    }
  }
} catch (e) {
  problems.push("脚本出错：" + (e?.stack || e));
  await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(out, "error.png") }).catch(() => null);
} finally {
  await browser.close();
  server.kill();
  mcp.close();
}
console.log(problems.length ? "问题：\n" + problems.join("\n") : "通过：几何、键盘均无问题");
console.log("截图：" + out);
