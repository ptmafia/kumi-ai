// 应用页外框走查（docs/ui-patterns.md「应用页与侧边栏应用菜单」；效果图 /tmp/kumi-appchrome-mock/c2.html 的六个状态）：
// 生产构建 + 门槛种子数据（scripts/gate-walk-setup.ts + scripts/gate/seed.ts）+ 三个用标准页头的应用（scripts/app-chrome-walk-setup.ts，假 Cloudflare + 本地边缘）；
// 随机端口、临时数据目录、KUMI_SKIP_DOTENV=1，不碰 3008、不读 .env。每一步都断言真实行为，再截图：
//   base     应用页没有外框条（无 page-bar、无固定开关），iframe 占满内容区（与 main 同宽同高），应用页头带「应用」标记（中英日）
//   menu     ⋯ 菜单项与顺序（作者）、右侧的范围与版本号；键盘：条目上 Shift+F10 打开、焦点在第一项、方向键移动、Esc 关闭焦点回到条目
//   versions 菜单「版本历史」→ 应用设置页 #/apps/<ref>/settings#versions（滚到「版本」一块），面包屑回到应用页
//   temp     打开没固定的应用：侧边栏临时出现（正在查看）+ 同一菜单里「固定到侧边栏」；离开后消失；固定后变正式条目、撤销后回到临时
//   cmdk     ⌘K 输入「接着改」：「接着改「Ontology Atlas」」排第一、提示 E；回车打开「接着改」对话框
//   E        应用页按 E 打开同一个「接着改」对话框；焦点在应用 iframe 里时按 E 不打开
//   viewer   成员（只能用、不能编辑）：菜单里没有「接着改」「应用设置与权限」「分享与可见范围」，有「应用权限」
//   builtin  对照：本体页
// 1280×800 与 420×860；英文、日文抽查 base 与 menu。几何：页面不横向滚动、菜单不出窗口、侧栏条目文字不被 ⋯ 盖住。
// 用法：npm run build（或构建到别处）后 KUMI_SERVER_JS=<server.js> [KUMI_CLIENT_DIR=<client>] node --import tsx scripts/app-chrome-walkthrough.mjs
//   截图目录 WALK_OUT（默认 /tmp/kumi-appchrome）；有失败时退出码 1。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const CLIENT_DIR = process.env.KUMI_CLIENT_DIR ? resolve(process.env.KUMI_CLIENT_DIR) : "";
const out = process.env.WALK_OUT || "/tmp/kumi-appchrome";
mkdirSync(out, { recursive: true });
const log = (s) => console.log(`[app-chrome] ${s}`);

const runChild = (args, env) =>
  new Promise((res) => {
    const c = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
const lastJson = (r, what) => {
  const last = (r.stdout || "").trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-2000));
  return JSON.parse(last);
};
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};

// ---- 环境：脚本模型、门槛假平台、假 Cloudflare + 本地边缘
const model = await startScriptedModel();
const platforms = await startGateFakePlatforms();
const SECRET = "appchrome-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fakeCf = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fakeCf, SECRET);
// 执行服务（本地执行器）：「接着改」对话框要它才是可用状态
const sbxRoot = mkdtempSync(join(tmpdir(), "kumi-appchrome-walk-sbx-"));
const executor = createLocalExecutor({ rootDir: sbxRoot, authToken: "walk" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-appchrome-walk-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "appchrome-walk-pass-1";
const env = walkthroughEnv({
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
  CF_API_BASE: fakeCf.base,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
  CF_DISPATCH_SECRET: SECRET,
  APP_TOOL_URL_TEMPLATE: edge.template,
  CF_SANDBOX_URL: `http://127.0.0.1:${executor.address().port}/`,
  CF_SANDBOX_TOKEN: "walk",
  ...(CLIENT_DIR ? { KUMI_CLIENT_DIR: CLIENT_DIR } : {}),
});

const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...env, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
const seed = lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "种门槛数据（gate/seed）");
const apps = lastJson(
  await runChild(["--import", "tsx", "scripts/app-chrome-walk-setup.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_MEMBER: seed.users.member.id }),
  "发布应用（app-chrome-walk-setup）",
);
log(`数据就绪：${dataDir}`);

const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 200 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  if (!cond) throw new Error(msg);
};
const VIEWPORTS = [
  { name: "1280", width: 1280, height: 800 },
  { name: "420", width: 420, height: 860 },
];
const appHash = (ref) => `#/apps/${encodeURIComponent(ref)}`;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const newCtx = async (email, password, vp) => {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: "zh-CN" });
    await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
      const u = new URL(route.request().url());
      const name = u.hostname.split(".")[0];
      const r = await fetch(`${edge.base}/${name}${u.pathname}${u.search}`, { method: route.request().method() });
      const type = u.pathname.endsWith(".js") ? "text/javascript" : u.pathname.endsWith(".css") ? "text/css" : u.pathname.endsWith(".html") || u.pathname.endsWith("/") ? "text/html; charset=utf-8" : (r.headers.get("content-type") ?? "application/octet-stream");
      await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body: Buffer.from(await r.arrayBuffer()) });
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误 ${email}] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_/.test(m.text()) && errors.push(`[console ${email}] ${m.text()}`));
    await page.goto(base);
    await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), prep.workspaceId);
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(600);
    return { ctx, page };
  };
  const setLocale = async (page, l) => {
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, l);
  };
  const step = async (page, name, fn) => {
    try {
      await fn();
      log(`PASS ${name}`);
    } catch (e) {
      errors.push(`[${name}] ${String(e.message).split("\n")[0]}`);
      log(`FAIL ${name}：${String(e.message).split("\n")[0]}`);
      await page.screenshot({ path: join(out, `失败-${name}.png`) }).catch(() => {});
    }
  };
  // 等菜单、对话框的进出动效结束再截（动效 ≤ 200ms）
  const shot = async (page, name) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(out, `${name}.png`) });
  };
  /** 打开应用页并等应用握手（页头里的「应用」标记换成了界面语言） */
  const openApp = async (page, ref) => {
    await page.goto(base + "/" + appHash(ref));
    await page.reload();
    const frame = page.frameLocator('iframe[title]');
    await frame.locator("body[data-ready='1']").waitFor({ timeout: 20000 });
    return frame;
  };
  const narrow = (page) => page.viewportSize().width < 768;
  /** 侧栏（窄屏先打开抽屉） */
  const sidebar = async (page) => {
    if (narrow(page)) {
      if (!(await page.getByRole("dialog", { name: /导航菜单|Navigation|ナビゲーション/ }).count())) await page.getByRole("button", { name: /打开菜单|Open menu|メニューを開く/ }).click();
      await page.getByRole("dialog").first().waitFor();
    }
    return page;
  };
  const menuOf = async (page, name) => {
    await sidebar(page);
    const btn = page.getByRole("button", { name: new RegExp(`· ${name}$`) });
    await btn.hover();
    await btn.click();
    const menu = page.getByRole("menu");
    await menu.waitFor({ timeout: 5000 });
    return menu;
  };
  const menuLabels = async (page) => (await page.getByRole("menuitem").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
  /** 公共几何：页面不横向滚动；菜单（如果开着）在窗口里；侧栏应用条目名字不被 ⋯ 盖住 */
  const geometry = (page) =>
    page.evaluate(() => {
      const bad = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      for (const m of document.querySelectorAll('[role="menu"]')) {
        const r = m.getBoundingClientRect();
        if (r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1) bad.push(`菜单出了窗口 ${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)}`);
        for (const it of m.querySelectorAll('[role="menuitem"]')) {
          const name = it.querySelector("span.truncate");
          if (name && name.scrollWidth > name.clientWidth + 1) bad.push(`菜单项被截断：${name.textContent}`);
        }
      }
      for (const b of document.querySelectorAll('button[aria-label^="应用操作 · "], button[aria-label^="App actions · "], button[aria-label*="· "][aria-haspopup="menu"]')) {
        const row = b.parentElement?.querySelector("button[aria-keyshortcuts]");
        const name = row?.querySelector("span.truncate");
        if (!row || !name) continue;
        const nb = name.getBoundingClientRect();
        const bb = b.getBoundingClientRect();
        if (nb.width && bb.width && getComputedStyle(b).opacity !== "0" && nb.right > bb.left + 1) bad.push(`侧栏条目名字被 ⋯ 盖住：${name.textContent}`);
      }
      return bad;
    });
  const geo = async (page, label) => {
    const bad = await geometry(page);
    checks++;
    for (const b of bad) errors.push(`[几何 ${label}] ${b}`);
  };

  let publishOn = false;
  for (const vp of VIEWPORTS) {
    const { ctx, page } = await newCtx(EMAIL, PASSWORD, vp);
    if (!publishOn) {
      // 工作空间开启应用发布（「接着改」的前提），与 app-creation-walkthrough 同一个接口
      const r = await page.evaluate(async () => (await fetch("/api/settings/publish", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: JSON.stringify({ enabled: true }) })).status);
      ok(r < 300, "开启应用发布失败：" + r);
      publishOn = true;
    }
    const tag = vp.name;

    await step(page, `base-${tag}`, async () => {
      const frame = await openApp(page, apps.atlasRef);
      ok((await page.locator('[data-slot="page-bar"]').count()) === 0, "应用页还有外框条（page-bar）");
      ok((await page.getByRole("switch").count()) === 0, "应用页还有「固定到侧边栏」开关");
      const g = await page.evaluate(() => {
        const main = document.querySelector("main").getBoundingClientRect();
        const f = document.querySelector("iframe[title]").getBoundingClientRect();
        return { main: [main.left, main.top, main.width, main.height], frame: [f.left, f.top, f.width, f.height] };
      });
      ok(Math.abs(g.main[0] - g.frame[0]) <= 1 && Math.abs(g.main[1] - g.frame[1]) <= 1 && Math.abs(g.main[2] - g.frame[2]) <= 1 && Math.abs(g.main[3] - g.frame[3]) <= 1, `iframe 没占满内容区：main ${g.main.map(Math.round)} / iframe ${g.frame.map(Math.round)}`);
      ok((await frame.locator(".kumi-app-badge").innerText()) === "应用", "页头的「应用」标记不对");
      const header = await frame.locator(".kumi-page-header").evaluate((el) => {
        const cs = getComputedStyle(el);
        const t = getComputedStyle(el.querySelector(".kumi-page-header-title"));
        const d = getComputedStyle(el.querySelector(".kumi-page-header-desc"));
        return { top: el.getBoundingClientRect().top, border: cs.borderBottomWidth, title: [t.fontSize, t.fontWeight], desc: d.fontSize, overflow: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1 };
      });
      ok(header.top === 0, "应用页头不在内容区最上面");
      ok(header.border === "1px" && header.desc === "13px" && header.title[1] === "600", "页头样式与内置页头不一致：" + JSON.stringify(header));
      ok(!header.overflow, "应用里面横向滚动");
      await page.mouse.move(vp.width - 10, vp.height - 10);
      await geo(page, `base-${tag}`);
      await shot(page, `c2-base-${tag}`);
    });

    await step(page, `menu-${tag}`, async () => {
      await openApp(page, apps.atlasRef);
      await menuOf(page, "Ontology Atlas");
      const labels = await menuLabels(page);
      const want = ["接着改 E", "从侧边栏取消固定", "分享与可见范围 工作空间", "版本历史 v4", "在新窗口打开", "应用设置与权限"];
      ok(JSON.stringify(labels) === JSON.stringify(want), `菜单项不对：${JSON.stringify(labels)}`);
      ok((await page.getByRole("menu").getByRole("separator").count()) === 1, "设置前面应有一条分隔线");
      const focused = await page.evaluate(() => document.activeElement?.getAttribute("role") + ":" + document.activeElement?.textContent);
      ok(focused.startsWith("menuitem:接着改"), "打开后焦点不在第一项：" + focused);
      await geo(page, `menu-${tag}`);
      await shot(page, `c2-menu-${tag}`);
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      const back = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      ok(back === "应用操作 · Ontology Atlas", "Esc 后焦点没回到 ⋯：" + back);
      // 键盘：条目上 Shift+F10 打开，方向键移动，Esc 关闭焦点回到条目
      await page.getByRole("button", { name: "Ontology Atlas", exact: true }).focus();
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menu").waitFor();
      await page.waitForTimeout(150);
      const before = await page.evaluate(() => `${document.activeElement?.getAttribute("role")}:${document.activeElement?.textContent}`);
      ok(before.startsWith("menuitem:接着改"), "Shift+F10 打开后焦点不在第一项：" + before);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(100); // Radix 在下一个任务里移动焦点
      const second = await page.evaluate(() => document.activeElement?.textContent ?? "");
      ok(second.startsWith("从侧边栏取消固定"), "方向键没移到第二项：" + second + `（之前 ${before}，菜单 ${await page.getByRole("menu").count()} 个）`);
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      const row = await page.evaluate(() => `${document.activeElement?.getAttribute("aria-keyshortcuts")}|${document.activeElement?.textContent}`);
      ok(row.startsWith("Shift+F10 ContextMenu|") && row.endsWith("Ontology Atlas"), "Shift+F10 打开的菜单关掉后焦点没回到条目：" + row);
      // 右键打开同一个菜单
      await page.getByRole("button", { name: "Ontology Atlas", exact: true }).click({ button: "right" });
      await page.getByRole("menu").waitFor();
      ok(JSON.stringify(await menuLabels(page)) === JSON.stringify(want), "右键菜单与 ⋯ 菜单不一样");
      await page.keyboard.press("Escape");
    });

    await step(page, `versions-${tag}`, async () => {
      await openApp(page, apps.atlasRef);
      await menuOf(page, "Ontology Atlas");
      await page.getByRole("menuitem", { name: /^版本历史/ }).click();
      await page.waitForFunction(() => location.hash.endsWith("/settings#versions"));
      const list = page.getByRole("list", { name: "版本" });
      await list.getByText("v4").first().waitFor({ timeout: 10000 });
      await shot(page, `versions-${tag}`);
      // 设置页的面包屑「<应用名> ›」回到应用页
      await page.getByRole("navigation", { name: "所在位置" }).getByRole("button").click();
      await page.waitForFunction((h) => location.hash === h, appHash(apps.atlasRef), { timeout: 5000 });
      await page.locator("iframe[title]").first().waitFor({ timeout: 15000 });
    });

    await step(page, `temp-${tag}`, async () => {
      // 从「探索应用」打开没固定的应用（我的页签）
      await page.goto(base + "/#/apps/mine");
      await page.reload();
      await page.getByRole("listitem").filter({ hasText: "图谱浏览器" }).getByRole("button", { name: /打开|Open/ }).first().click({ timeout: 15000 });
      await page.waitForFunction((h) => location.hash === h, appHash(apps.graphRef), { timeout: 10000 });
      await page.frameLocator("iframe[title]").locator("body[data-ready='1']").waitFor({ timeout: 20000 });
      await sidebar(page);
      const temp = page.locator(`[data-temp-app="${apps.graphRef}"]`);
      await temp.waitFor({ timeout: 5000 });
      ok((await temp.innerText()).includes("正在查看"), "临时条目没有「正在查看」");
      const boxes = await page.evaluate((ref) => {
        const t = document.querySelector(`[data-temp-app="${ref}"]`).getBoundingClientRect();
        const explore = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "探索应用").getBoundingClientRect();
        const weekly = [...document.querySelectorAll("button[aria-keyshortcuts]")].find((b) => b.textContent.includes("周报助手")).getBoundingClientRect();
        return { t: t.top, explore: explore.top, weekly: weekly.top };
      }, apps.graphRef);
      ok(boxes.weekly < boxes.t && boxes.t < boxes.explore, "临时条目应在固定的应用后面、「探索应用」前面");
      await menuOf(page, "图谱浏览器");
      const labels = await menuLabels(page);
      ok(labels.includes("固定到侧边栏") && !labels.includes("从侧边栏取消固定"), "临时条目的菜单应给「固定到侧边栏」：" + JSON.stringify(labels));
      await geo(page, `temp-${tag}`);
      await shot(page, `c2-temp-${tag}`);
      // 固定 → 变成正式条目；撤销 → 回到临时条目
      await page.getByRole("menuitem", { name: "固定到侧边栏" }).click();
      await temp.waitFor({ state: "detached", timeout: 5000 });
      await page.getByRole("listitem").filter({ hasText: "图谱浏览器" }).first().waitFor();
      await page.getByRole("button", { name: /撤销/ }).click();
      await temp.waitFor({ timeout: 5000 });
      // 离开应用页：消失
      if (narrow(page)) await page.keyboard.press("Escape");
      await page.goto(base + "/#/assets");
      await sidebar(page);
      await page.waitForTimeout(400);
      ok((await page.locator("[data-temp-app]").count()) === 0 && (await page.getByText("正在查看").count()) === 0, "离开应用页后临时条目还在");
      if (narrow(page)) await page.keyboard.press("Escape");
    });

    await step(page, `cmdk-${tag}`, async () => {
      await openApp(page, apps.atlasRef);
      await page.locator("body").click({ position: { x: 2, y: 2 } }).catch(() => {});
      await page.keyboard.press(process.platform === "darwin" ? "Meta+K" : "Control+K");
      const dlg = page.getByRole("dialog");
      await dlg.getByRole("combobox").fill("接着改");
      const first = dlg.getByRole("option").first();
      await first.getByText("接着改「Ontology Atlas」").waitFor({ timeout: 5000 });
      ok((await first.innerText()).includes("E"), "当前应用那一行没有提示 E");
      ok((await dlg.getByRole("option", { name: /接着改「周报助手」/ }).count()) === 1, "⌘K 里没有其他能改的应用");
      await geo(page, `cmdk-${tag}`);
      await shot(page, `c2-cmdk-${tag}`);
      await page.keyboard.press("Enter");
      // 与侧边栏菜单、应用页 E 同一个「接着改」对话框（标题写应用名）
      const iterate = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "接着改「Ontology Atlas」" }) });
      await iterate.waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await iterate.waitFor({ state: "detached", timeout: 5000 });
    });

    await step(page, `E-${tag}`, async () => {
      const frame = await openApp(page, apps.atlasRef);
      // 焦点在应用 iframe 里：按 E 是应用自己的
      await frame.getByRole("searchbox").click();
      await page.keyboard.press("e");
      await page.waitForTimeout(300);
      ok((await page.getByRole("dialog").count()) === 0, "焦点在应用里时按 E 不该打开「接着改」");
      await page.evaluate(() => document.activeElement?.blur());
      await page.locator("body").focus();
      await page.keyboard.press("e");
      const dlg = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "接着改「Ontology Atlas」" }) });
      await dlg.waitFor({ timeout: 5000 });
      await shot(page, `E-iterate-${tag}`);
      await page.keyboard.press("Escape");
    });

    await step(page, `builtin-${tag}`, async () => {
      await page.goto(base + "/#/ontology");
      await page.reload();
      await page.locator('[data-slot="page-title"]').waitFor({ timeout: 15000 });
      await page.waitForTimeout(500);
      await shot(page, `c2-builtin-${tag}`);
    });

    // 英文、日文抽查（1280 与 420 都跑 base + menu）
    for (const [l, badge, label] of [
      ["en", "App", "App settings and permissions"],
      ["ja", "アプリ", "アプリの設定と権限"],
    ]) {
      await step(page, `${l}-${tag}`, async () => {
        await setLocale(page, l);
        const frame = await openApp(page, apps.atlasRef);
        ok((await frame.locator(".kumi-app-badge").innerText()) === badge, `${l} 的「应用」标记不对`);
        await shot(page, `c2-base-${tag}-${l}`);
        await menuOf(page, "Ontology Atlas");
        const labels = await menuLabels(page);
        ok(labels.some((x) => x === label), `${l} 菜单没有「${label}」：${JSON.stringify(labels)}`);
        await geo(page, `${l}-${tag}`);
        await shot(page, `c2-menu-${tag}-${l}`);
        await page.keyboard.press("Escape");
      });
    }
    await setLocale(page, "zh");
    await ctx.close();

    // 只读的人：成员陈默（Atlas 分享到工作空间，他安装了，不能编辑）
    const m = await newCtx(seed.users.member.email, seed.users.member.password, vp);
    await step(m.page, `viewer-${tag}`, async () => {
      await openApp(m.page, apps.atlasRef);
      await menuOf(m.page, "Ontology Atlas");
      const labels = await menuLabels(m.page);
      ok(JSON.stringify(labels) === JSON.stringify(["从侧边栏取消固定", "版本历史 v4", "在新窗口打开", "应用权限"]), `只读的人菜单不对：${JSON.stringify(labels)}`);
      await geo(m.page, `viewer-${tag}`);
      await shot(m.page, `c2-viewer-${tag}`);
      await m.page.keyboard.press("Escape");
      // 按 E 不打开（不能接着改）
      await m.page.locator("body").focus();
      await m.page.keyboard.press("e");
      await m.page.waitForTimeout(300);
      ok((await m.page.getByRole("dialog").filter({ hasText: "接着改" }).count()) === 0, "不能编辑的人按 E 不该打开「接着改」");
    });
    await m.ctx.close();
  }
} finally {
  await browser?.close();
  server.kill();
  executor.close();
  await Promise.allSettled([model.close(), platforms.close?.(), edge.close(), fakeCf.close?.()]);
}
console.log(`\n检查 ${checks} 项；截图在 ${out}`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  " + e);
  process.exit(1);
}
console.log("全部通过");
process.exit(0);
