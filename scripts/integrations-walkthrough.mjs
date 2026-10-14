// 系统集成界面走查（docs/superpowers/specs/2026-10-07-integrations-design.md §5）：在临时数据目录上启动生产构建，
// 本地假平台（API Key 接口 + OAuth 授权 / 令牌端点 + Bearer 接口）用 ALLOW_PRIVATE_INTEGRATIONS 放行。
// 空状态 →「接入数据」（单一主助手批 2：回首页、输入框预填「帮我接入数据：」、上方一行搭建意图；发第一条消息才建会话，
// POST /sessions 带 build: { kind: "integration" }）→ 假模型（脚本里的 OpenAI 兼容服务，认「你是 Kumi」）调 save_integration →
// 确认卡「允许」→ 页头「正在接入 | Shopify」+「结束接入」→ 经接口再建几个集成 → 列表 →
// API Key 集成：所有者填凭据、看动作、试调读操作 → OAuth 每个人集成：假 OAuth 服务授权后连接状态变已连接（落地页自动关闭）→
// 「让 Kumi 完善」（回首页、搭建意图写「完善集成「Acme CRM」」）→ Agent 编辑页勾选集成（未连接标出来）→ 资产库点开集成 → 日文界面。
// 每步检查界面上没有旧说法（构建助手 / 新建 Agent / 绑定到 Agent / 选一个 Agent）。逐步截图。
// 额外请求头与 AWS SigV4（docs/superpowers/plans/2026-10-08-integration-auth.md）：Amazon SES（假 AWS 服务端用 aws4 核对签名）填 Access Key 后试调用；
// 「Google Ads」样子的 OAuth + developer-token：授权后请求头没填时仍未连接，填了才连上、试调用带上请求头；
// 抽屉在 1280×800、1280×640、420×800 下做几何检查（不裁字、不横向滚动）；服务端日志里没有任何密钥。
// OAuth 客户端凭据（M2-1b）：「Shopify」样子的集成（client_credentials，令牌放 X-Shopify-Access-Token）：两步设置没有回调地址与授权按钮，
// 所有者填 Client ID / Secret 后立即换到令牌、已连接，试调用带上 X-Shopify-Access-Token；Secret 填错时提示令牌地址拒绝。
// 用法：npm run build && node scripts/integrations-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、INT_WALK_OUT（默认 /tmp/kumi-integrations-walkthrough/<时间戳>）、
//   INT_WALK_SHOTS（「接入数据」搭建会话 1280 / 420 截图 int-0N-*.png 另存一份的目录，默认同 INT_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { bannedCopyOn } from "./walkthrough-copy-guard.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.INT_WALK_OUT || join("/tmp/kumi-integrations-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const shotsDir = process.env.INT_WALK_SHOTS || out;
mkdirSync(shotsDir, { recursive: true });

// ---- 假平台：/crm 要 X-Api-Key；/oauth/authorize 直接同意并带 code 跳回；/oauth/token 发令牌；/cal 要 Bearer
const API_KEY = "walk-api-key-123";
const calls = { crm: 0, token: 0, cal: 0, ses: 0, sesVerified: 0, ads: 0, shopToken: 0, shop: 0 };
const SHOP_CLIENT = { id: "walk-shop-client", secret: "shpss_walk-shop-secret-0123456789" };
let shopToken = "";
// 假 AWS 服务端用独立实现（aws4）按收到的请求重算 SigV4 签名
const aws4 = createRequire(import.meta.url)("aws4");
const AWS = { accessKeyId: "AKIAWALKTHROUGH0001", secretAccessKey: "walk/Secret+Access/Key/0123456789abcdef", sessionToken: "walk-session-token-0123456789" };
const DEV_TOKEN = "walk-dev-token-0123456789";
function verifySigV4(req, body) {
  const auth = String(req.headers.authorization ?? "");
  const m = /SignedHeaders=([a-z0-9;-]+), Signature=/.exec(auth);
  if (!m || !auth.includes(`Credential=${AWS.accessKeyId}/`)) return false;
  const headers = {};
  for (const h of m[1].split(";")) headers[h] = req.headers[h];
  const signer = new aws4.RequestSigner({ host: req.headers.host, path: req.url, method: req.method, headers, body, service: "ses", region: "us-east-1", doNotModifyHeaders: true }, AWS);
  signer.datetime = String(req.headers["x-amz-date"]);
  return signer.authHeader() === auth;
}
const platform = createHttp((req, res) => {
  const u = new URL(req.url, "http://x");
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const json = (status, v) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (u.pathname === "/crm/customers" && req.method === "GET") {
      calls.crm++;
      if (req.headers["x-api-key"] !== API_KEY) return json(401, { error: "bad key" });
      return json(200, { customers: [{ id: "c1", name: "北辰贸易", stage: "跟进中" }, { id: "c2", name: "青禾餐饮", stage: "已签约" }], limit: Number(u.searchParams.get("limit") || 0) });
    }
    if (u.pathname === "/oauth/authorize") {
      const back = new URL(u.searchParams.get("redirect_uri"));
      back.searchParams.set("code", "walk-code-1");
      back.searchParams.set("state", u.searchParams.get("state"));
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (u.pathname === "/oauth/token" && req.method === "POST") {
      calls.token++;
      return json(200, { access_token: "walk-access-token", refresh_token: "walk-refresh-token", token_type: "Bearer", expires_in: 3600 });
    }
    // 假 Shopify：客户端凭据换令牌（24 小时、没有 refresh token），Admin API 只认 X-Shopify-Access-Token
    if (u.pathname === "/shop/admin/oauth/access_token" && req.method === "POST") {
      calls.shopToken++;
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "client_credentials" || form.get("client_id") !== SHOP_CLIENT.id || form.get("client_secret") !== SHOP_CLIENT.secret) return json(400, { error: "invalid_client" });
      shopToken = `shpat_walk-${calls.shopToken}`;
      return json(200, { access_token: shopToken, scope: "read_orders,read_products", expires_in: 86399 });
    }
    if (u.pathname === "/shop/admin/api/2026-10/graphql.json") {
      calls.shop++;
      if (!shopToken || req.headers["x-shopify-access-token"] !== shopToken || req.headers.authorization) return json(401, { errors: "[API] Invalid API key or access token" });
      return json(200, { data: { shop: { name: "Kumi 走查店", currencyCode: "CNY", ianaTimezone: "Asia/Shanghai" } } });
    }
    if (u.pathname.startsWith("/ses/")) {
      calls.ses++;
      if (!verifySigV4(req, body)) return json(403, { message: "The request signature we calculated does not match the signature you provided." });
      calls.sesVerified++;
      return json(200, { SendQuota: { Max24HourSend: 200, SentLast24Hours: 3 }, SendingEnabled: true, ProductionAccessEnabled: false });
    }
    if (u.pathname.startsWith("/ads/")) {
      calls.ads++;
      if (req.headers.authorization !== "Bearer walk-access-token" || req.headers["developer-token"] !== DEV_TOKEN) return json(401, { error: "missing developer token" });
      return json(200, { results: [{ campaign: { id: "123", name: "秋季促销" } }] });
    }
    if (u.pathname.startsWith("/cal/")) {
      calls.cal++;
      if (req.headers.authorization !== "Bearer walk-access-token") return json(401, { error: "bad token" });
      return json(200, { events: [] });
    }
    json(404, { error: "not found" });
  });
});
await new Promise((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = `http://127.0.0.1:${platform.address().port}`;

// ---- 假模型（OpenAI 兼容）：Kumi 在「接入数据」的搭建里先调 save_integration 起草 Shopify（要确认），保存后说一句；其余直接回答
const SHOP_DEF = {
  slug: "shopify",
  description: "读取 Shopify 店铺、订单、客户与商品",
  docsUrl: "https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant",
  baseUrl: "", // 假平台起好后填
  auth: { type: "oauth2", oauth: { grantType: "client_credentials", tokenUrl: "", scopes: [], clientId: "", tokenHeader: "X-Shopify-Access-Token", tokenPrefix: "" } },
  credentialScope: "workspace",
  headers: {},
  actions: [{ name: "get_shop", title: "店铺信息", description: "", method: "POST", path: "/graphql.json", input: { type: "object", properties: { query: { type: "string", const: "query KumiGetShop { shop { id name myshopifyDomain ianaTimezone currencyCode } }" } } }, effect: "read" }],
};
const modelLog = { kumi: 0, buildTools: 0, saveCalls: 0, notKumi: [] };
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    const msgs = j.messages ?? [];
    const system = msgs.filter((m) => m.role === "system" || m.role === "developer").map(textOf).join("\n");
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
    const called = after.flatMap((m) => m.tool_calls ?? []).map((c) => c.function?.name);
    const tools = (j.tools ?? []).map((t) => t.function?.name);
    let step = { text: "收到。" };
    if (!tools.length) step = { text: "接入 Shopify" }; // 起会话标题
    else {
      if (/你是 Kumi/.test(system)) modelLog.kumi++;
      else modelLog.notKumi.push(textOf(lastUser).slice(0, 30));
      if (tools.includes("save_integration")) modelLog.buildTools++;
      if (tools.includes("save_integration") && /Shopify/.test(textOf(lastUser)) && !called.includes("save_integration")) {
        modelLog.saveCalls++;
        step = { tool: "save_integration", args: { name: "Shopify", ...SHOP_DEF }, text: "我按 Shopify 的客户端凭据方式起草了集成，请确认保存。" };
      } else if (called.includes("save_integration")) step = { text: "集成「Shopify」已保存为草稿。下一步：在卡片上点「去连接」，填 Client ID 和 Client Secret。" };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.tool) {
      if (step.text) chunk({ content: step.text });
      chunk({ tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;
SHOP_DEF.baseUrl = PLATFORM + "/shop/admin/api/2026-10";
SHOP_DEF.auth.oauth.tokenUrl = PLATFORM + "/shop/admin/oauth/access_token";

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-intwalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true" }),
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
  const mk = async (label, locale = "zh-CN", storageState) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale, ...(storageState ? { storageState } : {}) });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${label}] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[${label}] ${m.text()}`));
    return page;
  };
  const page = await mk("owner");
  const shot = async (p, name) => {
    await p.waitForTimeout(500);
    await p.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (p, name, fn) => {
    try {
      await fn();
      // 单一主助手批 2：构建助手已删除、不引导建 Agent——界面上不该再有这些说法
      const banned = await bannedCopyOn(p, ["新建 Agent", "绑定到 Agent", "选一个 Agent"]);
      if (banned.length) throw new Error("界面上出现了不该有的说法：" + banned.join("、"));
      await shot(p, name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(p, name + "-失败");
    }
  };
  const api = (p, method, path, body) =>
    p.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );

  await page.goto(base);
  await page.locator("input").first().fill("所有者");
  await page.locator('input[type="email"]').fill("owner@example.com");
  await page.locator('input[type="password"]').fill("int-walk-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });

  await step(page, "空状态", async () => {
    await page.goto(base + "/#/connections/integrations");
    await page.getByText("还没有系统集成").waitFor({ timeout: 10000 });
  });
  // 假模型做 Kumi 的模型连接
  {
    const r = await api(page, "POST", "/resources", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-int-walk" }, secret: "sk-walk" });
    if (r.status !== 201) errors.push("建模型连接失败：" + JSON.stringify(r.body));
  }
  /** 1280×800 与 420×800 各截一张（另存到 shotsDir，名字 int-0N-…-1280.png / -420.png），并量一下：页面不横向滚动、要看的元素整个在窗口里 */
  const pairShots = async (name, sel) => {
    for (const [w, h] of [
      [1280, 800],
      [420, 800],
    ]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(400);
      const bad = await page.evaluate((sel) => {
        const out = [];
        const se = document.scrollingElement;
        if (se.scrollWidth > se.clientWidth + 1) out.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
        for (const el of document.querySelectorAll(sel)) {
          const r = el.getBoundingClientRect();
          if (!r.width || r.left < -1 || r.right > window.innerWidth + 1 || r.top < -1 || r.bottom > window.innerHeight + 1) out.push(`${sel} 不在窗口里 ${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)}`);
          if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible") out.push(`${sel} 文字被裁 ${el.scrollWidth}>${el.clientWidth}`);
        }
        return out;
      }, sel);
      for (const b of bad) errors.push(`[几何 ${name} ${w}] ${b}`);
      await page.screenshot({ path: join(shotsDir, `${name}-${w}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(300);
  };
  let buildSid = "";
  await step(page, "接入数据-首页搭建意图", async () => {
    await page.getByRole("button", { name: "接入数据", exact: true }).first().click();
    // 不先建空会话（走查 K-17）：回首页（不点名 Agent），输入框预填，输入框里预选「接数据」标签（2026-10-13 二：同「+ → 让 Kumi 搭」）
    await page.waitForURL(/#\/$/, { timeout: 15000 });
    const chip = page.locator('[data-composer-chip="build"][data-build-capability="integration"]');
    await chip.waitFor({ timeout: 15000 });
    const label = (await chip.innerText()).trim();
    if (label !== "接数据") throw new Error("搭建标签没写「接数据」：" + label);
    if (!(await chip.getByRole("button", { name: "取消「接数据」" }).count())) throw new Error("搭建标签没有「取消「接数据」」按钮");
    const box = page.locator("textarea[data-composer]");
    const v = await box.inputValue();
    if (v !== "帮我接入数据：") throw new Error("输入框预填不对：" + v);
    const ph = await box.getAttribute("placeholder");
    if (ph !== "告诉 Kumi 你要接哪个平台，它会一步步问你") throw new Error("选了接数据时占位不对：" + ph);
    // 新会话建在 Kumi 名下（data-home-agent 是 Kumi 的 id），输入框开头没有预先 @ 别的 Agent
    const kumiId = (await api(page, "GET", "/bootstrap")).body?.resources?.find?.((r) => r.kind === "agent" && r.data?.system === "kumi")?.id;
    const homeAgent = await page.locator("[data-home-agent]").getAttribute("data-home-agent");
    if (kumiId && homeAgent !== kumiId) throw new Error(`首页新会话不在 Kumi 名下：${homeAgent}`);
    if (await page.locator("[data-mention-token]").count()) throw new Error("输入框开头预先 @ 了别的 Agent");
    await pairShots("int-01-接入数据-首页搭建意图", '[data-composer-chip="build"]');
  });
  await step(page, "接入数据-发出后进 Kumi 的接入搭建（建会话带 build）", async () => {
    const box = page.locator("textarea[data-composer]");
    await box.focus();
    await page.keyboard.press("End");
    await page.keyboard.type("Shopify 店铺的订单和客户");
    const created = page.waitForRequest((r) => r.method() === "POST" && /\/api\/sessions$/.test(new URL(r.url()).pathname), { timeout: 15000 });
    await page.keyboard.press("Enter");
    const body = JSON.parse((await created).postData() || "{}");
    if (body.build?.kind !== "integration") throw new Error("POST /sessions 没带 build: { kind: integration }：" + JSON.stringify(body).slice(0, 200));
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    buildSid = page.url().split("#/c/")[1].split(/[/?]/)[0];
    const badge = page.locator("[data-build-badge]");
    await badge.waitFor({ timeout: 15000 });
    // 接入类的结束按钮写「结束接入」（UX 审查 #9）
    await page.locator("[data-build-end]").filter({ hasText: "结束接入" }).waitFor();
    // 确认卡：保存集成（Kumi 的写操作每次确认）
    const card = page.locator("[data-approval]").filter({ hasText: "Shopify" }).last();
    await card.waitFor({ timeout: 30000 });
    await card.locator("[data-approval-allow]").click();
    // 页头分两段（UX 审查 #9）：动作「正在接入」不截断，名字单独一段
    await page.waitForFunction(() => document.querySelector("[data-build-badge] [data-build-action]")?.textContent === "正在接入" && document.querySelector("[data-build-badge] [data-build-name]")?.textContent?.includes("Shopify"), null, { timeout: 30000 });
    const s = (await api(page, "GET", `/sessions/${buildSid}`)).body;
    const b = s?.session?.build ?? s?.build;
    if (!b?.active || b.kind !== "integration" || b.target?.name !== "Shopify") throw new Error("会话的搭建标记不对：" + JSON.stringify(b));
    if (!modelLog.kumi) throw new Error("模型请求里没有 Kumi 的系统提示词（「你是 Kumi」）");
    if (!modelLog.buildTools) throw new Error("搭建会话的模型请求里没有 save_integration 工具");
    await page.getByText("已保存为草稿", { exact: false }).first().waitFor({ timeout: 30000 });
    await pairShots("int-02-接入数据会话-页头正在接入", "[data-build-header]");
  });

  // ---- 模拟 AI 的 save_integration：经接口建三个集成
  const mkInt = async (name, data) => {
    const r = await api(page, "POST", "/resources", { kind: "integration", name, data });
    if (r.status !== 201) throw new Error(`建集成「${name}」失败：${JSON.stringify(r.body)}`);
    return r.body;
  };
  const crm = await mkInt("Acme CRM", {
    slug: "acme-crm",
    description: "查询客户与跟进阶段",
    docsUrl: "https://docs.acme.example/crm",
    baseUrl: PLATFORM + "/crm",
    auth: { type: "api_key", in: "header", name: "X-Api-Key" },
    credentialScope: "workspace",
    headers: {},
    actions: [
      { name: "list_customers", title: "列出客户", description: "按阶段列出客户", method: "GET", path: "/customers", input: { type: "object", properties: { limit: { type: "integer", description: "最多返回几条" }, stage: { type: "string" } }, required: ["limit"] }, effect: "read" },
      { name: "update_stage", title: "更新阶段", description: "", method: "PATCH", path: "/customers/{id}", input: { type: "object", properties: { id: { type: "string" }, stage: { type: "string" } }, required: ["id", "stage"] }, effect: "write" },
    ],
    status: "ready",
  });
  const cal = await mkInt("Acme 日历", {
    slug: "acme-calendar",
    description: "读写每个人自己的日程",
    baseUrl: PLATFORM + "/cal",
    auth: { type: "oauth2", oauth: { authorizeUrl: PLATFORM + "/oauth/authorize", tokenUrl: PLATFORM + "/oauth/token", scopes: ["calendar.read"], clientId: "walk-client", tokenAuth: "body" } },
    credentialScope: "user",
    headers: {},
    actions: [{ name: "list_events", title: "列出日程", description: "", method: "GET", path: "/events", input: { type: "object", properties: {} }, effect: "read" }],
    status: "ready",
  });
  await mkInt("Acme 账单", {
    slug: "acme-billing",
    description: "还在起草",
    baseUrl: PLATFORM + "/billing",
    auth: { type: "bearer" },
    credentialScope: "workspace",
    headers: {},
    actions: [],
    status: "draft",
  });

  await step(page, "列表", async () => {
    await page.goto(base + "/#/connections/integrations");
    await page.reload();
    const list = page.getByRole("list", { name: "系统集成" });
    await list.getByText("Acme CRM").waitFor({ timeout: 10000 });
    await list.getByText("你未连接").waitFor({ timeout: 10000 });
    await list.getByText("未连接").first().waitFor();
  });
  await step(page, "API-Key集成-详情", async () => {
    await page.getByRole("list", { name: "系统集成" }).getByRole("listitem").filter({ hasText: "Acme CRM" }).getByRole("button", { name: "连接" }).click();
    await page.getByRole("dialog").getByText("工作空间凭据").first().waitFor({ timeout: 10000 });
  });
  await step(page, "API-Key集成-填凭据", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("API Key").fill(API_KEY);
    await dlg.getByRole("button", { name: "保存凭据" }).click();
    await page.getByText("凭据已保存").first().waitFor({ timeout: 10000 });
    await dlg.getByText("已连接", { exact: true }).first().waitFor({ timeout: 10000 });
    if ((await dlg.getByLabel("API Key").inputValue()) !== "") throw new Error("保存后输入框没有清空");
  });
  await step(page, "API-Key集成-动作", async () => {
    await page.getByRole("dialog").getByRole("tab", { name: /动作/ }).click();
    await page.getByRole("dialog").getByText("update_stage").waitFor();
  });
  await step(page, "API-Key集成-试调读操作", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("tab", { name: "试调用" }).click();
    // 按参数定义生成的表单（标签用 description，必填标星）；必填没填时先提示
    const limit = dlg.getByLabel(/最多返回几条/);
    await dlg.getByRole("button", { name: "调用", exact: true }).click();
    await dlg.getByText("请填写这一项").waitFor({ timeout: 5000 });
    await limit.fill("2");
    // 表单与 JSON 互切不丢值
    await dlg.getByRole("button", { name: "编辑 JSON" }).click();
    if (!(await dlg.getByLabel("参数（JSON）").inputValue()).includes('"limit": 2')) throw new Error("切到 JSON 后没有带上表单里的值");
    await dlg.getByRole("button", { name: "用表单填写" }).click();
    if ((await dlg.getByLabel(/最多返回几条/).inputValue()) !== "2") throw new Error("切回表单后值丢了");
    await dlg.getByRole("button", { name: "调用", exact: true }).click();
    await dlg.getByText("成功", { exact: true }).waitFor({ timeout: 15000 });
    await dlg.getByText("北辰贸易", { exact: false }).first().waitFor();
  });
  await step(page, "API-Key集成-写操作要确认", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("combobox", { name: "动作" }).click();
    await page.getByRole("option", { name: /更新阶段/ }).click();
    await dlg.getByLabel(/^id/).fill("c1");
    await dlg.getByLabel(/^stage/).fill("已签约");
    await dlg.getByRole("button", { name: "调用（写操作）" }).click();
    await page.getByRole("alertdialog").getByText("这会修改", { exact: false }).waitFor();
  });
  await page.getByRole("alertdialog").getByRole("button", { name: "取消" }).click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  await step(page, "OAuth集成-详情", async () => {
    await page.goto(base + `/#/connections/integrations?id=${cal.id}`);
    const dlg = page.getByRole("dialog");
    await dlg.getByText("/api/integrations/oauth/callback", { exact: false }).waitFor({ timeout: 10000 });
    await dlg.getByRole("button", { name: "连接我的账号" }).waitFor();
  });
  await step(page, "OAuth集成-授权后已连接", async () => {
    const dlg = page.getByRole("dialog");
    const popup = page.context().waitForEvent("page", { timeout: 15000 });
    await dlg.getByRole("button", { name: "连接我的账号" }).click();
    const win = await popup;
    // 落地页通知本页刷新，并在本页回应后自己关掉
    await win.waitForEvent("close", { timeout: 15000 }).catch(() => errors.push("[OAuth] 落地页没有自动关闭"));
    await dlg.getByText("你已连接").first().waitFor({ timeout: 15000 });
    await dlg.getByRole("button", { name: "断开" }).waitFor();
  });
  await step(page, "OAuth集成-试调用", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("tab", { name: "试调用" }).click();
    await dlg.getByRole("button", { name: "调用", exact: true }).click();
    await dlg.getByText(/^成功/).waitFor({ timeout: 15000 });
  });
  await step(page, "列表-连接状态已更新", async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("list", { name: "系统集成" }).getByRole("listitem").filter({ hasText: "Acme 日历" }).getByText("你已连接").waitFor({ timeout: 10000 });
  });
  // ---- 额外请求头与 AWS SigV4 -------------------------------------------------------------
  /** 抽屉的几何：页面不横向滚动；抽屉在窗口里；抽屉正文不横向溢出；「认证与连接」里有字的元素不被裁、不超出抽屉 */
  const drawerGeometry = (p, label) =>
    p.evaluate(() => {
      const bad = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      const dlg = document.querySelector('[role="dialog"]');
      if (!dlg) return ["找不到抽屉"];
      const box = dlg.getBoundingClientRect();
      if (box.left < -1 || box.right > window.innerWidth + 1) bad.push(`抽屉超出窗口 ${Math.round(box.left)}–${Math.round(box.right)}`);
      for (const el of dlg.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        if ((cs.overflowX === "auto" || cs.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1) bad.push(`横向滚动：${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 3).join(".")} ${el.scrollWidth}>${el.clientWidth}`);
      }
      const section = dlg.querySelector('[aria-labelledby="int-auth-title"]');
      if (!section) return [...bad, "找不到「认证与连接」"];
      for (const el of section.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || el.closest(".sr-only")) continue;
        const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!hasText && el.tagName !== "INPUT" && el.tagName !== "BUTTON") continue;
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        if (r.right > box.right + 1 || r.left < box.left - 1) bad.push(`超出抽屉：${el.tagName.toLowerCase()}「${(el.textContent || el.value || "").trim().slice(0, 30)}」`);
        const truncated = el.classList.contains("truncate") && el.getAttribute("title");
        if (!truncated && cs.display !== "inline" && el.tagName !== "INPUT" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) bad.push(`文字被裁：${el.tagName.toLowerCase()}「${el.textContent.trim().slice(0, 30)}」${el.scrollWidth}>${el.clientWidth}`);
      }
      return bad;
    }).then((bad) => bad.forEach((b) => errors.push(`[几何 ${label}] ${b}`)));
  const sizes = [
    [1280, 800],
    [1280, 640],
    [420, 800],
  ];
  const geometryShots = async (name) => {
    for (const [w, h] of sizes) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(400);
      // 有额外请求头时停在那一节，否则停在凭据表单
      const dlg = page.getByRole("dialog");
      const headers = dlg.locator('[aria-labelledby^="int-headers-"]');
      const target = (await headers.count()) ? headers : dlg.locator('[aria-labelledby="int-auth-title"]');
      await target.first().evaluate((el) => el.scrollIntoView({ block: "center" })).catch(() => {});
      await drawerGeometry(page, `${name} ${w}×${h}`);
      await shot(page, `${name}-${w}x${h}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    // 窗口变宽后抽屉的排版跟着变，等它稳定再往下填
    await page.waitForTimeout(800);
  };

  const ses = await mkInt("Amazon SES", {
    slug: "amazon-ses",
    description: "用 Amazon SES 发送邮件、查看发送额度",
    docsUrl: "https://docs.aws.amazon.com/ses/latest/APIReference-V2/Welcome.html",
    baseUrl: PLATFORM + "/ses",
    auth: { type: "aws_sigv4", aws: { region: "us-east-1", service: "ses" } },
    credentialScope: "workspace",
    headers: {},
    actions: [{ name: "get_account", title: "查看发送额度", description: "", method: "GET", path: "/v2/email/account", input: { type: "object", properties: {} }, effect: "read" }],
    status: "ready",
  });
  const ads = await mkInt("Google Ads", {
    slug: "google-ads",
    description: "读取广告系列与效果数据",
    baseUrl: PLATFORM + "/ads",
    auth: { type: "oauth2", oauth: { authorizeUrl: PLATFORM + "/oauth/authorize", tokenUrl: PLATFORM + "/oauth/token", scopes: ["https://www.googleapis.com/auth/adwords"], clientId: "walk-ads-client", tokenAuth: "body" } },
    credentialScope: "workspace",
    headers: { "login-customer-id": "1234567890" },
    secretHeaders: [{ name: "developer-token", description: "在 Google Ads 经理账号的「API 中心」里复制 developer token。" }],
    actions: [{ name: "search", title: "查询广告系列", description: "", method: "POST", path: "/v17/customers/{customer_id}/googleAds:search", input: { type: "object", properties: { customer_id: { type: "string" }, query: { type: "string" } }, required: ["customer_id"] }, effect: "read" }],
    status: "ready",
  });

  await step(page, "SES-AWS签名表单", async () => {
    await page.goto(base + `/#/connections/integrations?id=${ses.id}`);
    const dlg = page.getByRole("dialog");
    await dlg.getByText("这个平台用 AWS 访问密钥验证身份（区域 us-east-1，服务 ses）", { exact: false }).waitFor({ timeout: 10000 });
    await dlg.getByLabel("Access Key ID").waitFor();
  });
  await geometryShots("SES-未连接");
  await step(page, "SES-填AccessKey后已连接", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Access Key ID").fill(AWS.accessKeyId);
    await dlg.getByLabel("Secret Access Key").fill(AWS.secretAccessKey);
    await dlg.getByLabel("Session Token（可选）").fill(AWS.sessionToken);
    if ((await dlg.getByLabel("Access Key ID").inputValue()) !== AWS.accessKeyId) throw new Error("Access Key ID 填进去后丢了");
    await dlg.getByRole("button", { name: "保存凭据" }).click();
    await page.getByText("凭据已保存").first().waitFor({ timeout: 10000 });
    await dlg.getByText("已连接", { exact: true }).first().waitFor({ timeout: 10000 });
    if ((await dlg.getByLabel("Secret Access Key").inputValue()) !== "") throw new Error("保存后 Secret Access Key 没有清空");
  });
  await step(page, "SES-试调用签名通过", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("tab", { name: "试调用" }).click();
    await dlg.getByRole("button", { name: "调用", exact: true }).click();
    await dlg.getByText("成功", { exact: true }).waitFor({ timeout: 15000 });
    await dlg.getByText("Max24HourSend", { exact: false }).first().waitFor();
    if (!calls.sesVerified) throw new Error("假 AWS 服务端没有核对通过签名");
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  await step(page, "GoogleAds-请求头未配置", async () => {
    await page.goto(base + `/#/connections/integrations?id=${ads.id}`);
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("heading", { name: "额外请求头" }).waitFor({ timeout: 10000 });
    await dlg.getByText("未配置", { exact: true }).waitFor();
  });
  await step(page, "GoogleAds-授权后请求头没填仍未连接", async () => {
    const dlg = page.getByRole("dialog");
    const popup = page.context().waitForEvent("page", { timeout: 15000 });
    await dlg.getByRole("button", { name: "授权", exact: true }).click();
    const win = await popup;
    await win.waitForEvent("close", { timeout: 15000 }).catch(() => errors.push("[Google Ads] 落地页没有自动关闭"));
    await dlg.getByRole("button", { name: "重新授权" }).waitFor({ timeout: 15000 });
    await dlg.getByText("未连接", { exact: true }).first().waitFor();
  });
  await geometryShots("GoogleAds-请求头");
  await step(page, "GoogleAds-填developer-token后已连接", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel(/developer-token/).fill(DEV_TOKEN);
    await dlg.getByRole("button", { name: "保存请求头" }).click();
    await page.getByText("请求头已保存").first().waitFor({ timeout: 10000 });
    await dlg.getByText("已配置", { exact: true }).waitFor({ timeout: 10000 });
    await dlg.getByText("已连接", { exact: true }).first().waitFor({ timeout: 10000 });
    if ((await dlg.getByLabel(/developer-token/).inputValue()) !== "") throw new Error("保存后请求头输入框没有清空");
  });
  await step(page, "GoogleAds-试调用带上请求头", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("tab", { name: "试调用" }).click();
    await dlg.getByLabel(/^customer_id/).fill("1234567890");
    await dlg.getByRole("button", { name: "调用", exact: true }).click();
    await dlg.getByText("成功", { exact: true }).waitFor({ timeout: 15000 });
    await dlg.getByText("秋季促销", { exact: false }).first().waitFor();
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  // ---- OAuth 客户端凭据（Shopify 样子）---------------------------------------------------
  // Kumi 在「接入数据」会话里起草的那个（没建成时这里补建一个，后面的步骤照常走）
  const shop =
    ((await api(page, "GET", "/resources?kind=integration")).body ?? []).find?.((r) => r.kind === "integration" && r.data?.slug === "shopify") ??
    (await mkInt("Shopify", { ...SHOP_DEF, status: "draft" }));
  await step(page, "Shopify-客户端凭据两步设置", async () => {
    await page.goto(base + `/#/connections/integrations?id=${shop.id}`);
    const dlg = page.getByRole("dialog");
    await dlg.getByText("OAuth 2.0（客户端凭据）").first().waitFor({ timeout: 10000 });
    await dlg.getByText("在平台创建应用", { exact: true }).waitFor();
    await dlg.getByText("不需要回调地址", { exact: false }).waitFor();
    if (await dlg.getByText("/api/integrations/oauth/callback", { exact: false }).count()) throw new Error("客户端凭据不该显示回调地址");
    if (await dlg.getByRole("button", { name: "授权", exact: true }).count()) throw new Error("客户端凭据不该有「授权」按钮");
    if (!(await dlg.getByRole("button", { name: "保存并连接" }).isDisabled())) throw new Error("没填 Client ID / Secret 时「保存并连接」应该不能点");
  });
  await geometryShots("Shopify-未连接");
  await step(page, "Shopify-Secret填错提示令牌地址拒绝", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Client ID").fill(SHOP_CLIENT.id);
    await dlg.getByLabel("Client Secret").fill("shpss_wrong-secret");
    await dlg.getByRole("button", { name: "保存并连接" }).click();
    await dlg.getByText("令牌地址拒绝了这组 Client ID 与 Client Secret", { exact: false }).waitFor({ timeout: 10000 });
  });
  await step(page, "Shopify-填对后已连接", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Client Secret").fill(SHOP_CLIENT.secret);
    await dlg.getByRole("button", { name: "保存并连接" }).click();
    await dlg.getByText("已连接。", { exact: true }).waitFor({ timeout: 10000 });
    await dlg.getByText("已连接", { exact: true }).first().waitFor({ timeout: 10000 });
    if ((await dlg.getByLabel("Client Secret").inputValue()) !== "") throw new Error("保存后 Client Secret 输入框没有清空");
    if (await dlg.getByText("令牌地址拒绝了这组", { exact: false }).count()) throw new Error("填对后仍显示令牌地址拒绝");
  });
  await geometryShots("Shopify-已连接");
  await step(page, "Shopify-试调用带上X-Shopify-Access-Token", async () => {
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("tab", { name: "试调用" }).click();
    await dlg.getByRole("button", { name: "调用", exact: true }).click();
    await dlg.getByText("成功", { exact: true }).waitFor({ timeout: 15000 });
    await dlg.getByText("Kumi 走查店", { exact: false }).first().waitFor();
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  await step(page, "让 Kumi 完善", async () => {
    await page.goto(base + `/#/connections/integrations?id=${crm.id}`);
    await page.getByRole("dialog").getByRole("button", { name: "让 Kumi 完善" }).click();
    await page.waitForURL(/#\/$/, { timeout: 15000 });
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    const v = await box.inputValue();
    if (!v.includes(`接着完善集成「Acme CRM」（${crm.id}）`)) throw new Error("输入框没有预填：" + v);
    // 输入框里预选「接数据」标签（目标是这个集成）；占位写「告诉 Kumi 你要改什么」
    const chip = page.locator('[data-composer-chip="build"][data-build-capability="integration"]');
    await chip.waitFor({ timeout: 10000 });
    const ph = await box.getAttribute("placeholder");
    if (ph !== "告诉 Kumi 你要改什么，它会一步步问你") throw new Error("在已有集成上完善时占位不对：" + ph);
    await pairShots("int-03-让Kumi完善-首页搭建意图", '[data-composer-chip="build"]');
    // 不发：去掉标签，不留到后面
    await chip.getByRole("button", { name: "取消「接数据」" }).click();
    await chip.waitFor({ state: "detached", timeout: 5000 });
  });

  // 单一主助手 S1-1 / S1-4：新工作空间没有示例 Agent；Kumi 是系统 Agent（不能编辑，发布了的集成它自动可用，不用绑定）。
  // 这里建一个专用 Agent，在它的编辑页「能力」里勾集成——专用 Agent 自己选用哪些集成的路径还在
  const made = await api(page, "POST", "/resources", { kind: "agent", name: "CRM 跟进助手", data: { prompt: "你负责跟进 CRM 里的客户。", description: "跟进 CRM 客户" } });
  if (made.status !== 201) errors.push("建走查用的 Agent 失败：" + JSON.stringify(made.body));
  const agent = made.body;
  await step(page, "Agent编辑页-勾选集成", async () => {
    // 编辑页的「能力」页签 →「添加能力」对话框里勾（2026-10-09 起编辑页分 4 个页签）
    await page.goto(base + `/#/agents/${agent.id}?tab=capabilities`);
    await page.reload(); // Agent 是用 API 建的：重新载入，前端的资源清单才有它
    await page.getByRole("button", { name: "添加能力" }).click({ timeout: 15000 });
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("heading", { name: "系统集成", exact: true }).first().scrollIntoViewIfNeeded({ timeout: 15000 });
    await dlg.locator("label").filter({ hasText: "Acme CRM" }).getByRole("checkbox").click();
    await dlg.locator("label").filter({ hasText: "Acme 账单" }).getByRole("checkbox").click();
    await dlg.getByText("草稿，运行时不提供").first().waitFor();
    await dlg.getByText("未连接", { exact: true }).first().waitFor({ timeout: 10000 });
    await dlg.getByRole("heading", { name: "系统集成", exact: true }).first().scrollIntoViewIfNeeded();
    await dlg.getByRole("button", { name: "完成" }).click();
    // 已添加的列表里两个都在，草稿也标出来
    await page.locator("[data-capability-list]").getByText("Acme CRM").waitFor();
    await page.locator("[data-capability-list]").getByText("草稿，运行时不提供").waitFor();
  });
  await step(page, "Agent编辑页-保存选用的集成", async () => {
    await page.getByRole("button", { name: "保存", exact: true }).first().click();
    await page.waitForTimeout(1200);
    const r = await api(page, "GET", `/resources/${agent.id}`);
    if (!(r.body.data.integrationIds ?? []).includes(crm.id)) throw new Error("保存后集成没有记进 Agent 的配置");
  });
  await step(page, "资产库点开集成", async () => {
    await page.goto(base + "/#/assets");
    await page.reload();
    await page.getByRole("link", { name: "Acme CRM" }).first().click({ timeout: 15000 });
    await page.waitForURL(/#\/connections\/integrations\?id=/, { timeout: 10000 });
    await page.getByRole("dialog").getByText("acme-crm").first().waitFor({ timeout: 10000 });
  });

  const ja = await mk("ja", "ja-JP", await page.context().storageState());
  await step(ja, "日文-系统集成", async () => {
    await ja.goto(base + "/#/connections/integrations");
    await ja.waitForLoadState("networkidle");
    await api(ja, "PATCH", "/auth/locale", { locale: "ja" });
    await ja.goto(base + `/#/connections/integrations?id=${cal.id}`);
    await ja.reload();
    await ja.getByText("認証と接続").first().waitFor({ timeout: 15000 });
    await api(ja, "PATCH", "/auth/locale", { locale: "zh" });
  });
  if (calls.crm === 0) errors.push("[假平台] API Key 接口一次都没被调用");
  if (calls.token === 0) errors.push("[假平台] OAuth 令牌端点一次都没被调用");
  if (calls.sesVerified === 0) errors.push("[假 AWS] 没有一次签名核对通过");
  if (calls.ses !== calls.sesVerified) errors.push(`[假 AWS] 有 ${calls.ses - calls.sesVerified} 次签名没对上`);
  if (calls.ads === 0) errors.push("[假平台] Google Ads 接口一次都没被调用");
  if (calls.shopToken !== 2) errors.push(`[假 Shopify] 令牌端点应该被调 2 次（填错一次、填对一次），实际 ${calls.shopToken} 次`);
  if (calls.shop === 0) errors.push("[假 Shopify] Admin API 一次都没被调用");
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  platform.close();
  model.close();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}
// 服务端日志里不能出现任何密钥
for (const secret of [AWS.secretAccessKey, AWS.sessionToken, DEV_TOKEN, API_KEY, "walk-access-token", "walk-refresh-token", SHOP_CLIENT.secret, "shpss_wrong-secret", "shpat_walk-"]) if (logs.includes(secret)) errors.push("[日志] 服务端日志里出现了密钥");
console.log(`截图：${out}（假平台调用：CRM ${calls.crm} 次、令牌 ${calls.token} 次、日历 ${calls.cal} 次、SES ${calls.ses} 次（签名核对通过 ${calls.sesVerified}）、Google Ads ${calls.ads} 次、Shopify 令牌 ${calls.shopToken} 次 / 接口 ${calls.shop} 次）`);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("系统集成走查通过");
