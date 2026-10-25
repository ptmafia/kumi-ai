// 外部 AI 目录就绪的首次旅程走查（设计 docs/superpowers/specs/2026-10-25-m-design.md §2）：真实服务 + 审核账号脚本建的演示空间，
// 以「Claude 网页版」的身份（claude.ai 回调、按 401 挑战申请全部权限）走一遍：授权页 → 第一次拿到数 → 第一次提交写操作 → Kumi 确认页允许 →
// 回客户端查到结果 → 已连接的外部应用。客户端那一侧用一个中性的「测试宿主」页面把工具返回的文字原样显示出来（不仿任何 AI 产品的界面）。
// 1440 / 390 × 中英日，浅色，减少动态效果开着；授权页与确认页查键盘顺序；量几何（横向溢出、按钮出视口 / 重叠 / 文字被挤）。
// 用法：WALK_OUT=<目录> node --import tsx scripts/directory-journey-walkthrough.ts；结果写到 <目录>/journey-report.json。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
// @ts-expect-error 走查共用的 .mjs，没有类型声明
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { pkce, rawModern, registerClient } from "../tests/helpers/mcp.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.WALK_OUT || `/tmp/kumi-directory-walk/${new Date().toISOString().replace(/[:.]/g, "-")}`;
mkdirSync(OUT, { recursive: true });
const T0 = Date.now();
const log = (s: string) => process.stderr.write(`[journey ${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}\n`);
const LANGS = ["zh", "en", "ja"] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [1440, 390] as const;
const report: { shots: string[]; problems: string[]; checks: string[]; keyboard: Record<string, string[]>; transcripts: Record<string, string> } = { shots: [], problems: [], checks: [], keyboard: {}, transcripts: {} };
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-directory-walk-"));
// 隐私政策 / 服务条款配上（授权页页脚的入口要在截图里）
const env = walkthroughEnv({ PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dataDir, KUMI_PUBLIC_URL: base, COOKIE_SECURE: "false", NODE_ENV: "development", KUMI_PRIVACY_URL: "https://kumi.example.com/privacy-en.html", KUMI_TERMS_URL: "https://kumi.example.com/terms-en.html" });
let server: ChildProcess | null = null;
let serverLog = "";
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

// 审核账号与演示空间：在服务启动之前、同一个数据目录上建（与生产的用法一样）
const EMAIL = "reviewer@kumi-review.test";
const PASSWORD = "review-password-123";
const seeded = spawnSync(process.execPath, ["--import", "tsx", "scripts/directory-review-seed.ts"], { env: { ...env, REVIEW_EMAIL: EMAIL, REVIEW_PASSWORD: PASSWORD }, encoding: "utf8" });
if (seeded.status !== 0) throw new Error("审核账号没建成：" + seeded.stderr.slice(-2000));
const seed = JSON.parse(seeded.stdout.trim().split("\n").pop()!) as { userId: string; workspaceId: string };
log(`审核账号 ${EMAIL} · 工作空间 ${seed.workspaceId}`);

server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
for (let i = 0; ; i++) {
  if (server.exitCode !== null) throw new Error("服务退出了：" + serverLog.slice(-3000));
  try {
    if ((await fetch(base + "/api/auth/status")).ok) break;
  } catch {
    // 还没起来
  }
  if (i > 300) throw new Error("服务没起来");
  await new Promise((r) => setTimeout(r, 200));
}

// 审核员登录（Cookie）
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const cookie = /kumi_session=[^;]+/.exec(login.headers.get("set-cookie") ?? "")![0];
const api = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": seed.workspaceId }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${await r.text()}`);
  return r.json();
};

// Claude 网页版：claude.ai 回调（DCR，已验证）
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const claude = (await registerClient(base, { client_name: "Claude", redirect_uris: [CALLBACK], application_type: "web" })).json.client_id as string;
// Claude 按 401 的挑战申请权限：读出来用它，不写死
const challenge = (await fetch(base + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).headers.get("www-authenticate") ?? "";
const askedScope = /scope="([^"]+)"/.exec(challenge)?.[1] ?? "";
check(askedScope === "kumi:read kumi:run kumi:write", `401 挑战申请全部权限（${askedScope}）`);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
async function contextFor(lang: Lang, width: number): Promise<BrowserContext> {
  await api("/auth/locale", "PATCH", { locale: lang });
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce", locale: lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US" });
  await ctx.addCookies([{ name: "kumi_session", value: cookie.split("=")[1], url: base }]);
  await ctx.addInitScript(([l, ws]) => {
    localStorage.setItem("kumi-locale", l);
    localStorage.setItem("kumi-workspace", ws);
  }, [lang, seed.workspaceId] as const);
  // 允许后跳回 claude.ai：不真的去，接住地址
  await ctx.route("https://claude.ai/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>callback</title><p>callback</p>" }));
  return ctx;
}

async function geometry(page: Page, name: string) {
  const g = await page.evaluate(() => {
    const vw = window.innerWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw + 1) out.push(`页面横向溢出 ${document.documentElement.scrollWidth}>${vw}`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("button, a, input, [role=combobox], [role=checkbox], h1, h2, p, li, pre, code"))) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      let scroller: Element | null = null;
      for (let p: HTMLElement | null = el.parentElement; p && !scroller; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) scroller = p;
      if (!scroller && (r.right > vw + 1 || r.left < -1)) out.push(`出视口：${el.tagName.toLowerCase()}「${(el.textContent || "").trim().slice(0, 30)}」`);
      if ((el.tagName === "BUTTON" || el.tagName === "A") && (el.textContent || "").trim() && el.scrollWidth > el.clientWidth + 2 && !String(el.className).includes("truncate")) out.push(`按钮文字被挤：「${(el.textContent || "").trim().slice(0, 30)}」`);
    }
    const btns = Array.from(document.querySelectorAll<HTMLElement>("button")).map((b) => ({ b, r: b.getBoundingClientRect() })).filter((x) => x.r.width && x.r.height);
    for (let i = 0; i < btns.length; i++)
      for (let j = i + 1; j < btns.length; j++) {
        const a = btns[i].r;
        const c = btns[j].r;
        if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 2 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 2 && !btns[i].b.contains(btns[j].b) && !btns[j].b.contains(btns[i].b)) out.push(`按钮重叠：「${(btns[i].b.textContent || "").trim().slice(0, 20)}」「${(btns[j].b.textContent || "").trim().slice(0, 20)}」`);
      }
    return out.slice(0, 12);
  });
  for (const i of g) report.problems.push(`${name}：${i}`);
}
async function shot(page: Page, name: string) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  report.shots.push(`${name}.png`);
  await geometry(page, name);
}
/** Tab 走一遍：记下每一步焦点在哪（可见文字或标签），焦点有可见的轮廓 */
async function tabOrder(page: Page, steps: number): Promise<string[]> {
  const seen: string[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press("Tab");
    seen.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return "(body)";
        const label = el.getAttribute("aria-label") || (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) || el.textContent || el.getAttribute("role") || el.tagName;
        const cs = getComputedStyle(el);
        const ring = cs.outlineStyle !== "none" && cs.outlineWidth !== "0px" ? "" : cs.boxShadow && cs.boxShadow !== "none" ? "" : " [没有可见焦点]";
        return `${el.tagName.toLowerCase()}「${String(label).trim().slice(0, 30)}」${ring}`;
      }),
    );
  }
  return seen;
}

/** 客户端那一侧：中性的测试宿主，把工具调用与 Kumi 返回的文字原样显示 */
async function hostShot(page: Page, name: string, lang: Lang, turns: { you: string; tool: string; text: string }[]) {
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  const label = { zh: { you: "你", host: "MCP 客户端测试宿主（模拟外部 AI 客户端调用 Kumi 的工具）", got: "Kumi 返回" }, en: { you: "You", host: "MCP client test host (simulates an external AI client calling Kumi's tools)", got: "Kumi returned" }, ja: { you: "あなた", host: "MCP クライアントのテストホスト（外部 AI クライアントが Kumi のツールを呼ぶ様子を再現）", got: "Kumi の返答" } }[lang];
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#f4f2ee;font:14px/1.6 system-ui;color:#2b2926}main{max-width:760px;margin:0 auto}h1{font-size:12px;color:#736b60;font-weight:500;margin:0 0 16px}.you{background:#fff;border:1px solid #ebe5da;border-radius:10px;padding:10px 14px;margin:0 0 10px}.tool{font:12px ui-monospace,monospace;color:#5f5a52;margin:0 0 6px}pre{white-space:pre-wrap;word-break:break-word;background:#fff;border:1px solid #ebe5da;border-radius:10px;padding:12px 14px;margin:0 0 20px;font:13px/1.55 ui-monospace,monospace}</style><main><h1>${esc(label.host)}</h1>${turns.map((t) => `<p class="you"><b>${esc(label.you)}：</b>${esc(t.you)}</p><p class="tool">→ ${esc(t.tool)} · ${esc(label.got)}</p><pre>${esc(t.text)}</pre>`).join("")}</main>`);
  await shot(page, name);
}

const ASK = { zh: "上周哪个广告活动的 ROAS 最低？", en: "Which campaign had the lowest ROAS last week?", ja: "先週 ROAS がいちばん低かったキャンペーンは？" };
// 第一次写操作用设计 §2 的「记本月主推」（低风险）：演示空间的活动是 Kumi 里维护的数据，改它的预算是中风险，
// 和「改广告平台的预算是高风险、只能在 Kumi 里确认」容易混（设计复核 I7），所以首次旅程不用它
const WRITE = { zh: "把下个月的主推记成「Linen shirt」，理由是夏季预售。", en: "Record next month's featured product: “Linen shirt”, for the summer pre-sale.", ja: "来月の推し商品を「Linen shirt」として記録して。理由は夏の先行販売。" };
const DONE = { zh: "好了", en: "Done", ja: "できたよ" };

const nextMonth = (() => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
})();
// 没登录时从外部客户端过来：登录页写清在连接什么（设计复核 C4）
for (const lang of LANGS)
  for (const w of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce", locale: lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US" });
    await ctx.addInitScript((l) => localStorage.setItem("kumi-locale", l), lang);
    const page = await ctx.newPage();
    const { challenge: ch } = pkce();
    await page.goto(`${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: claude, redirect_uri: CALLBACK, code_challenge: ch, code_challenge_method: "S256", state: "j", scope: askedScope, resource: base + "/mcp" }));
    await page.waitForSelector('input[type="password"]');
    check((await page.getByText(lang === "zh" ? "继续连接外部 AI 客户端" : lang === "en" ? "finish connecting your AI client" : "外部 AI クライアントとの接続を続けます").count()) === 1, `没登录 ${lang}-${w}：登录页写清在连接什么`);
    await shot(page, `j0-signin-${lang}-${w}`);
    await ctx.close();
  }

for (const lang of LANGS)
  for (const w of WIDTHS) {
    const tag = `${lang}-${w}`;
    log(`旅程 ${tag}`);
    const ctx = await contextFor(lang, w);
    const page = await ctx.newPage();
    // 1. 授权页（Claude 按挑战申请全部权限）
    const { verifier, challenge: ch } = pkce();
    const u = new URL(base + "/oauth/authorize");
    u.search = new URLSearchParams({ response_type: "code", client_id: claude, redirect_uri: CALLBACK, code_challenge: ch, code_challenge_method: "S256", state: "j", scope: askedScope, resource: base + "/mcp" }).toString();
    await page.goto(u.toString());
    await page.waitForSelector("[data-consent]");
    const checked = await page.$$eval("[data-consent-scope] button[role=checkbox]", (els) => els.map((e) => e.getAttribute("aria-checked")));
    check(checked.every((x) => x === "true"), `授权页 ${tag}：三项权限默认都勾上（${checked.join(",")}）`);
    await shot(page, `j1-consent-${tag}`);
    if (w === 1440) report.keyboard[`consent-${lang}`] = await tabOrder(page, 8);
    let back = "";
    page.on("request", (r) => {
      if (r.url().startsWith(CALLBACK)) back = r.url();
    });
    await page.locator("[data-consent-allow]").click();
    for (let i = 0; i < 50 && !back; i++) await page.waitForTimeout(100);
    check(/code=kac_/.test(back) && new URL(back).searchParams.get("iss") === base, `授权页 ${tag}：允许后带授权码与 iss 跳回 claude.ai`);
    const code = new URL(back).searchParams.get("code")!;
    const tok = await (await fetch(base + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: claude, code_verifier: verifier, resource: base + "/mcp" }) })).json();
    check(tok.scope === "kumi:read kumi:run kumi:write" && !!tok.refresh_token, `授权页 ${tag}：拿到全部权限的令牌与刷新令牌`);
    const call = async (name: string, args: Record<string, unknown>) => (await rawModern(base, tok.access_token, "tools/call", { name, arguments: args }, { clientName: "claude-ai" })).json.result;
    // 2. 第一次拿到数
    const tools = (await rawModern(base, tok.access_token, "tools/list", {}, { clientName: "claude-ai" })).json.result.tools as { name: string }[];
    check(tools.some((t) => t.name === "kumi_run_action"), `工具列表 ${tag}：写工具在（${tools.length} 个工具）`);
    const metric = await call("kumi_compute_metric", { metric: "roas", period: "last_week", groupBy: ["campaign"], order: "asc", limit: 3 });
    check(!metric.isError, `第一次拿到数 ${tag}：按活动排的 ROAS`);
    report.transcripts[`metric-${lang}`] = metric.content[0].text;
    await hostShot(page, `j2-first-number-${tag}`, lang, [{ you: ASK[lang], tool: "kumi_compute_metric", text: metric.content[0].text }]);
    // 3. 第一次提交写操作 → 4. 在 Kumi 里确认 → 5. 回客户端查到结果
    const write = await call("kumi_record_context", { type: "Featured product", entries: [{ product: "Linen shirt", reason: lang === "zh" ? "夏季预售" : lang === "ja" ? "夏の先行販売" : "Summer pre-sale", start_date: nextMonth }] });
    check(write.structuredContent?.status === "awaiting_confirmation", `第一次写操作 ${tag}：生成确认请求、没执行`);
    report.transcripts[`write-${lang}`] = write.content[0].text;
    await hostShot(page, `j3-write-submitted-${tag}`, lang, [{ you: WRITE[lang], tool: "kumi_run_action", text: write.content[0].text }]);
    await page.goto(write.structuredContent.confirmUrl);
    await page.waitForSelector("[data-approval]");
    await shot(page, `j4-confirm-${tag}`);
    if (w === 1440) report.keyboard[`confirm-${lang}`] = await tabOrder(page, 6);
    await page.locator("[data-approval-allow]").click();
    await page.waitForSelector("[data-confirm-outcome]", { timeout: 20000 });
    const outcome = await page.locator("[data-confirm-outcome]").getAttribute("data-confirm-outcome");
    check(outcome === "executed", `确认页 ${tag}：允许后已执行（${outcome}）`);
    check((await page.locator("[data-confirm-next]").count()) === 1, `确认页 ${tag}：告诉人回到客户端说一句`);
    await shot(page, `j5-confirm-done-${tag}`);
    const status = await call("kumi_action_status", { actionId: write.structuredContent.actionId });
    check(status.structuredContent?.status === "executed", `回到客户端 ${tag}：查到已执行`);
    await hostShot(page, `j6-status-${tag}`, lang, [{ you: DONE[lang], tool: "kumi_action_status", text: status.content[0].text }]);
    // 支持表单的客户端（终端类）：表单里给人看的那句（设计复核 I4）
    if (w === 1440) {
      const form = (await rawModern(base, tok.access_token, "tools/call", { name: "kumi_record_context", arguments: { type: "Featured product", entries: [{ product: "Trench coat (form)", start_date: nextMonth }] } }, { clientName: "claude-code", clientCaps: { elicitation: { form: {} } } })).json.result;
      report.transcripts[`form-${lang}`] = form?.inputRequests?.confirm?.params?.message ?? JSON.stringify(form).slice(0, 300);
    }
    // 6. 已连接的外部应用
    await page.goto(base + "/#/settings/connected-apps");
    await page.waitForSelector("[data-grant]");
    check((await page.locator("[data-grant]").first().textContent())!.includes("Claude"), `已连接的外部应用 ${tag}：有 Claude 这一行`);
    await shot(page, `j7-connected-apps-${tag}`);
    await ctx.close();
  }

await browser.close();
writeFileSync(join(OUT, "journey-report.json"), JSON.stringify(report, null, 2));
log(`截图 ${report.shots.length} 张，检查通过 ${report.checks.length} 项，问题 ${report.problems.length} 项 → ${OUT}`);
for (const p of report.problems) log("问题：" + p);
process.exit(report.problems.length ? 1 : 0);
