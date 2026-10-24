// 界面即资产走查（docs/superpowers/specs/2026-10-24-ui-config-asset-design.md；静态稿 2026-10-24-界面即资产-方案.html）：
// 生产构建 + 门槛种子数据（gate-walk-setup + gate/seed）+ 三个应用（app-chrome-walk-setup）；随机端口、临时数据目录、KUMI_SKIP_DOTENV=1，
// 不碰 3008、不读 .env。每一步先断言真实行为再截图：
//   card      会话里说一句 → 确认卡：标题、「现在 / 改后」侧栏与首页、新增绿 / 移动蓝 / 去掉红、图例；确认前侧栏不变
//   applied   点「应用」→ 侧栏当场多出「自动化」（短暂高亮 data-ui-new）、底部「界面已更新 · 撤回」
//   undo      点提示里的「撤回」→ 侧栏回去
//   asset     资产库「界面」：版本（当前 / 旧版 / 团队默认 + 恢复默认）、对比、内容表单（键盘上移后焦点留在同一项）
//   rail      收起的图标栏里也有提上来的入口（1440）
//   home      首页（「今天」按板块）
//   use       成员打开分享来的界面：「用这份界面」对话框里是前后对比
//   en / ja   英文、日文的确认卡与资产页
// 1440×900 与 390×844 两种宽度；浅色 + 暗色取值预览（注入 tokens-dark.css）。
// 用法：npm run build 后 node --import tsx scripts/ui-config-walkthrough.mjs；截图目录 WALK_OUT（默认 docs/product-review/ui-config-asset/shots）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
const out = resolve(process.env.WALK_OUT || "docs/product-review/ui-config-asset/shots");
mkdirSync(out, { recursive: true });
const DARK_CSS = readFileSync(new URL("../src/styles/tokens-dark.css", import.meta.url), "utf8");
const log = (s) => console.log(`[ui-config] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// ---- 脚本模型：三种语言的一句话都声明同一组改动（模型声明结构，服务端校验）
const CHANGE = {
  scope: "me",
  changes: [
    { op: "add", area: "sidebar", item: "automations" },
    { op: "move", area: "today", item: "pending", position: 1 },
    { op: "remove", area: "today", item: "anomaly" },
  ],
};
const SAY = {
  zh: "自动化我天天看，帮我放回侧栏；首页先放等我处理的，指标异常那块不要了",
  en: "I check automations every day, put them back in the sidebar. On Home show what's waiting for me first, and drop metric changes",
  ja: "オートメーションは毎日見るのでサイドバーに戻して。ホームは対応待ちを先頭にして、指標の変化は要らない",
};
const DONE = { zh: "改好了：侧栏加了「自动化」，首页先显示等你处理的，「指标异常」去掉了。底部可以撤回。", en: "Done: Automations is in the sidebar, Home shows what's waiting first, and metric changes are gone. You can undo at the bottom.", ja: "変更しました：サイドバーに「オートメーション」を追加し、ホームは対応待ちを先頭に、指標の変化は外しました。下の「元に戻す」で戻せます。" };
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (!i.tools.length) return { text: "整理一下我的侧栏" };
  const lang = Object.entries(SAY).find(([, s]) => i.lastUser.includes(s.slice(0, 12)))?.[0];
  if (!lang) return { text: "好的。" };
  if (!i.toolResults.length) return { text: lang === "zh" ? "好的，改动有 3 处，先看一下：" : lang === "en" ? "Sure — 3 changes, take a look:" : "3 か所の変更です。確認してください：", calls: [{ id: "ui1", name: "update_ui_config", args: CHANGE }] };
  return { text: DONE[lang] };
});

const platforms = await startGateFakePlatforms();
const SECRET = "ui-config-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fakeCf = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fakeCf, SECRET);
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-ui-config-walk-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "ui-config-walk-pass-1";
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
lastJson(await runChild(["--import", "tsx", "scripts/app-chrome-walk-setup.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_MEMBER: seed.users.member.id }), "发布应用（app-chrome-walk-setup）");
log(`数据就绪：${dataDir}`);

const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-80000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-80000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));

const errors = [];
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  if (!cond) throw new Error(msg);
};
const loginCookie = async (email, password) => {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password }) });
  return r.headers.get("set-cookie").split(";")[0];
};
const ownerCookie = await loginCookie(EMAIL, PASSWORD);
const memberCookie = await loginCookie(seed.users.member.email, seed.users.member.password);
const api = async (method, path, body, cookie = ownerCookie) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
};
const resetUi = () => api("POST", "/ui-config/reset", {});

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const newCtx = async (vp, { lang = "zh", cookie = ownerCookie } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: lang === "en" ? "en-US" : lang === "ja" ? "ja-JP" : "zh-CN" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      localStorage.setItem("kumi-locale", l);
    }, [prep.workspaceId, lang]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_|favicon/.test(m.text()) && errors.push(`[console] ${m.text().slice(0, 300)}`));
    return { ctx, page };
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
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `${name}.png`) });
  };
  const narrow = (page) => page.viewportSize().width < 768;
  const openSidebar = async (page) => {
    if (!narrow(page)) return page.locator("aside").first();
    if (!(await page.locator('[data-nav-drawer][data-state="open"]').count())) await page.getByRole("button", { name: /打开菜单|Open menu|メニューを開く/ }).click();
    await page.locator('[data-nav-drawer][data-state="open"]').waitFor();
    await page.waitForTimeout(300);
    return page.locator("[data-nav-drawer] aside");
  };
  const closeSidebar = async (page) => {
    if (narrow(page) && (await page.locator('[data-nav-drawer][data-state="open"]').count())) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
  };
  /** 页面与可见按钮不横向溢出 */
  const geometry = (page, label) =>
    page
      .evaluate(() => {
        const bad = [];
        const se = document.scrollingElement;
        if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
        for (const el of document.querySelectorAll("[data-ui-config-card] *, [data-ui-config-asset] button, [data-promoted]")) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          if (r.right > innerWidth + 1 || r.left < -1) bad.push(`出界：${(el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30)}`);
        }
        return bad;
      })
      .then((bad) => {
        checks++;
        for (const b of bad) errors.push(`[几何 ${label}] ${b}`);
      });
  const send = async (page, text) => {
    const sid = (await api("POST", "/sessions", {})).id;
    await page.goto(base + `/#/c/${sid}`);
    await page.locator("[data-composer]").waitFor();
    await page.locator("[data-composer]").fill(text);
    await page.keyboard.press("Enter");
    return sid;
  };
  const LABEL = {
    zh: { title: "修改界面：你的侧栏和首页", apply: /^应用/, undo: "撤回", auto: "自动化", updated: "界面已更新", versions: "版本", content: "内容", compare: "对比" },
    en: { title: "Change your layout: sidebar and Home", apply: /^Apply/, undo: "Undo", auto: "Automations", updated: "Layout updated", versions: "Version", content: "Content", compare: "Compare" },
    ja: { title: "自分のレイアウトを変更：サイドバーとホーム", apply: /^適用/, undo: "元に戻す", auto: "オートメーション", updated: "レイアウトを更新しました", versions: "バージョン", content: "内容", compare: "比較" },
  };

  /** 会话里说一句 → 确认卡 → 应用；返回卡片文字 */
  const cardFlow = async (page, lang, tag, { applyAndShoot = true } = {}) => {
    const L = LABEL[lang];
    await resetUi();
    await send(page, SAY[lang]);
    const card = page.locator("[data-approval]").last();
    await page.locator("[data-ui-config-card]").waitFor({ timeout: 30000 });
    const text = await card.innerText();
    ok(text.includes(L.title), `确认卡标题（${lang}）：${text.slice(0, 120)}`);
    ok((await page.locator('[data-ui-pane="sidebar-after"] [data-ui-mark="added"]').innerText()).includes(L.auto), "改后侧栏「自动化」标为新增");
    ok((await page.locator('[data-ui-pane="today-after"] [data-ui-mark="moved"]').count()) >= 1, "首页「等你处理」标为移动");
    ok((await page.locator('[data-ui-pane="today-before"] [data-ui-mark="removed"]').count()) === 1, "首页「指标异常」标为去掉");
    const before = await api("GET", "/ui-config");
    ok(before.sidebar.length === 0, "确认前侧栏不变");
    await card.scrollIntoViewIfNeeded();
    await geometry(page, `card-${tag}`);
    await shot(page, `01-card-${tag}`);
    if (!applyAndShoot) return;
    await card.getByRole("button", { name: L.apply }).first().click();
    const root = await openSidebar(page);
    await root.locator('[data-promoted="nav:automations"]').waitFor({ timeout: 20000 });
    ok((await root.locator('[data-promoted="nav:automations"][data-ui-new]').count()) === 1, "新加的入口短暂高亮");
    ok(await page.locator("[data-sonner-toast]").filter({ hasText: L.updated }).count(), "底部提示「界面已更新」");
    await geometry(page, `applied-${tag}`);
    await shot(page, `02-applied-${tag}`);
    await closeSidebar(page);
  };

  const VIEWPORTS = [
    { name: "1440", width: 1440, height: 900 },
    { name: "390", width: 390, height: 844 },
  ];
  for (const vp of VIEWPORTS) {
    for (const theme of ["light", "dark"]) {
      const tag = `${vp.name}-${theme}`;
      const { ctx, page } = await newCtx(vp);
      await page.goto(base + "/#/");
      await setDark(page, theme === "dark");
      page.on("load", () => void setDark(page, theme === "dark").catch(() => {}));

      await step(page, `card+applied-${tag}`, async () => {
        await cardFlow(page, "zh", tag);
        await setDark(page, theme === "dark");
      });

      await step(page, `undo-${tag}`, async () => {
        await page.locator("[data-sonner-toast]").getByRole("button", { name: "撤回" }).first().click();
        for (let i = 0; i < 40 && (await api("GET", "/ui-config")).sidebar.length; i++) await sleep(150);
        ok((await api("GET", "/ui-config")).sidebar.length === 0, "撤回后侧栏回去");
        const root = await openSidebar(page);
        await page.waitForTimeout(500);
        ok((await root.locator("[data-promoted]").count()) === 0, "侧栏里不再有提上来的入口");
        await shot(page, `03-undone-${tag}`);
        await closeSidebar(page);
      });

      await step(page, `asset-${tag}`, async () => {
        const st = await api("GET", "/ui-config");
        // 回退到会话里改的那一版，资产页有三版可看
        const view0 = await api("GET", `/ui-config/assets/${st.personal.assetId}`);
        const changed = view0.versions.find((v) => v.note?.action === "change");
        await api("POST", `/ui-config/assets/${st.personal.assetId}/revert`, { version: changed.version });
        await page.goto(base + `/#/assets/${st.personal.assetId}`);
        await page.reload();
        await setDark(page, theme === "dark");
        await page.locator("[data-ui-config-asset]").waitFor({ timeout: 15000 });
        const text = await page.locator("[data-ui-config-asset]").innerText();
        ok(/当前/.test(text) && /回退到 v/.test(text) && /撤回上一次修改/.test(text) && /侧栏加「自动化」/.test(text), "版本列表写清每一版：" + text.slice(0, 300));
        ok((await page.locator("[data-ui-team-row]").count()) === 1, "最下面一行是团队默认");
        ok((await page.locator("[data-ui-reset]").count()) === 1, "有「恢复默认」");
        await geometry(page, `asset-${tag}`);
        await shot(page, `04-asset-versions-${tag}`);
        await page.getByRole("button", { name: /和当前对比 v/ }).first().click();
        await page.locator("[data-ui-config-asset] [data-ui-pane]").first().waitFor();
        await shot(page, `05-asset-compare-${tag}`);
        await page.getByRole("tab", { name: "内容" }).click();
        await page.locator('[data-ui-row="today:pending"]').waitFor();
        // 键盘：「上移」后焦点留在同一项
        await page.locator('[data-ui-row="today:connection"] [data-move="up"]').focus();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(150);
        const focused = await page.evaluate(() => document.activeElement?.closest("[data-ui-row]")?.getAttribute("data-ui-row"));
        ok(focused === "today:connection", "上移后焦点还在同一项：" + focused);
        ok((await page.getByText("有还没保存的修改").count()) === 1, "改了没保存有提示");
        await geometry(page, `content-${tag}`);
        await shot(page, `06-asset-content-${tag}`);
        await page.getByRole("button", { name: "放弃更改" }).click();
      });

      if (vp.name === "1440" && theme === "light") {
        await step(page, "rail", async () => {
          await page.goto(base + "/#/");
          await page.reload();
          await page.waitForTimeout(600);
          await page.locator("aside button[data-sidebar-toggle]").first().click();
          await page.waitForTimeout(400);
          const rail = page.locator("aside").first();
          ok((await rail.getByRole("button", { name: "自动化" }).count()) === 1, "图标栏里有提上来的「自动化」");
          await shot(page, "07-rail-1440-light");
          await page.locator("aside button[data-sidebar-toggle]").first().click();
          await page.waitForTimeout(300);
        });
      }

      await step(page, `home-${tag}`, async () => {
        await page.goto(base + "/#/");
        await page.reload();
        await setDark(page, theme === "dark");
        await page.waitForTimeout(800);
        const root = await openSidebar(page);
        ok((await root.locator('[data-promoted="nav:automations"]').count()) === 1, "首页的侧栏里有「自动化」");
        await closeSidebar(page);
        await shot(page, `08-home-${tag}`);
      });
      await ctx.close();
    }
  }

  // ---- 英文、日文：确认卡与资产页（1440 浅色）
  for (const lang of ["en", "ja"]) {
    // 账号上存的界面语言优先于本机：先改账号语言，否则打开时会换回中文
    await api("PATCH", "/auth/locale", { locale: lang });
    const { ctx, page } = await newCtx({ width: 1440, height: 900 }, { lang });
    await page.goto(base + "/#/");
    await page.waitForTimeout(800);
    await step(page, `card-${lang}`, async () => cardFlow(page, lang, `1440-${lang}`));
    await step(page, `asset-${lang}`, async () => {
      const st = await api("GET", "/ui-config");
      await page.goto(base + `/#/assets/${st.personal.assetId}`);
      await page.locator("[data-ui-config-asset]").waitFor({ timeout: 15000 });
      const text = await page.locator("[data-ui-config-asset]").innerText();
      ok(!/[㐀-鿿]{3,}/.test(lang === "en" ? text.replace(/林夏/g, "") : ""), "英文页面没有中文残留");
      await shot(page, `09-asset-${lang}`);
    });
    await ctx.close();
  }
  await api("PATCH", "/auth/locale", { locale: "zh" });

  // ---- 分享：所有者把自己的界面分享给工作空间，成员「用这份界面」
  for (const vp of VIEWPORTS) {
    const { ctx, page } = await newCtx(vp, { cookie: memberCookie });
    await step(page, `use-${vp.name}`, async () => {
      // 所有者的界面：会话里改的那一版（侧栏加「自动化」…）
      let st = await api("GET", "/ui-config");
      const view0 = await api("GET", `/ui-config/assets/${st.personal.assetId}`);
      if (!view0.customized) st = await api("POST", `/ui-config/assets/${st.personal.assetId}/revert`, { version: view0.versions.find((v) => v.note?.action === "change").version });
      await api("PUT", `/assets/${st.personal.assetId}/sharing`, { visibility: "view" });
      await page.goto(base + `/#/assets/${st.personal.assetId}`);
      await page.locator("[data-ui-use]").waitFor({ timeout: 15000 });
      await page.locator("[data-ui-use]").click();
      await page.getByRole("alertdialog").waitFor();
      ok((await page.getByRole("alertdialog").locator('[data-ui-mark="added"]').count()) >= 1, "对话框里有前后对比");
      await geometry(page, `use-${vp.name}`);
      await shot(page, `10-use-${vp.name}`);
      await page.getByRole("alertdialog").getByRole("button", { name: "用这份界面" }).click();
      for (let i = 0; i < 40 && !(await api("GET", "/ui-config", undefined, memberCookie)).sidebar.length; i++) await sleep(150);
      ok((await api("GET", "/ui-config", undefined, memberCookie)).sidebar.some((x) => x.id === "nav:automations"), "成员用了之后侧栏有「自动化」");
      await api("POST", "/ui-config/reset", {}, memberCookie);
    });
    await ctx.close();
  }
} finally {
  await browser?.close().catch(() => {});
  server.kill("SIGTERM");
  await model.close?.();
  await platforms.close?.();
  await edge.close?.();
  await fakeCf.close?.();
  rmSync(dataDir, { recursive: true, force: true });
}
log(`检查 ${checks} 项；问题 ${errors.length} 个`);
for (const e of errors) console.log("  - " + e);
process.exit(errors.length ? 1 : 0);
