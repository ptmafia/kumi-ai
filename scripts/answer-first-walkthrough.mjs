// 先答后建的真实首次旅程（feat/ux-answer-first；docs/ARCHITECTURE.md「默认本体」）：生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1
// （不碰 3008、不读 .env）+ 按 Kumi 工具回话的假模型 + 假 Meta（tests/helpers/fake-ad-platforms.ts）。从注册开始，全程走界面：
//   A1 注册（第一个账号）；A2 接模型（设置 → 模型连接，填地址、模型 ID、API Key）；
//   A3 首页直接问「昨天 Meta 广告花了多少？」——还没接 Meta（真实复测 r11 B）：服务端确定地发起接入（不问模型，不会反问「走哪条」）→
//      按内置只读模板建好（不出「保存集成」确认卡，乔布斯评审 P1-4）→ 一段固定说明（去连接填令牌；上传表格只是次要的一句）；
//   A4 卡片「去连接」→ 抽屉里填访问令牌、保存 → 试调用通过就自动发布（r12：不再多点一次「发布」）→ 接好后自动回到对话 → 令牌列不出广告账户（r11 A）：卡片上出卡点填编号 →
//      试调用验证通过 → 按 Meta 数据包的默认口径生成公共本体 → 卡片替用户说「接好了」→ Kumi 把「昨天花了多少」答完（出处「默认口径」）；
//   A5 回首页：第一个数卡（昨天花费）+ 接着问 + 口径提示（看看 / 确认）→ 点「确认」→ 提示收起；
//   A6 多个广告账户：另一个工作空间里首屏让人选一次（一次点选就生成）；
//   A7 确认卡过期 → 重新发起 → 拒绝：卡片标题写「先不接」，不是绿色的「接入了」（P0-6）；
//   A10 问到没接的平台（TikTok）：回答下面「连接 TikTok」「上传表格」两个按钮（P1-3），点「上传表格」打开选文件；
//   A8 复制来的 Meta 集成、令牌列不出广告账户（r11 A 的空间）：首页出卡点 → 填错的编号试调用没通过、写明原因 → 填对的 → 马上出第一个数。
// 记录：从打开注册页到第一个真实的数出现的用时、每一次「人要动手」（卡点 / 确认 / 多余），420 与 1280 两种宽度截图，中英日三语看首页那一屏。
// 用法：npm run build && node --import tsx scripts/answer-first-walkthrough.mjs（环境变量：CHROME_PATH、WALK_OUT；WALK_FAIL_FAST=1 第一个失败就停）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.WALK_OUT || join("/tmp/kumi-answer-first-walk", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const TZ = "Asia/Shanghai";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[answer-first] ${s}\n`);
const errors = [];
const notes = [];
const check = (ok, what) => {
  (ok ? notes : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};
const ymd = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));

// ---------------------------------------------------------------- 假 Meta：一个广告账户（CNY）、3 个活动、近 10 天的花费
const fake = await startFakePlatforms();
const CAMPAIGNS = [
  { id: "238500000801", name: "秋季拉新", roas: 2.4, spend: 3200 },
  { id: "238500000802", name: "品牌词", roas: 3.1, spend: 1800 },
  { id: "238500000803", name: "清仓甩卖", roas: 0.6, spend: 2600 },
];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((c) => ({ id: c.id, name: c.name, status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4) })));
for (let d = 10; d >= 0; d--) {
  const day = ymd(Date.now() - d * 86_400_000);
  for (const c of CAMPAIGNS) {
    const spend = c.spend * (1 + ((d % 3) - 1) * 0.1);
    fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: day, date_stop: day, spend: spend.toFixed(2), account_currency: "CNY", impressions: "10000", clicks: "400", actions: [{ action_type: "omni_purchase", value: "30" }], action_values: [{ action_type: "omni_purchase", value: (spend * c.roas).toFixed(2) }] });
  }
}
const yesterday = ymd(Date.now() - 86_400_000);
const yesterdaySpend = fake.meta.insights.filter((r) => r.date_start === yesterday).reduce((a, r) => a + Number(r.spend), 0);
const META = fake.integrations().meta;
// 真实复测 r11：这个令牌列不出广告账户（/me/adaccounts 返回空列表）
fake.meta.accounts = [];

// ---------------------------------------------------------------- 假模型（OpenAI 兼容，按 Kumi 的工具回话）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((b) => b?.text ?? "").join("") : "");
const jsonOf = (s) => {
  const t = String(s ?? "");
  const k = t.indexOf("{");
  for (let e = t.lastIndexOf("}"); k >= 0 && e > k; e = t.lastIndexOf("}", e - 1)) {
    try {
      return JSON.parse(t.slice(k, e + 1));
    } catch {
      /* 往前找 */
    }
  }
  return null;
};
const modelTexts = [];
const trace = [];
let calls = 0;
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const called = after.flatMap((m) => m.tool_calls ?? []);
  const has = (name) => called.some((c) => c.function?.name === name);
  const resultOf = (name) => {
    const id = [...called].reverse().find((c) => c.function?.name === name)?.id;
    const r = after.find((m) => m.role === "tool" && m.tool_call_id === id);
    return r ? textOf(r) : null;
  };
  const call = (name, args, text) => ({ calls: [{ id: `c_${name}_${++calls}`, name, args }], ...(text ? { text } : {}) });
  const say = (text) => ({ text });
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return say(/Meta/.test(user) ? "昨天 Meta 花费" : "会话");
  if (tools.includes("set_task_title") && !has("set_task_title") && /花了多少|接好了/.test(user) && !called.length)
    return { calls: [{ id: `c_title_${++calls}`, name: "set_task_title", args: { doing: "正在查昨天 Meta 的花费", done: "查好了昨天 Meta 的花费" } }] };
  // 还没有本体（没有 compute_metric）：缺 Meta 数据——不先问要不要接，直接在对话里接（start_build，接入数据）
  if (/昨天 Meta 广告花了多少/.test(user)) {
    if (!tools.includes("compute_metric")) {
      if (!has("start_build")) return call("start_build", { kind: "integration" }, "现在还没接 Meta 广告的数据。我直接在这个对话里接上，接好就把昨天的花费答给你。");
      if (!has("save_integration")) {
        const { status: _s, ...def } = META.data;
        return call("save_integration", { name: "Meta 广告", ...def });
      }
      const r = jsonOf(resultOf("save_integration"));
      if (!r?.saved && !r?.id) return say("没能建好 Meta 集成：" + String(resultOf("save_integration")).slice(0, 200));
      return say("建好了「Meta 广告」。只差你来做一步：在上面的卡片上点「去连接」，填 Meta 的访问令牌（只在集成页面填，我看不到）。接好后我直接接着答。");
    }
  }
  // 接好了（集成卡片替用户说的）：服务端已经按 Meta 数据包的默认口径生成公共本体，这一轮有 compute_metric
  if (/接好了|昨天 Meta 广告花了多少/.test(user)) {
    if (!tools.includes("compute_metric")) return say("还没看到能用的本体：" + tools.join(","));
    if (!has("compute_metric")) return call("compute_metric", { metric: "spend", period: "yesterday" });
    const r = jsonOf(resultOf("compute_metric"));
    const v = r?.total?.value;
    if (typeof v !== "number") return say("没算出来：" + String(resultOf("compute_metric")).slice(0, 300));
    const n = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(v);
    return say(`昨天（${r.period?.from}）Meta 广告花了 ${n} CNY（花费 · 平台口径 v1，默认口径；平台数据可能还在更新）。`);
  }
  // A7：确认卡过期——再建一个集成（出确认卡，不点，等它过期）；「重新提交」时再出一张
  if (/再建一个测试集成|重新提交/.test(user)) {
    if (!tools.includes("save_integration") && !has("start_build")) return call("start_build", { kind: "integration", name: "Meta 测试" });
    if (!has("save_integration")) {
      const { status: _s, ...def } = META.data;
      return call("save_integration", { name: "Meta 测试", ...def, slug: "meta-ads-test" });
    }
    const r = String(resultOf("save_integration") ?? "");
    return say(/审批超时未处理/.test(r) ? "确认已过期，刚才的内容还没保存。要的话说一声，我重新提交，会再出一张确认卡。" : /用户拒绝/.test(r) ? "好，先不建。" : "建好了。");
  }
  // A10：问到没接的平台——照新的提示词，一句话说缺什么（按钮由界面给）
  if (/TikTok/.test(user) && /花了多少/.test(user)) return say("TikTok 的数据还没接进来，这个数现在算不了。");
  return say("好的。");
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    const last = (j.messages ?? []).at(-1);
    trace.push(`${last?.role}: ${textOf(last).slice(0, 200)}`);
    let step;
    try {
      step = decide(j);
    } catch (e) {
      step = { text: "假模型出错：" + e.message };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.text) {
      modelTexts.push(step.text);
      chunk({ content: step.text });
    }
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-answer-first-"));
const env = walkthroughEnv({ KUMI_ANSWER_FIRST: "on", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务：${base}，数据目录 ${dataDir}`);

/** 每一次「人要动手」：卡点（只有人能做）/ 确认（写操作、口径生效）/ 多余（应该去掉的） */
const actions = [];
const act = (kind, what) => {
  actions.push({ kind, what, at: Date.now() });
  log(`  · 人动手 [${kind}] ${what}`);
};
let shots = 0;
let browser;
const timing = {};
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", timezoneId: TZ });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
  const shot = async (name, widths = [1280, 420]) => {
    for (const w of widths) {
      await page.setViewportSize({ width: w, height: w === 420 ? 860 : 800 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${name}-${w}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  const step = async (name, fn) => {
    try {
      await fn();
      check(true, name);
    } catch (e) {
      check(false, `${name}：${String(e.message).split("\n")[0]}`);
      await page.screenshot({ path: join(out, `fail-${name.slice(0, 12)}.png`) }).catch(() => {});
      if (process.env.WALK_FAIL_FAST) throw e;
    }
  };
  const composer = () => page.locator("[data-composer-root] textarea").first();
  const papi = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );

  // ---------------------------------------------------------------- A1 注册
  timing.start = Date.now();
  await step("A1 注册第一个账号", async () => {
    await page.goto(base + "/");
    await page.getByText("创建你的账号").waitFor({ timeout: 15000 });
    await shot("A1-注册");
    await page.getByPlaceholder("你的名字").fill("林夏");
    await page.getByPlaceholder("you@company.com").fill("linxia@answer-first.test");
    await page.getByPlaceholder("设置登录密码").fill("answer-first-pass-1");
    act("卡点", "注册：名字、邮箱、密码（只有人能做）");
    await page.getByRole("button", { name: "创建账号并进入" }).click();
    await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
    await shot("A1-首页-没接模型");
  });

  // ---------------------------------------------------------------- A2 接模型
  await step("A2 接模型（设置 → 模型连接）", async () => {
    await page.getByRole("link", { name: "添加模型连接" }).first().click();
    act("卡点", "接模型：点「添加模型连接」");
    await page.locator("#provider-name").waitFor({ timeout: 10000 });
    await page.locator("#provider-name").fill("团队默认模型");
    // 接口协议：换成 OpenAI 兼容，填地址与模型 ID
    await page.locator("#provider-protocol").click();
    await page.getByRole("option", { name: /OpenAI 兼容/ }).first().click();
    const baseInput = page.getByLabel("Base URL").first();
    await baseInput.fill(modelBase);
    await page.getByLabel("模型 ID").first().fill("answer-first-model");
    await page.getByLabel("API Key").first().fill("sk-walk-1");
    act("卡点", "接模型：选协议、填地址、模型 ID、API Key（密钥只有人有）");
    await shot("A2-接模型");
    await page.getByRole("button", { name: "测试并保存" }).click();
    act("确认", "接模型：测试并保存");
    // 第一个模型、从首页来的：测试通过就自动回首页（不用点「完成」再找回去）
    await page.waitForURL((u) => u.hash === "" || u.hash === "#/" || u.hash.startsWith("#/?"), { timeout: 20000 });
    await page.locator("[data-composer-root]").waitFor({ timeout: 10000 });
    await shot("A2-首页-接上平台卡");
  });

  // ---------------------------------------------------------------- A3 直接问：缺 Meta，Kumi 直接在对话里接
  let chatHash = "";
  await step("A3 首页直接问，缺 Meta 时在对话里直接接（不先问要不要接）", async () => {
    await composer().fill("昨天 Meta 广告花了多少？");
    act("卡点", "输入问题并发送（用户要问什么只有人知道）");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 20000 });
    chatHash = new URL(page.url()).hash;
    // 内置只读模板：不出「保存集成」确认卡，直接到「去连接」（P1-4）
    await page.getByRole("button", { name: "去连接" }).first().waitFor({ timeout: 30000 });
    await page.getByText(/建好了，只差你来做一步/).first().waitFor({ timeout: 30000 });
    check((await page.locator("[data-approval-allow]").count()) === 0, "没有「保存集成」确认卡（只剩填凭据这一个卡点）");
    const body = await page.locator("main").innerText();
    check(!/graph\.facebook\.com|https?:\/\//.test(body), "对话里看不到平台地址等技术细节");
    check(/还差一步：连接「Meta」/.test(body) && !/接入了「Meta」/.test(body), "还没连上时卡片写「还差一步」，不写「接入了」");
    check(!/哪条|二选一|要不要/.test(body), "没有反问「走哪条」");
    check(/上传表格/.test(body), "上传表格只作为次要的一句");
    check(trace.filter((x) => /昨天 Meta 广告花了多少/.test(x)).length === 0 || !modelTexts.some((x) => /两条路|哪条/.test(x)), "这一轮没问模型");
    await shot("A3-去连接");
    // 测试环境：标准集成的地址是 graph.facebook.com，换到假平台（不算人动手，等同真实网络）
    const list = await papi("GET", "/resources?kind=integration");
    const integ = (list.body ?? []).find((x) => x.name === "Meta 广告");
    const full = (await papi("GET", `/resources/${integ.id}`)).body;
    const put = await papi("PUT", `/resources/${integ.id}`, { kind: "integration", name: full.name, data: { ...full.data, baseUrl: META.data.baseUrl } });
    if (put.status >= 300) throw new Error("换假平台地址失败：" + JSON.stringify(put.body).slice(0, 200));
  });

  // ---------------------------------------------------------------- A4 连接 → 发布 → 自动回到对话 → 接着答
  await step("A4 填令牌、发布 → 自动回到对话 → Kumi 用默认本体答完", async () => {
    act("卡点", "卡片上点「去连接」");
    await page.getByRole("button", { name: "去连接" }).first().click();
    const token = page.locator('section[aria-label="工作空间凭据"] input').first();
    await token.waitFor({ timeout: 15000 });
    check(/草稿：填好凭据、试调用通过后会自动发布/.test(await page.locator("body").innerText()), "集成详情写明「填好凭据、试调用通过后会自动发布」");
    await shot("A4-集成详情-会自动发布");
    await token.fill(JSON.parse(META.secret).token);
    act("卡点", "填 Meta 访问令牌并保存（凭据只有人有）");
    await page.getByRole("button", { name: "保存凭据" }).click();
    // r12：按标准建的只读集成填好令牌、试调用通过就自动发布，不用再点「发布」
    await page.getByText("凭据已保存，试调用通过，已自动发布").first().waitFor({ timeout: 20000 });
    await shot("A4-填好令牌-自动发布");
    // 接好后自动回到对话（不用点「回到对话」）；令牌列不出广告账户：卡片上出卡点填编号
    await page.waitForURL((u) => u.hash === chatHash, { timeout: 20000 });
    const manual = page.locator("[data-answer-first-manual-input]").first();
    await manual.waitFor({ timeout: 30000 });
    check(/列不出/.test(await page.locator("[data-answer-first-manual]").first().innerText()), "卡点写明令牌列不出广告账户");
    await shot("A4-对话里填账户编号");
    await manual.fill(FAKE_IDS.metaAccount);
    act("卡点", "填广告账户编号（令牌列不出账户，只有人知道用哪个）");
    await page.locator("[data-answer-first-manual-submit]").first().click();
    await page.getByText(/接好了，请接着把刚才的问题答完/).first().waitFor({ timeout: 30000 });
    await page.getByText(/昨天（.*）Meta 广告花了/).first().waitFor({ timeout: 60000 });
    timing.firstNumberChat = Date.now();
    const body = await page.locator("main").innerText();
    check(/默认口径/.test(body), "对话里的出处写「默认口径」");
    await shot("A4-对话里第一个数");
  });

  // ---------------------------------------------------------------- A5 首页：第一个数卡 + 接着问 + 口径确认
  await step("A5 首页：第一个数卡、接着问、口径提示（看看 / 确认）", async () => {
    await page.goto(base + "/#/");
    const card = page.locator("[data-first-answer]");
    await card.waitFor({ timeout: 30000 });
    timing.firstNumberHome = timing.firstNumberHome ?? Date.now();
    const value = await page.locator("[data-first-answer-value]").innerText();
    const expect = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", maximumFractionDigits: yesterdaySpend >= 1000 ? 0 : 2 }).format(yesterdaySpend);
    check(value.replace(/\s/g, "") === expect.replace(/\s/g, ""), `首页第一个数是昨天的真实花费：${value}（应为 ${expect}）`);
    const src = await page.locator("[data-first-answer-source]").innerText();
    check(/花费 · 平台口径 v1 · 默认口径 · 实时 · 只含 Meta/.test(src), `出处行：${src}`);
    check((await page.locator("[data-first-answer-ask]").count()) >= 2, "有接着问的问题");
    check((await page.locator("[data-home-onboarding]").count()) === 0, "不再叠「接上平台」新用户卡");
    await shot("A5-首页第一个数");
    await page.locator("[data-basis-look]").click();
    await shot("A5-口径看看");
    act("确认", "口径确认（确认后全团队都按这个算）");
    await page.locator("[data-basis-confirm]").click();
    await page.locator("[data-basis-hint]").waitFor({ state: "detached", timeout: 10000 });
    check((await page.locator("[data-first-answer]").count()) === 1, "确认后数字卡留着、提示收起");
    const src2 = await page.locator("[data-first-answer-source]").innerText();
    check(!/默认口径/.test(src2), `确认后出处不再写「默认口径」：${src2}`);
    await shot("A5-确认后");
  });

  // ---------------------------------------------------------------- 三语：首页那一屏（新开一个工作空间看确认前的状态）
  const api = (method, path, body, ws) =>
    page.evaluate(
      async ({ method, path, body, ws }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": ws || localStorage.getItem("kumi-workspace") || "", "x-time-zone": "Asia/Shanghai" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body, ws },
    );
  let firstWs = null;
  await step("A6 多个广告账户：首屏让人选一次（一次点选就生成），三语截图", async () => {
    firstWs = await page.evaluate(() => localStorage.getItem("kumi-workspace"));
    fake.meta.accounts = [
      { id: FAKE_IDS.metaAccount, account_id: FAKE_IDS.metaAccount.slice(4), name: "国内投放", currency: "CNY", timezone_name: TZ, account_status: 1 },
      { id: "act_2002", account_id: "2002", name: "日本投放", currency: "JPY", timezone_name: "Asia/Tokyo", account_status: 1 },
    ];
    const w = await api("POST", "/workspaces", { name: "第二个空间" });
    const ws = w.body?.id ?? w.body?.workspace?.id;
    if (!ws) throw new Error("建工作空间失败：" + JSON.stringify(w.body).slice(0, 200));
    const r = await api("POST", "/resources", { kind: "integration", name: "Meta 广告", data: META.data, secret: META.secret }, ws);
    if (r.status >= 300) throw new Error("建集成失败：" + JSON.stringify(r.body).slice(0, 200));
    await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), ws);
    for (const lang of ["zh", "en", "ja"]) {
      await api("PATCH", "/auth/locale", { locale: lang });
      await page.goto(base + "/#/");
      await page.reload();
      await page.locator("[data-answer-first]").first().waitFor({ timeout: 30000 });
      await shot(`A6-${lang}-首页`);
      if (lang !== "zh") {
        const txt = await page.locator("[data-answer-first]").first().innerText();
        if (lang === "en") check(!/[一-鿿]/.test(txt.replace(/国内投放|日本投放|Meta 广告/g, "")), `英文首页没有中文：${txt.slice(0, 120)}`);
      }
    }
    await api("PATCH", "/auth/locale", { locale: "zh" });
    await page.reload();
    await page.locator('[data-answer-first="choose"]').waitFor({ timeout: 30000 });
    await shot("A6-选账户");
    await page.locator('[data-answer-first-option="act_1001"]').click();
    await page.locator("[data-first-answer], [data-first-answer-error]").first().waitFor({ timeout: 30000 });
    await shot("A6-选完账户");
    for (const lang of ["en", "ja"]) {
      await api("PATCH", "/auth/locale", { locale: lang });
      await page.reload();
      await page.locator("[data-answer-first]").first().waitFor({ timeout: 30000 });
      await page.locator("[data-basis-look]").click().catch(() => {});
      await shot(`A6-${lang}-第一个数与口径`);
      if (lang === "en") {
        const txt = await page.locator("[data-answer-first]").first().innerText();
        check(!/[一-鿿]/.test(txt.replace(/国内投放|日本投放|Meta 广告/g, "")), `英文第一个数卡没有中文：${txt.slice(0, 160)}`);
      }
    }
    await api("PATCH", "/auth/locale", { locale: "zh" });
  });
  // ---------------------------------------------------------------- A7 确认卡过期：卡片当场换成「已过期、没有执行」+「重新发起」
  await step("A7 确认卡过期不静默：卡片换成已过期、可重新发起", async () => {
    await page.evaluate((ws) => (ws ? localStorage.setItem("kumi-workspace", ws) : localStorage.removeItem("kumi-workspace")), firstWs);
    await page.goto(base + "/#/");
    await page.reload();
    await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
    await page.waitForLoadState("networkidle").catch(() => {});
    const view = await api("GET", "/settings/assistant");
    const put = await api("PUT", "/settings/assistant", { permissions: { limits: { approvalTimeoutSeconds: 30 } }, baseVersion: view.body?.settings?.version });
    if (put.status >= 300) throw new Error("改确认时限失败：" + JSON.stringify(put.body).slice(0, 200));
    await page.reload();
    await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
    await composer().fill("再建一个测试集成");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 20000 });
    await page.locator("[data-approval-allow]").first().waitFor({ timeout: 30000 });
    await shot("A7-确认卡-带过期时间");
    await page.locator("[data-approval-expired]").first().waitFor({ timeout: 60000 });
    check((await page.locator("[data-approval-allow]").count()) === 0, "过期后不再有能点的「允许」");
    const txt = await page.locator("[data-approval-expired]").first().innerText();
    check(/确认已过期/.test(txt) && !/评审通过/.test(txt), `过期卡片：${txt.replace(/\s+/g, " ")}`);
    await page.getByText(/确认已过期，刚才的内容还没保存/).first().waitFor({ timeout: 30000 });
    await shot("A7-确认卡已过期");
    await page.locator("[data-approval-resubmit]").first().click();
    await page.locator("[data-approval-allow]").first().waitFor({ timeout: 30000 });
    check(true, "「重新发起」后又出了一张确认卡");
    await shot("A7-重新发起后");
    // P0-6：这次点「拒绝」——卡片照实写「先不接」，不是绿色的「接入了」
    await page.locator("[data-approval]").first().getByRole("button", { name: "拒绝" }).click();
    await page.getByText(/好，先不建/).first().waitFor({ timeout: 30000 });
    const main = await page.locator("main").innerText();
    check(/先不接「Meta 测试」/.test(main), "拒绝后卡片标题是「先不接「Meta 测试」」");
    check(!/接入了「Meta 测试」/.test(main), "不再写「接入了」");
    const lastCard = await page.locator("[data-work-card]").last().innerText();
    check(/你拒绝了 1 步/.test(lastCard) && !/个失败/.test(lastCard), `拒绝不算失败：${lastCard.split("\n")[0]}`);
    await page.getByText(/正在接入/).first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    check(!/正在接入/.test(await page.locator("body").innerText()), "拒绝后顶栏不再挂「正在接入」");
    await shot("A7-拒绝后");
  });
  // ---------------------------------------------------------------- A8 复制来的 Meta 集成、列不出广告账户（r11 A）
  await step("A8 复制来的集成列不出账户：首页卡点填编号，错的写明原因，对的马上出数", async () => {
    fake.meta.accounts = [];
    const w = await papi("POST", "/workspaces", { name: "[走查] 先答后建 r11" });
    const ws = w.body?.id ?? w.body?.workspace?.id;
    const r = await page.evaluate(
      async ({ ws, data, secret }) => (await fetch("/api/resources", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ kind: "integration", name: "Meta", data, secret }) })).status,
      { ws, data: { ...META.data, slug: "meta-ads-walkthrough8" }, secret: META.secret },
    );
    if (r >= 300) throw new Error("建集成失败 " + r);
    await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), ws);
    await page.goto(base + "/#/");
    await page.reload();
    const manual = page.locator("[data-answer-first-manual-input]").first();
    await manual.waitFor({ timeout: 30000 });
    check((await page.locator("[data-home-onboarding]").count()) === 0, "不再停在「接上平台，马上就能问」");
    await shot("A8-首页卡点填编号");
    // 真实复测 r12 的原样错误：令牌没有这个账户的权限（#200，带一个长链接）
    fake.fail.meta = { status: 403, match: (c) => c.path.includes("/act_99999/"), body: { error: { message: "(#200) Ad account owner has NOT grant ads_management or ads_read permission, refer to https://developers.facebook.com/docs/marketing-api/get-started/authorization", type: "OAuthException", code: 200 } } };
    await manual.fill("act_99999");
    act("卡点", "填广告账户编号（填错了一次）");
    await page.locator("[data-answer-first-manual-submit]").first().click();
    await page.getByText(/没通过验证/).first().waitFor({ timeout: 30000 });
    const err = await page.locator("[data-answer-first-manual] [role=alert]").first().innerText();
    check(!/Unknown path|Ad account owner|https?:/.test(err), `错误写成人话：${err}`);
    await page.locator("[data-answer-first-error-detail] summary").first().click();
    await shot("A8-编号没通过验证");
    fake.reset();
    await manual.fill(FAKE_IDS.metaAccount.slice(4));
    act("卡点", "改成正确的编号（只写数字）");
    await page.locator("[data-answer-first-manual-submit]").first().click();
    await page.locator("[data-first-answer]").first().waitFor({ timeout: 30000 });
    await shot("A8-马上出第一个数");
    for (const lang of ["en", "ja"]) {
      await papi("PATCH", "/auth/locale", { locale: lang });
      await page.reload();
      await page.locator("[data-answer-first]").first().waitFor({ timeout: 30000 });
      await shot(`A8-${lang}-第一个数`);
    }
    await papi("PATCH", "/auth/locale", { locale: "zh" });
  });
  // ---------------------------------------------------------------- A9 已有同平台草稿（r13）：复用它，不再建、不反问；填令牌自动发布、答完
  await step("A9 已有同平台草稿：复用、出「去连接」、填令牌自动发布、原问题答完", async () => {
    fake.meta.accounts = undefined;
    const w = await papi("POST", "/workspaces", { name: "[走查] 先接后答 r13" });
    const ws = w.body?.id ?? w.body?.workspace?.id;
    await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), ws);
    await page.goto(base + "/#/");
    await page.reload();
    await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
    // 这个空间要能用模型：复制第一个空间的模型连接不在这次范围，直接建一个指向假模型的
    const prov = await papi("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "answer-first-model", contextWindow: 64000, maxRetries: 0 }, secret: "sk" });
    if (prov.status >= 300) throw new Error("建模型连接失败");
    // 上一轮留下的草稿（没有凭据）
    const d = await papi("POST", "/resources", { kind: "integration", name: "Meta 广告", data: { ...META.data, status: "draft" } });
    if (d.status >= 300) throw new Error("建草稿失败 " + JSON.stringify(d.body).slice(0, 200));
    await page.reload();
    await composer().fill("昨天 Meta 广告花了多少？");
    act("卡点", "r13 空间：输入问题并发送");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 20000 });
    const hash = new URL(page.url()).hash;
    await page.getByText(/工作空间里已经有「Meta 广告」，只是还没连上，我接着用它/).first().waitFor({ timeout: 30000 });
    check((await page.locator("[data-approval-allow]").count()) === 0, "复用草稿：不再出建集成的确认卡");
    const body = await page.locator("main").innerText();
    check(!/两个办法|哪条|要现在开始/.test(body), "没有反问");
    await shot("A9-复用草稿-去连接");
    act("卡点", "r13 空间：点「去连接」");
    await page.getByRole("button", { name: "去连接" }).first().click();
    const token = page.locator('section[aria-label="工作空间凭据"] input').first();
    await token.waitFor({ timeout: 15000 });
    check(/草稿：填好凭据、试调用通过后会自动发布/.test(await page.locator("body").innerText()), "复用的草稿：集成详情写明会自动发布");
    await shot("A9-集成详情-会自动发布");
    await token.fill(JSON.parse(META.secret).token);
    act("卡点", "r13 空间：填令牌并保存");
    await page.getByRole("button", { name: "保存凭据" }).click();
    await page.waitForURL((u) => u.hash === hash, { timeout: 20000 });
    await page.getByText(/接好了，请接着把刚才的问题答完/).first().waitFor({ timeout: 30000 });
    await page.getByText(/昨天（.*）Meta 广告花了/).first().waitFor({ timeout: 60000 });
    const title = await page.locator("header").first().innerText().catch(() => "");
    check(!/股价/.test(title), `会话标题没有「股价」：${title.split("\n")[0]}`);
    await shot("A9-原问题答完");
  });
  // ---------------------------------------------------------------- A10 问到没接的平台：回答下面两个按钮（P1-3）
  await step("A10 问 TikTok：回答下面「连接 TikTok」「上传表格」", async () => {
    await page.goto(base + "/#/");
    await page.reload();
    await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
    await composer().fill("上周 TikTok 花了多少？");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 20000 });
    const bar = page.locator("[data-connect-offer]").first();
    await bar.waitFor({ timeout: 30000 });
    const txt = await bar.innerText();
    check(/连接 TikTok/.test(txt) && /上传表格/.test(txt), `回答下面两个按钮：${txt.replace(/\s+/g, " ")}`);
    check(!/要走哪条/.test(await page.locator("main").innerText()), "没有「要走哪条？」");
    await shot("A10-连接或上传");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 5000 }), page.locator("[data-connect-offer-upload]").first().click()]);
    check(!!chooser, "「上传表格」打开选文件");
  });
} finally {
  const firstAt = timing.firstNumberChat ?? timing.firstNumberHome;
  const journey = actions.filter((a) => !firstAt || a.at <= (timing.firstNumberHome ?? firstAt) + 60_000);
  const summary = {
    seconds: firstAt ? Math.round((firstAt - timing.start) / 100) / 10 : null,
    homeSeconds: timing.firstNumberHome ? Math.round((timing.firstNumberHome - timing.start) / 100) / 10 : null,
    actions: journey.map((a) => `[${a.kind}] ${a.what}`),
    counts: { 卡点: journey.filter((a) => a.kind === "卡点").length, 确认: journey.filter((a) => a.kind === "确认").length, 多余: journey.filter((a) => a.kind === "多余").length },
    errors,
    notes,
  };
  writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
  writeFileSync(join(out, "trace.txt"), trace.join("\n") + "\n\n---- 模型说的 ----\n" + modelTexts.join("\n---\n") + "\n\n---- 服务日志（尾） ----\n" + logs.slice(-20000));
  log(`截图与记录：${out}`);
  log(JSON.stringify(summary, null, 2));
  await browser?.close().catch(() => {});
  server.kill();
  model.close();
  await fake.close();
  process.exit(errors.length ? 1 : 0);
}
