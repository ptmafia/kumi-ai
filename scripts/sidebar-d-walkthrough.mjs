// 侧栏方案 D 走查（docs/ui-patterns.md「侧栏结构」；静态稿 2026-10-24-侧栏优化方案.html 第 5 列）：
// 生产构建 + 门槛种子数据（gate-walk-setup + gate/seed）+ 三个应用（app-chrome-walk-setup：Ontology Atlas、周报助手固定，图谱浏览器不固定）；
// 随机端口、临时数据目录、KUMI_SKIP_DOTENV=1，不碰 3008、不读 .env。每一步先断言真实行为再截图：
//   home      新会话 + 方块搜索同一行；没有「团队 / 应用 / 最近」；「工作空间」一行在账号行上方；页面与侧栏不横向滚动
//   menu      键盘：「工作空间」行上 Enter 打开菜单、焦点在第一项（本体）、↓ 移动、Esc 关闭焦点回到行；菜单项与顺序；菜单不出窗口
//   current   从菜单进「本体」：行高亮并写「工作空间 · 本体」，菜单里「本体」aria-current
//   app       固定的应用：行写应用名、行尾 ⋯；未固定的应用：菜单里临时出现（正在查看）
//   pending   有等你处理时「等你处理」行出现（接口返回里注入一个在等确认的会话）
//   cmdk      ⌘K 输入「图谱」：「应用」组里有「图谱浏览器」，回车打开它
//   rail      收起的图标栏：新会话、搜索、对话、工作空间；从图标栏打开同一个菜单（向右弹出）
//   count     1440×760 下不滚动能完整看到的对话条数
//   member    成员没有会话时的空状态
// 1440×900 与 390×844 两种宽度；浅色 + 暗色预览（应用本体还没有暗色主题：注入 src/styles/tokens-dark.css 只为看新组件在暗色取值下的样子）。
// 用法：npm run build 后 node --import tsx scripts/sidebar-d-walkthrough.mjs；截图目录 WALK_OUT（默认 docs/product-review/sidebar-d/shots）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || "docs/product-review/sidebar-d/shots");
mkdirSync(out, { recursive: true });
const DARK_CSS = readFileSync(new URL("../src/styles/tokens-dark.css", import.meta.url), "utf8");
const log = (s) => console.log(`[sidebar-d] ${s}`);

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

const model = await startScriptedModel();
const platforms = await startGateFakePlatforms();
const SECRET = "sidebar-d-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fakeCf = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fakeCf, SECRET);
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-sidebar-d-walk-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "sidebar-d-walk-pass-1";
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
const metrics = {};
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  if (!cond) throw new Error(msg);
};
const appHash = (ref) => `#/apps/${encodeURIComponent(ref)}`;
const CONVERSATION_NAMES = ["近期会议内容", "上周 ROAS 最差的 3 个", "整理客户访谈要点", "Meta 花费周对比", "竞品监测分析", "新品种草方案初稿", "导出 10 月会议纪要", "双 11 预算分配", "落地页跳出率排查", "本体：加入库存对象", "Shopify 订单异常", "邮件召回文案 A/B", "日本站关键词", "KOL 合作清单", "月报模板调整", "TikTok 接入", "广告素材复盘", "618 复盘", "私域社群周报", "达人报价对比", "搜索词扩展", "门店客流分析"];

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  /** pending：bootstrap 与运行中轮询里注入一个在等确认的会话（只为看「等你处理」那一行，不改服务端） */
  const newCtx = async (email, password, vp, { pending = false } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: "zh-CN" });
    await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
      const u = new URL(route.request().url());
      const name = u.hostname.split(".")[0];
      const r = await fetch(`${edge.base}/${name}${u.pathname}${u.search}`, { method: route.request().method() });
      const type = u.pathname.endsWith(".js") ? "text/javascript" : u.pathname.endsWith(".css") ? "text/css" : "text/html; charset=utf-8";
      await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body: Buffer.from(await r.arrayBuffer()) });
    });
    if (pending) {
      const inject = (body, key) => {
        const first = (body.recentSessions ?? [])[0];
        if (!first) return body;
        body[key] = [{ ...first, activeRun: "run_fake", activeRunStatus: "awaiting_approval", pendingCount: 2 }];
        return body;
      };
      await ctx.route(/\/api\/bootstrap(\?|$)/, async (route) => {
        const r = await route.fetch();
        await route.fulfill({ response: r, json: inject(await r.json(), "activeSessions") });
      });
      await ctx.route(/\/api\/sessions\/active(\?|$)/, async (route) => {
        const r = await route.fetch();
        const j = await r.json();
        await route.fulfill({ response: r, json: { ...j, active: [{ id: "x", activeRun: "run_fake", activeRunStatus: "awaiting_approval", pendingCount: 2 }] } });
      });
    }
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
  const api = (page, method, path, body) =>
    page.evaluate(
      async ([method, path, body]) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      [method, path, body],
    );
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
  const shot = async (page, name) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(out, `${name}.png`) });
  };
  const setDark = (page, dark) =>
    page.evaluate(
      ([dark, css]) => {
        document.getElementById("walk-dark")?.remove();
        if (dark) {
          const s = document.createElement("style");
          s.id = "walk-dark";
          s.textContent = css;
          document.head.append(s);
          document.documentElement.dataset.theme = "dark";
        } else delete document.documentElement.dataset.theme;
      },
      [dark, DARK_CSS],
    );
  const narrow = (page) => page.viewportSize().width < 768;
  /** 侧栏的根：宽屏是 aside，窄屏先打开抽屉 */
  const sidebar = async (page) => {
    if (narrow(page)) {
      if (!(await page.locator('[data-nav-drawer][data-state="open"]').count())) await page.getByRole("button", { name: "打开菜单" }).click();
      await page.locator('[data-nav-drawer][data-state="open"]').waitFor();
      await page.waitForTimeout(300);
      return page.locator("[data-nav-drawer] aside");
    }
    return page.locator("aside").first();
  };
  const row = (root) => root.locator("button[data-workspace-row]");
  const noHScroll = (page, label) =>
    page.evaluate(() => {
      const bad = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      const sc = document.querySelector('[data-slot="recent-scroll"]');
      if (sc && sc.scrollWidth > sc.clientWidth + 1) bad.push(`对话列表横向滚动 ${sc.scrollWidth}>${sc.clientWidth}`);
      for (const m of document.querySelectorAll('[role="menu"]')) {
        const r = m.getBoundingClientRect();
        if (r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1) bad.push(`菜单出了窗口 ${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)}`);
        for (const it of m.querySelectorAll('[role="menuitem"] span.truncate')) if (it.scrollWidth > it.clientWidth + 1) bad.push(`菜单项被截断：${it.textContent}`);
      }
      return bad;
    }).then((bad) => {
      checks++;
      for (const b of bad) errors.push(`[几何 ${label}] ${b}`);
    });

  // ---- 准备：多一些对话（列表能滚动，量可见条数）
  {
    const { ctx, page } = await newCtx(EMAIL, PASSWORD, { width: 1440, height: 900 });
    const pub = await api(page, "PATCH", "/settings/publish", { enabled: true });
    ok(pub.status < 300, "开启应用发布失败：" + pub.status);
    for (const name of CONVERSATION_NAMES) {
      const r = await api(page, "POST", "/sessions", { name });
      ok(r.status < 300, `建会话失败：${r.status}`);
    }
    await ctx.close();
  }

  const VIEWPORTS = [
    { name: "1440", width: 1440, height: 900 },
    { name: "390", width: 390, height: 844 },
  ];
  for (const vp of VIEWPORTS) {
    for (const theme of ["light", "dark"]) {
      const tag = `${vp.name}-${theme}`;
      const { ctx, page } = await newCtx(EMAIL, PASSWORD, vp);
      await setDark(page, theme === "dark");

      await step(page, `home-${tag}`, async () => {
        await page.goto(base + "/#/");
        await setDark(page, theme === "dark");
        const root = await sidebar(page);
        const geo = await root.evaluate((aside) => {
          const r = (el) => el?.getBoundingClientRect();
          const nc = [...aside.querySelectorAll("button")].find((b) => b.textContent.trim() === "新会话");
          const search = aside.querySelector("[data-sidebar-search]");
          const ws = aside.querySelector("button[data-workspace-row]");
          const acct = aside.querySelector('[aria-label^="个人菜单"]');
          return { nc: r(nc), search: r(search), ws: r(ws), acct: r(acct), text: aside.innerText };
        });
        ok(geo.nc && geo.search && Math.abs(geo.nc.top - geo.search.top) < 1 && Math.abs(geo.nc.height - geo.search.height) < 1, "新会话与搜索不在同一行 / 不一样高");
        ok(Math.abs(geo.search.width - geo.search.height) < 1, "搜索不是方块");
        ok(geo.ws && geo.acct && geo.ws.bottom <= geo.acct.top, "「工作空间」不在账号行上方");
        ok(!/团队|探索应用|\n最近\n/.test(geo.text), "侧栏里还有「团队 / 探索应用 / 最近」");
        ok((await row(root).innerText()).includes("工作空间"), "没有「工作空间」行");
        await noHScroll(page, `home-${tag}`);
        await shot(page, `01-home-${tag}`);
      });

      await step(page, `menu-${tag}`, async () => {
        const root = await sidebar(page);
        await row(root).focus();
        await page.keyboard.press("Enter");
        const menu = page.getByRole("menu");
        await menu.waitFor({ timeout: 5000 });
        await page.waitForTimeout(250);
        const items = (await page.getByRole("menuitem").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
        ok(JSON.stringify(items.slice(0, 4).map((s) => s.replace(/ \d+$/, ""))) === JSON.stringify(["本体", "资产库", "自动化", "连接与能力"]), "菜单前四项不对：" + items.join("、"));
        ok(items.some((s) => s.endsWith("Ontology Atlas")) && items.some((s) => s.endsWith("周报助手")) && items.at(-1) === "全部应用", "固定的应用 / 全部应用不对：" + items.join("、"));
        ok(!items.some((s) => s.includes("图谱浏览器")), "没固定、也没在看的应用不该出现");
        ok((await page.evaluate(() => document.activeElement?.textContent?.trim())) === "本体", "打开后焦点不在第一项");
        await page.keyboard.press("ArrowDown");
        ok((await page.evaluate(() => document.activeElement?.textContent?.trim())) === "资产库", "↓ 没移到下一项");
        await noHScroll(page, `menu-${tag}`);
        await shot(page, `02-menu-${tag}`);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
        ok((await page.evaluate(() => document.activeElement?.hasAttribute("data-workspace-row"))) === true, "Esc 后焦点没回到「工作空间」行");
      });

      await step(page, `current-${tag}`, async () => {
        const root = await sidebar(page);
        await row(root).click();
        await page.getByRole("menuitem", { name: "本体" }).click();
        await page.waitForURL(/#\/ontology/);
        await page.waitForTimeout(500);
        const r2 = await sidebar(page);
        const text = (await row(r2).innerText()).replace(/\s+/g, " ").trim();
        ok(text === "工作空间 · 本体", "当前项没写在行上：" + text);
        ok(/bg-selected/.test(await row(r2).getAttribute("class")), "「工作空间」行没高亮");
        await row(r2).click();
        await page.getByRole("menu").waitFor();
        ok((await page.locator('[role="menuitem"][aria-current="page"]').innerText()).trim() === "本体", "菜单里当前项不对");
        await shot(page, `03-current-ontology-${tag}`);
        await page.keyboard.press("Escape");
      });

      await step(page, `app-${tag}`, async () => {
        await page.goto(base + "/" + appHash(apps.graphRef));
        await page.reload();
        await setDark(page, theme === "dark");
        await page.frameLocator("iframe[title]").locator("body[data-ready='1']").waitFor({ timeout: 20000 });
        const root = await sidebar(page);
        const text = (await row(root).innerText()).replace(/\s+/g, " ").trim();
        ok(text === "工作空间 · 图谱浏览器", "应用页上行文字不对：" + text);
        ok((await root.getByRole("button", { name: "应用操作 · 图谱浏览器" }).count()) === 1, "行尾没有当前应用的 ⋯");
        await row(root).click();
        await page.getByRole("menu").waitFor();
        const temp = page.locator('[role="menuitem"][aria-current="page"]');
        ok((await temp.innerText()).includes("正在查看"), "没固定的应用没临时出现在菜单里");
        await noHScroll(page, `app-${tag}`);
        await shot(page, `04-app-unpinned-menu-${tag}`);
        await page.keyboard.press("Escape");
        // ⋯：同一个应用菜单，有「固定」
        await root.getByRole("button", { name: "应用操作 · 图谱浏览器" }).click();
        await page.getByRole("menuitem", { name: "固定", exact: true }).waitFor({ timeout: 5000 });
        await noHScroll(page, `app-menu-${tag}`);
        await shot(page, `05-app-actions-${tag}`);
        await page.keyboard.press("Escape");
      });

      await step(page, `cmdk-${tag}`, async () => {
        await page.goto(base + "/#/");
        await page.waitForTimeout(400);
        if (narrow(page)) {
          await (await sidebar(page)).locator("[data-sidebar-search]").click();
        } else {
          await page.locator("body").click({ position: { x: vp.width - 20, y: vp.height - 20 } }).catch(() => {});
          await page.keyboard.press("Meta+k");
        }
        const input = page.getByRole("combobox");
        await input.waitFor({ timeout: 5000 });
        await input.fill("图谱");
        const option = page.getByRole("option", { name: /图谱浏览器/ }).first();
        await option.waitFor({ timeout: 5000 });
        await setDark(page, theme === "dark");
        await shot(page, `06-cmdk-app-${tag}`);
        await page.keyboard.press("Enter");
        await page.waitForURL(new RegExp(encodeURIComponent(apps.graphRef).replace(/[%]/g, "%")), { timeout: 5000 });
      });

      if (vp.name === "1440") {
        await step(page, `rail-${tag}`, async () => {
          await page.goto(base + "/#/");
          await page.waitForTimeout(400);
          await page.getByRole("button", { name: "收起侧栏" }).click();
          await page.waitForTimeout(400);
          const rail = page.locator("aside").first();
          for (const name of ["新会话", "搜索", "全部会话", "工作空间"]) ok((await rail.getByRole("button", { name, exact: true }).count()) === 1, `图标栏没有「${name}」`);
          await setDark(page, theme === "dark");
          await shot(page, `07-rail-${tag}`);
          await rail.getByRole("button", { name: "工作空间", exact: true }).click();
          await page.getByRole("menu").waitFor();
          await noHScroll(page, `rail-menu-${tag}`);
          await shot(page, `08-rail-menu-${tag}`);
          await page.keyboard.press("Escape");
          await page.getByRole("button", { name: "展开侧栏" }).click();
          await page.waitForTimeout(300);
        });
      }
      await ctx.close();

      // 有等你处理的事
      const p = await newCtx(EMAIL, PASSWORD, vp, { pending: true });
      await step(p.page, `pending-${tag}`, async () => {
        await setDark(p.page, theme === "dark");
        const root = await sidebar(p.page);
        await root.getByRole("button", { name: "2 项等你处理" }).waitFor({ timeout: 5000 });
        await shot(p.page, `09-pending-${tag}`);
      });
      await p.ctx.close();
    }
  }

  // ---- 760 高：不滚动能完整看到几条对话
  {
    const { ctx, page } = await newCtx(EMAIL, PASSWORD, { width: 1440, height: 760 });
    await step(page, "count-760", async () => {
      await page.goto(base + "/#/");
      await page.waitForTimeout(600);
      const n = await page.evaluate(() => {
        const sc = document.querySelector('[data-slot="recent-scroll"]');
        const head = document.querySelector('[data-slot="recent-head"]').getBoundingClientRect();
        const box = sc.getBoundingClientRect();
        return [...sc.querySelectorAll("button[data-roving-id]")].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.top >= head.bottom - 0.5 && r.bottom <= box.bottom + 0.5;
        }).length;
      });
      metrics.visibleAt760 = n;
      ok(n >= 12, `760 高只看得到 ${n} 条对话`);
      await shot(page, "10-count-760");
    });
    await ctx.close();
  }

  // ---- 成员：没有会话的空状态；菜单项一样
  {
    const m = await newCtx(seed.users.member.email, seed.users.member.password, { width: 1440, height: 900 });
    await step(m.page, "member-empty", async () => {
      const root = await sidebar(m.page);
      const text = await root.innerText();
      metrics.memberHasSessions = !text.includes("还没有会话");
      ok((await row(root).count()) === 1, "成员没有「工作空间」行");
      await row(root).click();
      await m.page.getByRole("menu").waitFor();
      const items = (await m.page.getByRole("menuitem").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim().replace(/ \d+$/, ""));
      ok(items.slice(0, 4).join() === "本体,资产库,自动化,连接与能力" && items.at(-1) === "全部应用", "成员的菜单项不对：" + items.join("、"));
      await shot(m.page, "11-member-menu");
      await m.page.keyboard.press("Escape");
    });
    await m.ctx.close();
    const v = await newCtx(seed.users.viewer.email, seed.users.viewer.password, { width: 1440, height: 900 });
    await step(v.page, "viewer", async () => {
      const root = await sidebar(v.page);
      ok((await root.getByRole("button", { name: "新会话" }).count()) === 0, "查看者不该有「新会话」");
      ok((await root.locator("[data-sidebar-search]").innerText()).includes("搜索"), "查看者的搜索不是整行");
      await shot(v.page, "12-viewer");
    });
    await v.ctx.close();
  }
} finally {
  await browser?.close();
  server.kill();
  await Promise.allSettled([model.close(), platforms.close?.(), edge.close(), fakeCf.close?.()]);
}
console.log(`\n检查 ${checks} 项；截图在 ${out}；${JSON.stringify(metrics)}`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  " + e);
  process.exit(1);
}
console.log("全部通过");
process.exit(0);
