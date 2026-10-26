// 上手「接上数据」那一步的走查（fix/toolcall-stop-reason，3008 运行 run_1eab8ae3…：Gemini 带着 tool_calls 却报 finish_reason stop，
// start_build 没执行，上手又弹回「接上数据」）。生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）
// + 脚本化假模型（Kumi 的回答照 Gemini 的样子：工具调用 + finish_reason stop）+ 假 Meta。每个方块一个新工作空间：
//   M  点 Meta 方块 → 打开填凭据的抽屉（内置只读模板）→ 填好（经接口，假 Meta）→ 回到对话出第一个答案
//   S  点 Shopify 方块 → 打开填凭据的抽屉（内置只读模板），对话里挂着这个集成
//   P  点 Ptengine 方块 → 替用户说「帮我接入 Ptengine 的数据」→ start_build（stop 结束）照样执行 → save_mcp 确认卡 → 点允许 → 授权卡「去授权」
//   T  直接在输入框打「帮我接入 Ptengine 的数据」→ 同一条路
// 用法：npm run build 后 node --import tsx scripts/connect-tiles-walkthrough.mjs；截图目录 WALK_OUT（默认 /tmp/kumi-connect-tiles-walk）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || "/tmp/kumi-connect-tiles-walk");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[tiles] ${s}\n`);
const errors = [];
const passed = [];
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假 Meta：近 15 天
const fake = await startFakePlatforms();
const day = (offset) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(
  0,
  Infinity,
  { id: "c1", name: "春季上新", status: "ACTIVE" },
  { id: "c2", name: "秋季清仓 F", status: "ACTIVE" },
);
for (let d = -15; d <= -1; d++)
  fake.meta.insights.push(
    {
      campaign_id: "c1",
      campaign_name: "春季上新",
      date_start: day(d),
      date_stop: day(d),
      spend: "4200.00",
      account_currency: "USD",
      action_values: [{ action_type: "omni_purchase", value: "13020.00" }],
    },
    {
      campaign_id: "c2",
      campaign_name: "秋季清仓 F",
      date_start: day(d),
      date_stop: day(d),
      spend: "3100.00",
      account_currency: "USD",
      action_values: [{ action_type: "omni_purchase", value: "3720.00" }],
    },
  );
const META = fake.integrations().meta;

// ---------------------------------------------------------------- 假模型：接 Ptengine 照 Gemini 的样子（工具调用 + finish_reason stop）
const PT_URL = "https://mcp.ptengine.com/open-api/v1/mcp";
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "会话" };
  const done = new Set(i.toolResults.map((r) => r.id));
  if (/接入 ?Ptengine/.test(i.lastUser) || i.toolResults.length) {
    if (!done.has("pt_start") && !i.toolResults.length)
      return {
        text: "好的，我来帮你接入 Ptengine。",
        calls: [
          {
            id: "pt_start",
            name: "start_build",
            args: { kind: "mcp", name: "Ptengine" },
          },
        ],
        finishReason: "stop",
      };
    if (
      done.has("pt_start") &&
      !done.has("pt_save") &&
      i.tools.includes("save_mcp")
    )
      return {
        calls: [
          {
            id: "pt_save",
            name: "save_mcp",
            args: {
              name: "Ptengine",
              url: PT_URL,
              auth: "oauth",
              description: "网站访问、来源、落地页、留资（Ptengine）",
            },
          },
        ],
        finishReason: "stop",
      };
    if (done.has("pt_save"))
      return {
        text: "Ptengine 的连接建好了，还差一步授权：点上面授权卡上的「去授权」，用 Ptengine 账号登录并同意，回来说「好了」。",
      };
  }
  return { text: "好的。" };
});

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-tiles-walk-"));
const env = walkthroughEnv({
  KUMI_ANSWER_FIRST: "on",
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
  TZ: "Asia/Shanghai",
});
const server = spawn(process.execPath, [SERVER_JS, "--production"], {
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务：${base}，数据目录 ${dataDir}`);

const api = async (cookie, path, method = "GET", body, headers = {}) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "content-type": "application/json",
      origin: base,
      cookie,
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 不是 JSON */
  }
  return { status: r.status, body: json, text, headers: r.headers };
};
const setup = await api("", "/auth/setup", "POST", {
  name: "Nathan",
  email: "nathan@example.test",
  password: "walkthrough-pass-1",
});
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const cookie = setup.headers.get("set-cookie").split(";")[0];
const firstWs = (await api(cookie, "/bootstrap")).body.workspace.id;
const as = (w) => (path, method, body) =>
  api(cookie, path, method, body, { "x-workspace-id": w });
const prov = await as(firstWs)("/resources", "POST", {
  kind: "provider",
  name: "模型",
  data: {
    protocol: "openai",
    baseUrl: model.base,
    model: "kumi-walk",
    contextWindow: 64000,
    maxRetries: 0,
  },
  secret: "k",
});
if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  /** 一个新工作空间（同一个所有者）：建模型连接、开始上手、直接开始 → 先选数据来源，停在「接上数据」 */
  const workspaceAtConnect = async (name) => {
    const w = await api(cookie, "/workspaces", "POST", { name });
    const ws = w.body?.id ?? w.body?.workspace?.id;
    if (!ws) throw new Error("建工作空间失败：" + w.text);
    const call = as(ws);
    const pr = await call("/resources", "POST", {
      kind: "provider",
      name: "模型",
      data: {
        protocol: "openai",
        baseUrl: model.base,
        model: "kumi-walk",
        contextWindow: 64000,
        maxRetries: 0,
      },
      secret: "k",
    });
    if (pr.status !== 201) throw new Error("建模型连接失败：" + pr.text);
    const start = await call("/onboarding/start", "POST", {});
    if (!start.body?.created) throw new Error("上手没开始：" + start.text);
    await call("/onboarding/act", "POST", { step: "role", choice: "skip" });
    const h = await call("/onboarding/act", "POST", {
      step: "hatch",
      choice: "accept",
      name,
      then: "choose",
    });
    if (h.body?.state?.current !== "connect")
      throw new Error("没停在接数据：" + h.text);
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    await ctx.addCookies([
      {
        name: cookie.split("=")[0],
        value: cookie.split("=").slice(1).join("="),
        url: base,
      },
    ]);
    await ctx.addInitScript(
      (w) => localStorage.setItem("kumi-workspace", w),
      ws,
    );
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误 ${name}] ${e}`));
    await page.goto(`${base}/#/c/${start.body.sessionId}`);
    const controls = page
      .locator('[data-onboarding-step="connect"][data-onboarding-active]')
      .getByRole("group", { name: "接上数据" });
    await controls.waitFor({ timeout: 20000 });
    return { ws, call, page, ctx, sid: start.body.sessionId, controls };
  };
  const view = async (call) => (await call("/onboarding")).body.state;
  const until = async (fn, what, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await sleep(250);
    }
    check(false, "没等到：" + what);
    return false;
  };

  // =========================== M：Meta 方块 ===========================
  {
    const { call, page, controls, ctx } = await workspaceAtConnect("M 空间");
    await controls.getByRole("button", { name: /Meta/ }).click();
    const drawer = page.getByRole("dialog");
    await drawer
      .first()
      .waitFor({ timeout: 15000 })
      .catch(() => {});
    const st = await view(call);
    check(
      st.await?.kind === "connect" &&
        !!st.await.integrationId &&
        (await drawer.count()) > 0,
      "M 点 Meta：开始接（内置只读模板），对话上打开填凭据的抽屉",
    );
    await page.screenshot({ path: join(out, "M-填凭据.png") });
    const integId = st.await.integrationId;
    const full = (await call(`/resources/${integId}`)).body;
    await call(`/resources/${integId}`, "PUT", {
      kind: "integration",
      name: full.name,
      data: { ...full.data, baseUrl: META.data.baseUrl },
    });
    const cred = await call(`/integrations/${integId}/credentials`, "PUT", {
      scope: "workspace",
      credentials: JSON.parse(META.secret),
    });
    check(
      cred.body?.autoPublished === true,
      "M 填好令牌、试调用通过就自动发布",
    );
    await page.keyboard.press("Escape");
    await sleep(400);
    await until(
      async () => (await view(call)).current !== "connect",
      "M 接好后上手往下走",
    );
    const after = await view(call);
    check(
      after.done.includes("connect"),
      `M 接上数据记成完成（现在：${after.current}）`,
    );
    const answer = page.locator('[data-onboarding-step="answer"]');
    await answer.waitFor({ timeout: 30000 }).catch(() => {});
    const at = (await answer.count()) ? await answer.innerText() : "";
    check(
      /Meta 已连接/.test(at) && /花费/.test(at),
      "M 回到对话出第一个答案（Meta 已连接 · 花费）",
    );
    await page.screenshot({ path: join(out, "M-第一个答案.png") });
    await ctx.close();
  }

  // =========================== S：Shopify 方块 ===========================
  {
    const { call, page, controls, ctx } = await workspaceAtConnect("S 空间");
    await controls.getByRole("button", { name: /Shopify/ }).click();
    const drawer = page.getByRole("dialog");
    await drawer
      .first()
      .waitFor({ timeout: 15000 })
      .catch(() => {});
    const st = await view(call);
    check(
      st.await?.kind === "connect" &&
        !!st.await.integrationId &&
        (await drawer.count()) > 0,
      "S 点 Shopify：开始接（内置只读模板），打开填凭据的抽屉",
    );
    await page.screenshot({ path: join(out, "S-填凭据.png") });
    await page.keyboard.press("Escape");
    await sleep(400);
    const card = page
      .locator('[data-onboarding-step="connect"]')
      .getByRole("button", { name: "去连接" });
    await card
      .first()
      .waitFor({ timeout: 15000 })
      .catch(() => {});
    check(
      (await card.count()) > 0,
      "S 回到对话：接数据那一步挂着这个集成的卡片（「去连接」）",
    );
    await ctx.close();
  }

  // =========================== P / T：Ptengine 方块、直接打字 ===========================
  for (const [k, how] of [
    ["P", "点 Ptengine 方块"],
    ["T", "直接打「帮我接入 Ptengine 的数据」"],
  ]) {
    const { call, page, controls, ctx, sid } = await workspaceAtConnect(
      `${k} 空间`,
    );
    if (k === "P")
      await controls.getByRole("button", { name: /Ptengine/ }).click();
    else {
      const box = page.locator("[data-composer-root] textarea");
      await box.fill("帮我接入 Ptengine 的数据");
      await box.press("Enter");
    }
    // save_mcp 要所有者确认：确认卡出来，点允许
    const approval = page.locator("[data-approval]");
    await approval
      .first()
      .waitFor({ timeout: 30000 })
      .catch(() => {});
    check(
      (await approval.count()) > 0,
      `${k} ${how}：start_build（finish_reason stop）照样执行，走到 save_mcp 的确认卡`,
    );
    const allow = approval
      .first()
      .getByRole("button", { name: /允许|确认|保存/ })
      .last();
    if (await allow.count()) await allow.click();
    const authBtn = page.getByRole("button", { name: "去授权" });
    await authBtn
      .first()
      .waitFor({ timeout: 30000 })
      .catch(() => {});
    check(
      (await authBtn.count()) > 0,
      `${k} 允许后：会话里出 Ptengine 的授权卡「去授权」`,
    );
    const detail = (await call(`/sessions/${sid}`)).body;
    const build = detail?.build ?? detail?.session?.build;
    check(
      build?.active && build?.kind === "mcp",
      `${k} 进入接入 MCP 模式（${JSON.stringify(build && { active: build.active, kind: build.kind })}）`,
    );
    const stopped = await page
      .locator('[data-work-card] [data-step-status="stopped"]')
      .count();
    check(stopped === 0, `${k} 工作卡片没有「未完成」的步骤`);
    const st = await view(call);
    check(
      st.current === "connect",
      `${k} 上手停在接数据，等授权（${st.current}，await=${st.await?.kind ?? "无"}）`,
    );
    await page.screenshot({
      path: join(out, `${k}-授权卡.png`),
      fullPage: false,
    });
    await ctx.close();
  }
} finally {
  await browser?.close().catch(() => {});
  server.kill("SIGTERM");
  await model.close();
  await fake.close?.();
}
log(`\n通过 ${passed.length} 项，失败 ${errors.length} 项；截图 ${out}`);
for (const e of errors) log("  ✖ " + e);
process.exit(errors.length ? 1 : 0);
