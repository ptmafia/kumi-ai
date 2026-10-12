// 资产治理端到端走查（docs/superpowers/specs/2026-10-07-asset-governance-design.md）：在临时数据目录上启动生产构建，
// 两个成员 + 匿名访客走一遍：资产库翻页、空间内链接、按目录管理权限、公开链接、通知、转移所有权、移出成员交接。逐步截图。
// 用法：npm run build && node scripts/governance-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、GOV_WALK_OUT（默认 /tmp/kumi-governance-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.GOV_WALK_OUT || join("/tmp/kumi-governance-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-gov-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
let browser;
let n = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const mk = async (label) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${label}] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (401|403|404|409)/.test(m.text()) && errors.push(`[${label}] ${m.text()}`));
    return page;
  };
  const owner = await mk("owner");
  const shot = async (page, name) => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (page, name, fn) => {
    try {
      await fn();
      await shot(page, name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(page, name + "-失败");
    }
  };
  const api = (page, method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );

  // ---- 所有者建号
  await owner.goto(base);
  await owner.locator("input").first().fill("所有者");
  await owner.locator('input[type="email"]').fill("owner@example.com");
  await owner.locator('input[type="password"]').fill("governance-pass-1");
  await owner.locator('button[type="submit"]').click();
  await owner.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });

  // ---- 邀请成员 bob，bob 用邀请链接建号
  const invite = await api(owner, "POST", "/members", { email: "bob@example.com", role: "editor" });
  const bob = await mk("bob");
  await step(bob, "成员接受邀请", async () => {
    await bob.goto(base + "/" + new URL(invite.body.inviteUrl).hash);
    await bob.getByPlaceholder("你的名字").fill("Bob");
    await bob.locator('input[type="password"]').fill("governance-pass-2");
    await bob.locator('button[type="submit"]').click();
    await bob.getByText("新会话").first().waitFor({ timeout: 15000 });
  });
  const ownerBoot = await api(owner, "GET", "/bootstrap");
  const bobId = (await api(owner, "GET", "/members")).body.find((m) => m.email === "bob@example.com").id;

  // ---- 资产库翻页：60 个页面
  const mkPage = (name) => api(owner, "POST", "/resources", { kind: "artifact", name, data: { format: "html", content: `<!doctype html><h1>${name}</h1>`, description: "", agentId: "", sessionId: "" } });
  for (let i = 0; i < 60; i++) await mkPage(`走查页面 ${String(i).padStart(2, "0")}`);
  await step(owner, "资产库-翻页", async () => {
    await owner.goto(base + "/#/assets");
    const list = owner.getByRole("list", { name: "资产" });
    await list.getByRole("listitem").first().waitFor();
    // 末尾的「加载更多」那一行不算
    const first = await list.getByRole("listitem").filter({ hasNotText: /加载/ }).count();
    if (first > 50) throw new Error(`第一页应不超过 50 条，实际 ${first}`);
    await list.getByRole("listitem").last().scrollIntoViewIfNeeded();
    await owner.waitForFunction(() => document.querySelectorAll('ul[aria-label="资产"] > li').length >= 60, null, { timeout: 10000 });
  });

  // ---- 工作空间链接：所有者在分享对话框里建链接，bob 打开后获得查看
  const target = (await api(owner, "GET", "/assets?kind=page&q=" + encodeURIComponent("走查页面 07"))).body.items[0];
  let workspaceUrl = "";
  await step(owner, "分享对话框-工作空间链接", async () => {
    await owner.goto(base + `/#/assets/${target.id}`);
    await owner.getByRole("button", { name: "分享" }).first().click();
    const dlg = owner.getByRole("dialog");
    // 链接在「链接」页签（2026-10-09 起分享设置分成「成员」「链接」两个页签）
    await dlg.getByRole("tab", { name: "链接" }).click();
    await dlg.getByRole("button", { name: "创建工作空间链接" }).click();
    await dlg.getByRole("list", { name: "有效的链接" }).getByRole("listitem").first().waitFor();
    workspaceUrl = await dlg.getByRole("list", { name: "有效的链接" }).locator("input").first().inputValue();
    if (!workspaceUrl.includes("#/l/")) throw new Error("链接格式不对：" + workspaceUrl);
  });
  await owner.keyboard.press("Escape");
  await step(bob, "成员打开工作空间链接", async () => {
    await bob.goto(workspaceUrl);
    await bob.waitForURL(new RegExp(`#/assets/${target.id}`), { timeout: 15000 });
    await bob.locator('iframe[sandbox="allow-scripts"]').first().waitFor();
  });

  // ---- 按目录管理权限：Agent 移进私有目录（确认收窄），Bob 看不到；只在目录上授权 Bob 后，Bob 看得到，分享对话框显示跟随目录
  const folder = (await api(owner, "POST", "/assets/folders", { name: "销售组" })).body;
  // 单一主助手 S1-1：新工作空间没有示例 Agent，bootstrap 里唯一的 Agent 是 Kumi（系统 Agent，不能移动、不能改权限）。建一个专用 Agent 来走目录权限
  const agent = (await api(owner, "POST", "/resources", { kind: "agent", name: "销售跟进助手", data: { prompt: "你负责跟进销售线索。", description: "跟进销售线索" } })).body;
  await step(owner, "目录-移动 Agent 确认收窄", async () => {
    await owner.goto(base + "/#/assets");
    await owner.getByPlaceholder("搜索资产").fill(agent.name);
    // 等搜索结果落定再开菜单：结果刷新时整行重新挂载，先打开的菜单会跟着消失
    await owner.waitForLoadState("networkidle");
    await owner.waitForTimeout(500);
    await owner.getByRole("button", { name: `${agent.name} 的操作` }).click();
    await owner.getByRole("menuitem", { name: "移动到…" }).click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByRole("listbox", { name: "目标目录" }).getByRole("option", { name: /^销售组/ }).click();
    await dlg.getByRole("alert").filter({ hasText: "会收窄访问" }).waitFor();
    await shot(owner, "目录-移动对话框");
    await dlg.getByRole("button", { name: "移动（收窄访问）" }).click();
    await dlg.waitFor({ state: "detached" });
    const r = await api(bob, "GET", `/resources/${agent.id}`);
    if (r.status !== 404) throw new Error(`移进私有目录后 Bob 不应看到，实际 ${r.status}`);
  });
  await step(owner, "目录-只在目录上授权", async () => {
    const put = await api(owner, "PUT", `/assets/${folder.id}/sharing`, { grants: [{ userId: bobId, permission: "edit" }] });
    if (put.status !== 200) throw new Error("目录授权失败 " + put.status);
    const r = await api(bob, "GET", `/resources/${agent.id}`);
    if (r.status !== 200 || r.body.permission !== "edit") throw new Error(`目录授权后 Bob 应可编辑，实际 ${r.status} ${r.body?.permission}`);
    await owner.goto(base + `/#/agents/${agent.id}`);
    await owner.reload(); // Agent 是用 API 建的：重新载入，前端的资源清单才有它
    await owner.getByRole("button", { name: "分享" }).first().click();
    await owner.getByRole("dialog").getByText("跟随目录「销售组」", { exact: false }).waitFor();
  });
  await owner.keyboard.press("Escape");

  // ---- 公开链接：设置里开启，建公开链接，匿名访客打开
  await step(owner, "设置-开启公开链接", async () => {
    await owner.goto(base + "/#/settings/sharing");
    const sw = owner.getByRole("switch", { name: "允许公开链接" });
    await sw.click();
    // 开启要确认（日文评审 #15）
    await owner.getByRole("alertdialog").getByRole("button", { name: "允许公开链接" }).click();
    await owner.waitForFunction(() => document.querySelector('[role="switch"][aria-checked="true"]'), null, { timeout: 5000 });
  });
  const link = await api(owner, "POST", `/assets/${target.id}/links`, { audience: "public", expiresInDays: 7 });
  const anon = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" })).newPage();
  anon.on("pageerror", (e) => errors.push(`[anon] ${e}`));
  await step(anon, "匿名访客打开公开链接", async () => {
    await anon.goto(base + `/#/s/${link.body.token}`);
    await anon.getByRole("heading", { name: "走查页面 07" }).waitFor({ timeout: 15000 });
    const srcdoc = (await anon.locator('iframe[sandbox="allow-scripts"]').first().getAttribute("srcdoc")) ?? "";
    if (!srcdoc.includes("走查页面 07")) throw new Error("公开页面没有正文");
    if (await anon.getByText("请先登录").count()) throw new Error("公开链接不应要求登录");
  });

  // ---- 通知：所有者把一个页面分享给 bob
  const shared = (await api(owner, "GET", "/assets?kind=page&q=" + encodeURIComponent("走查页面 11"))).body.items[0];
  await api(owner, "PUT", `/assets/${shared.id}/sharing`, { grants: [{ userId: bobId, permission: "edit" }] });
  await step(bob, "通知-未读与列表", async () => {
    await bob.goto(base + "/#/");
    await bob.reload();
    const entry = bob.getByRole("button", { name: /通知（\d+ 条未读）/ });
    await entry.waitFor({ timeout: 10000 });
    await entry.click();
    await bob.getByRole("list", { name: "通知" }).getByRole("listitem").first().waitFor();
  });
  await step(bob, "通知-点开跳到资产", async () => {
    await bob.getByRole("list", { name: "通知" }).getByRole("button").first().click();
    await bob.waitForURL(new RegExp(`#/assets/${shared.id}`), { timeout: 10000 });
    await bob.getByRole("button", { name: "通知" }).waitFor({ timeout: 10000 });
  });

  // ---- 转移所有权：所有者在资产库里把一个页面转给 bob
  const moving = (await api(owner, "GET", "/assets?kind=page&q=" + encodeURIComponent("走查页面 20"))).body.items[0];
  await step(owner, "转移所有权", async () => {
    await owner.goto(base + "/#/assets?" + new URLSearchParams({}).toString());
    await owner.getByRole("searchbox").first().fill("走查页面 20");
    // 搜索有 250ms 防抖，等列表只剩这一行再点
    await owner.waitForFunction(() => document.querySelectorAll('ul[aria-label="资产"] > li').length <= 2, null, { timeout: 10000 });
    await owner.waitForTimeout(400);
    const row = owner.getByRole("list", { name: "资产" }).getByRole("listitem").filter({ hasText: "走查页面 20" });
    await row.getByRole("button", { name: /的操作$/ }).click();
    await owner.getByRole("menuitem", { name: "转移所有权…" }).click();
    // 按标题认对话框：成员下拉（Popover，role=dialog）关闭时有 180ms 的退场动画，期间页面上有两个 dialog
    const dlg = owner.getByRole("dialog", { name: "转移所有权" });
    await dlg.getByRole("combobox", { name: "新所有者" }).click();
    await owner.getByRole("option", { name: /Bob/ }).click();
    await dlg.getByRole("button", { name: /^转移/ }).click();
    await dlg.waitFor({ state: "detached", timeout: 10000 });
    const after = await api(owner, "GET", `/assets/${moving.id}`);
    if (after.body?.asset?.ownerId !== bobId) throw new Error("所有者没有变成 Bob：" + JSON.stringify(after.body?.asset?.ownerId));
  });

  // ---- 移出 bob：交接给所有者
  await api(bob, "POST", "/resources", { kind: "artifact", name: "Bob 的页面", data: { format: "html", content: "<p>b</p>", description: "", agentId: "", sessionId: "" } });
  await step(owner, "移出成员-交接", async () => {
    await owner.goto(base + "/#/settings/members");
    await owner.getByRole("button", { name: "移除 Bob" }).click();
    const dlg = owner.getByRole("alertdialog");
    await dlg.getByText(/名下有 \d+ 个资产/).waitFor({ timeout: 10000 });
    await dlg.getByRole("combobox", { name: "选择接收人" }).click();
    await owner.getByRole("option", { name: /所有者/ }).first().click();
    await dlg.getByRole("button", { name: "移除", exact: true }).click();
    await dlg.waitFor({ state: "detached", timeout: 10000 });
    const members = (await api(owner, "GET", "/members")).body;
    if (members.some((m) => m.id === bobId)) throw new Error("Bob 还在成员列表里");
    const mine = (await api(owner, "GET", "/assets?scope=mine&q=" + encodeURIComponent("Bob 的页面"))).body.items;
    if (!mine.length) throw new Error("Bob 的页面没有交接给所有者");
  });
  void ownerBoot;
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}
console.log("截图：" + out);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("资产治理走查通过");
