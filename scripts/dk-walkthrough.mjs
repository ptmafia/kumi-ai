// DK 暗色主题走查（docs/superpowers/specs/2026-10-26-dk-design.md）：生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）
// + 脚本模型 + 门槛假平台 + 门槛种子数据（gate-walk-setup + gate/seed：40 个本体、假 Meta / Google Ads / Shopify / GA4 集成）+ 三个应用（app-chrome-walk-setup）。
// 浏览器报告系统是深色（colorScheme: "dark"），账号上没设过外观 → 走「跟随系统」的真实路径。每一步先断言真实行为再截图：
//   P  主要页面 × 1440 / 390 × 中英日：截图 + 对比度扫描（每个可见文字节点的前景色对它实际的背景色，正文 < 4.5、大字 < 3 记下来）+ 页面不横向滚动
//   M  账号菜单键盘可达：→ 打开「外观」子菜单、↓ Enter 选「浅色」立即变浅、账号上存了 light；再选「深色」；最后「跟随系统」
//   F  保存失败：PATCH /auth/theme 返回 500 → 外观退回、提示「外观没有换成」
//   A  应用：模板跟随的应用（data-kumi-theme="follow"）iframe 里是暗色、切到浅色时跟着变；不跟随的应用保持浅色且不透明
//   X  别的标签页换了外观，这个标签页跟着换；系统切到浅色时跟随系统的页面跟着变
//   L  登录页、OAuth 回调页（cookie 选深色 / 跟随系统）；焦点环；减少动态效果
// 用法：npm run build 后 node --import tsx scripts/dk-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/dk/pages）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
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
const out = resolve(process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/dk/pages"));
mkdirSync(out, { recursive: true });
const log = (s) => process.stderr.write(`[dk] ${s}\n`);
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

const model = await startScriptedModel();
// 会话正文的 Markdown（代码块、表格、引用、列表、链接）：问「排版示例」时脚本模型回这一段
const MD = [
  "上周各渠道的表现如下，**ROAS 最高的是搜索**。",
  "",
  "| 渠道 | 花费 | ROAS | 环比 |",
  "| --- | ---: | ---: | ---: |",
  "| Meta 广告 | ¥46,350 | 1.78 | -4.2% |",
  "| Google Ads | ¥31,200 | 2.41 | +6.8% |",
  "| 搜索品牌词 | ¥8,900 | 3.65 | +1.1% |",
  "",
  "> 口径：ROAS = 平台自报的转化价值 ÷ 花费；默认口径，团队还没确认。",
  "",
  "下一步可以：",
  "1. 把 Meta 预算往搜索挪 10%",
  "2. 看一下 `2611_retarget` 的落地页",
  "",
  "```sql",
  "select channel, sum(spend) as spend, sum(value) / sum(spend) as roas",
  "from ad_daily where day between '2026-10-19' and '2026-10-25'",
  "group by channel order by roas desc;",
  "```",
  "",
  "详细口径见 [帮助：指标与口径](https://help.example.com/zh/ontology/metrics/)。",
].join("\n");
model.setScript("kumi-walk", (i) => (/排版示例/.test(String(i.lastUser)) ? { text: MD } : { text: "好的。" }));
const platforms = await startGateFakePlatforms();
const SECRET = "dk-walk-secret";
const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fakeCf = await startFakeCloudflare(CF);
const edge = await startFakeEdge(fakeCf, SECRET);
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-dk-walk-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "dk-walk-pass-1";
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
process.once("exit", () => server.exitCode === null && server.kill("SIGKILL"));
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));

const errors = [];
const passed = [];
const check = (cond, what) => {
  (cond ? passed : errors).push(what);
  log(`${cond ? "✔" : "✖"} ${what}`);
};
/** 每页的对比度发现：{ page, width, lang, items } */
const contrast = [];

/**
 * 在页面里扫一遍可见文字的对比度（WCAG 2.x）：前景色叠到它实际的背景上（逐层往上找不透明的底，半透明的层按 alpha 合成）。
 * 跳过：iframe 里、祖先有 opacity < 1（禁用态与装饰）、背景里有渐变或图片（算不准）、aria-hidden 的装饰。
 */
function scanContrast() {
  const parse = (s) => {
    let m = /rgba?\(([^)]+)\)/.exec(s);
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p[3] ?? 1];
    }
    m = /color\(srgb ([^)]+)\)/.exec(s);
    if (m) {
      const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number);
      return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1];
    }
    return null;
  };
  const over = (top, bottom) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
  const lum = (c) => {
    const [r, g, b] = c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const pageBg = parse(getComputedStyle(document.body).backgroundColor) ?? [255, 255, 255, 1];
  const hex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  const found = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent.trim()) continue;
    const el = n.parentElement;
    if (!el || seen.has(el)) continue;
    seen.add(el);
    if (el.closest("[aria-hidden=true], svg, [data-walk-skip]")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const st = getComputedStyle(el);
    if (st.visibility !== "visible" || st.display === "none") continue;
    let skip = false;
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (Number(s.opacity) < 1) skip = true;
      if (s.backgroundImage !== "none" && !/^url\(/.test(s.backgroundImage) && e !== document.body) skip = true;
      const c = parse(s.backgroundColor);
      if (c && c[3] > 0) {
        layers.push(c);
        if (c[3] >= 0.99) break;
      }
    }
    if (skip) continue;
    let bg = layers.length && layers.at(-1)[3] >= 0.99 ? layers.at(-1) : pageBg;
    for (let i = layers.length - (layers.length && layers.at(-1)[3] >= 0.99 ? 2 : 1); i >= 0; i--) bg = over(layers[i], bg);
    const fg0 = parse(st.color);
    if (!fg0) continue;
    const fg = over(fg0, bg);
    const size = parseFloat(st.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(st.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    const k = ratio(fg, bg);
    if (k < need) found.push({ text: n.textContent.trim().slice(0, 40), ratio: Math.round(k * 100) / 100, fg: hex(fg), bg: hex(bg), cls: String(el.getAttribute("class") ?? "").slice(0, 90) });
  }
  return found;
}

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const newCtx = async (o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: o.width ?? 1440, height: o.height ?? 900 }, locale: o.locale ?? "zh-CN", colorScheme: o.scheme ?? "dark", ...(o.reducedMotion ? { reducedMotion: "reduce" } : {}) });
    // 应用的地址是 *.apps.example.com：转给假的边缘服务。名字里带 atlas 的应用改成模板默认的「跟随」（data-kumi-theme="follow"），其余保持不跟随
    await ctx.route(/^https:\/\/[a-z0-9-]+\.apps\.example\.com\//, async (route) => {
      const u = new URL(route.request().url());
      const name = u.hostname.split(".")[0];
      const r = await fetch(`${edge.base}/${name}${u.pathname}${u.search}`, { method: route.request().method() });
      const type = u.pathname.endsWith(".js") ? "text/javascript" : u.pathname.endsWith(".css") ? "text/css" : "text/html; charset=utf-8";
      let body = Buffer.from(await r.arrayBuffer());
      if (type.startsWith("text/html") && /Ontology Atlas|本体图集/.test(body.toString("utf8"))) body = Buffer.from(body.toString("utf8").replace(/<html lang="zh-CN">/, '<html lang="zh-CN" data-kumi-theme="follow">'));
      await route.fulfill({ status: r.status, headers: { "content-type": type, "access-control-allow-origin": "*" }, body });
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|500)|ERR_/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  const login = async (page, o = {}) => {
    await page.goto(base);
    await page.evaluate(([ws, l]) => {
      localStorage.setItem("kumi-workspace", ws);
      localStorage.setItem("kumi-locale", l);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, [prep.workspaceId, o.uiLocale ?? "zh"]);
    await page.reload();
    await page.locator('input[type="email"]').fill(o.email ?? EMAIL);
    await page.locator('input[type="password"]').fill(o.password ?? PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
  };
  const api = (page, method, path, body) =>
    page.evaluate(
      async ([method, path, body]) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      [method, path, body],
    );
  const themeOf = (page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  const shot = async (page, name) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, `${name}.png`) });
  };
  const noHScroll = (page) => page.evaluate(() => document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth + 1);

  // ---------------------------------------------------------------- L 登录页（未登录，跟随系统）
  {
    const { ctx, page } = await newCtx();
    await page.goto(base);
    await page.locator('input[type="email"]').waitFor();
    check((await themeOf(page)) === "dark", "L 登录页：系统深色 → data-theme=dark（首帧脚本）");
    await shot(page, "L1-登录页-1440");
    await ctx.close();
    const n = await newCtx({ width: 390, height: 844 });
    await n.page.goto(base);
    await n.page.locator('input[type="email"]').waitFor();
    await shot(n.page, "L1-登录页-390");
    await n.ctx.close();
  }

  // ---------------------------------------------------------------- P 主要页面 × 宽度 × 语言
  const sessions = await (async () => {
    const { ctx, page } = await newCtx();
    await login(page);
    const r = await api(page, "GET", "/sessions?limit=5");
    await ctx.close();
    return r.body?.items ?? r.body?.sessions ?? [];
  })();
  // 一段带表格、代码块、引用的回答（脚本模型）
  const mdChat = await (async () => {
    const { ctx, page } = await newCtx();
    await login(page);
    const sess = await api(page, "POST", "/sessions", { name: "上周渠道复盘" });
    const run = await api(page, "POST", `/sessions/${sess.body.id}/runs`, { input: "排版示例：上周各渠道怎么样？" });
    for (let n = 0; n < 100; n++) {
      const r = await api(page, "GET", `/runs/${run.body?.runId}`);
      if (r.body && r.body.status !== "running") break;
      await sleep(150);
    }
    await ctx.close();
    return sess.body.id;
  })();
  const chatId = sessions[0]?.id;
  const PAGES = [
    ["home", "#/"],
    ["decisions", "#/decisions"],
    ["sessions", "#/sessions"],
    ...(chatId ? [["chat", `#/c/${chatId}`]] : []),
    ["chat-markdown", `#/c/${mdChat}`],
    ["ontology", "#/ontology"],
    ["ontology-core", "#/ontology/core"],
    ["connections-integrations", "#/connections/integrations"],
    ["connections-mcp", "#/connections/mcp"],
    ["connections-skills", "#/connections/skills"],
    ["assets", "#/assets"],
    ["apps", "#/apps"],
    ["app-atlas", `#/apps/${encodeURIComponent(apps.atlasRef)}`],
    ["automations", "#/automations"],
    ["settings-models", "#/settings/models"],
    ["settings-assistant", "#/settings/assistant"],
    ["settings-members", "#/settings/members"],
    ["settings-personalization", "#/settings/personalization"],
    ["settings-data", "#/settings/data"],
    ["settings-usage", "#/settings/usage"],
    ["quality", "#/settings/assistant/quality"],
  ];
  const SUBSET = new Set(["home", "decisions", "chat", "chat-markdown", "ontology", "connections-integrations", "assets", "settings-assistant", "settings-personalization"]);
  // DK_ONLY=M：只跑后面的交互部分（调试用）
  for (const lang of process.env.DK_ONLY ? [] : ["zh", "en", "ja"]) {
    for (const vp of [
      { name: "1440", width: 1440, height: 900 },
      { name: "390", width: 390, height: 844 },
    ]) {
      const { ctx, page } = await newCtx({ ...vp, locale: lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US" });
      await login(page, { uiLocale: lang });
      for (const [name, hash] of PAGES) {
        if (lang !== "zh" && !SUBSET.has(name)) continue;
        try {
          await page.goto(base + "/" + hash);
          await page.waitForLoadState("networkidle").catch(() => {});
          await page.waitForTimeout(900);
          const tag = `P-${name}-${lang}-${vp.name}`;
          check((await themeOf(page)) === "dark", `${tag}：暗色`);
          check(await noHScroll(page), `${tag}：页面不横向滚动`);
          const items = await page.evaluate(scanContrast);
          contrast.push({ page: name, lang, width: vp.name, items });
          if (items.length) log(`  对比度不足 ${items.length} 处：${items.slice(0, 3).map((x) => `「${x.text}」${x.ratio}`).join("；")}`);
          await shot(page, tag);
        } catch (e) {
          errors.push(`[${name} ${lang} ${vp.name}] ${String(e.message).split("\n")[0]}`);
        }
      }
      await ctx.close();
    }
  }

  // ---------------------------------------------------------------- 文档类资产（模型生成的页面）：iframe 底是纸色（白），不随暗色变深
  {
    const { ctx, page } = await newCtx();
    await login(page);
    await page.goto(base + "/#/assets");
    await page.getByText("双11复盘").first().click();
    await page.waitForTimeout(1500);
    const bg = await page.locator("iframe").first().evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => "");
    check(bg === "rgb(255, 255, 255)", `D 页面资产：iframe 底是白色纸色（${bg}）`);
    await shot(page, "D1-页面资产-暗色-1440");
    await ctx.close();
  }

  // ---------------------------------------------------------------- M 账号菜单：键盘切换外观
  {
    const { ctx, page } = await newCtx();
    await login(page);
    await page.goto(base + "/#/");
    await page.waitForTimeout(600);
    const trigger = page.getByRole("button", { name: /个人菜单/ });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const themeRow = page.locator("[data-account-theme]");
    await themeRow.waitFor();
    check((await themeRow.innerText()).includes("跟随系统"), "M 菜单里「外观」一行写着当前选择「跟随系统」");
    // 键盘：从第一项往下到「外观」，→ 打开子菜单
    await page.waitForTimeout(300);
    for (let i = 0; i < 12 && !(await themeRow.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(80);
    }
    check(await themeRow.evaluate((el) => el === document.activeElement), "M ↓ 能移到「外观」");
    await page.keyboard.press("ArrowRight");
    await page.locator('[data-theme-option="system"]').waitFor();
    await page.waitForTimeout(250);
    check(await page.locator('[data-theme-option="system"]').evaluate((el) => el === document.activeElement), "M → 打开子菜单，焦点在第一项「跟随系统」");
    check((await page.locator('[data-theme-option="system"]').getAttribute("aria-checked")) === "true", "M 「跟随系统」是选中的");
    await shot(page, "M1-外观子菜单-暗色-1440");
    await page.keyboard.press("ArrowDown");
    await page.locator('[data-theme-option="light"]').evaluate((el) => el === document.activeElement || new Promise((r) => setTimeout(r, 300)));
    check(await page.locator('[data-theme-option="light"]').evaluate((el) => el === document.activeElement), "M ↓ 移到「浅色」");
    const saved = page.waitForResponse((r) => r.url().endsWith("/api/auth/theme") && r.request().method() === "PATCH", { timeout: 8000 }).catch(() => null);
    const t0 = Date.now();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light", null, { timeout: 5000 });
    check(Date.now() - t0 < 1000, `M Enter 选「浅色」立即变浅（${Date.now() - t0}ms，不刷新）`);
    check((await saved)?.status() === 200, "M 选择存到账号（PATCH /auth/theme 200）");
    check((await api(page, "GET", "/auth/status")).body.user.theme === "light", "M 账号上是 light");
    await shot(page, "M2-选了浅色-1440");
    // 菜单再打开：「外观 · 浅色」
    await trigger.click();
    check((await themeRow.innerText()).includes("浅色"), "M 菜单里写着「浅色」");
    await themeRow.hover();
    await page.locator('[data-theme-option="dark"]').click();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark", null, { timeout: 2000 });
    check(true, "M 点「深色」变深");
    await shot(page, "M3-选了深色-1440");

    // X 换设备：新的浏览器上下文（系统浅色）登录后按账号是深色
    const other = await newCtx({ scheme: "light" });
    await login(other.page);
    await other.page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark", null, { timeout: 5000 }).catch(() => {});
    check((await themeOf(other.page)) === "dark", "X 另一台设备（系统浅色）登录后按账号上的「深色」");
    // 别的标签页（同一浏览器上下文）换了外观，这里跟着换
    const tab2 = await ctx.newPage();
    await tab2.goto(base + "/#/");
    await tab2.waitForTimeout(800);
    await tab2.evaluate(() => localStorage.setItem("kumi-theme", "light"));
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light", null, { timeout: 3000 }).catch(() => {});
    check((await themeOf(page)) === "light", "X 别的标签页换成浅色，这个标签页跟着换");
    await tab2.close();
    await other.ctx.close();

    // F 保存失败：退回并提示
    await ctx.route(/\/api\/auth\/theme$/, (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "服务暂时不可用" }) }));
    await trigger.click();
    await themeRow.hover();
    await page.locator('[data-theme-option="dark"]').click();
    await page.getByText(/外观没有换成/).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByText(/外观没有换成/).isVisible().catch(() => false), "F 保存失败：提示「外观没有换成：…」");
    check((await themeOf(page)) === "light", "F 保存失败：退回原来的浅色");
    await shot(page, "F1-保存失败提示-浅色-1440");
    await ctx.unroute(/\/api\/auth\/theme$/);
    // 回到跟随系统（系统深色）
    await page.keyboard.press("Escape");
    await trigger.click();
    await themeRow.hover();
    await page.locator('[data-theme-option="system"]').click();
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark", null, { timeout: 2000 });
    check(true, "M 选回「跟随系统」：系统深色 → 深色");
    // 系统切浅：跟随系统的页面跟着变
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light", null, { timeout: 2000 }).catch(() => {});
    check((await themeOf(page)) === "light", "X 系统切到浅色：跟着变");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(300);

    // 提示条（暗色）：失败提示
    await ctx.route(/\/api\/auth\/theme$/, (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "服务暂时不可用" }) }));
    await trigger.click();
    await themeRow.hover();
    await page.locator('[data-theme-option="light"]').click();
    await page.getByText(/外观没有换成/).first().waitFor({ timeout: 3000 }).catch(() => {});
    await shot(page, "F2-保存失败提示-暗色-1440");
    await ctx.unroute(/\/api\/auth\/theme$/);
    await page.keyboard.press("Escape");

    // 焦点环：Tab 到侧栏的「新会话」
    await page.goto(base + "/#/");
    await page.waitForTimeout(600);
    // 键盘焦点落到侧栏的「新会话」上（:focus-visible 只在键盘操作后出现）
    await page.locator("aside").getByRole("button", { name: "新会话" }).first().focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await shot(page, "K1-焦点环-暗色-1440");
    await ctx.close();
  }

  // ---------------------------------------------------------------- O 浮层：通知面板、对话框、下拉选择、提示气泡（越上层越亮）
  {
    const { ctx, page } = await newCtx();
    await login(page);
    await page.goto(base + "/#/");
    await page.waitForTimeout(600);
    const bgOf = (sel) => page.locator(sel).last().evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => "");
    await page.getByRole("button", { name: /^通知/ }).first().click();
    await page.waitForTimeout(500);
    const pop = await bgOf('[data-slot="popover-content"], [role="dialog"]');
    check(pop === "rgb(51, 48, 43)", `O 通知面板用浮层底 #33302b（${pop}）`);
    await shot(page, "O1-通知面板-暗色-1440");
    await page.keyboard.press("Escape");
    // 对话框：账号菜单 → 工作空间 → 新建工作空间
    await page.getByRole("button", { name: /个人菜单/ }).click();
    const wsRow = page.locator('[role="menu"] [aria-haspopup="menu"]').first();
    await wsRow.focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("menuitem", { name: "新建工作空间" }).click();
    await page.waitForTimeout(500);
    await shot(page, "O2-对话框-暗色-1440");
    await page.keyboard.press("Escape");
    // 下拉选择：资产库的类型筛选
    await page.goto(base + "/#/assets");
    await page.waitForTimeout(800);
    await page.getByRole("combobox").first().click();
    await page.waitForTimeout(400);
    await page.keyboard.press("ArrowDown");
    await shot(page, "O3-下拉选择-暗色-1440");
    await page.keyboard.press("Escape");
    // 提示气泡：先让焦点离开下拉，再悬停侧栏的「搜索」（带快捷键提示）
    await page.locator("body").click({ position: { x: 900, y: 60 } });
    await page.locator("[data-sidebar-search]").first().hover();
    await page.waitForTimeout(900);
    await shot(page, "O4-提示气泡-暗色-1440");
    // 开关：个性化里的开关（关着的也看得见）
    await page.goto(base + "/#/settings/personalization");
    await page.waitForTimeout(900);
    await shot(page, "O5-开关-暗色-1440");
    await ctx.close();
  }

  // ---------------------------------------------------------------- 窄屏的账号菜单
  {
    const { ctx, page } = await newCtx({ width: 390, height: 844 });
    await login(page);
    await page.getByRole("button", { name: "打开菜单" }).click();
    await page.locator('[data-nav-drawer][data-state="open"]').waitFor();
    await page.waitForTimeout(300);
    await page.locator("[data-nav-drawer]").getByRole("button", { name: /个人菜单/ }).click();
    await page.locator("[data-account-theme]").click();
    await page.locator('[data-theme-option="dark"]').waitFor();
    await page.waitForTimeout(300);
    const box = await page.locator('[role="menu"]').last().boundingBox();
    check(!!box && box.x >= 0 && box.x + box.width <= 391, "M 390 宽：外观子菜单不出窗口");
    await shot(page, "M4-外观子菜单-390");
    await ctx.close();
  }

  // ---------------------------------------------------------------- A 应用跟随 / 不跟随
  {
    const { ctx, page } = await newCtx();
    await login(page);
    await page.goto(base + "/" + `#/apps/${encodeURIComponent(apps.atlasRef)}`);
    const frame = page.frameLocator("iframe").first();
    await frame.locator("body").waitFor({ timeout: 15000 });
    await page.waitForTimeout(2000);
    const appTheme = () => page.frames().find((f) => /apps\.example\.com/.test(f.url()))?.evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.body).backgroundColor }));
    const a1 = await appTheme();
    check(a1?.theme === "dark", `A 跟随的应用：iframe 里 data-theme=dark（${JSON.stringify(a1)}）`);
    await shot(page, "A1-跟随的应用-暗色-1440");
    // 切到浅色：应用跟着变
    await page.getByRole("button", { name: /个人菜单/ }).click();
    await page.locator("[data-account-theme]").hover();
    await page.locator('[data-theme-option="light"]').click();
    await page.waitForTimeout(800);
    const a2 = await appTheme();
    check(a2?.theme === "light", `A 切到浅色，应用收到并跟着变（${JSON.stringify(a2)}）`);
    await shot(page, "A2-跟随的应用-切到浅色-1440");
    await page.getByRole("button", { name: /个人菜单/ }).click();
    await page.locator("[data-account-theme]").hover();
    await page.locator('[data-theme-option="dark"]').click();
    await page.waitForTimeout(800);
    const a3 = await appTheme();
    check(a3?.theme === "dark", `A 再切回深色，应用也跟着变（${JSON.stringify(a3)}）`);
    await page.getByRole("button", { name: /个人菜单/ }).click();
    await page.locator("[data-account-theme]").hover();
    await page.locator('[data-theme-option="system"]').click();
    await page.waitForTimeout(400);
    // 不跟随的应用：保持浅色、不透明
    await page.goto(base + "/" + `#/apps/${encodeURIComponent(apps.graphRef)}`);
    await page.waitForTimeout(2500);
    const g = await page.frames().find((f) => /apps\.example\.com/.test(f.url()))?.evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.body).backgroundColor }));
    check(g && g.theme === null && /rgb\(2[4-5]\d, 2[4-5]\d, 2[3-5]\d\)/.test(g.bg), `A 不跟随的应用：保持浅色、不透明（${JSON.stringify(g)}）`);
    await shot(page, "A3-不跟随的应用-暗色宿主-1440");
    await ctx.close();
  }

  // ---------------------------------------------------------------- L OAuth 回调页（state 失效的那一页）
  for (const [cookie, label] of [
    ["kumi-theme=dark", "选了深色"],
    ["", "跟随系统深色"],
    ["kumi-theme=light", "选了浅色"],
  ]) {
    const { ctx, page } = await newCtx();
    if (cookie) await ctx.addCookies([{ name: "kumi-theme", value: cookie.split("=")[1], url: base }]);
    await page.goto(base + "/api/integrations/oauth/callback?state=walk&code=x");
    await page.waitForTimeout(500);
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const dark = bg === "rgb(29, 28, 26)";
    check(label === "选了浅色" ? !dark : dark, `L OAuth 回调页（${label}）：${bg}`);
    await shot(page, `L2-OAuth回调页-${label}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- 减少动态效果 + 成员的空状态
  {
    const { ctx, page } = await newCtx({ reducedMotion: true });
    await login(page, { email: seed.users.member.email, password: seed.users.member.password });
    await page.goto(base + "/#/sessions");
    await page.waitForTimeout(900);
    contrast.push({ page: "member-sessions", lang: "zh", width: "1440", items: await page.evaluate(scanContrast) });
    await shot(page, "E1-成员会话空状态-减少动态效果");
    await page.goto(base + "/#/assets");
    await page.waitForTimeout(900);
    contrast.push({ page: "member-assets", lang: "zh", width: "1440", items: await page.evaluate(scanContrast) });
    await shot(page, "E2-成员资产-减少动态效果");
    await ctx.close();
  }
} catch (e) {
  errors.push("走查中断：" + (e?.stack ?? e));
} finally {
  await browser?.close();
  server.kill("SIGTERM");
  await model.close?.();
  await platforms.close?.();
}

const flat = contrast.flatMap((c) => c.items.map((x) => ({ ...x, at: `${c.page}/${c.lang}/${c.width}` })));
writeFileSync(join(out, "contrast.json"), JSON.stringify(contrast, null, 2));
const uniq = new Map();
for (const x of flat) {
  const k = `${x.fg}|${x.bg}|${x.cls}`;
  if (!uniq.has(k)) uniq.set(k, { ...x, count: 0 });
  uniq.get(k).count++;
}
process.stdout.write(`\n截图：${out}\n通过 ${passed.length} 项，问题 ${errors.length} 项；对比度不足 ${flat.length} 处（去重 ${uniq.size} 种）\n`);
for (const x of [...uniq.values()].sort((a, b) => a.ratio - b.ratio).slice(0, 40)) process.stdout.write(` · ${x.ratio}  ${x.fg} on ${x.bg}  「${x.text}」 ×${x.count}  ${x.at}  .${x.cls}\n`);
for (const e of errors) process.stdout.write(` ✖ ${e}\n`);
process.exit(errors.length ? 1 : 0);
