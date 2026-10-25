// Kumi 作为 MCP 服务端的界面走查（同意页、设置 → 已连接的外部应用、在 Kumi 里确认页、MCP Apps 确认卡），真实服务 + 真实数据：
//   - 开发模式起一个 Kumi（随机端口、临时数据目录、KUMI_SKIP_DOTENV=1、不继承 shell 里的凭据），两个账号、三个工作空间
//     （林悦：增长团队的所有者、品牌部的查看者、旧品牌空间的所有者且关了外部连接；张伟：增长团队的成员）；
//   - 同意页：DCR 注册的「Claude Code」（本机回跳、自报名称）与「Claude」（claude.ai 回跳、已验证），真的点「允许」拿到授权码；
//   - 确认页：用令牌经 /mcp 调 kumi_create_automation（中风险）与 writes: true（高风险），在页面上允许；
//   - 确认卡：clientInfo 自报 chatgpt + 声明 MCP Apps 扩展（白名单宿主），从服务端读 ui://kumi/confirm.html，放进一个最小的
//     postMessage 测试宿主（只用于截图）：ui/initialize、tool-result、把 tools/call 转给真实的 /mcp；360 / 760 两种宽度、亮 / 暗主题。
// 每个页面两种宽度（默认 1280 / 420，确认卡 360 / 760）× zh / en / ja 截图，量几何（横向溢出、按钮出视口），结果写到 report.json。
// 用法：node --import tsx scripts/mcp-ui-walkthrough.ts（先 npm run build:mcp-app）。截图在 /tmp/kumi-mcp-walk/ui-<时间戳>/（WALK_OUT 可改）；
// WALK_WIDTHS=1440,390 换页面宽度，WALK_REDUCED_MOTION=1 开「减少动态效果」。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
// @ts-expect-error 走查共用的 .mjs，没有类型声明
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { pkce, rawModern, registerClient } from "../tests/helpers/mcp.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.WALK_OUT || `/tmp/kumi-mcp-walk/ui-${new Date().toISOString().replace(/[:.]/g, "-")}`;
mkdirSync(OUT, { recursive: true });
const T0 = Date.now();
const log = (s: string) => process.stderr.write(`[mcp-ui-walk ${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}\n`);
const LANGS = ["zh", "en", "ja"] as const;
type Lang = (typeof LANGS)[number];
const report: { shots: string[]; problems: string[]; checks: string[] } = { shots: [], problems: [], checks: [] };
const check = (ok: boolean, what: string) => {
  (ok ? report.checks : report.problems).push(what);
  log(`${ok ? "✓" : "✗"} ${what}`);
};

const freePort = async () => {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
};

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-mcp-ui-walk-"));
let server: ChildProcess | null = null;
let serverLog = "";
// 不论成功失败都关掉自己起的服务、删掉临时数据目录（只 kill 这个 pid）
process.on("exit", () => {
  if (server?.pid && server.exitCode === null) {
    try {
      process.kill(server.pid);
    } catch {
      // 已经退出
    }
  }
  rmSync(dataDir, { recursive: true, force: true });
});
process.on("unhandledRejection", (e) => {
  log("出错：" + ((e as Error)?.stack ?? String(e)));
  writeFileSync(join(OUT, "server.log"), serverLog);
  process.exit(2);
});

async function startServer() {
  server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: walkthroughEnv({ PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dataDir, KUMI_PUBLIC_URL: base, COOKIE_SECURE: "false", NODE_ENV: "development" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout!.on("data", (d) => (serverLog += d));
  server.stderr!.on("data", (d) => (serverLog += d));
  for (let i = 0; i < 300; i++) {
    if (server.exitCode !== null) throw new Error("服务退出了：" + serverLog.slice(-3000));
    try {
      if ((await fetch(base + "/api/auth/status")).ok) return;
    } catch {
      // 还没起来
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("服务没起来：" + serverLog.slice(-3000));
}

/** 一个登录账号的 API 调用（Cookie + 工作空间头 + 同源） */
function account(cookie = "") {
  const self = {
    cookie,
    ws: "",
    async call(path: string, method = "GET", body?: unknown, ws?: string): Promise<any> {
      const r = await fetch(base + "/api" + path, {
        method,
        headers: { "content-type": "application/json", origin: base, cookie: self.cookie, "x-workspace-id": ws ?? self.ws, "x-locale": "zh" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const set = r.headers.get("set-cookie");
      if (set && /kumi_session=/.test(set)) self.cookie = /kumi_session=[^;]+/.exec(set)![0];
      const json = await r.json().catch(() => null);
      if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(json)}`);
      return json;
    },
  };
  return self;
}

/** 浏览器那一侧的授权地址（PKCE、resource） */
function authorizeUrl(clientId: string, redirectUri: string, scopes = ["kumi:read", "kumi:run", "kumi:write"]) {
  const { challenge, verifier } = pkce();
  const u = new URL(base + "/oauth/authorize");
  u.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state: "walk", scope: scopes.join(" "), resource: base + "/mcp" }).toString();
  return { url: u.toString(), verifier };
}

/** Node 这一侧走完授权拿令牌（不经界面；给确认页、确认卡造数据用） */
async function tokenFor(acc: ReturnType<typeof account>, clientId: string, redirectUri: string, ws: string, scopes = ["kumi:read", "kumi:run", "kumi:write"]) {
  const { url, verifier } = authorizeUrl(clientId, redirectUri, scopes);
  const r = await fetch(url, { redirect: "manual" });
  const loc = r.headers.get("location") ?? "";
  const browser = /^([^;]+)/.exec(r.headers.get("set-cookie") ?? "")?.[1] ?? "";
  const req = new URL(loc, base).searchParams.get("req")!;
  const headers = { cookie: `${acc.cookie}; ${browser}`, origin: base, "content-type": "application/json", "x-workspace-id": ws };
  const d = await fetch(`${base}/api/oauth/requests/${req}/decision`, { method: "POST", headers, body: JSON.stringify({ approve: true, workspaceId: ws, scopes }) });
  const code = new URL((await d.json()).redirect).searchParams.get("code")!;
  const t = await fetch(base + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource: base + "/mcp" }) });
  return (await t.json()).access_token as string;
}

// ---------------------------------------------------------------- 几何检查
async function geometry(page: Page, name: string, scope?: string) {
  const g = await page.evaluate((sel) => {
    const root = (sel ? document.querySelector(sel) : document.documentElement) as HTMLElement | null;
    const doc = document.documentElement;
    const vw = window.innerWidth;
    const overflowX = doc.scrollWidth > vw + 1;
    const out: string[] = [];
    const els = root ? Array.from(root.querySelectorAll<HTMLElement>("button, a, input, [role=combobox], [role=checkbox], [role=switch], h1, h2, p, code, pre, li")) : [];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden") continue;
      // 横向超出视口（可横向滚动的代码块例外：它自己滚）
      // 横向滚动容器里的（窄屏设置分区页签行、代码块）本来就可以滚出视口
      let scroller: Element | null = null;
      for (let p: HTMLElement | null = el.parentElement; p && !scroller; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) scroller = p;
      if (!scroller && (r.right > vw + 1 || r.left < -1)) out.push(`出视口：${el.tagName.toLowerCase()} 「${(el.textContent || "").trim().slice(0, 30)}」 ${Math.round(r.left)}–${Math.round(r.right)} / ${vw}`);
      // 文字被截断（不是有意的 truncate）
      if ((el.tagName === "BUTTON" || el.tagName === "A") && (el.textContent || "").trim() && el.scrollWidth > el.clientWidth + 2 && !String(el.className).includes("truncate")) out.push(`按钮文字被挤：「${(el.textContent || "").trim().slice(0, 30)}」 ${el.scrollWidth}>${el.clientWidth}`);
    }
    // 按钮之间重叠
    const btns = (root ? Array.from(root.querySelectorAll<HTMLElement>("button")) : []).map((b) => ({ b, r: b.getBoundingClientRect() }))
      // 只比可见的（滚到吸顶页头下面、被滚动容器裁掉的不算）
      .filter((x) => x.r.width && x.r.height && x.b.contains(document.elementFromPoint(x.r.left + x.r.width / 2, x.r.top + x.r.height / 2)));
    for (let i = 0; i < btns.length; i++)
      for (let j = i + 1; j < btns.length; j++) {
        const a = btns[i].r;
        const c = btns[j].r;
        const ox = Math.min(a.right, c.right) - Math.max(a.left, c.left);
        const oy = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
        if (ox > 2 && oy > 2 && !btns[i].b.contains(btns[j].b) && !btns[j].b.contains(btns[i].b)) out.push(`按钮重叠：「${(btns[i].b.textContent || "").trim().slice(0, 20)}」与「${(btns[j].b.textContent || "").trim().slice(0, 20)}」`);
      }
    return { overflowX, issues: out.slice(0, 12) };
  }, scope ?? null);
  if (g.overflowX) report.problems.push(`${name}：页面横向溢出`);
  for (const i of g.issues) report.problems.push(`${name}：${i}`);
  return g;
}

async function shot(page: Page, name: string, o: { full?: boolean; scope?: string } = {}) {
  await page.waitForTimeout(250);
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: o.full ?? true });
  report.shots.push(`${name}.png`);
  await geometry(page, name, o.scope);
}

// ---------------------------------------------------------------- 准备：服务、账号、工作空间
log(`起服务 ${base}（数据目录 ${dataDir}）`);
await startServer();
const lin = account();
await lin.call("/auth/setup", "POST", { name: "林悦", email: "linyue@kumi-walk.test", password: "walk-password-123" });
const boot = await lin.call("/bootstrap");
lin.ws = boot.workspace.id;
const W1 = lin.ws;
// 张伟：增长团队的成员
const inv = await lin.call("/members", "POST", { email: "zhangwei@kumi-walk.test", role: "member" });
const invToken = decodeURIComponent(/invite\/([^/?#]+)/.exec(inv.inviteUrl)![1]);
const zhang = account();
await zhang.call(`/invites/${encodeURIComponent(invToken)}/accept`, "POST", { name: "张伟", password: "walk-password-456" });
zhang.ws = W1;
// 品牌部：张伟是所有者，林悦是查看者
const w2 = await zhang.call("/workspaces", "POST", { name: "品牌部" });
const W2 = w2.id ?? w2.workspace?.id;
const inv2 = await zhang.call("/members", "POST", { email: "linyue@kumi-walk.test", role: "viewer" }, W2);
await lin.call(`/invites/${encodeURIComponent(decodeURIComponent(/invite\/([^/?#]+)/.exec(inv2.inviteUrl)![1]))}/accept`, "POST", {});
// 旧品牌空间：林悦是所有者，关了外部连接
const w3 = await lin.call("/workspaces", "POST", { name: "旧品牌空间" });
const W3 = w3.id ?? w3.workspace?.id;
await lin.call("/oauth/settings", "PATCH", { enabled: false }, W3);
log(`工作空间：${W1}（增长团队）、${W2}（品牌部，查看者）、${W3}（关了外部连接）`);

// 客户端：Claude Code（本机回跳，自报名称）、Claude（claude.ai 回跳，已验证）、Cursor（张伟用）、ChatGPT（确认卡）
const LOCAL = "http://127.0.0.1:9999/callback";
const claudeCode = (await registerClient(base, { client_name: "Claude Code", redirect_uris: [LOCAL] })).json.client_id;
const claudeWeb = (await registerClient(base, { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], application_type: "web" })).json.client_id;
const cursor = (await registerClient(base, { client_name: "Cursor", redirect_uris: [LOCAL] })).json.client_id;
const chatgpt = (await registerClient(base, { client_name: "ChatGPT", redirect_uris: [LOCAL] })).json.client_id;
// 张伟连了 Cursor（林悦作为所有者在「团队成员的连接」里看得到）
await tokenFor(zhang, cursor, LOCAL, W1, ["kumi:read", "kumi:run"]);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });

async function contextFor(acc: ReturnType<typeof account>, lang: Lang, width: number, height = 900): Promise<BrowserContext> {
  // 账号上的语言优先（不一致会整页刷新一次）：先把账号与本机都设成这次的语言
  await acc.call("/auth/locale", "PATCH", { locale: lang });
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(process.env.WALK_REDUCED_MOTION ? { reducedMotion: "reduce" as const } : {}), locale: lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US" });
  await ctx.addCookies([{ name: "kumi_session", value: acc.cookie.split("=")[1], url: base }]);
  await ctx.addInitScript(([l, ws]) => {
    localStorage.setItem("kumi-locale", l);
    localStorage.setItem("kumi-workspace", ws);
  }, [lang, acc.ws] as const);
  return ctx;
}

/** 页面宽度：默认 1280 / 420；WALK_WIDTHS=1440,390 换成别的两档（第一档当「宽」，第二档当「窄」） */
const WIDTHS = (process.env.WALK_WIDTHS ? process.env.WALK_WIDTHS.split(",").map(Number) : [1280, 420]) as [number, number];

// ---------------------------------------------------------------- 1. 同意页
log("同意页");
const consentCC = authorizeUrl(claudeCode, LOCAL);
const consentWeb = authorizeUrl(claudeWeb, "https://claude.ai/api/mcp/auth_callback", ["kumi:read"]);
for (const lang of LANGS)
  for (const w of WIDTHS) {
    const ctx = await contextFor(lin, lang, w);
    const page = await ctx.newPage();
    await page.goto(consentCC.url);
    await page.waitForSelector("[data-consent]");
    const focused = await page.evaluate(() => document.activeElement?.id);
    check(focused === "consent-workspace", `同意页 ${lang} ${w}：焦点默认在工作空间下拉`);
    check(/\/oauth\/consent\?req=/.test(page.url()), `同意页 ${lang} ${w}：地址是 /oauth/consent?req=…（没被规范化冲掉）`);
    await shot(page, `consent-${lang}-${w}`);
    if (lang === "zh") {
      // Enter 不提交：焦点在下拉时按 Enter 只会打开下拉
      await page.keyboard.press("Escape");
      await page.focus("#consent-workspace");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      check(/\/oauth\/consent/.test(page.url()) && (await page.locator("[role=listbox]").count()) > 0, `同意页 ${w}：Enter 打开下拉、不提交`);
      await shot(page, `consent-zh-${w}-dropdown`, { full: false });
      // 选品牌部（查看者）：后两项灰掉并写原因
      await page.getByRole("option", { name: /品牌部/ }).click();
      await page.waitForTimeout(200);
      const disabled = await page.locator('[data-consent-scope="kumi:write"] button[role=checkbox]').isDisabled();
      check(disabled, `同意页 ${w}：选了查看者的工作空间后「提交写操作」灰掉`);
      await shot(page, `consent-zh-${w}-viewer`);
      // 已验证的客户端
      await page.goto(consentWeb.url);
      await page.waitForSelector("[data-consent]");
      await shot(page, `consent-zh-${w}-verified`);
    }
    // 过期 / 换了浏览器
    await page.goto(base + "/oauth/consent?req=req_expired_walk");
    await page.waitForSelector("text=" + (lang === "zh" ? "这个连接请求已失效" : lang === "en" ? "This connection request has expired" : "この接続リクエストは無効です"));
    await shot(page, `consent-${lang}-${w}-expired`);
    await ctx.close();
  }
// 没登录：先显示登录页，登录后回到同意页（地址不变）
{
  const ctx = await browser.newContext({ viewport: { width: WIDTHS[1], height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  await page.goto(consentCC.url);
  await page.waitForSelector('input[type="password"]');
  await shot(page, `consent-zh-${WIDTHS[1]}-signed-out`);
  await page.locator('input[type="email"]').fill("linyue@kumi-walk.test");
  await page.locator('input[type="password"]').fill("walk-password-123");
  await page.locator('button[type="submit"]').click();
  await page.waitForSelector("[data-consent]", { timeout: 15000 });
  check(/\/oauth\/consent\?req=/.test(page.url()), "没登录：登录后回到同意页");
  // 真的允许：跳回客户端的回调地址，带授权码与 iss
  let redirected = "";
  page.on("request", (r) => {
    if (r.url().startsWith(LOCAL)) redirected = r.url();
  });
  await page.locator("[data-consent-allow]").click();
  await page.waitForTimeout(1500);
  check(/code=kac_/.test(redirected) && /iss=/.test(redirected) && /state=walk/.test(redirected), `允许后跳回客户端：${redirected.replace(/code=[^&]+/, "code=…")}`);
  await ctx.close();
}

// ---------------------------------------------------------------- 2. 设置 → 已连接的外部应用
log("已连接的外部应用");
// 林悦在品牌部（查看者）也连一个只读的
await tokenFor(lin, chatgpt, LOCAL, W2, ["kumi:read"]);
for (const lang of LANGS)
  for (const w of WIDTHS) {
    const ctx = await contextFor(lin, lang, w);
    const page = await ctx.newPage();
    await page.goto(base + "/#/settings/connected-apps");
    await page.waitForSelector("[data-grant]");
    await shot(page, `connected-apps-${lang}-${w}`);
    if (lang === "zh") {
      // 断开的确认框
      await page.locator('[data-grant] button:has-text("断开")').first().click();
      await page.waitForSelector("[role=alertdialog]");
      await shot(page, `connected-apps-zh-${w}-disconnect-dialog`, { full: false });
      await page.keyboard.press("Escape");
      // 关掉外部连接的确认框
      await page.getByRole("switch", { name: "允许外部 AI 客户端连接" }).click();
      await page.waitForSelector("[role=alertdialog]");
      await shot(page, `connected-apps-zh-${w}-turn-off-dialog`, { full: false });
      await page.keyboard.press("Escape");
      // 怎么连接：切到 VS Code
      await page.getByRole("button", { name: "VS Code" }).click();
      await page.locator("#how-to-connect").scrollIntoViewIfNeeded();
      await shot(page, `connected-apps-zh-${w}-howto-vscode`, { full: false });
    }
    await ctx.close();
  }
// 张伟（成员）：只有自己的连接，没有团队与开关
for (const w of WIDTHS) {
  const ctx = await contextFor(zhang, "zh", w);
  const page = await ctx.newPage();
  await page.goto(base + "/#/settings/connected-apps");
  await page.waitForSelector("[data-grant]");
  check((await page.getByText("团队成员的连接").count()) === 0, `成员 ${w}：看不到团队成员的连接与开关`);
  await shot(page, `connected-apps-member-zh-${w}`);
  await ctx.close();
}
// 真的断开一个（张伟断开自己的 Cursor）：即时反馈、列表变空状态
{
  const ctx = await contextFor(zhang, "zh", WIDTHS[0]);
  const page = await ctx.newPage();
  await page.goto(base + "/#/settings/connected-apps");
  await page.waitForSelector("[data-grant]");
  await page.locator('[data-grant] button:has-text("断开")').first().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "断开" }).click();
  await page.waitForSelector("text=还没有连接外部应用");
  check(true, "断开后列表即时变成空状态");
  await shot(page, `connected-apps-member-zh-${WIDTHS[0]}-after-disconnect`);
  await ctx.close();
}

// ---------------------------------------------------------------- 3. 在 Kumi 里确认页
log("确认页");
const ccToken = await tokenFor(lin, claudeCode, LOCAL, W1);
const autoArgs = (title: string, o: Record<string, unknown> = {}) => ({ title, instruction: "取上周一到周日的 Meta 花费与 ROAS，写结论和依据，发给我", schedule: { freq: "weekly", days: [1], time: "10:00" }, ...o });
const submit = async (token: string, args: Record<string, unknown>, o: { clientName?: string; clientCaps?: Record<string, unknown> } = {}) => {
  const r = await rawModern(base, token, "tools/call", { name: "kumi_create_automation", arguments: args }, { clientName: o.clientName ?? "claude-code", clientCaps: o.clientCaps ?? {} });
  if (!r.json?.result?.structuredContent?.actionId) throw new Error("没有生成确认：" + JSON.stringify(r.json).slice(0, 800));
  return r.json.result;
};
const medium = (await submit(ccToken, autoArgs("每周投放复盘"))).structuredContent.actionId;
const high = (await submit(ccToken, autoArgs("ROAS 低于 1 时暂停广告", { writes: true, instruction: "检查上周 ROAS，低于 1 的广告组暂停" }))).structuredContent.actionId;
for (const lang of LANGS)
  for (const w of WIDTHS) {
    const ctx = await contextFor(lin, lang, w);
    const page = await ctx.newPage();
    await page.goto(`${base}/confirm/${medium}`);
    await page.waitForSelector("[data-approval]");
    await shot(page, `confirm-${lang}-${w}-medium`);
    await page.goto(`${base}/confirm/${high}`);
    await page.waitForSelector("[data-high-risk-gate]");
    check(await page.locator("[data-approval-allow]").isDisabled(), `确认页 ${lang} ${w}：高风险没勾「我已核对」时「允许」不可点`);
    await shot(page, `confirm-${lang}-${w}-high`);
    await ctx.close();
  }
{
  // 允许中风险 → 已执行；高风险勾选后允许 → 结果
  for (const [id, label] of [
    [medium, "medium"],
    [high, "high"],
  ] as const) {
    const ctx = await contextFor(lin, "zh", WIDTHS[0]);
    const page = await ctx.newPage();
    await page.goto(`${base}/confirm/${id}`);
    await page.waitForSelector("[data-approval]");
    if (label === "high") await page.locator("[data-confirm-checked]").click();
    await page.locator("[data-approval-allow]").click();
    await page.waitForSelector("[data-confirm-outcome]", { timeout: 20000 });
    const outcome = await page.locator("[data-confirm-outcome]").getAttribute("data-confirm-outcome");
    check(outcome === "executed" || outcome === "failed", `确认页：允许${label === "high" ? "（高风险两步）" : ""}后显示结果（${outcome}）`);
    await shot(page, `confirm-zh-${WIDTHS[0]}-${label}-after-allow`);
    await page.setViewportSize({ width: WIDTHS[1], height: 900 });
    await shot(page, `confirm-zh-${WIDTHS[1]}-${label}-after-allow`);
    await ctx.close();
  }
  // 拒绝一个
  const rej = (await submit(ccToken, autoArgs("周五品牌报告", { schedule: { freq: "weekly", days: [5], time: "09:00" } }))).structuredContent.actionId;
  const ctx = await contextFor(lin, "zh", WIDTHS[1]);
  const page = await ctx.newPage();
  await page.goto(`${base}/confirm/${rej}`);
  await page.waitForSelector("[data-approval]");
  await page.getByRole("button", { name: "拒绝" }).click();
  await page.waitForSelector('[data-confirm-outcome="rejected"]');
  await shot(page, `confirm-zh-${WIDTHS[1]}-rejected`);
  // 不存在
  await page.goto(`${base}/confirm/act_does_not_exist`);
  await page.waitForSelector("text=找不到这个确认请求");
  await shot(page, `confirm-zh-${WIDTHS[1]}-not-found`);
  await ctx.close();
  // 别人打开：没有权限
  const other = (await submit(ccToken, autoArgs("给张伟看的"))).structuredContent.actionId;
  for (const w of WIDTHS) {
    const c2 = await contextFor(zhang, "zh", w);
    const p2 = await c2.newPage();
    await p2.goto(`${base}/confirm/${other}`);
    await p2.waitForSelector("text=这一步只有授权这个连接的人能确认");
    await shot(p2, `confirm-zh-${w}-forbidden`);
    await c2.close();
  }
}

// ---------------------------------------------------------------- 4. MCP Apps 确认卡（最小测试宿主）
log("确认卡");
const UI_CAPS = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
const gptToken = await tokenFor(lin, chatgpt, LOCAL, W1);
const res = await rawModern(base, gptToken, "resources/read", { uri: "ui://kumi/confirm.html" }, { clientName: "chatgpt", clientCaps: UI_CAPS });
const cardHtml: string = res.json?.result?.contents?.[0]?.text ?? "";
check(cardHtml.length > 10000 && /<script type="module">/.test(cardHtml), `ui://kumi/confirm.html 读到单文件 HTML（${Math.round(cardHtml.length / 1024)} KB）`);
const callTool = async (name: string, args: Record<string, unknown>) => (await rawModern(base, gptToken, "tools/call", { name, arguments: args }, { clientName: "chatgpt", clientCaps: UI_CAPS })).json?.result ?? { isError: true, content: [{ type: "text", text: "调用失败" }] };

/** 最小宿主：iframe（只给 allow-scripts）+ JSON-RPC over postMessage；tools/call 转给 Node 的 kumiCall（真实 /mcp） */
const HOST = (width: number, theme: "light" | "dark", locale: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:16px;background:${theme === "dark" ? "#1d1c1a" : "#f4f2ee"};font:13px system-ui}iframe{border:0;width:${width}px;height:120px;display:block;background:transparent}
.log{margin-top:12px;font:11px ui-monospace,monospace;color:#888;white-space:pre-wrap;max-width:${width}px}</style></head>
<body><iframe id="f" sandbox="allow-scripts"></iframe><div class="log" id="log"></div><script>
const f = document.getElementById("f");
window.__events = [];
const send = (m) => f.contentWindow.postMessage(m, "*");
window.addEventListener("message", async (e) => {
  if (e.source !== f.contentWindow) return;
  const m = e.data; if (!m || m.jsonrpc !== "2.0") return;
  window.__events.push({ method: m.method, params: m.params });
  if (m.method === "ui/initialize") return send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "kumi-walk-host", version: "1" }, hostCapabilities: { openLinks: {}, serverTools: {}, updateModelContext: { text: {} } }, hostContext: { theme: "${theme}", locale: "${locale}", displayMode: "inline", containerDimensions: { maxWidth: ${width} } } } });
  if (m.method === "ui/notifications/initialized") return send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: window.__toolResult });
  if (m.method === "ui/notifications/size-changed") { if (m.params && m.params.height) f.style.height = Math.ceil(m.params.height) + "px"; return; }
  if (m.method === "tools/call") { const r = await window.kumiCall(m.params.name, m.params.arguments || {}); return send({ jsonrpc: "2.0", id: m.id, result: r }); }
  if (m.method === "ui/open-link" || m.method === "ui/update-model-context") { document.getElementById("log").textContent += m.method + " " + JSON.stringify(m.params).slice(0, 300) + "\\n"; return send({ jsonrpc: "2.0", id: m.id, result: {} }); }
  if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
});
window.__start = (html, result) => { window.__toolResult = result; f.srcdoc = html; };
</script></body></html>`;

async function cardPage(width: number, theme: "light" | "dark", lang: Lang, result: any) {
  const ctx = await browser.newContext({ viewport: { width: width + 32, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const external: string[] = [];
  page.on("request", (r) => {
    const u = r.url();
    if (!u.startsWith("about:") && !u.startsWith("data:")) external.push(u);
  });
  await page.exposeFunction("kumiCall", (name: string, args: Record<string, unknown>) => callTool(name, args));
  await page.setContent(HOST(width, theme, lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US"));
  await page.evaluate(([html, r]) => (window as any).__start(html, r), [cardHtml, result] as const);
  const frame = page.frameLocator("#f");
  await frame.locator("section, [data-approval]").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  return { ctx, page, frame, external };
}

const withToken = await submit(gptToken, autoArgs("每周投放复盘（卡片）"), { clientName: "chatgpt", clientCaps: UI_CAPS });
check(!!withToken._meta?.["kumi/confirm"]?.confirmToken, "白名单宿主 + MCP Apps 扩展：写工具结果的 _meta 里有一次性凭据");
check(!JSON.stringify(withToken.content).includes(withToken._meta?.["kumi/confirm"]?.confirmToken ?? "@@") && !JSON.stringify(withToken.structuredContent).includes(withToken._meta?.["kumi/confirm"]?.confirmToken ?? "@@"), "凭据不在 content / structuredContent 里");
const noToken = { ...withToken, _meta: { ...withToken._meta, "kumi/confirm": { actionId: withToken.structuredContent.actionId } } };
const highCard = await submit(gptToken, autoArgs("ROAS 低于 1 时暂停广告（卡片）", { writes: true }), { clientName: "chatgpt", clientCaps: UI_CAPS });
for (const lang of LANGS)
  for (const w of [360, 760]) {
    for (const [label, result] of [
      ["token", withToken],
      ["no-token", noToken],
      ["high", highCard],
    ] as const) {
      if (lang !== "zh" && label !== "token") continue;
      const theme = label === "no-token" && w === 760 ? "dark" : "light";
      const { ctx, page, frame, external } = await cardPage(w, theme, lang, result);
      const token = withToken._meta["kumi/confirm"].confirmToken;
      const dom = await frame.locator("body").innerHTML();
      check(!dom.includes(token), `确认卡 ${lang} ${w} ${label}：凭据不在 DOM 里`);
      const hasAllow = (await frame.locator("[data-card-allow]").count()) > 0;
      check(label === "token" ? hasAllow : !hasAllow, `确认卡 ${lang} ${w} ${label}：${label === "token" ? "有「允许」" : "没有「允许」「拒绝」，只有「在 Kumi 里确认」"}`);
      check(external.length === 0, `确认卡 ${lang} ${w} ${label}：不连任何外部地址${external.length ? "：" + external.join(", ") : ""}`);
      await shot(page, `card-${lang}-${w}-${label}${theme === "dark" ? "-dark" : ""}`);
      await ctx.close();
    }
  }
// 暗色主题、有凭据
{
  const { ctx, page } = await cardPage(360, "dark", "zh", withToken);
  await shot(page, "card-zh-360-token-dark");
  await ctx.close();
}
// 点「允许」：凭据用一次、结果一句话、告诉模型（不含凭据）
{
  const { ctx, page, frame } = await cardPage(760, "light", "zh", withToken);
  // Enter 不提交
  await frame.locator("[data-card-allow]").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  check((await frame.locator("[data-card-allow]").count()) === 1, "确认卡：焦点在「允许」时按 Enter 不提交");
  await frame.locator("[data-card-allow]").click();
  await frame.locator("[data-card-outcome]").waitFor({ timeout: 20000 });
  const events = await page.evaluate(() => (window as any).__events as { method: string; params: any }[]);
  const ctxUpdate = events.find((e) => e.method === "ui/update-model-context");
  check(!!ctxUpdate && !JSON.stringify(ctxUpdate).includes(withToken._meta["kumi/confirm"].confirmToken), "确认卡：决定后告诉模型（ui/update-model-context），不含凭据");
  await shot(page, "card-zh-760-after-allow");
  await page.setViewportSize({ width: 392, height: 900 });
  await ctx.close();
  // 同一个凭据再用：卡片上不能再确认
  const again = await cardPage(360, "light", "zh", withToken);
  await again.frame.locator("[data-card-outcome], [data-card-allow]").first().waitFor();
  await shot(again.page, "card-zh-360-already-decided");
  await again.ctx.close();
}
// 拒绝
{
  const rej = await submit(gptToken, autoArgs("每日预算提醒（卡片）"), { clientName: "chatgpt", clientCaps: UI_CAPS });
  const { ctx, page, frame } = await cardPage(360, "light", "zh", rej);
  await frame.locator("[data-card-deny]").click();
  await frame.locator('[data-card-outcome="rejected"]').waitFor({ timeout: 20000 });
  await shot(page, "card-zh-360-after-deny");
  await ctx.close();
}

await browser.close();
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
log(`截图 ${report.shots.length} 张，检查通过 ${report.checks.length} 项，问题 ${report.problems.length} 项 → ${OUT}`);
for (const p of report.problems) log("问题：" + p);
process.exit(report.problems.length ? 1 : 0);
