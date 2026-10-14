// 计费 MVP 的验收走查（计划 docs/superpowers/plans/2026-10-11-billing.md B11、§M.2）：生产前端构建 + 临时数据目录 + 打桩的 Stripe +
// 脚本里的假模型上游（Kumi 模型的平台 Key 是假值，上游地址换到本机），KUMI_BILLING_DEFAULT_PLAN=trial 模拟生产默认（新工作空间进专业版试用）。
// 两个区域各起一个服务各跑一遍：KUMI_REGION=global（银行卡，打桩的 Stripe 结账页）与 KUMI_REGION=cn（对公转账、付款通知书、平台确认到账）。
//
// §M.2 的 10 段逐段断言步数（「步」= 一次输入或一次点击确认；读页面不算；就地展开的表单与打开它的那一下算一步，单独一步的表单算一步）：
//   global：1 新用户直接真跑 → 2 看用量 → 4 积分用完（试用里，透支到线进收尾轮）→ 5 买积分 → 3 升级（卡）→ 6 加编辑者（席位确认框）
//           → 10 降级（专业版 → 入门版，期末生效）、另一位用户的试用到期 → 9 平台发积分；另测：自带 Key 不扣积分、执行服务 6 分钟记 6 积分。
//   cn：1 → 2 → 7 对公（付款通知书）→ 8 平台确认到账 → 9 平台发积分。
//   第 4、5 段放在第 3 段之前：试用的透支上限是 200 积分（专业版是 4,000），假上游不用报出几千万 tokens（会触发上下文压缩）也能透支到线。
// 截图：三个视口（1280×800、900×640、420×860）。中文每一步都截；英文、日文把每一种页面、对话框、通知都再截一次（tri）。
// 每张截图前做几何检查（不横向溢出、按钮与对话框在视口内、标题不截断、提示不压按钮）与语言检查（英文界面没有汉字、日文按词组断行）。
// 最后断言：服务端所有出站连接都只去本机（scripts/billing-walk-server.ts 记录）、浏览器只请求本机。
// 用法：npm run build && node --import tsx scripts/billing-walkthrough.mjs
// 环境变量：CHROME_PATH、BILLING_WALK_OUT（默认 /tmp/kumi-billing-walkthrough/<时间>）、BILLING_WALK_REGIONS（默认 global,cn）、WALK_FAIL_FAST=1
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js") || !existsSync("dist/client/index.html")) throw new Error("先运行 npm run build");
const OUT = process.env.BILLING_WALK_OUT || join("/tmp/kumi-billing-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(OUT, { recursive: true });
const REGIONS = (process.env.BILLING_WALK_REGIONS || "global,cn").split(",").map((s) => s.trim()).filter(Boolean);
const VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "900x640", width: 900, height: 640 },
  { name: "420", width: 420, height: 860 },
];
const LANGS = ["zh", "en", "ja"];
const PASSWORD = "billing-walk-pass-1";
const DAY = 86_400_000;

const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};

/** 汇总 */
const all = { errors: [], notes: [], segments: [], shots: 0, checks: 0 };

// ======================================================================== 假模型上游（OpenAI 兼容，流式，带 usage）
function startUpstream() {
  const calls = [];
  /** 执行服务计时的走查：bash 跑完后那一轮先挂着，等走查把计时钟推进 6 分钟再回答（运行结束时沙箱句柄关闭、记最后一段） */
  const held = { resolve: null, waiting: false };
  const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
  const server = createHttp((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const j = JSON.parse(raw || "{}");
      calls.push({ path: req.url, auth: String(req.headers.authorization ?? ""), model: j.model, tools: (j.tools ?? []).map((t) => t.function?.name) });
      const msgs = j.messages ?? [];
      const sys = msgs.filter((m) => m.role === "system").map(textOf).join("\n");
      const everything = JSON.stringify(msgs);
      const lastUser = [...msgs].reverse().find((m) => m.role === "user");
      const user = textOf(lastUser);
      const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
      const called = after.flatMap((m) => m.tool_calls ?? []).map((c) => c.function?.name);
      const tools = (j.tools ?? []).map((t) => t.function?.name);
      let step;
      // 输出 tokens 要与回答的字数相称：报得太多，harness 会以为工具调用被服务商吞了、请模型重发（loop-guard 的 swallowed）
      let usage = { prompt_tokens: 30_000, completion_tokens: 60 };
      if (/给对话起标题|write titles|タイトルを付け/.test(sys)) usage = { prompt_tokens: 300, completion_tokens: 10 };
      if (/给对话起标题|write titles|タイトルを付け/.test(sys)) step = { text: /复盘/.test(user) ? "上月投放复盘" : /脚本/.test(user) ? "跑一下脚本" : "第一次提问" };
      else if (/积分已用完，这一轮不再提供工具|run out of credits|クレジットを使い切った/.test(everything))
        step = { text: "【复盘总结】已经算完 4 个渠道里的 3 个：Meta ROAS 3.2、Google Ads 2.7、TikTok 1.9。积分用完了，小红书这一项没来得及算；补充积分后告诉我，我接着算完并给出预算调整建议。" };
      else if (/复盘/.test(user)) {
        // 示例 Agent 带的计算器（参数里有 operation 的那个工具）
        const calc = (j.tools ?? []).find((t) => t.function?.parameters?.properties?.operation)?.function?.name;
        // 每一轮约 62 积分（经济档 DeepSeek Flash 的输出价），试用只剩 5 积分 + 透支 200 积分 → 第 4 轮后透支用光
        usage = { prompt_tokens: 30_000, completion_tokens: 200_000 };
        step = calc && called.length < 6 ? { calls: [{ id: `c${calls.length}`, name: calc, args: { operation: "rate", a: 3200 + called.length, b: 1000 } }] } : { text: "四个渠道都算完了。" };
      } else if (/跑一下脚本/.test(user)) {
        step = tools.includes("bash") && !called.includes("bash") ? { calls: [{ id: `b${calls.length}`, name: "bash", args: { command: "echo kumi" } }] } : { text: "脚本跑完了，输出 kumi。" };
        if (called.includes("bash")) {
          held.waiting = true;
          await new Promise((r) => (held.resolve = r));
          held.waiting = false;
        }
      }
      else step = { text: "上周 ROAS 最高的是 Meta，3.2；其次是 Google Ads，2.7。" };
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      chunk({ role: "assistant" });
      if (step.calls) {
        step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
        chunk({}, "tool_calls");
      } else {
        chunk({ content: step.text });
        chunk({}, "stop");
      }
      res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, calls, held, base: `http://127.0.0.1:${server.address().port}/v1` })));
}

// ======================================================================== 一个区域
async function runRegion(region) {
  const out = join(OUT, region);
  mkdirSync(out, { recursive: true });
  const errors = [];
  const notes = [];
  const segments = [];
  const upstream = await startUpstream();
  // 应用发布用假 Cloudflare（第 10 段：免费版第 3 个应用新建被拦）
  const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
  const cf = await startFakeCloudflare(CF);
  const executor = createLocalExecutor({ rootDir: mkdtempSync(join(tmpdir(), "kumi-billwalk-sbx-")), authToken: "walk-sbx" });
  await new Promise((r) => executor.listen(0, "127.0.0.1", r));
  const port = await freePort();
  const ctlPort = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = mkdtempSync(join(tmpdir(), `kumi-billwalk-${region}-`));
  const keys = region === "cn" ? { KUMI_MODEL_KEY_DEEPSEEK: "sk-walk-deepseek-platform", KUMI_MODEL_KEY_MOONSHOT: "sk-walk-moonshot-platform" } : { KUMI_MODEL_KEY_DEEPSEEK: "sk-walk-deepseek-platform", KUMI_MODEL_KEY_OPENROUTER: "sk-walk-openrouter-platform" };
  const env = walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: dataDir,
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    KUMI_PUBLIC_URL: base,
    KUMI_CLIENT_DIR: resolve("dist/client"),
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
    ALLOW_SIGNUP: "true",
    KUMI_REGION: region,
    KUMI_BILLING_DEFAULT_PLAN: "trial",
    CF_SANDBOX_URL: `http://127.0.0.1:${executor.address().port}/`,
    CF_SANDBOX_TOKEN: "walk-sbx",
    CF_API_BASE: cf.base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
    BILLING_BANK_ACCOUNT_CN: JSON.stringify({ name: "上海库米信息技术有限公司", bank: "招商银行上海分行营业部", account: "1219 0888 0000 0001" }),
    BILLING_SALES_EMAIL: "sales@kumi.example",
    WALK_UPSTREAM_BASE: upstream.base,
    WALK_CTL_PORT: String(ctlPort),
    ...keys,
  });
  const server = spawn(process.execPath, ["--import", "tsx", "scripts/billing-walk-server.ts", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  server.stdout.on("data", (d) => (logs += d));
  server.stderr.on("data", (d) => (logs += d));
  for (let i = 0; i < 600 && !logs.includes("Kumi 已就绪"); i++) await new Promise((r) => setTimeout(r, 100));
  if (!logs.includes("Kumi 已就绪")) throw new Error(`[${region}] 服务没起来：\n${logs.slice(-3000)}`);
  const ctl = async (op, body = {}) => {
    const r = await fetch(`http://127.0.0.1:${ctlPort}/${op}`, { method: "POST", body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`ctl ${op}: ${j.error}`);
    return j;
  };
  const q = (sql, params = []) => ctl("query", { sql, params });

  // ---- 不经浏览器的账号（成员、编辑者、平台管理员、另一位试用用户）：用 Kumi 自己的接口 ----
  const node = () => {
    let cookie = "";
    let ws = "";
    const call = async (method, path, body) => {
      const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, "accept-language": "zh-CN", cookie, ...(ws ? { "x-workspace-id": ws } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const sc = r.headers.get("set-cookie");
      if (sc) cookie = sc.split(";")[0];
      const text = await r.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { raw: text.slice(0, 300) };
      }
      return { status: r.status, body: json };
    };
    const okc = async (method, path, body) => {
      const r = await call(method, path, body);
      if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
      return r.body;
    };
    return { call, ok: okc, setWs: (w) => (ws = w), cookie: () => cookie };
  };
  const signup = async (name, email) => {
    const c = node();
    await c.ok("POST", "/auth/signup", { name, email, password: PASSWORD });
    const boot = await c.ok("GET", "/bootstrap");
    c.setWs(boot.workspace.id);
    return { c, userId: boot.user.id, workspaceId: boot.workspace.id };
  };
  /** 所有者邀请 → 对方用接口接受（建账号） */
  const inviteAccept = async (owner, name, email, role) => {
    const r = await owner(`POST`, "/members", { email, role });
    const token = r.inviteUrl.split("#/invite/")[1];
    const c = node();
    await c.ok("POST", `/invites/${token}/accept`, { name, password: PASSWORD });
    return c;
  };

  let browser;
  let shots = 0;
  let checks = 0;
  let stopped = false;
  const browserHosts = new Set();
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    /** 一个用户一个浏览器上下文 */
    const openUser = async (label) => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(`[页面错误 ${label} ${u.current}] ${e}`));
      // 应用发布在假域名上：应用页探测地址会得到 ERR_NAME_NOT_RESOLVED，属于环境原因
      page.on("console", (m) => m.type() === "error" && !/status of (400|401|402|403|404|409)|ERR_NAME_NOT_RESOLVED/.test(m.text()) && errors.push(`[console ${label} ${u.current}] ${m.text().split("\n")[0]}`));
      page.on("request", (r) => {
        const url = r.url();
        if (/^(data|blob|about):/.test(url) || /\.apps\.example\.com\//.test(url)) return;
        browserHosts.add(new URL(url).host);
      });
      const u = { page, label, lang: "zh", current: "" };
      u.api = (method, path, body) =>
        page.evaluate(
          async ({ method, path, body }) => {
            const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
            return { status: r.status, body: await r.json().catch(() => null) };
          },
          { method, path, body },
        );
      u.ok = async (method, path, body) => {
        const r = await u.api(method, path, body);
        if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
        return r.body;
      };
      u.login = async (email) => {
        await page.goto(base);
        await page.locator('input[type="email"]').fill(email);
        await page.locator('input[type="password"]').fill(PASSWORD);
        await page.locator('button[type="submit"]').click();
        await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(800);
      };
      u.setLang = async (lang) => {
        u.lang = lang;
        await page.evaluate(async (l) => {
          await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
          localStorage.setItem("kumi-locale", l);
        }, lang);
      };
      return u;
    };

    // ---------------------------------------------------------------- 截图与检查
    const shot = async (u, name) => {
      await u.page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${u.lang}-${name}.png`) });
    };
    const USER_TEXT = ["林", "周", "王", "赵", "平", "编", "执", "自", "落", "营", "活动补偿：上周模型服务中断", "走查：模拟本月快用完", "CMB20261012000123", "林晓", "周敏", "王磊", "赵琳", "平台运营", "编辑一", "编辑二", "编辑三", "编辑四", "的工作空间", "上月投放复盘", "跑一下脚本", "第一次提问", "上海库米信息技术有限公司", "招商银行上海分行营业部", "上海品牌科技有限公司", "自带 Key 的分析助手", "执行服务测试", "我的 DeepSeek", "营销分析助手", "销售看板", "活动报名", "复盘"].sort((a, b) => b.length - a.length);
    const langCheck = async (u, label) => {
      if (u.lang === "en") {
        const han = await u.page.evaluate((USER) => {
          const strip = (s) => USER.reduce((acc, x) => acc.split(x).join(""), s);
          const found = [];
          const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            const el = n.parentElement;
            if (!el || el.closest("[data-user-content], script, style, textarea, code, [data-sonner-toaster], .prose-chat, [data-content], [data-transcript] [data-message-role='user']") || !el.getClientRects().length) continue;
            if (/[一-鿿]/.test(strip(n.textContent))) found.push(n.textContent.trim().slice(0, 40));
          }
          return [...new Set(found)].slice(0, 6);
        }, USER_TEXT);
        for (const x of han) errors.push(`[英文里有汉字 ${label}] ${x}`);
      }
      if (u.lang === "ja") {
        const loose = await u.page.evaluate(() => {
          const found = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const el = n.parentElement;
            if (!el || !el.getClientRects().length || !/[ぁ-ヿ]/.test(n.textContent) || el.closest("[data-user-content], [data-sonner-toaster], [data-content], .prose-chat")) continue;
            const wb = getComputedStyle(el).wordBreak;
            if (wb !== "auto-phrase" && wb !== "break-all") found.push(`${el.tagName.toLowerCase()}「${n.textContent.trim().slice(0, 20)}」word-break=${wb}`);
          }
          return [...new Set(found)].slice(0, 4);
        });
        for (const x of loose) errors.push(`[日文没按词组断行 ${label}] ${x}`);
      }
    };
    const geom = async (u, label) => {
      checks++;
      const r = await u.page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const o = [];
        if (document.scrollingElement.scrollWidth > vw + 1) o.push(`页面横向滚动 ${document.scrollingElement.scrollWidth}/${vw}`);
        const layers = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
        const layer = layers.at(-1);
        const scope = layer ?? document;
        for (const b of scope.querySelectorAll("button, a[href]")) {
          const rect = b.getBoundingClientRect();
          if (!rect.width || !rect.height || getComputedStyle(b).visibility === "hidden") continue;
          if (b.closest('[data-slot="tabs-list"], .overflow-x-auto, .overflow-auto')) continue;
          let sc = b.parentElement;
          while (sc && !["auto", "scroll"].includes(getComputedStyle(sc).overflowX)) sc = sc.parentElement;
          if (sc && sc !== document.scrollingElement && sc !== document.body) continue;
          if (rect.right > vw + 1 || rect.left < -1) o.push(`按钮出界「${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 20)}」 ${Math.round(rect.left)}–${Math.round(rect.right)}`);
          if (layer && (rect.bottom > vh + 1 || rect.top < -1) && !b.closest('[data-slot="dialog-body"]') && !b.closest(".overflow-y-auto")) o.push(`对话框按钮在视口外「${(b.textContent || "").trim().slice(0, 20)}」`);
        }
        for (const l of layers) {
          const rr = l.getBoundingClientRect();
          if (rr.right > vw + 1 || rr.left < -1 || rr.bottom > vh + 1 || rr.top < -1) o.push(`对话框 / 抽屉出界 ${Math.round(rr.left)},${Math.round(rr.top)}–${Math.round(rr.right)},${Math.round(rr.bottom)}`);
        }
        for (const h of document.querySelectorAll("h1, h2, h3")) {
          const rect = h.getBoundingClientRect();
          if (rect.width > 2 && h.scrollWidth > h.clientWidth + 1 && !h.title) o.push(`标题被截断「${h.textContent.slice(0, 20)}」`);
        }
        // 计费区块里同一行的文字与按钮不能叠在一起
        for (const row of document.querySelectorAll("[data-billing-section] > div, [data-plan], [data-pack], [data-credits-bar], [data-workspace-row], [data-usage-meter]")) {
          const parts = [...row.querySelectorAll("span, button, h2, h3, p")]
            .filter((e) => (e.children.length === 0 || e.tagName === "BUTTON") && getComputedStyle(e).display !== "inline")
            .map((e) => ({ e, r: e.getBoundingClientRect() }))
            .filter((x) => x.r.width && x.r.height);
          for (let i = 0; i < parts.length; i++)
            for (let k = i + 1; k < parts.length; k++) {
              const a = parts[i];
              const b = parts[k];
              if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
              const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
              const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
              if (ix > 2 && iy > 2) o.push(`文字重叠「${a.e.textContent.trim().slice(0, 16)}」与「${b.e.textContent.trim().slice(0, 16)}」`);
            }
        }
        const toasts = [...document.querySelectorAll('[data-sonner-toast][data-visible="true"]:not([data-removed="true"])')].map((x) => x.getBoundingClientRect()).filter((x) => x.width && x.height);
        if (toasts.length)
          for (const l of layers)
            for (const c of l.querySelectorAll('button, a[href], input, select, textarea, [role="button"]')) {
              const r = c.getBoundingClientRect();
              if (!r.width || !r.height) continue;
              if (toasts.some((x) => x.left < r.right && r.left < x.right && x.top < r.bottom && r.top < x.bottom)) o.push(`提示压住了按钮「${(c.textContent || c.getAttribute("aria-label") || "").trim().slice(0, 20)}」`);
            }
        return [...new Set(o)];
      });
      for (const x of r) errors.push(`[几何 ${u.lang} ${label}] ${x}`);
      await langCheck(u, label);
    };
    /** 三个视口各截一张（prepare 在每个视口下重新摆好页面，例如重新打开浮层） */
    const views = async (u, name, prepare, o = {}) => {
      for (const v of VIEWPORTS) {
        await u.page.setViewportSize({ width: v.width, height: v.height });
        await u.page.waitForTimeout(350);
        if (prepare) await prepare(v);
        // 鼠标挪到右下角：点过的导航项不会因为悬停高亮被看成「两项同时选中」
        await u.page.mouse.move(v.width - 2, v.height - 2);
        if (o.convo) {
          checks++;
          for (const b of await u.page.evaluate(geometry)) errors.push(`[会话几何 ${u.lang} ${name} ${v.name}] ${b}`);
          await langCheck(u, `${name} ${v.name}`);
        } else await geom(u, `${name} ${v.name}`);
        await shot(u, `${name}-${v.name}`);
      }
      await u.page.setViewportSize({ width: 1280, height: 800 });
      await u.page.waitForTimeout(150);
    };
    /** 三种语言 × 三个视口：open 打开这个界面（每种语言打开一次），close 收起 */
    const tri = async (u, name, open, o = {}) => {
      for (const lang of LANGS) {
        await u.setLang(lang);
        await u.page.reload();
        await u.page.waitForTimeout(700);
        try {
          await open(lang);
          await views(u, name, o.reopen ? () => o.reopen(lang) : null, o);
        } catch (e) {
          errors.push(`[${region} ${lang} ${name}] ${String(e.message).split("\n")[0]}`);
          await shot(u, `${name}-失败`).catch(() => {});
          if (process.env.WALK_FAIL_FAST) throw e;
        }
        if (o.close) await o.close().catch(() => {});
        else await u.page.keyboard.press("Escape").catch(() => {});
      }
      await u.setLang("zh");
      await u.page.reload();
      await u.page.waitForTimeout(500);
    };
    const step = async (u, name, fn) => {
      if (stopped) return;
      u.current = name;
      try {
        await fn();
      } catch (e) {
        errors.push(`[${region} ${name}] ${String(e.message).split("\n")[0]}（${u.page.url().split("#")[1] ?? ""}）`);
        await shot(u, name.split(" ")[0] + "-失败").catch(() => {});
        if (process.env.WALK_FAIL_FAST) {
          stopped = true;
          throw e;
        }
      }
    };
    /** §M.2 的一段：act(label) 记一步；结束时步数不超过上限 */
    const segment = async (u, id, name, limit, fn) => {
      const acts = [];
      const act = (label) => acts.push(label);
      await step(u, `${id} ${name}`, () => fn(act));
      const rec = { region, id, name, limit, steps: acts.length, acts };
      segments.push(rec);
      if (acts.length > limit) errors.push(`[${region} ${id}] 步数 ${acts.length} 超过上限 ${limit}：${acts.join(" → ")}`);
    };

    // ---------------------------------------------------------------- 常用动作
    const waitIdle = async (u, sid, ms = 90_000) => {
      for (let i = 0; i < ms / 300; i++) {
        const s = await u.api("GET", `/sessions/${sid}`);
        const runs = s.body?.runs ?? [];
        const busy = runs.some((r) => ["running", "queued"].includes(r.status)) || s.body?.session?.status === "running";
        if (!busy && runs.length) return s.body;
        await u.page.waitForTimeout(300);
      }
      throw new Error("运行没有结束");
    };
    const sidOf = (u) => u.page.url().split("#/c/")[1]?.split(/[/?]/)[0] ?? "";
    const send = async (u, text) => {
      const box = u.page.locator("textarea[data-composer]");
      await box.waitFor({ timeout: 15000 });
      await box.fill(text);
      await u.page.keyboard.press("Enter");
    };
    const status = (u) => u.ok("GET", "/billing/status");
    const goSettings = async (u, tab) => {
      await u.page.goto(base + `/#/settings/${tab}`);
      await u.page.waitForTimeout(900);
    };
    const billingReady = async (u) => {
      await u.page.locator('[data-billing-section="plan"]').waitFor({ timeout: 15000 });
      await u.page.waitForTimeout(300);
    };
    const upgradeDialog = (u) => u.page.locator("[data-upgrade-dialog]");
    const ACCOUNT_MENU = 'button[aria-label^="个人菜单"], button[aria-label^="Account menu"], button[aria-label^="アカウントメニュー"]';
    /** 打开账号菜单（窄屏先打开侧栏抽屉） */
    const openAccountMenu = async (u) => {
      const m = u.page.locator(ACCOUNT_MENU).first();
      if (!(await m.isVisible())) await u.page.locator('button[aria-label="打开菜单"], button[aria-label="Open menu"], button[aria-label="メニューを開く"]').first().click();
      await m.click({ timeout: 5000 });
      await u.page.locator("[data-account-plan]").waitFor({ timeout: 5000 });
    };
    /** 新建 Agent（草稿）再发布：Kumi 不允许新建时直接设为已发布 */
    const createAgent = async (u, name, data) => {
      const ag = await u.ok("POST", "/resources", { kind: "agent", name, data: { ...data, status: "draft" } });
      await u.ok("POST", `/agents/${ag.id}/publish`, {});
      return ag;
    };
    /** 打桩的结账页：点「支付成功」，回到「套餐与账单」 */
    const payFake = async (u, act, shotName) => {
      await u.page.waitForURL(/fake-checkout/, { timeout: 15000 });
      await u.page.locator('button[value="success"]').waitFor({ timeout: 10000 });
      if (shotName) await views(u, shotName);
      act("假结账页「支付成功」");
      await u.page.locator('button[value="success"]').click();
      await u.page.waitForURL(/#\/settings\/billing/, { timeout: 15000 });
    };
    const notifications = async (workspaceId, userId) =>
      q("SELECT kind, data, createdAt FROM notifications WHERE workspaceId = ? AND userId = ? ORDER BY createdAt", [workspaceId, userId]).catch(() => q("SELECT * FROM notifications WHERE workspaceId = ?", [workspaceId]));
    const billingEvents = async (workspaceId, userId) => (await notifications(workspaceId, userId)).filter((n) => n.kind === "billing").map((n) => JSON.parse(n.data || "{}").event);
    const openBell = async (u) => {
      const bell = u.page.locator('button:has([data-slot="bell-badge"]), button[aria-label^="通知"], button[aria-label^="Notifications"], button[aria-label^="通知"]').first();
      await bell.click();
      await u.page.waitForTimeout(600);
    };

    // ==================================================================== 第 1 段：新用户直接真跑
    const owner = await openUser("所有者");
    const OWNER_EMAIL = region === "cn" ? "zhao@shanghai-brand.example" : "lin@acme-dtc.example";
    const OWNER_NAME = region === "cn" ? "赵琳" : "林晓";
    let ws = "";
    let ownerId = "";
    await step(owner, "注册（现有步骤，不计步）", async () => {
      await owner.page.goto(base);
      await owner.page.locator('input[type="email"]').waitFor({ timeout: 15000 });
      await views(owner, "S00-创建账号");
      await owner.page.locator('input[autocomplete="name"], input[name="name"]').first().fill(OWNER_NAME).catch(async () => owner.page.locator("input").first().fill(OWNER_NAME));
      await owner.page.locator('input[type="email"]').fill(OWNER_EMAIL);
      await owner.page.locator('input[type="password"]').fill(PASSWORD);
      await owner.page.locator('button[type="submit"]').click();
      await owner.page.locator("textarea[data-composer]").waitFor({ timeout: 20000 });
      const boot = await owner.ok("GET", "/bootstrap");
      ws = boot.workspace.id;
      ownerId = boot.user.id;
    });

    await segment(owner, "M2-1", "新用户直接真跑", 1, async (act) => {
      const s = await status(owner);
      if (s.plan !== "pro" || s.status !== "trialing") errors.push(`[${region} M2-1] 新工作空间应是专业版试用，实际 ${s.plan}/${s.status}`);
      const boot = await owner.ok("GET", "/bootstrap");
      const kumi = boot.resources.find((r) => r.kind === "provider" && r.data?.protocol === "kumi");
      if (!kumi) errors.push(`[${region} M2-1] 没有「Kumi 模型」连接`);
      const def = boot.workspace.defaultProviderId ?? boot.defaultProviderId ?? null;
      if (kumi && def && def !== kumi.id) errors.push(`[${region} M2-1] 默认模型不是 Kumi 模型（${def}）`);
      const before = s.available;
      await views(owner, "S01-首页-第一次进来");
      if (await owner.page.getByText("添加模型", { exact: false }).count()) errors.push(`[${region} M2-1] 首页出现了「添加模型」提示`);
      act("首页输入第一条消息并发送");
      await send(owner, "上周哪个渠道的 ROAS 最高？");
      await owner.page.waitForURL(/#\/c\//, { timeout: 15000 });
      await waitIdle(owner, sidOf(owner));
      await owner.page.getByText("上周 ROAS 最高的是 Meta", { exact: false }).first().waitFor({ timeout: 15000 });
      if (!upstream.calls.some((c) => c.auth === `Bearer ${keys.KUMI_MODEL_KEY_DEEPSEEK}`)) errors.push(`[${region} M2-1] 假上游没收到平台 Key（${upstream.calls.map((c) => c.auth).join(",")}）`);
      const ev = await q("SELECT COUNT(*) AS n, SUM(credits) AS c FROM usage_events WHERE workspaceId = ? AND managed = 1", [ws]);
      if (!(Number(ev[0].n) > 0)) errors.push(`[${region} M2-1] usage_events 没有记录`);
      const after = (await status(owner)).available;
      if (!(after < before)) errors.push(`[${region} M2-1] 积分没有减少（${before} → ${after}）`);
      notes.push(`M2-1 ${region}：试用积分 ${before} → ${after}；假上游收到 ${upstream.calls.length} 次请求（模型 ${[...new Set(upstream.calls.map((c) => c.model))].join("、")}）`);
      await views(owner, "S02-会话-Kumi模型回答", null, { convo: true });
    });
    await tri(owner, "T01-首页-试用", async () => {
      await owner.page.goto(base + "/#/");
      await owner.page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
    });
    await tri(owner, "T02-账号菜单-套餐状态", async () => {
      await owner.page.goto(base + "/#/");
      await owner.page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
    }, {
      reopen: async () => {
        await owner.page.keyboard.press("Escape");
        await owner.page.keyboard.press("Escape");
        await openAccountMenu(owner);
      },
    });
    await step(owner, "M2-1b 账号菜单那一行", async () => {
      await owner.page.goto(base + "/#/");
      await owner.page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
      await openAccountMenu(owner);
      const line = await owner.page.locator("[data-account-plan]").innerText().catch(() => "");
      if (!/专业版试用 · 还剩 1[34] 天/.test(line)) errors.push(`[${region} M2-1] 账号菜单那一行应是「专业版试用 · 还剩 14 天」，实际「${line}」`);
      await owner.page.keyboard.press("Escape");
    });

    // ==================================================================== 第 2 段：看用量（成员只看到自己的）
    const ownerApi = (m, p, b) => owner.ok(m, p, b);
    const member = await inviteAccept(ownerApi, "周敏", region === "cn" ? "zhou@shanghai-brand.example" : "zhou@acme-dtc.example", "member");
    await segment(owner, "M2-2", "看用量", 3, async (act) => {
      await owner.page.goto(base + "/#/");
      await owner.page.waitForTimeout(500);
      act("账号菜单");
      await owner.page.locator(ACCOUNT_MENU).first().click();
      act("「工作空间设置」");
      await owner.page.getByRole("menuitem", { name: "工作空间设置" }).click();
      await owner.page.waitForURL(/#\/settings/, { timeout: 10000 });
      act("设置里的「用量」");
      await owner.page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: "用量", exact: true }).click();
      await owner.page.locator("[data-usage-meter]").waitFor({ timeout: 15000 });
      await owner.page.locator('[data-usage-row="conversation"]').waitFor({ timeout: 10000 });
      const meter = await owner.page.locator("[data-usage-meter]").innerText();
      const used = Number(((await q("SELECT SUM(credits) AS c FROM usage_events WHERE workspaceId = ?", [ws]))[0].c ?? 0)) / 1000;
      notes.push(`M2-2 ${region}：进度条「${meter.replace(/\s+/g, " ")}」；usage_events 合计 ${used} 积分`);
      if (!meter.includes(String(Math.round(used * 10) / 10))) errors.push(`[${region} M2-2] 进度条（${meter.replace(/\s+/g, " ")}）与消耗 ${used} 不一致`);
      const row = await owner.page.locator('[data-usage-row="conversation"]').innerText();
      if (!row.includes("会话")) errors.push(`[${region} M2-2] 「按来源」里没有「会话」一行：${row}`);
    });
    await tri(owner, "T03-用量-所有者", async () => {
      await goSettings(owner, "usage");
      await owner.page.locator("[data-usage-meter]").waitFor({ timeout: 15000 });
    });
    const memberUser = await openUser("成员");
    await step(memberUser, "M2-2b 成员只看到自己的用量", async () => {
      await memberUser.login(region === "cn" ? "zhou@shanghai-brand.example" : "zhou@acme-dtc.example");
      await goSettings(memberUser, "usage");
      await memberUser.page.locator("[data-usage-meter]").waitFor({ timeout: 15000 });
      const by = await memberUser.page.getByRole("radio", { name: "按成员" }).count();
      if (by) errors.push(`[${region} M2-2] 成员不应看到「按成员」`);
      const r = await memberUser.ok("GET", "/usage?range=period&by=source");
      if (r.total !== 0 && r.rows.some((x) => x.key === "conversation")) errors.push(`[${region} M2-2] 成员看到了别人的用量：${JSON.stringify(r.rows)}`);
      const forbidden = await memberUser.api("GET", "/usage?range=period&by=member");
      if (forbidden.status < 400) errors.push(`[${region} M2-2] 成员按成员查看应被拒，实际 ${forbidden.status}`);
    });
    await tri(memberUser, "T04-用量-成员只看自己", async () => {
      await goSettings(memberUser, "usage");
      await memberUser.page.locator("[data-usage-meter]").waitFor({ timeout: 15000 });
    });

    // 平台管理员：注册后把用户 ID 填进 PLATFORM_ADMIN_USER_IDS（相当于配置后重启服务）
    const admin = await signup("平台运营", "ops@kumi-ops.example");
    await ctl("env", { vars: { PLATFORM_ADMIN_USER_IDS: admin.userId } });
    const adminUser = await openUser("平台管理员");
    await adminUser.login("ops@kumi-ops.example");

    if (region === "global") await globalJourney();
    else await cnJourney();

    // ==================================================================== 第 9 段：平台发积分（两个区域都走）
    await segment(adminUser, "M2-9", "平台发积分", 4, async (act) => {
      const before = (await status(owner)).available;
      await adminUser.page.goto(base + "/#/subscriptions");
      await adminUser.page.reload();
      await adminUser.page.locator('[data-admin-section="workspaces"]').waitFor({ timeout: 15000 });
      act("搜索工作空间（输入所有者邮箱）");
      await adminUser.page.getByRole("searchbox").or(adminUser.page.locator('input[type="search"]')).first().fill(OWNER_EMAIL);
      await adminUser.page.waitForTimeout(800);
      act("点开这一行");
      await adminUser.page.locator(`[data-workspace-row="${ws}"]`).click();
      await adminUser.page.locator('[data-admin-section="credits"]').waitFor({ timeout: 10000 });
      act("「发放积分」并填数量与原因");
      await adminUser.page.locator('[data-admin-section="credits"]').getByRole("button", { name: "发放积分" }).click();
      await adminUser.page.locator("#grant-credits").fill("500");
      await adminUser.page.locator("#grant-reason").fill("活动补偿：上周模型服务中断");
      await views(adminUser, "S90-平台-发放积分表单");
      act("「确认发放」");
      await adminUser.page.locator('[data-admin-form="grant"]').getByRole("button", { name: "确认发放" }).click();
      await adminUser.page.getByText("已发放 500 积分").first().waitFor({ timeout: 10000 });
      const after = (await status(owner)).available;
      if (after - before !== 500) errors.push(`[${region} M2-9] 余额应加 500，实际 ${before} → ${after}`);
      const led = await q("SELECT reason FROM credit_ledger WHERE workspaceId = ? AND reason = 'grant'", [ws]);
      if (!led.length) errors.push(`[${region} M2-9] ledger 没有 grant`);
      const au = await q("SELECT action, detail FROM audit WHERE workspaceId = ? AND action = 'billing.credits.grant'", [ws]).catch(async () => q("SELECT * FROM audit WHERE workspaceId = ? AND action = 'billing.credits.grant'", [ws]));
      if (!au.length || !JSON.stringify(au).includes("活动补偿")) errors.push(`[${region} M2-9] 审计里没有发放原因：${JSON.stringify(au).slice(0, 200)}`);
    });
    await tri(adminUser, "T90-平台-订阅列表", async () => {
      await adminUser.page.goto(base + "/#/subscriptions");
      await adminUser.page.locator('[data-admin-section="workspaces"]').waitFor({ timeout: 15000 });
    });
    await tri(adminUser, "T91-平台-工作空间抽屉", async () => {
      await adminUser.page.goto(base + "/#/subscriptions");
      await adminUser.page.locator(`[data-workspace-row="${ws}"]`).click();
      await adminUser.page.locator('[data-admin-section="credits"]').waitFor({ timeout: 10000 });
    });
    await tri(adminUser, "T92-平台-价目", async () => {
      await adminUser.page.goto(base + "/#/subscriptions");
      await adminUser.page.locator('[data-admin-section="catalog"]').scrollIntoViewIfNeeded();
    }, { reopen: async () => adminUser.page.locator('[data-admin-section="catalog"]').scrollIntoViewIfNeeded() });

    // ==================================================================== 出站
    const outbound = await ctl("outbound");
    const remote = outbound.filter((o) => o.blocked);
    if (remote.length) errors.push(`[${region} 出站] 服务端连了非本机地址：${[...new Set(remote.map((o) => `${o.host}:${o.port}`))].join("、")}`);
    notes.push(`出站 ${region}：服务端 ${outbound.length} 次连接，目标 ${[...new Set(outbound.map((o) => `${o.host}:${o.port}`))].join("、")}；浏览器请求的主机 ${[...browserHosts].join("、")}`);
    for (const h of browserHosts) if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h)) errors.push(`[${region} 出站] 浏览器请求了非本机地址 ${h}`);

    // ==================================================================== global 专有
    async function globalJourney() {
      // ---- 第 4 段：积分用完（试用里只剩 5 积分）----
      await segment(owner, "M2-4", "积分用完", 0, async () => {
        await ctl("setAvailable", { workspaceId: ws, credits: 5 });
        await owner.page.goto(base + "/#/");
        await owner.page.reload();
        await owner.page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
        await send(owner, "把上个月四个渠道的花费和 ROAS 复盘一遍");
        await owner.page.waitForURL(/#\/c\//, { timeout: 15000 });
        const sid = sidOf(owner);
        const s = await waitIdle(owner, sid, 120_000);
        const run = (s.runs ?? []).at(-1);
        if (run?.status !== "completed") errors.push(`[M2-4] 第一条运行应正常结束，实际 ${run?.status} ${run?.error ?? ""}`);
        await owner.page.getByText("【复盘总结】", { exact: false }).first().waitFor({ timeout: 15000 });
        notes.push(`M2-4：长任务运行 ${run?.status}，积分 ${run?.credits ?? "?"}（毫积分）；可用工具 ${JSON.stringify(upstream.calls.at(-1)?.tools)}`);
        await views(owner, "S40-会话-透支到线后的收尾总结", null, { convo: true });
        const bal = await status(owner);
        if (!(bal.available <= 0)) errors.push(`[M2-4] 收尾后可用积分应 ≤ 0，实际 ${bal.available}`);
        await send(owner, "再看看小红书");
        await owner.page.locator("[data-credits-bar]").waitFor({ timeout: 15000 });
        const bar = await owner.page.locator("[data-credits-bar]").innerText();
        if (!bar.includes("本月积分已用完")) errors.push(`[M2-4] 提示条文案不对：${bar}`);
        await owner.page.waitForTimeout(800);
        const dialogs = await upgradeDialog(owner).count();
        notes.push(`M2-4：第二条被拦，提示条「${bar.replace(/\s+/g, " ")}」；同时弹出的升级对话框 ${dialogs} 个`);
        if (dialogs) {
          await views(owner, "S41-会话-被拦-提示条与升级对话框同时出现");
          errors.push("[M2-4] 积分用完被拦时升级对话框与提示条同时出现（遗留 1）");
          await owner.page.keyboard.press("Escape");
        }
        await views(owner, "S41-会话-被拦-输入框上方提示条", null, { convo: true });
        const ev = await billingEvents(ws, ownerId);
        if (!ev.includes("credits_100") || !ev.includes("credits_out")) errors.push(`[M2-4] 所有者应收到 100% 与透支用光两条通知，实际 ${ev.join(",")}`);
      });
      const convoSid = sidOf(owner);
      await tri(owner, "T40-会话-积分用完提示条", async () => {
        await owner.page.goto(base + `/#/c/${convoSid}`);
        await owner.page.locator("[data-credits-bar]").waitFor({ timeout: 15000 });
      }, { convo: true });
      await tri(owner, "T41-通知-积分提醒", async () => {
        await owner.page.goto(base + "/#/");
        await owner.page.waitForTimeout(500);
      }, { reopen: async () => (await owner.page.keyboard.press("Escape"), openBell(owner)) });

      // ---- 第 5 段：买积分（从提示条）----
      await segment(owner, "M2-5", "买积分", 3, async (act) => {
        const before = (await status(owner)).available;
        await owner.page.goto(base + `/#/c/${convoSid}`);
        await owner.page.locator("[data-credits-bar]").waitFor({ timeout: 15000 });
        act("提示条「购买积分」");
        await owner.page.locator("[data-credits-buy]").click();
        await upgradeDialog(owner).locator('[data-pack="pack_10k"]').waitFor({ timeout: 10000 });
        await views(owner, "S50-升级对话框-购买积分");
        act("选「1 万积分」购买");
        await upgradeDialog(owner).locator('[data-pack-buy="pack_10k"]').click();
        await payFake(owner, act, "S51-假结账页-积分包");
        await owner.page.locator('[data-checkout-note="ok"]').waitFor({ timeout: 40000 });
        const after = (await status(owner)).available;
        if (after - before !== 10_000) errors.push(`[M2-5] 余额应 + 10,000，实际 ${before} → ${after}`);
        await views(owner, "S52-套餐与账单-已购买积分");
        // 回到会话：之前被拦的消息现在能发
        await owner.page.goto(base + `/#/c/${convoSid}`);
        await owner.page.waitForTimeout(800);
        if (await owner.page.locator("[data-credits-bar]").count()) errors.push("[M2-5] 买完积分回到会话，提示条还在");
        await send(owner, "再看看小红书");
        await waitIdle(owner, convoSid);
        const last = (await owner.ok("GET", `/sessions/${convoSid}`)).runs.at(-1);
        if (last?.status !== "completed") errors.push(`[M2-5] 买完积分后发送应能跑，实际 ${last?.status}`);
      });

      // ---- 第 3 段：升级（卡）----
      await tri(owner, "T30-套餐与账单-试用", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
      });
      await tri(owner, "T31-升级对话框-套餐", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        await owner.page.locator("[data-billing-primary]").click();
        await upgradeDialog(owner).locator("[data-upgrade-plans]").waitFor({ timeout: 10000 });
      });
      await tri(owner, "T32-升级对话框-购买积分", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        await owner.page.locator("[data-billing-buy]").click();
        await upgradeDialog(owner).locator("[data-upgrade-packs]").waitFor({ timeout: 10000 });
      });
      await segment(owner, "M2-3", "升级（global，卡）", 4, async (act) => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        act("「升级」");
        await owner.page.locator('[data-billing-primary="upgrade"]').click();
        await upgradeDialog(owner).locator('[data-plan-select="pro"]').waitFor({ timeout: 10000 });
        act("专业版「选择」");
        await upgradeDialog(owner).locator('[data-plan-select="pro"]').click();
        await payFake(owner, act, "S30-假结账页-专业版");
        await owner.page.locator('[data-checkout-note="ok"]').waitFor({ timeout: 40000 });
        const note = await owner.page.locator("[data-checkout-note]").innerText();
        if (!note.includes("已升级到专业版")) errors.push(`[M2-3] 回到页面应显示「已升级到专业版」，实际「${note}」`);
        const s = await status(owner);
        if (s.plan !== "pro" || s.status !== "active") errors.push(`[M2-3] 订阅应是专业版 active，实际 ${s.plan}/${s.status}`);
        const o = await owner.ok("GET", "/billing");
        if (!(o.balance.monthly > 0 && o.balance.included > 0)) errors.push(`[M2-3] 升级后应补发本期积分：${JSON.stringify(o.balance)}`);
        const rows = await owner.page.locator("[data-invoice]").allInnerTexts();
        notes.push(`M2-3 账单列表：${rows.map((r) => r.replace(/\s+/g, " ")).join(" | ")}`);
        if (!rows.some((r) => r.includes("专业版"))) errors.push(`[M2-3] 账单列表应有一行专业版：${rows.join(" | ")}`);
        const pm = await owner.page.locator("[data-billing-payment-method]").innerText();
        if (!/Visa •••• 4242/i.test(pm)) errors.push(`[M2-3] 付款方式应是 Visa •••• 4242，实际「${pm}」`);
        notes.push(`M2-3：${note}；余额 ${JSON.stringify(o.balance)}；付款方式「${pm}」`);
        await views(owner, "S31-套餐与账单-已升级到专业版");
        await owner.page.locator('[data-billing-section="payment"]').getByRole("button", { name: "管理" }).click();
        await owner.page.waitForTimeout(1200);
        if (!/#\/settings\/billing/.test(owner.page.url())) errors.push(`[M2-3] 「管理」（假 Customer Portal）应回到套餐与账单：${owner.page.url()}`);
      });
      await tri(owner, "T33-套餐与账单-专业版", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
      });
      await tri(owner, "T34-取消订阅确认框", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        await owner.page.locator("[data-billing-cancel]").click();
        await owner.page.getByRole("alertdialog").or(owner.page.getByRole("dialog")).first().waitFor({ timeout: 5000 });
      });

      // ---- 第 6 段：加编辑者（超出席位）----
      // 专业版含 5 位编辑者：所有者 + 4 位编辑者 = 5 / 5；再把成员周敏改成编辑者
      for (let i = 1; i <= 4; i++) await inviteAccept(ownerApi, ["编辑一", "编辑二", "编辑三", "编辑四"][i - 1], `editor${i}@acme-dtc.example`, "editor");
      await segment(owner, "M2-6", "加编辑者", 2, async (act) => {
        await goSettings(owner, "members");
        const row = owner.page.getByRole("combobox", { name: "周敏 的角色" });
        await row.waitFor({ timeout: 15000 });
        act("把周敏的角色改成编辑者");
        await row.click();
        await owner.page.getByRole("option", { name: "编辑者" }).click();
        await owner.page.waitForTimeout(800);
        // 改角色的确认框（说明权限变化）：现在会先出这一层
        const roleConfirm = owner.page.getByRole("alertdialog").or(owner.page.getByRole("dialog")).filter({ hasNotText: "席位" });
        if ((await roleConfirm.count()) && !(await owner.page.getByText("编辑者席位", { exact: false }).count())) {
          act("改角色确认框「确认」");
          await views(owner, "S60-成员-改角色确认框");
          await roleConfirm.first().getByRole("button").last().click();
          await owner.page.waitForTimeout(800);
        }
        const seat = owner.page.getByRole("alertdialog").or(owner.page.getByRole("dialog")).last();
        await seat.getByText("之后每月", { exact: false }).waitFor({ timeout: 10000 });
        const txt = await seat.innerText();
        notes.push(`M2-6 席位确认框：${txt.replace(/\s+/g, " ")}`);
        if (!/本期/.test(txt) || !/之后每月/.test(txt)) errors.push(`[M2-6] 席位确认框应写本期按比例金额与之后每月金额：${txt}`);
        await views(owner, "S61-成员-席位确认框");
        act("席位确认框「确认并付款」");
        await seat.getByRole("button", { name: "确认并付款" }).click();
        await owner.page.getByText("已增加编辑者席位", { exact: false }).first().waitFor({ timeout: 15000 });
        const o = await owner.ok("GET", "/billing");
        if (o.subscription.editors !== 6 || Math.max(o.subscription.seats, o.subscription.entitlements.editorSeatsIncluded) !== 6) errors.push(`[M2-6] 席位应是 6 / 6：${o.subscription.editors} / ${o.subscription.seats}`);
        const au = await q("SELECT action FROM audit WHERE workspaceId = ? AND action = 'billing.seats.change'", [ws]).catch(() => []);
        if (!au.length) errors.push("[M2-6] 没有审计 billing.seats.change");
      });
      await tri(owner, "T60-成员页", async () => {
        await goSettings(owner, "members");
        await owner.page.getByRole("combobox").first().waitFor({ timeout: 15000 });
      });

      // ---- 第 10 段（降级）：专业版 → 入门版，期末生效 ----
      await segment(owner, "M2-10b", "降级（更改套餐 → 入门版）", 3, async (act) => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        act("「更改套餐」");
        await owner.page.locator('[data-billing-primary="change"]').click();
        await upgradeDialog(owner).locator('[data-plan-select="starter"]').waitFor({ timeout: 10000 });
        act("入门版「选择」");
        await upgradeDialog(owner).locator('[data-plan-select="starter"]').click();
        const confirm = owner.page.getByRole("alertdialog").last();
        await confirm.waitFor({ timeout: 10000 });
        const txt = await confirm.innerText();
        notes.push(`M2-10 降级确认框：${txt.replace(/\s+/g, " ")}`);
        if (!/\d{4}/.test(txt) || !/生效|到期/.test(txt)) errors.push(`[M2-10] 降级确认框应写清生效日期：${txt}`);
        await views(owner, "S100-降级确认框");
        act("「确认更改」");
        await confirm.getByRole("button", { name: "确认更改" }).click();
        await owner.page.getByText("已安排在", { exact: false }).first().waitFor({ timeout: 10000 });
        await views(owner, "S101-套餐与账单-已安排降级");
      });
      await tri(owner, "T100-降级确认框", async () => {
        // 已安排降级后再选一次入门版不会再弹；这里看「改回按月付 / 按年付」同一个确认框的样子：选年付专业版（立即生效的那种）
        await goSettings(owner, "billing");
        await billingReady(owner);
        await owner.page.locator("[data-billing-primary]").click();
        await upgradeDialog(owner).locator("[data-upgrade-plans]").waitFor({ timeout: 10000 });
        await upgradeDialog(owner).getByRole("radio").nth(1).click();
        await upgradeDialog(owner).locator('[data-plan-select="pro"]').click();
        await owner.page.getByRole("alertdialog").last().waitFor({ timeout: 10000 });
      }, { close: async () => (await owner.page.keyboard.press("Escape"), owner.page.keyboard.press("Escape")) });
      await tri(owner, "T101-套餐与账单-已安排降级", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
      });

      // ---- 另测：自带 Key 不扣积分；执行服务 6 分钟记 6 积分 ----
      await step(owner, "X1 自带 API Key 不扣积分", async () => {
        const p = await owner.ok("POST", "/resources", { kind: "provider", name: "我的 DeepSeek", data: { protocol: "openai", baseUrl: upstream.base, model: "deepseek-chat" }, secret: "sk-walk-own-key" });
        const ag = await createAgent(owner, "自带 Key 的分析助手", { prompt: "你是助手", providerId: p.id, model: "", sandboxTools: false, memoryEnabled: false, toolIds: [] });
        const before = (await owner.ok("GET", "/billing")).balance;
        const s = await owner.ok("POST", "/sessions", { agentId: ag.id });
        const sid = s.id ?? s.session?.id;
        await owner.page.goto(base + `/#/c/${sid}`);
        await send(owner, "上周哪个渠道的 ROAS 最高？");
        await waitIdle(owner, sid);
        const after = (await owner.ok("GET", "/billing")).balance;
        if (after.available !== before.available || after.usedThisPeriod !== before.usedThisPeriod) errors.push(`[X1] 自带 Key 不应扣积分：${before.available} → ${after.available}`);
        await goSettings(owner, "usage");
        // 走查 12 N3：自带 Key 的调用不再合成一行，按所选维度拆开，积分列写「不扣积分」
        const byok = owner.page.locator("[data-usage-row]").filter({ has: owner.page.locator("[data-usage-credits]", { hasText: "不扣积分" }) }).first();
        await byok.waitFor({ timeout: 10000 });
        const txt = await byok.innerText();
        if (!txt.includes("不扣积分")) errors.push(`[X1] 用量里自带 Key 的行积分列应写「不扣积分」：${txt}`);
        notes.push(`X1：用量里的自带 Key 一行「${txt.replace(/\s+/g, " ")}」，余额 ${before.available} → ${after.available}`);
      });
      await step(owner, "X2 执行服务 6 分钟记 6 积分", async () => {
        const p = (await owner.ok("GET", "/bootstrap")).resources.find((r) => r.kind === "provider" && r.name === "我的 DeepSeek");
        const ag = await createAgent(owner, "执行服务测试", { prompt: "你是助手", providerId: p.id, model: "", sandboxTools: true, memoryEnabled: false, toolIds: [] });
        const T0 = Math.floor(Date.now() / 60_000) * 60_000;
        await ctl("sandboxClock", { at: T0 });
        const before = (await owner.ok("GET", "/billing")).balance;
        const s = await owner.ok("POST", "/sessions", { agentId: ag.id });
        const sid = s.id ?? s.session?.id;
        await owner.page.goto(base + `/#/c/${sid}`);
        await send(owner, "跑一下脚本");
        // bash 跑完、模型的下一轮挂着：这时把执行服务的计时钟推到 6 分钟后，再放行；运行结束时句柄关闭，记 [T0, T0+6 分钟)
        for (let i = 0; i < 300 && !upstream.held.waiting; i++) await owner.page.waitForTimeout(200);
        if (!upstream.held.waiting) throw new Error("模型没有调用 bash");
        await ctl("sandboxClock", { at: T0 + 6 * 60_000 });
        upstream.held.resolve();
        await waitIdle(owner, sid);
        await ctl("sandboxClose", { workspaceId: ws, key: sid });
        await ctl("sandboxClock", { at: null });
        notes.push(`X2 调试：最后的工具 ${JSON.stringify(upstream.calls.slice(-3).map((c) => c.tools))}；沙箱用量 ${JSON.stringify(await q("SELECT kind, minutes, credits, sourceRef FROM usage_events WHERE workspaceId = ? AND kind = 'sandbox'", [ws]))}；会话 ${sid}`);
        const after = (await owner.ok("GET", "/billing")).balance;
        const rows = await q("SELECT minutes, credits FROM usage_events WHERE workspaceId = ? AND kind = 'sandbox'", [ws]);
        const minutes = rows.reduce((n, r) => n + Number(r.minutes), 0);
        const credits = rows.reduce((n, r) => n + Number(r.credits), 0) / 1000;
        if (minutes !== 6 || credits !== 6) errors.push(`[X2] 执行服务应记 6 分钟 6 积分，实际 ${minutes} 分钟 ${credits} 积分`);
        if (before.available - after.available !== 6) errors.push(`[X2] 余额应少 6，实际 ${before.available} → ${after.available}`);
        await goSettings(owner, "usage");
        const row = owner.page.locator('[data-usage-row="sandbox"]');
        await row.waitFor({ timeout: 10000 });
        const txt = await row.innerText();
        if (!txt.includes("执行服务（分钟）") || !/\b6\b/.test(txt)) errors.push(`[X2] 用量里应有「执行服务（分钟）」6 积分：${txt}`);
        notes.push(`X2：用量里的执行服务一行「${txt.replace(/\s+/g, " ")}」`);
        await views(owner, "SX2-用量-自带Key与执行服务");
      });
      await tri(owner, "TX2-用量-按来源全部来源", async () => {
        await goSettings(owner, "usage");
        await owner.page.locator('[data-usage-row="sandbox"]').waitFor({ timeout: 10000 });
      });

      // ---- 第 10 段（到期）：另一位用户的试用到第 11 天、第 14 天 ----
      const b = await signup("王磊", "wang@brand-b.example");
      const bUser = await openUser("试用到期的所有者");
      await bUser.login("wang@brand-b.example");
      // 免费版能有 2 个应用：先发布两个
      await step(bUser, "M2-10 准备：两个应用", async () => {
        await bUser.ok("PATCH", "/settings/publish", { enabled: true });
        for (const [i, name] of ["销售看板", "活动报名"].entries()) {
          const a = await bUser.ok("POST", "/resources", { kind: "artifact", name, data: { format: "html", content: `<!doctype html><h1>${name}</h1>`, description: "", agentId: "", sessionId: "" } });
          await bUser.ok("POST", `/assets/${a.id}/publish`, { name: `walk-app-${i + 1}` }).catch((e) => notes.push(`发布应用失败（没有发布服务时用不了）：${e.message}`));
        }
      });
      await segment(bUser, "M2-10a", "试用到期（第 11 天、第 14 天）", 0, async () => {
        await ctl("trialEndsIn", { workspaceId: b.workspaceId, ms: 3 * DAY - 60_000 });
        await ctl("tick");
        const ev = await billingEvents(b.workspaceId, b.userId);
        if (!ev.includes("trial_ending")) errors.push(`[M2-10] 第 11 天应收到「试用还剩 3 天」：${ev.join(",")}`);
        await bUser.page.goto(base + "/#/");
        await bUser.page.reload();
        await bUser.page.waitForTimeout(800);
        await openBell(bUser);
        const panel = await bUser.page.locator("body").innerText();
        if (!/试用还剩 3 天|还剩 3 天/.test(panel)) errors.push("[M2-10] 通知里没有「试用还剩 3 天」");
        await views(bUser, "S102-通知-试用还剩3天", () => openBell(bUser).catch(() => {}));
        await bUser.page.keyboard.press("Escape");
        await ctl("trialEndsIn", { workspaceId: b.workspaceId, ms: -1000 });
        await ctl("tick");
        const s = await bUser.ok("GET", "/billing/status");
        if (s.plan !== "free") errors.push(`[M2-10] 第 14 天应变成免费版，实际 ${s.plan}/${s.status}`);
        const boot = await bUser.ok("GET", "/bootstrap");
        const kumi = boot.resources.find((r) => r.kind === "provider" && r.data?.protocol === "kumi");
        const allowed = (kumi?.data?.models ?? []).filter((m) => m.allowed).map((m) => m.tier);
        if (allowed.some((t) => t !== "economy")) errors.push(`[M2-10] 免费版只能选经济档：${JSON.stringify(kumi?.data?.models)}`);
        notes.push(`M2-10：免费版可选模型 ${(kumi?.data?.models ?? []).map((m) => `${m.label}${m.allowed ? "" : "（不可用）"}`).join("、")}`);
        await goSettings(bUser, "billing");
        await billingReady(bUser);
        await views(bUser, "S103-套餐与账单-免费版");
        // 第 3 个应用：新建被拦，弹升级对话框（开工前就拦，不等做完发布时）
        await bUser.page.goto(base + "/#/apps/mine");
        // 单一主助手批 2：「新建应用」回首页带搭建意图，发出第一条时建 Kumi 应用搭建会话（POST /sessions { build: app }）——这时就该拦
        await bUser.page.getByRole("button", { name: "新建应用" }).first().click();
        const box = bUser.page.locator("textarea[data-composer]");
        await bUser.page.locator('[data-composer-chip="build"][data-build-capability="app"]').waitFor({ timeout: 10000 });
        await box.fill("帮我新建一个应用：团队周报收集页");
        await bUser.page.keyboard.press("Enter");
        const blocked = await upgradeDialog(bUser).waitFor({ timeout: 10000 }).then(() => true, () => false);
        if (!blocked) throw new Error(`第 3 个应用没被拦：免费版应用数已满，「新建应用」发出第一条仍建了 Kumi 应用搭建会话（${bUser.page.url().split("#")[1] ?? ""}），没有升级对话框——POST /sessions { build: app } / start_build("app") 没查应用数`);
        const reason = await upgradeDialog(bUser).innerText();
        notes.push(`M2-10：第 3 个应用 → 升级对话框「${reason.replace(/\s+/g, " ").slice(0, 120)}」`);
        if (!/应用/.test(reason)) errors.push(`[M2-10] 升级对话框没写为什么被拦：${reason.slice(0, 200)}`);
        if (/#\/c\//.test(bUser.page.url())) errors.push("[M2-10] 第 3 个应用不该开出会话");
        await views(bUser, "S104-第3个应用被拦-升级对话框");
        await bUser.page.keyboard.press("Escape");
        await bUser.page.keyboard.press("Escape");
      });
      await tri(bUser, "T102-通知-试用到期", async () => {
        await bUser.page.goto(base + "/#/");
        await bUser.page.waitForTimeout(500);
      }, { reopen: async () => (await bUser.page.keyboard.press("Escape"), openBell(bUser)) });
      await tri(bUser, "T103-套餐与账单-免费版", async () => {
        await goSettings(bUser, "billing");
        await billingReady(bUser);
      });
      await tri(bUser, "T104-升级对话框-免费版买积分", async () => {
        await goSettings(bUser, "billing");
        await billingReady(bUser);
        await bUser.page.locator("[data-billing-primary]").click();
        await upgradeDialog(bUser).locator("[data-upgrade-tab-credits]").click();
        await upgradeDialog(bUser).locator("[data-upgrade-packs]").waitFor({ timeout: 10000 });
      });
      await tri(bUser, "T105-模型连接-Kumi模型", async () => {
        await goSettings(bUser, "models");
        await bUser.page.getByText("Kumi", { exact: false }).first().waitFor({ timeout: 10000 });
      });
    }

    // ==================================================================== cn 专有
    async function cnJourney() {
      await tri(owner, "T30-套餐与账单-试用", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
      });
      // ---- 第 7 段：中国对公 ----
      await segment(owner, "M2-7", "中国对公", 4, async (act) => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        act("「升级」");
        await owner.page.locator('[data-billing-primary="upgrade"]').click();
        await upgradeDialog(owner).locator('[data-plan-select="starter"]').waitFor({ timeout: 10000 });
        await views(owner, "S70-升级对话框-人民币");
        act("入门版「选择」");
        await upgradeDialog(owner).locator('[data-plan-select="starter"]').click();
        await upgradeDialog(owner).locator('input[name="name"]').waitFor({ timeout: 10000 });
        act("填抬头与税号");
        await upgradeDialog(owner).locator('input[name="name"]').fill("上海品牌科技有限公司");
        await upgradeDialog(owner).locator('input[name="taxId"]').fill("91310000MA1FL0000X");
        await views(owner, "S71-升级对话框-开票信息");
        act("「生成付款通知书」");
        await upgradeDialog(owner).getByRole("button", { name: "生成付款通知书" }).click();
        const inv = upgradeDialog(owner).locator("[data-offline-invoice]").first();
        await inv.waitFor({ timeout: 15000 });
        const txt = await inv.innerText();
        notes.push(`M2-7 付款通知书：${txt.replace(/\s+/g, " ").slice(0, 400)}`);
        for (const want of ["上海库米信息技术有限公司", "1219 0888 0000 0001", "¥799", "KM-"]) if (!txt.includes(want)) errors.push(`[M2-7] 付款通知书里没有「${want}」`);
        if (!/有效|之前|前付款/.test(txt)) errors.push("[M2-7] 付款通知书没写有效期");
        await views(owner, "S72-付款通知书");
        await upgradeDialog(owner).getByRole("button", { name: "完成" }).click();
        const s = await status(owner);
        if (s.status !== "pending_payment" || s.plan !== "starter") errors.push(`[M2-7] 套餐状态应是入门版 · 等待到账，实际 ${s.plan}/${s.status}`);
        const o = await owner.ok("GET", "/billing");
        if (o.balance.included !== 0) errors.push(`[M2-7] 本期积分应为 0：${JSON.stringify(o.balance)}`);
        await billingReady(owner);
        await views(owner, "S73-套餐与账单-等待到账");
      });
      await tri(owner, "T70-套餐与账单-等待到账", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
      });
      await tri(owner, "T71-付款通知书-查看与打印", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        await owner.page.locator('[data-billing-primary="view_instructions"]').click();
        await owner.page.locator("[data-offline-invoice]").first().waitFor({ timeout: 10000 });
      });
      await tri(owner, "T72-升级对话框-开票信息", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
        await owner.page.locator('[data-billing-section="payment"]').getByRole("button").last().click();
        await owner.page.locator("#billing-details-edit").waitFor({ timeout: 5000 });
      });
      // ---- 第 8 段：平台确认到账 ----
      await segment(adminUser, "M2-8", "平台确认到账", 4, async (act) => {
        await adminUser.page.goto(base + "/#/subscriptions");
        await adminUser.page.locator('[data-admin-section="workspaces"]').waitFor({ timeout: 15000 });
        act("筛选「待确认到账」");
        await adminUser.page.getByRole("radio", { name: "待确认到账" }).or(adminUser.page.getByRole("button", { name: "待确认到账" })).first().click();
        await adminUser.page.waitForTimeout(800);
        act("点这一行");
        await adminUser.page.locator(`[data-workspace-row="${ws}"]`).click();
        await adminUser.page.locator('[data-admin-section="invoices"]').waitFor({ timeout: 10000 });
        act("「确认到账」并填银行流水号");
        await adminUser.page.locator('[data-admin-section="invoices"]').getByRole("button", { name: "确认到账" }).first().click();
        await adminUser.page.locator("#paid-reason").fill("CMB20261012000123");
        await views(adminUser, "S80-平台-确认到账表单");
        act("确认");
        await adminUser.page.locator('[data-admin-form="paid"]').getByRole("button", { name: "确认到账" }).click();
        await adminUser.page.getByText("已确认到账", { exact: false }).first().waitFor({ timeout: 10000 });
        const s = await status(owner);
        if (s.status !== "active") errors.push(`[M2-8] 订阅应变成 active，实际 ${s.status}`);
        const o = await owner.ok("GET", "/billing");
        if (o.balance.included !== 10_000) errors.push(`[M2-8] 积分应到账 10,000，实际 ${JSON.stringify(o.balance)}`);
        const ev = await billingEvents(ws, ownerId);
        if (!ev.includes("payment_received")) errors.push(`[M2-8] 所有者应收到「已确认到账」通知：${ev.join(",")}`);
        const au = await q("SELECT action FROM audit WHERE workspaceId = ? AND action = 'billing.invoice.paid'", [ws]).catch(() => []);
        if (!au.length) errors.push("[M2-8] 审计不在该工作空间");
      });
      await tri(owner, "T80-通知-已确认到账", async () => {
        await owner.page.goto(base + "/#/");
        await owner.page.waitForTimeout(500);
      }, { reopen: async () => (await owner.page.keyboard.press("Escape"), openBell(owner)) });
      await tri(owner, "T81-套餐与账单-入门版已到账", async () => {
        await goSettings(owner, "billing");
        await billingReady(owner);
      });
    }
  } finally {
    await browser?.close();
    server.kill();
    upstream.server.close();
    await cf.close?.();
    executor.close();
  }
  if (/\b(ERROR|FATAL)\b.*sk-walk-(deepseek|moonshot|openrouter)-platform|sk-walk-(deepseek|moonshot|openrouter)-platform/.test(logs)) errors.push(`[${region}] 服务日志里出现了平台 Key 明文`);
  writeFileSync(join(out, "server.log"), logs);
  return { errors, notes, segments, shots, checks };
}

for (const region of REGIONS) {
  const r = await runRegion(region).catch((e) => ({ errors: [`[${region}] 走查中断：${e.stack ?? e}`], notes: [], segments: [], shots: 0, checks: 0 }));
  all.errors.push(...r.errors);
  all.notes.push(...r.notes);
  all.segments.push(...r.segments);
  all.shots += r.shots;
  all.checks += r.checks;
}
writeFileSync(join(OUT, "result.json"), JSON.stringify(all, null, 2));
console.log(`计费走查：${REGIONS.join(" + ")}；截图 ${all.shots} 张，几何检查 ${all.checks} 组：${OUT}`);
for (const s of all.segments) console.log(`  ${s.region} ${s.id} ${s.name}：${s.steps} 步（上限 ${s.limit}）${s.acts.length ? "：" + s.acts.join(" → ") : ""}`);
for (const n of all.notes) console.log("  · " + n);
if (all.errors.length) {
  console.log(`问题 ${all.errors.length} 个：\n` + all.errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}
process.exit(0);
