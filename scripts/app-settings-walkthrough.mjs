// 应用设置走查（#/apps/<ref>/settings，docs/APPS.md「应用设置」）：生产构建 + 随机端口 + KUMI_SKIP_DOTENV=1 + 门槛种子数据
// （scripts/gate-walk-setup.ts + scripts/gate/seed.ts）+ 本地执行器（sandbox/local-executor）+ 假 Cloudflare 与本地边缘（应用真的在浏览器里跑、
// 真的调 Kumi）。在真实浏览器里操作一遍：
//   1. 换图标三种方式（内置图标 + 颜色、表情、上传图片），侧边栏跟着变；
//   2. 改名：访问地址不变，侧边栏与探索应用同步；
//   3. 谁能用：指定的人（张伟）→ 张伟能打开、王芳打不开；工作空间所有人 → 王芳也能打开；
//   4. 它能做什么：张伟撤回「保存只属于你的应用数据」→ 应用里调 kumi.data 被拒；重新允许 → 恢复；
//   5. 回到 v1：应用里显示的是 v1 的内容；
//   6. 停用 → 张伟打不开；重新启用 → 恢复；
//   7. 删除 → 设置页 404。
// 另在 1280 / 420 × 中英日截图，检查没有横向滚动、页头按钮在视口里。截图放 /tmp/kumi-appsettings/。
// 用法：npm run build && node --import tsx scripts/app-settings-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { chromium } from "playwright-core";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startFakeEdge } from "../tests/helpers/fake-edge.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve("dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error("先运行 npm run build");
const out = process.env.WALK_OUT || "/tmp/kumi-appsettings";
mkdirSync(out, { recursive: true });
const T0 = Date.now();
const log = (s) => process.stderr.write(`[app-settings-walk ${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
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

// ---- 图片样本（上传图标用）：64×64 的 PNG，带一个文本块（服务端应去掉）
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function png(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([x * 4, y * 4, 160], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("tEXt", Buffer.from("Comment\0secret")), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const pngPath = join(out, "upload-icon.png");
writeFileSync(pngPath, png(64, 64));

// ---- 环境：脚本模型、门槛假平台、本地执行器、假 Cloudflare + 本地边缘
const model = await startScriptedModel();
const platforms = await startGateFakePlatforms();
const sbxRoot = mkdtempSync(join(tmpdir(), "kumi-appsettings-sbx-"));
const executor = createLocalExecutor({ rootDir: sbxRoot, authToken: "walk" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorBase = `http://127.0.0.1:${executor.address().port}/`;
const SECRET = "appsettings-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fake = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fake, SECRET);
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";
const MEMBER_PASSWORD = "member-walk-pass-1";
const cfEnv = {
  CF_API_BASE: fake.base,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
  CF_DISPATCH_SECRET: SECRET,
};
const dataDir = mkdtempSync(join(tmpdir(), "kumi-appsettings-data-"));
const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false", ...cfEnv });
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "门槛准备（gate-walk-setup）");
lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "门槛种子数据（gate/seed）");
const setup = lastJson(await runChild(["--import", "tsx", "scripts/app-settings-walk-setup.ts"], { ...baseEnv, WALK_WORKSPACE: prep.workspaceId, WALK_OWNER: prep.userId, WALK_MEMBER_PASSWORD: MEMBER_PASSWORD }), "应用准备");
log(`数据就绪：${dataDir}，应用 ${setup.ref}`);

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", CF_SANDBOX_URL: executorBase, CF_SANDBOX_TOKEN: "walk", ...cfEnv });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-20000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-20000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务 ${base}`);

const errors = [];
const passed = [];
let shots = 0;
let browser;
const login = async (email, password) => {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password }) });
  if (r.status >= 400) throw new Error("登录失败：" + (await r.text()));
  return r.headers.get("set-cookie").split(";")[0];
};
const apiAs = (cookie) => async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
try {
  const OWNER = await login(EMAIL, PASSWORD);
  const MEMBER = await login(setup.members[0].email, MEMBER_PASSWORD);
  const OTHER = await login(setup.members[1].email, MEMBER_PASSWORD);
  const ownerApi = apiAs(OWNER);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  /** 一个浏览器页：登录、工作空间、界面语言；应用的子域名转到本地边缘 */
  const open = async (cookie, { width = 1280, height = 820, lang = "zh" } = {}) => {
    // 界面语言以服务端的账号设置为准（本地与服务端不一致时页面会按服务端重载）
    await apiAs(cookie)("PATCH", "/auth/locale", { locale: lang });
    const ctx = await browser.newContext({ viewport: { width, height }, locale: { zh: "zh-CN", en: "en-US", ja: "ja-JP" }[lang] });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      localStorage.setItem("kumi-locale", l);
    }, [prep.workspaceId, lang]);
    await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
      const u = new URL(route.request().url());
      const name = u.hostname.split(".")[0];
      const r = await fetch(`${edge.base}/${name}${u.pathname}${u.search}`, { method: route.request().method() });
      const type = u.pathname.endsWith(".js") ? "text/javascript" : u.pathname.endsWith(".html") || u.pathname.endsWith("/") ? "text/html; charset=utf-8" : (r.headers.get("content-type") ?? "application/octet-stream");
      await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body: Buffer.from(await r.arrayBuffer()) });
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_/.test(m.text()) && errors.push(`[console] ${m.text()}`));
    return { ctx, page };
  };
  const shot = async (page, name) => (await page.waitForTimeout(350), page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${name}.png`), fullPage: false }));
  const step = async (name, fn, page) => {
    try {
      await fn();
      passed.push(name);
      log(`✔ ${name}`);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      log(`✖ ${name}：${e.message.split("\n")[0]}`);
      if (page) await shot(page, `${name}-失败`).catch(() => {});
    }
  };
  /** 只改 hash 的 goto 不会重新加载页面：先去地址再刷新，拿到服务端的最新状态 */
  const visit = async (page, url) => {
    await page.goto(url);
    await page.reload();
  };
  const settingsUrl = (section) => `${base}/#/apps/${encodeURIComponent(setup.ref)}/settings${section ? "#" + section : ""}`;
  const appUrl = `${base}/#/apps/${encodeURIComponent(setup.ref)}`;
  const gotoSettings = async (page, section) => {
    await visit(page, settingsUrl(section));
    await page.locator("#basics").waitFor({ timeout: 20000 });
  };
  const saveBar = (page) => page.locator("[data-app-settings-savebar]");
  const save = async (page, confirmText) => {
    await saveBar(page).getByRole("button", { name: "保存" }).click();
    if (confirmText) {
      const dlg = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await dlg.getByText(confirmText).first().waitFor({ timeout: 5000 });
      await dlg.getByRole("button", { name: "保存" }).click();
    }
    await saveBar(page).waitFor({ state: "detached", timeout: 10000 });
  };
  const settingsOf = async (api) => (await api("GET", `/apps/${encodeURIComponent(setup.ref)}/settings`)).body;
  const sidebarIconSrc = (page) => page.locator(`nav img, aside img`).evaluateAll((imgs) => imgs.map((i) => i.getAttribute("src")).filter((s) => s && s.startsWith("data:image/")));
  /** 几何：没有横向滚动；页头里的按钮在视口里 */
  const geometry = async (page, label) => {
    const r = await page.evaluate(() => {
      const se = document.scrollingElement;
      const sc = document.querySelector("[data-app-settings-scroll]");
      const bad = [];
      if (se.scrollWidth > window.innerWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${window.innerWidth}`);
      if (sc && sc.scrollWidth > sc.clientWidth + 1) bad.push(`内容区横向滚动 ${sc.scrollWidth}>${sc.clientWidth}`);
      for (const b of document.querySelectorAll('[data-slot="page-bar"] button')) {
        const rc = b.getBoundingClientRect();
        if (rc.width && (rc.right > window.innerWidth + 1 || rc.left < -1)) bad.push(`页头按钮出界：${b.textContent}`);
      }
      for (const s of document.querySelectorAll("section")) {
        const rc = s.getBoundingClientRect();
        if (rc.right > window.innerWidth + 1) bad.push(`区块出界：${s.id}`);
      }
      return bad;
    });
    if (r.length) throw new Error(`${label}：${r.join("；")}`);
  };

  const { page: op } = await open(OWNER);
  await gotoSettings(op);
  await shot(op, "作者-初始-1280-zh");

  await step(
    "换图标：内置图标 + 颜色",
    async () => {
      await op.locator("[data-app-icon-trigger]").click();
      const picker = op.locator("[data-app-icon-picker]");
      await picker.waitFor();
      await op.waitForTimeout(250);
      await picker.locator('label[title="喇叭"]').click();
      await picker.locator('label[title="青"]').click();
      await shot(op, "图标弹层-内置图标");
      await op.keyboard.press("Escape");
      if (!(await saveBar(op).innerText()).includes("1 处")) throw new Error("保存条没显示 1 处修改");
      await save(op);
      const s = await settingsOf(ownerApi);
      if (s.icon?.kind !== "glyph" || s.icon.glyph !== "megaphone" || s.icon.color !== "#0f766e") throw new Error("服务端图标不对：" + JSON.stringify(s.icon));
      await op.waitForTimeout(500);
      if (!(await sidebarIconSrc(op)).includes(s.detail.iconUrl)) throw new Error("侧边栏没换成新图标");
    },
    op,
  );
  await step(
    "换图标：表情",
    async () => {
      await op.locator("[data-app-icon-trigger]").click();
      const picker = op.locator("[data-app-icon-picker]");
      await picker.waitFor();
      await op.waitForTimeout(250);
      await picker.getByRole("tab", { name: "表情" }).click();
      await picker.locator('label[title="🎯"]').click();
      await shot(op, "图标弹层-表情");
      await op.keyboard.press("Escape");
      await save(op);
      const s = await settingsOf(ownerApi);
      if (s.icon?.kind !== "emoji" || s.icon.emoji !== "🎯") throw new Error("服务端图标不对：" + JSON.stringify(s.icon));
    },
    op,
  );
  await step(
    "换图标：上传图片（重绘后上传，服务端去掉文本块）",
    async () => {
      await op.locator("[data-app-icon-trigger]").click();
      const picker = op.locator("[data-app-icon-picker]");
      await picker.getByRole("tab", { name: "上传图片" }).click();
      await picker.locator('input[type="file"]').setInputFiles(pngPath);
      await op.waitForFunction(() => document.querySelector("[data-app-icon-trigger] img")?.getAttribute("src")?.startsWith("data:image/webp") || document.querySelector("[data-app-icon-trigger] img")?.getAttribute("src")?.startsWith("data:image/png"), null, { timeout: 10000 });
      await shot(op, "图标弹层-上传图片");
      await op.keyboard.press("Escape");
      await save(op);
      const s = await settingsOf(ownerApi);
      if (s.icon?.kind !== "image" || !/^data:image\/(webp|png);base64,/.test(s.detail.iconUrl)) throw new Error("服务端图标不对：" + JSON.stringify(s.icon));
      if (Buffer.from(s.detail.iconUrl.split(",")[1], "base64").includes(Buffer.from("secret"))) throw new Error("文本块没去掉");
      await op.waitForTimeout(500);
      if (!(await sidebarIconSrc(op)).includes(s.detail.iconUrl)) throw new Error("侧边栏没换成上传的图标");
    },
    op,
  );
  await step(
    "改名：访问地址不变，侧边栏与探索应用同步；撤销能撤回草稿",
    async () => {
      const before = await settingsOf(ownerApi);
      const name = op.getByLabel("名称", { exact: true });
      await name.fill("草稿名字");
      await saveBar(op).getByRole("button", { name: "撤销" }).click();
      if ((await name.inputValue()) !== before.detail.name) throw new Error("撤销后名字没回去");
      await name.fill("周年庆报名");
      await op.getByLabel("一句话介绍").fill("报名、签到一张表搞定");
      if (!(await saveBar(op).innerText()).includes("2 处")) throw new Error("保存条没显示 2 处修改");
      await shot(op, "改名-保存条");
      await save(op);
      const after = await settingsOf(ownerApi);
      if (after.detail.name !== "周年庆报名") throw new Error("名字没改");
      if (after.detail.url !== before.detail.url) throw new Error("访问地址变了");
      await op.locator("nav, aside").getByText("周年庆报名").first().waitFor({ timeout: 5000 });
      await op.goto(`${base}/#/apps/mine`);
      await op.getByText("周年庆报名").first().waitFor({ timeout: 10000 });
      await op.getByText("报名、签到一张表搞定").first().waitFor({ timeout: 5000 });
      await shot(op, "探索应用-改名后");
    },
    op,
  );

  // 张伟、王芳的页面
  const { page: mp } = await open(MEMBER);
  const { page: xp } = await open(OTHER);
  await step(
    "谁能用：指定的人（张伟）→ 张伟能打开，王芳打不开",
    async () => {
      await gotoSettings(op, "sharing");
      await op.getByRole("radio", { name: /指定的人/ }).check();
      await op.getByRole("combobox", { name: "添加同事" }).click();
      await op.getByRole("option", { name: /张伟/ }).click();
      await shot(op, "谁能用-指定的人");
      await save(op, "让更多人能用");
      const s = await settingsOf(ownerApi);
      if (s.access.mode !== "people" || s.access.people.map((p) => p.userId).join() !== "u_walk_member") throw new Error("服务端不是指定张伟：" + JSON.stringify(s.access));
      await visit(mp, appUrl);
      await mp.getByRole("button", { name: /安装|打开|确认/ }).first().waitFor({ timeout: 15000 });
      await shot(mp, "张伟-授权页");
      await visit(xp, appUrl);
      await xp.getByText("找不到这个应用").waitFor({ timeout: 15000 });
      await shot(xp, "王芳-打不开");
    },
    op,
  );
  await step(
    "张伟安装并打开：应用里 kumi.data 可用",
    async () => {
      const install = mp.getByRole("button", { name: /安装并打开|安装|确认/ }).first();
      await install.click();
      await mp.frameLocator("iframe").getByText("数据可用").waitFor({ timeout: 25000 });
      await shot(mp, "张伟-应用里数据可用");
    },
    mp,
  );
  await step(
    "它能做什么：张伟撤回「保存只属于你的应用数据」→ 应用调用被拒；重新允许 → 恢复",
    async () => {
      await gotoSettings(mp, "permissions");
      const row = mp.locator("#permissions li").filter({ hasText: "只属于你" });
      await row.getByRole("button", { name: "撤回" }).click();
      await row.getByText("已撤回").waitFor({ timeout: 5000 });
      await shot(mp, "张伟-撤回权限");
      await visit(mp, appUrl);
      await mp.frameLocator("iframe").getByText(/数据被拒：permission_denied/).waitFor({ timeout: 25000 });
      await shot(mp, "张伟-撤回后应用被拒");
      await gotoSettings(mp, "permissions");
      await mp.locator("#permissions li").filter({ hasText: "只属于你" }).getByRole("button", { name: "允许" }).click();
      await mp.locator("#permissions li").filter({ hasText: "只属于你" }).getByText("已允许").waitFor({ timeout: 5000 });
      await visit(mp, appUrl);
      await mp.frameLocator("iframe").getByText("数据可用").waitFor({ timeout: 25000 });
    },
    mp,
  );
  await step(
    "张伟（不是作者）看到的设置页：只读，不显示停用与删除、不显示改名",
    async () => {
      await gotoSettings(mp);
      if (await mp.locator("#danger").count()) throw new Error("非作者看到了停用与删除");
      if (await mp.getByLabel("名称", { exact: true }).count()) throw new Error("非作者看到了名称输入框");
      if (await mp.getByRole("radio", { name: /仅自己/ }).count()) throw new Error("非作者看到了谁能用的选项");
      await geometry(mp, "张伟 1280");
      await shot(mp, "张伟-只读设置-1280-zh");
    },
    mp,
  );
  await step(
    "谁能用：工作空间所有人 → 王芳也能打开",
    async () => {
      await gotoSettings(op, "sharing");
      await op.getByRole("radio", { name: /工作空间所有人/ }).check();
      await save(op, "让更多人能用");
      await visit(xp, appUrl);
      await xp.getByRole("button", { name: /安装|打开|确认/ }).first().waitFor({ timeout: 15000 });
      await shot(xp, "王芳-所有人后能打开");
    },
    op,
  );
  await step(
    "回到 v1：确认后发布成新版本，应用里显示 v1 的内容",
    async () => {
      await gotoSettings(op, "versions");
      await shot(op, "版本-列表");
      const v1 = op.locator("#versions li").filter({ hasText: "v1" }).filter({ hasText: "第一版" });
      await v1.getByRole("button", { name: "回到这个版本" }).click();
      const dlg = op.getByRole("alertdialog").or(op.getByRole("dialog"));
      await dlg.getByRole("button", { name: "回到这个版本" }).click();
      await op.locator("#versions li").filter({ hasText: "回到 v1 的内容" }).waitFor({ timeout: 15000 });
      const s = await settingsOf(ownerApi);
      if (s.detail.version !== 3) throw new Error("版本号不是 v3：" + s.detail.version);
      await visit(op, appUrl);
      await op.frameLocator("iframe").getByText("版本 v1").waitFor({ timeout: 25000 });
      await shot(op, "回到v1-应用内容");
    },
    op,
  );
  await step(
    "嵌入到其他网站：默认收起，展开后复制按钮在；说明照事实写",
    async () => {
      await gotoSettings(op, "versions");
      const toggle = op.getByRole("button", { name: "嵌入到其他网站" });
      if ((await toggle.getAttribute("aria-expanded")) !== "false") throw new Error("默认不是收起");
      await toggle.click();
      await op.getByText("不用登录，也不受「谁能用」限制").waitFor();
      await op.getByRole("button", { name: "复制嵌入代码" }).waitFor();
      await shot(op, "嵌入-展开");
    },
    op,
  );
  await step(
    "停用 → 张伟打不开；重新启用 → 张伟又能用",
    async () => {
      await gotoSettings(op);
      await op.locator("#danger").getByRole("button", { name: "停用" }).click();
      const dlg = op.getByRole("alertdialog").or(op.getByRole("dialog"));
      await dlg.getByRole("button", { name: "停用" }).click();
      await op.getByText("应用已停用：大家暂时打不开").waitFor({ timeout: 15000 });
      await shot(op, "停用后-设置页");
      await visit(mp, appUrl);
      await mp.getByText("应用已停用").first().waitFor({ timeout: 15000 });
      await shot(mp, "张伟-停用后");
      await op.locator("#danger").getByRole("button", { name: "重新启用" }).click();
      await op.getByText("应用已停用：大家暂时打不开").waitFor({ state: "detached", timeout: 15000 });
      await visit(mp, appUrl);
      await mp.frameLocator("iframe").getByText("数据可用").waitFor({ timeout: 25000 });
    },
    op,
  );
  await step(
    "离开提醒：有未保存的修改时点侧边栏会先问",
    async () => {
      await gotoSettings(op);
      await op.getByLabel("名称", { exact: true }).fill("还没保存的名字");
      await op.goto(`${base}/#/assets`).catch(() => {});
      await op.evaluate(() => (location.hash = "#/assets"));
      await op.getByText("放弃未保存的更改？").waitFor({ timeout: 5000 });
      await shot(op, "离开提醒");
      await op.getByRole("button", { name: "取消" }).click();
      await saveBar(op).getByRole("button", { name: "撤销" }).click();
    },
    op,
  );
  await step(
    "键盘：Tab 能到换图标、名称、谁能用；弹层 Esc 关闭、焦点回到图标按钮",
    async () => {
      await gotoSettings(op);
      const trigger = op.locator("[data-app-icon-trigger]");
      await trigger.focus();
      await op.keyboard.press("Enter");
      await op.locator("[data-app-icon-picker]").waitFor();
      await op.keyboard.press("Escape");
      await op.locator("[data-app-icon-picker]").waitFor({ state: "detached" });
      const focused = await op.evaluate(() => document.activeElement?.hasAttribute("data-app-icon-trigger"));
      if (!focused) throw new Error("Esc 后焦点没回到图标按钮");
      await op.keyboard.press("Tab");
      const label = await op.evaluate(() => document.activeElement?.id);
      if (label !== "app-settings-name") throw new Error("Tab 没到名称：" + label);
    },
    op,
  );

  // ---- 截图与几何：1280 / 420 × 中英日（作者）
  for (const lang of ["zh", "en", "ja"])
    for (const [w, h] of [
      [1280, 820],
      [420, 860],
    ]) {
      const { page, ctx } = await open(OWNER, { width: w, height: h, lang });
      await step(
        `几何与截图 ${w} ${lang}`,
        async () => {
          await gotoSettings(page);
          await page.waitForTimeout(400);
          await geometry(page, `${w} ${lang}`);
          await shot(page, `作者-${w}-${lang}`);
          await page.locator("[data-app-settings-scroll]").evaluate((el) => el.scrollTo(0, el.scrollHeight));
          await page.waitForTimeout(200);
          await shot(page, `作者-${w}-${lang}-底部`);
          if (w === 420) {
            await page.locator("[data-app-settings-scroll]").evaluate((el) => el.scrollTo(0, 0));
            await page.locator("[data-app-icon-trigger]").click();
            await page.waitForTimeout(250);
            const r = await page.locator("[data-app-icon-picker]").boundingBox();
            if (!r || r.x < 0 || r.x + r.width > w + 1) throw new Error("图标弹层出界：" + JSON.stringify(r));
            await shot(page, `图标弹层-${w}-${lang}`);
            await page.keyboard.press("Escape");
            await page.getByLabel(lang === "zh" ? "名称" : lang === "en" ? "Name" : "名前", { exact: true }).fill("x");
            await page.locator("[data-app-settings-savebar]").waitFor();
            await geometry(page, `${w} ${lang} 保存条`);
            await shot(page, `保存条-${w}-${lang}`);
          }
        },
        page,
      );
      await ctx.close();
    }
  await ownerApi("PATCH", "/auth/locale", { locale: "zh" });
  {
    const { page, ctx } = await open(MEMBER, { width: 420, height: 860 });
    await step(
      "张伟只读页 420",
      async () => {
        await gotoSettings(page);
        await geometry(page, "张伟 420");
        await shot(page, "张伟-只读设置-420-zh");
      },
      page,
    );
    await ctx.close();
  }

  await step(
    "删除：确认里写清删什么；删掉后设置页 404、张伟的侧边栏里没有了",
    async () => {
      await gotoSettings(op);
      await op.locator("#danger").getByRole("button", { name: "删除应用" }).click();
      const dlg = op.getByRole("alertdialog").or(op.getByRole("dialog"));
      await dlg.getByText("会一起删除，不能恢复").waitFor();
      await shot(op, "删除-确认");
      await dlg.getByRole("button", { name: "删除", exact: true }).click();
      await op.waitForURL(/#\/apps\/mine/, { timeout: 15000 });
      const s = await ownerApi("GET", `/apps/${encodeURIComponent(setup.ref)}/settings`);
      if (s.status !== 404) throw new Error("删除后设置页不是 404：" + s.status);
      const pinned = await apiAs(MEMBER)("GET", "/apps");
      if (pinned.body.some((a) => a.ref === setup.ref)) throw new Error("张伟的目录里还有");
    },
    op,
  );
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  executor.close();
  await edge.close?.().catch?.(() => {});
  await fake.close().catch(() => {});
  await platforms.close?.().catch?.(() => {});
  await model.close?.().catch?.(() => {});
}
console.log(`\n通过 ${passed.length} 项；截图 ${shots} 张，在 ${out}`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  " + e);
}
// 假平台、边缘、执行器里还有长连接：走完直接退出
process.exit(errors.length ? 1 : 0);
