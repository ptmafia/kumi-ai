// 本体首次使用的完整旅程（计划 M2-9）：生产构建 + 假广告 / 电商平台 + 脚本化的假模型，从空工作空间走到问出「双 11 各渠道 ROAS」，
// 每一步截图（1280×800 / 1280×640 / 420 宽）、做几何断言和关键文字断言。旅程分两段：
//
// 主路径（营销经理第一次用；工作空间里只接了 Meta）：
//   J1 侧栏「本体」：空状态，主按钮「用营销起步模板开始」、次要「让本体构建助手搭建」；
//   J2 模板对话框选 DTC：Meta 已接通（从账号里选广告账户），Google Ads / Shopify / GA4 没有集成；
//   J3 起步 → 公共本体页概览：主行动区只有一个主按钮「检查并发布」；
//   J4 检查并发布：能发布（GA4 / Shopify 标「接入后可答」），发布 v1；
//   J5 概览：主按钮变成「去接数据」，写清还缺 Shopify、「营销活动」；数据接入清单列出接 Shopify 能多回答的题；
//   J6 「去接数据」→ 本体构建助手的新对话（预填缺什么）：盘点来源 → 同一个对话里加载 integration-creator → 建 Shopify 集成的确认卡；
//   J7 会话里的集成卡「去连接」→ 集成详情填 Client ID / Secret → 回到会话，卡片上「发布…」；
//   J8 「连好了」→ 盘点、试调、套 Shopify 数据包 → 「本体变更」确认卡 → 写进草稿；助手接着请你上传营销活动清单；
//   J9 概览「待处理」全部通过 → 检查并发布 v2；
//   J10 会话里上传营销活动清单 CSV → 预览 → 导入确认卡（对应关系、计数）→ 导入；数据状态变成「有数据」；
//   J10d 概览「管理 → 分组规则」：名称以「双11」开头的广告活动归进「双 11」（预览命中 8 个）→ 确认 → 发布 v3；
//   J11 概览主按钮「绑定到 Agent」→ 选择框里勾「投放分析」、再新建一个「营销数据助手」→ 绑定（就地完成，不跳 Agent 编辑页）；
//   J12 概览主按钮「去问问题」→ 预填「双 11 各渠道 ROAS（平台口径）」→ 带来源的卡片；
//   J13 同一个会话问「这批新客的复购怎么样？」→ 用 Shopify 实时数据，卡片里邮箱打码。
// 补充路径：
//   S1 关系图与数据视图（从「双 11」出发）；
//   S2 含个人信息的上传要所有者同意（概览「管理 → 个人信息与同意」就地同意后发布，上传达人名单时勾选同意，对象里邮箱打码）；
//   S3 检查变化自动应用一条（Meta 新增「营销目标」字段）。
// 三语：zh 全流程；en / ja 再看概览（主行动区、管理）、模板对话框、构建会话、问答卡片（en 里不能有汉字，用户内容除外；ja 说明文字按词组断行）。
// 最后断言服务器日志里没有未打码的客户邮箱。
// 用法：npm run build && node --import tsx scripts/ontology-journey-walkthrough.mjs（环境变量：CHROME_PATH、JOURNEY_WALK_OUT；
// 调试用 WALK_FAIL_FAST=1 第一个失败就停，WALK_UNTIL=J5 走到这一步就停）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startFakePlatforms, seedDouble11, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.JOURNEY_WALK_OUT || join("/tmp/kumi-journey-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const UNTIL = process.env.WALK_UNTIL || "";
const PERIOD = { from: "2026-11-01", to: "2026-11-11" };

// ---- 要上传的表格 ----
const files = mkdtempSync(join(tmpdir(), "kumi-journey-files-"));
const CAMPAIGNS = join(files, "营销活动清单.csv");
writeFileSync(CAMPAIGNS, "活动编号,活动名称,开始日期,结束日期,预算,负责人\n2611,双 11,2026-11-01,2026-11-11,50000,小王\n2606,618 年中大促,2026-06-01,2026-06-18,30000,小李\n2603,春季上新,2026-03-01,2026-03-15,12000,小张\n");
const KOLS = join(files, "达人名单.csv");
writeFileSync(KOLS, "账号,昵称,粉丝数,邮箱\nk001,小美,12300,mei@example.com\nk002,阿强,800,qiang@example.com\n");
/** 补充路径 S2：团队维护的「达人」（邮箱是个人信息） */
const INFLUENCER = {
  name: "influencer",
  title: "达人",
  description: "合作的达人和他们的联系方式，用来复盘达人带来的销售。",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["handle"],
  titleProperty: "nickname",
  properties: [
    { name: "handle", title: "账号", type: "identifier", description: "达人在平台上的账号。" },
    { name: "nickname", title: "昵称", type: "text", required: true, description: "达人的昵称，问问题时就这样叫。" },
    { name: "followers", title: "粉丝数", type: "number", description: "达人现在有多少粉丝。" },
    { name: "email", title: "邮箱", type: "email", pii: "contact", description: "联系达人的邮箱，是个人信息，只显示打码后的值。" },
  ],
};

// ---- 假平台：「双 11」数据 + Shopify 新客（6 个，2 个复购） ----
const fake = await startFakePlatforms();
seedDouble11(fake);
// Meta 报表里同一批购买有几种统计口径；数据包默认取 omni_purchase（全渠道购买）
for (const i of fake.meta.insights) for (const v of [...(i.action_values ?? [])]) if (v.action_type === "purchase") i.action_values.push({ action_type: "omni_purchase", value: v.value });
const CUSTOMERS = Array.from({ length: 6 }, (_, i) => ({
  id: `gid://shopify/Customer/${900 + i}`,
  legacyResourceId: String(900 + i),
  createdAt: `2026-11-0${i + 2}T09:00:00Z`,
  numberOfOrders: i < 2 ? "2" : "1",
  amountSpent: { amount: i < 2 ? "398.00" : "199.00", currencyCode: "CNY" },
  defaultEmailAddress: { emailAddress: `buyer${i + 1}@example.com` },
}));
fake.shopify.customers.push(...CUSTOMERS);
CUSTOMERS.forEach((c, i) =>
  fake.shopify.orders.push({
    id: `gid://shopify/Order/${2000 + i}`,
    legacyResourceId: String(2000 + i),
    name: `#${2000 + i}`,
    createdAt: c.createdAt,
    email: c.defaultEmailAddress.emailAddress,
    test: false,
    currencyCode: "CNY",
    totalPriceSet: { shopMoney: { amount: "199.00" } },
    subtotalPriceSet: { shopMoney: { amount: "179.00" } },
    customer: { id: c.id },
    customerJourneySummary: { customerOrderIndex: 1 },
  }),
);
const SHOPIFY = fake.integrations().shopify;

// ---- 假模型：按会话里有哪些工具、用户说了什么决定下一步 ----
const bodies = [];
/** 假模型写的回答（会话里 Agent 的回复是用户内容，en 检查时不算漏翻） */
const modelTexts = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const jsonOf = (s) => {
  try {
    return JSON.parse(String(s).replace(/^\[step:[^\]]+\]\s*/, ""));
  } catch {
    return { raw: String(s).slice(0, 400) };
  }
};
const PLATFORM = { meta: "Meta", google_ads: "Google Ads" };
const fmt = (v) => String(Math.round(Number(v) * 100) / 100);
const pct = (v) => `${Math.round(Number(v) * 1000) / 10}%`;
/** apply_platform_pack 给的变更带 id / group（服务端算的），提交时只留变更本身 */
const bare = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => !["id", "group"].includes(k)));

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
    return r ? jsonOf(textOf(r)) : null;
  };
  const idOf = (name) => [...called].reverse().find((c) => c.function?.name === name)?.id;
  const call = (name, args) => ({ calls: [{ id: `c_${name}_${bodies.length}`, name, args }] });
  const say = (text) => ({ text });
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return say(/ROAS/.test(user) ? "双 11 各渠道 ROAS" : /接上|连好了/.test(user) ? "接上 Shopify 和营销活动清单" : "会话");

  // ======== 本体构建助手 ========
  if (tools.includes("list_sources")) {
    if (/还缺的数据接上/.test(user)) {
      if (!has("list_sources")) return call("list_sources", {});
      if (!has("load_skill")) return call("load_skill", { name: "integration-creator" });
      if (!has("save_integration")) {
        const { status: _s, ...def } = SHOPIFY.data;
        return call("save_integration", { name: "Shopify", ...def });
      }
      const r = resultOf("save_integration");
      if (!r?.saved) return say("没能建好 Shopify 集成：" + JSON.stringify(r).slice(0, 200));
      return say(
        "盘点了一下：Meta 已经接通；Shopify 还没有集成，所以「这批新客的复购怎么样？」「本月订单数和客单价是多少？」这些问题现在答不了。\n\n" +
          "我按 Shopify 的标准读动作（订单、客户、店铺信息）建好了集成「Shopify」，现在还是草稿。接下来两步要你来点：\n" +
          "1. 在上面的卡片上点「去连接」，填 Shopify 应用的 Client ID 和 Client Secret（凭据只在集成页面填，我看不到）；\n" +
          "2. 回到这里，在卡片上点「发布…」。\n\n都好了回我一句「连好了」，我接着把 Shopify 的订单和客户放进本体，再帮你导入营销活动清单。GA4 等你要看网站访问时再接，一句话就行。",
      );
    }
    if (/连好了/.test(user)) {
      if (!has("list_sources")) return call("list_sources", {});
      if (!has("test_integration")) {
        const shop = resultOf("list_sources")?.platforms?.find((p) => p.platform === "shopify");
        if (!shop?.ready) return say("Shopify 还没接好：" + JSON.stringify(shop?.problems ?? []).slice(0, 300));
        return call("test_integration", { id: shop.integration.id, action: "get_shop" });
      }
      if (!has("apply_platform_pack")) return call("apply_platform_pack", { platform: "shopify" });
      if (!has("save_ontology")) {
        const pack = resultOf("apply_platform_pack");
        if (!pack?.changes?.length) return say("Shopify 的数据包没给出变更：" + JSON.stringify(pack).slice(0, 300));
        return call("save_ontology", { summary: "接入 Shopify：订单、客户、店铺，以及订单数、客单价、新客复购率等指标", changes: pack.changes.map(bare) });
      }
      if (!has("list_import_files")) return call("list_import_files", {});
      const saved = resultOf("save_ontology");
      if (saved?.error || saved?.raw) return say("没能写进草稿：" + JSON.stringify(saved).slice(0, 300));
      return say(
        "Shopify 接通了，试调了一次，能取到店铺信息。\n\n" +
          "我把 Shopify 的订单、客户、店铺放进了公共本体的草稿，加了订单数、客单价、新客复购率这些指标。新加的指标算法要你过目：回到本体概览，点「先处理待处理」，没问题就「全部通过」，再「检查并发布」——审核和发布要你来点，我不能替你做。\n\n" +
          "还缺一样：团队自己维护的「营销活动」还没有数据，所以「双 11 各渠道 ROAS」现在答不了。请把营销活动清单（CSV 或 Excel，每行一个活动：编号、名称、起止日期、预算）拖进下面的输入框发给我，我来把每一列对应到营销活动的信息上。",
      );
    }
    if (/营销活动清单/.test(user)) {
      if (!has("list_import_files")) return call("list_import_files", {});
      const list = resultOf("list_import_files");
      const file = list?.attachments?.[0];
      const type = list?.types?.find((t) => /marketing_initiative$/.test(t.name));
      if (!file || !type) return say("没找到你上传的表格：" + JSON.stringify(list).slice(0, 300));
      if (!has("preview_import")) return call("preview_import", { file: file.id, type: type.name });
      const pv = resultOf("preview_import");
      if (!has("import_objects")) {
        if (!pv?.importArgs) return say("预览没成功：" + JSON.stringify(pv).slice(0, 300));
        return call("import_objects", pv.importArgs);
      }
      const done = resultOf("import_objects");
      if (done?.status !== "done") return say("导入没完成：" + JSON.stringify(done).slice(0, 300));
      return say(
        `导入好了：「营销活动」新增 ${done.counts?.create ?? 0} 个（双 11、618 年中大促、春季上新），没有出错的行。每一列我是这样对的：活动编号 → 活动编号，活动名称 → 活动名称，开始 / 结束日期 → 开始 / 结束日期，预算 → 预算，负责人 → 负责人。\n\n` +
          "现在营销活动的数据状态是「有数据」。还有两步就能问「双 11 各渠道 ROAS」：\n1. 在本体概览「管理 → 分组规则」里，把名称以「双11」开头的广告活动归进「双 11」；\n2. 还没有 Agent 用这套本体：在概览点「绑定到 Agent」，选上「投放分析」。",
      );
    }
    return say("好的。");
  }

  // ======== 绑定了本体的 Agent「投放分析」 ========
  if (/复购/.test(user)) {
    if (!has("compute_metric")) return call("compute_metric", { metric: "repeat_rate", period: PERIOD });
    if (!has("query_objects")) return call("query_objects", { type: "customer", period: PERIOD, select: ["customer_id", "created_at", "email", "orders_count", "amount_spent"], sort: "-orders_count", limit: 20 });
    const m = resultOf("compute_metric");
    const q = resultOf("query_objects");
    if (!has("show_card")) {
      if (m?.total?.value === undefined || m?.total?.value === null) return say("没算出来：" + JSON.stringify(m).slice(0, 300));
      const mid = idOf("compute_metric");
      const qid = idOf("query_objects");
      return {
        calls: [
          {
            id: `c_kpi_${bodies.length}`,
            name: "show_card",
            args: {
              type: "kpi",
              title: "双 11 期间的新客复购（Shopify 实时）",
              data: {
                items: [
                  { label: "新客复购率", value: { $ref: `${mid}#/total/value` }, unit: "percent" },
                  { label: "新客数", value: { $ref: `${mid}#/total/denominator` } },
                  { label: "复购客户数", value: { $ref: `${mid}#/total/numerator` } },
                ],
              },
            },
          },
          {
            id: `c_tbl_${bodies.length}`,
            name: "show_card",
            args: {
              type: "table",
              title: "这批新客（邮箱已打码）",
              data: {
                columns: [
                  { key: "id", label: "客户编号", type: "text" },
                  { key: "since", label: "首次下单", type: "text" },
                  { key: "orders", label: "累计订单数", type: "number" },
                  { key: "spent", label: "累计消费", type: "currency" },
                  { key: "email", label: "邮箱（打码）", type: "text" },
                ],
                rows: { $ref: `${qid}#/rows`, map: { id: "/customer_id", since: "/created_at", orders: "/orders_count", spent: "/amount_spent", email: "/email" } },
              },
            },
          },
        ],
      };
    }
    const row = m.total;
    const again = (q?.rows ?? []).filter((r) => Number(r.orders_count) >= 2).map((r) => r.customer_id);
    return say(
      `双 11 期间（11-01 ~ 11-11）Shopify 来了 ${row.denominator} 位新客，其中 ${row.numerator} 位已经下了第二单，新客复购率 ${pct(row.value)}（口径：期间里第一次出现、到现在下过至少 2 单的客户 ÷ 新客数）。` +
        `复购的是客户 ${again.join("、") || "（没取到）"}，下面的表里能看到每位新客的首次下单时间和累计消费；邮箱是个人信息，只显示打码后的值。数据是从 Shopify 实时查的，没有存副本。`,
    );
  }
  if (/ROAS/.test(user)) {
    if (!has("resolve_entity")) return call("resolve_entity", { text: "双 11" });
    const r = resultOf("resolve_entity");
    if (!r?.confident) return say("没能唯一确定「双 11」：" + JSON.stringify(r).slice(0, 200));
    const c = r.candidates[0];
    if (!has("query_objects")) return call("query_objects", { type: c.type, where: { name: c.title }, select: ["name", "start_date", "end_date"] });
    const q = resultOf("query_objects")?.rows?.[0];
    const from = String(q?.start_date ?? PERIOD.from).slice(0, 10);
    const to = String(q?.end_date ?? PERIOD.to).slice(0, 10);
    if (!has("compute_metric")) return call("compute_metric", { metric: "platform_roas", groupBy: ["platform"], filters: { marketing_initiative: c._oid }, period: { from, to } });
    const m = resultOf("compute_metric");
    const mid = idOf("compute_metric");
    if (!has("show_card")) {
      if (!m?.rows) return say("没算出来：" + JSON.stringify(m).slice(0, 300));
      return call("show_card", {
        type: "kpi",
        title: "双 11 各渠道 ROAS（平台口径）",
        data: { items: m.rows.map((row, k) => ({ label: `${PLATFORM[row.group.platform] ?? row.group.platform} ROAS（平台口径）`, value: { $ref: `${mid}#/rows/${k}/value` } })) },
      });
    }
    return say(
      `选的是营销活动「双 11」（${from} ~ ${to}）。这段时间的 ROAS（平台口径 v${m.metric?.version ?? 1}）：${m.rows.map((row) => `${PLATFORM[row.group.platform] ?? row.group.platform} ${fmt(row.value)}`).join("，")}。` +
        "算的是归进双 11 的广告活动（按分组规则，名称以「双11」开头的那些）。现在只接了 Meta 一个广告平台，所以只有 Meta 一行；接上 Google Ads 后会多一行。平台口径是各平台自报的转化价值除以花费，只做参考。",
    );
  }
  return say("好的。");
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    let step;
    try {
      step = decide(j);
    } catch (e) {
      step = { text: "假模型出错：" + e.message };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else {
      modelTexts.push(step.text);
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---- Kumi：准备（所有者、模型连接、Agent「投放分析」），再起生产构建的服务 ----
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-journey-"));
const EMAIL = "owner@example.com";
const PASSWORD = "journey-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const lastLine = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !lastLine.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-2000));
const setup = JSON.parse(lastLine);

const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1280x640", width: 1280, height: 640 },
  { name: "420", width: 420, height: 860 },
];
const errors = [];
const notes = [];
/** 每一步：用户点了几下、要做几个决定（汇报「第一次使用要几步」） */
const journeyLog = [];
let shots = 0;
let checks = 0;
let browser;
let stopped = false;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  let LANG = "zh";
  let current = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${current}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console ${current}] ${m.text().split("\n")[0]}`));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const ok = async (method, path, body) => {
    const r = await api(method, path, body);
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body;
  };
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  /** 整页长图（概览这类长页面：把视口拉高到 2400 截一张，看信息层级） */
  const tall = async (name, width = 1280) => {
    await page.setViewportSize({ width, height: 2400 });
    await page.waitForTimeout(400);
    await shot(`${name}-整页-${width}`);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(200);
  };
  const step = async (name, fn) => {
    if (stopped) return;
    current = `${LANG} ${name}`;
    try {
      await fn();
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${String(e.message).split("\n")[0]}（${page.url().split("#")[1] ?? ""}）`);
      await shot(name.split(" ")[0] + "-失败").catch(() => {});
      if (process.env.WALK_FAIL_FAST) throw e;
    }
    if (UNTIL && name.startsWith(UNTIL + " ")) stopped = true;
  };
  /** 主路径的一步：clicks = 这一步用户点了几下（含输入后回车），decisions = 要做几个决定 */
  const journey = async (name, cost, fn) => {
    journeyLog.push({ name, ...cost });
    await step(name, fn);
  };

  /** 非会话页的几何：不横向溢出；按钮整个在视口里；对话框 / 抽屉在视口里；标题不截断；提示不压住对话框里的按钮；文字不重叠 */
  const geom = async (label) => {
    checks++;
    const r = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const out = [];
      if (document.scrollingElement.scrollWidth > vw + 1) out.push(`页面横向滚动 ${document.scrollingElement.scrollWidth}/${vw}`);
      for (const el of document.querySelectorAll(".overflow-y-auto")) {
        const cs = getComputedStyle(el);
        if (cs.overflowX !== "hidden" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && !el.closest("[data-ontology-object-table]")) out.push(`滚动容器横向溢出 ${el.scrollWidth}/${el.clientWidth} ${String(el.className).slice(0, 60)}`);
      }
      const layers = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
      const layer = layers.at(-1);
      const scope = layer ?? document;
      for (const b of scope.querySelectorAll("button, a[href]")) {
        const rect = b.getBoundingClientRect();
        if (!rect.width || !rect.height || getComputedStyle(b).visibility === "hidden") continue;
        if (b.closest('[data-slot="tabs-list"], .overflow-x-auto, .overflow-auto, [data-ontology-graph]')) continue;
        // 放在能横向滚动的一行里（筛选条、按钮条）：滑一下就到，不算出界
        let sc = b.parentElement;
        while (sc && !["auto", "scroll"].includes(getComputedStyle(sc).overflowX)) sc = sc.parentElement;
        if (sc && sc !== document.scrollingElement && sc !== document.body) continue;
        if (rect.right > vw + 1 || rect.left < -1) out.push(`按钮出界「${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 20)}」 ${Math.round(rect.left)}–${Math.round(rect.right)}`);
        if (layer && (rect.bottom > vh + 1 || rect.top < -1) && !b.closest('[data-slot="dialog-body"]') && !b.closest(".overflow-y-auto")) out.push(`对话框按钮在视口外「${(b.textContent || "").trim().slice(0, 20)}」`);
      }
      for (const l of layers) {
        const rr = l.getBoundingClientRect();
        if (rr.right > vw + 1 || rr.left < -1 || rr.bottom > vh + 1 || rr.top < -1) out.push(`对话框 / 抽屉出界 ${Math.round(rr.left)},${Math.round(rr.top)}–${Math.round(rr.right)},${Math.round(rr.bottom)}`);
      }
      for (const h of document.querySelectorAll("h1, h2, h3")) {
        const rect = h.getBoundingClientRect();
        if (rect.width && h.scrollWidth > h.clientWidth + 1 && !h.title) out.push(`标题被截断「${h.textContent.slice(0, 20)}」`);
      }
      // 同一行里的文字与状态、按钮不能叠在一起（数据接入清单 420 宽英文的「Connect Meta」与「No integration」）
      for (const row of document.querySelectorAll("[data-ontology-access], [data-ontology-manage-row], [data-ontology-hero-actions]")) {
        // 只看块级的（标题、状态标签、按钮）；句子里夹着的行内名字跨行时外框会和别的字叠，不算
        const parts = [...row.querySelectorAll("span, button, h3")]
          .filter((e) => (e.children.length === 0 || e.tagName === "BUTTON") && getComputedStyle(e).display !== "inline" && !e.closest("p, li > span, [data-ontology-drift-group]"))
          .map((e) => ({ e, r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width && x.r.height);
        for (let i = 0; i < parts.length; i++)
          for (let k = i + 1; k < parts.length; k++) {
            const a = parts[i];
            const b = parts[k];
            if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
            const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
            const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
            if (ix > 2 && iy > 2) out.push(`文字重叠「${a.e.textContent.trim().slice(0, 16)}」与「${b.e.textContent.trim().slice(0, 16)}」`);
          }
      }
      const toasts = [...document.querySelectorAll('[data-sonner-toast][data-visible="true"]:not([data-removed="true"])')].map((x) => x.getBoundingClientRect()).filter((x) => x.width && x.height);
      if (toasts.length)
        for (const l of layers)
          for (const c of l.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="combobox"]')) {
            const r = c.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            const top = document.elementsFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2).find((e) => !e.closest("[data-sonner-toaster]"));
            if (top && top !== c && !c.contains(top)) continue;
            if (toasts.some((x) => x.left < r.right && r.left < x.right && x.top < r.bottom && r.top < x.bottom)) out.push(`提示压住了按钮「${(c.textContent || c.getAttribute("aria-label") || "").trim().slice(0, 20)}」`);
          }
      const g = document.querySelector("[data-ontology-graph]");
      if (g && !layer) {
        const gr = g.getBoundingClientRect();
        if (gr.height < 240) out.push(`关系图太矮 ${Math.round(gr.height)}`);
        if (gr.right > vw + 1 || gr.left < -1) out.push(`关系图横向出界`);
      }
      return [...new Set(out)];
    });
    for (const x of r) errors.push(`[几何 ${LANG} ${label}] ${x}`);
    await langCheck(label);
  };
  // 用户自己的内容（名字、会话标题、提问、本体作者写的标题、上传文件名）：不算界面漏翻
  /** 中文工作空间里起的名字（本体里的类型、属性、指标标题，会话标题，内置助手名）：英文界面照样显示，算用户内容 */
  const named = [];
  const collectNames = async () => {
    const core = (await ok("GET", "/ontology/core")).data.published;
    for (const ty of core.types) named.push(ty.title, ...ty.properties.map((p) => p.title));
    for (const m of core.metrics) if (m.title) named.push(m.title);
    for (const m of core.measures) if (m.title) named.push(m.title);
    for (const s of (await ok("GET", "/bootstrap")).sessions ?? []) if (s.title) named.push(s.title, s.title.slice(0, 8));
    for (const m of core.metrics) if (m.description) named.push(m.description);
    named.push("双 11 期间的新客复购（Shopify 实时）", "这批新客（邮箱已打码）", "双 11 各渠道 ROAS（平台口径）", "接上 Shopify 和营销活动清单");
    named.push("营销数据助手", "本体构建助手", "接上 Shopify…", "接上 Shopify", "连好了，也发布了", "营销活动清单在这里");
  };
  const userText = () =>
    [...modelTexts, ...named.filter(Boolean), "所有者的工作空间", "双 11 各渠道 ROAS（平台口径）", "这批新客的复购怎么样？", "双 11 各渠道 ROAS", "接上 Shopify 和营销活动清单", "营销活动清单.csv", "达人名单.csv", "投放分析", "所有者", "公共本体", "营销活动", "双 11", "达人", "投", "所"].sort((a, b) => b.length - a.length);
  const langCheck = async (label) => {
    if (LANG === "en") {
      const han = await page.evaluate((USER_TEXT) => {
        const strip = (s) => USER_TEXT.reduce((acc, u) => acc.split(u).join(""), s);
        const out = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          // 模型写的回答与卡片内容（.prose-chat、data-content）是用户内容
          if (!el || el.closest("[data-user-content], script, style, textarea, code, [data-sonner-toaster], .prose-chat, [data-content]") || !el.getClientRects().length) continue;
          if (/[一-鿿]/.test(strip(n.textContent))) out.push(n.textContent.trim().slice(0, 40));
        }
        for (const el of document.querySelectorAll("[placeholder],[aria-label],[title]"))
          for (const a of ["placeholder", "aria-label", "title"]) {
            const v = el.getAttribute(a);
            if (v && /[一-鿿]/.test(strip(v)) && !el.closest("[data-user-content]") && el.getClientRects().length) out.push(`${a}=${v.slice(0, 30)}`);
          }
        return [...new Set(out)].slice(0, 6);
      }, userText());
      for (const x of han) errors.push(`[英文里有汉字 ${label}] ${x}`);
    }
    if (LANG === "ja") {
      const loose = await page.evaluate(() => {
        const found = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          // 卡片与回答的内容区（data-content、.prose-chat）按设计 C-06 恢复普通断行，不查
          if (!el || !el.getClientRects().length || !/[ぁ-ヿ]/.test(n.textContent) || el.closest("[data-user-content], [data-sonner-toaster], [data-content], .prose-chat")) continue;
          const wb = getComputedStyle(el).wordBreak;
          if (wb !== "auto-phrase" && wb !== "break-all") found.push(`${el.tagName.toLowerCase()}「${n.textContent.trim().slice(0, 20)}」word-break=${wb}`);
        }
        return [...new Set(found)].slice(0, 4);
      });
      for (const x of loose) errors.push(`[日文没按词组断行 ${label}] ${x}`);
    }
  };
  const allViewports = async (name, prepare) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (prepare) await prepare(v);
      await geom(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
  };
  const convoViewports = async (name, prepare) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (prepare) await prepare(v);
      checks++;
      for (const b of await page.evaluate(geometry)) errors.push(`[会话几何 ${LANG} ${name} ${v.name}] ${b}`);
      await langCheck(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
  };
  /** 主行动区：现在能不能用的一句、主按钮是哪一个 */
  const hero = async () => {
    const h = page.locator("[data-ontology-hero]");
    await h.waitFor({ timeout: 15000 });
    await page.waitForTimeout(600);
    const action = await h.locator("[data-ontology-hero-action]").getAttribute("data-ontology-hero-action").catch(() => null);
    const readiness = await h.locator("[data-ontology-readiness]").innerText().catch(() => "");
    const text = await h.innerText();
    const primaries = await h.locator("[data-hero-primary]").count();
    return { action, readiness, text, primaries };
  };
  const waitIdle = async (sid, ms = 60000) => {
    for (let i = 0; i < ms / 200; i++) {
      const s = await api("GET", `/sessions/${sid}`);
      const runs = s.body?.runs ?? [];
      const busy = runs.some((r) => ["running", "queued"].includes(r.status)) || s.body?.session?.status === "running";
      if (!busy) return;
      await page.waitForTimeout(200);
    }
  };
  const sessionIdFromUrl = () => page.url().split("#/c/")[1]?.split(/[/?]/)[0] ?? "";
  const send = async (text) => {
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    await box.fill(text);
    await page.keyboard.press("Enter");
  };
  const lastApproval = () => page.locator("[data-approval]").last();

  // ---- 登录；工作空间里只接了 Meta（集成构建助手早先建好的，走查用接口代替） ----
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  const integ = fake.integrations();
  await ok("POST", "/resources", { kind: "integration", name: integ.meta.name, data: integ.meta.data, secret: integ.meta.secret });

  // =========================== 主路径 ===========================
  await journey("J1 侧栏进入本体：空状态，主按钮「用营销起步模板开始」", { clicks: 1, decisions: 0 }, async () => {
    await page.goto(base + "/#/");
    await page.reload();
    await page.getByRole("button", { name: "本体", exact: true }).first().click();
    await page.waitForURL(/#\/ontology$/, { timeout: 10000 });
    await page.getByText("还没有本体").first().waitFor({ timeout: 10000 });
    const names = (await page.locator("main button:visible").allInnerTexts()).map((x) => x.trim());
    if (names.join("|") !== "用营销起步模板开始|让本体构建助手搭建") errors.push(`[J1] 空状态的按钮不对：${names.join(" | ")}`);
    await allViewports("J01-总览-空状态");
  });

  const templateDialog = page.locator("[data-ontology-template-dialog]");
  const platformRow = (p) => templateDialog.locator(`[data-ontology-template-platform="${p}"]`);
  await journey("J2 模板对话框：DTC，Meta 已接通、从账号里选广告账户；其余三个没有集成", { clicks: 2, decisions: 2 }, async () => {
    await page.locator("[data-ontology-start]").click();
    await templateDialog.waitFor({ timeout: 10000 });
    await platformRow("meta").waitFor({ timeout: 10000 });
    for (const p of ["google_ads", "shopify", "ga4"]) {
      const st = await platformRow(p).getAttribute("data-ontology-template-status");
      if (st !== "missing_integration") errors.push(`[J2] ${p} 应是没有集成，实际 ${st}`);
    }
    await platformRow("meta").locator('[data-ontology-setting-pick="meta_account_id"]').click();
    await platformRow("meta").locator('[data-ontology-setting-options="meta_account_id"]').waitFor({ timeout: 15000 });
    await page.waitForTimeout(300);
    if ((await platformRow("meta").getAttribute("data-ontology-template-status")) !== "ready") errors.push("[J2] 选好广告账户后 Meta 应是已接通");
    const summary = await templateDialog.locator("[data-ontology-template-summary]").innerText();
    notes.push(`模板对话框摘要：${summary.replace(/\s+/g, " ")}`);
    await allViewports("J02-模板对话框-只接了Meta");
  });

  await journey("J3 起步：跳到公共本体页，概览的主行动区只有一个主按钮「检查并发布」", { clicks: 1, decisions: 0 }, async () => {
    await templateDialog.locator("[data-ontology-template-start]").click();
    await page.waitForURL(/#\/ontology\/core/, { timeout: 20000 });
    const h = await hero();
    notes.push(`起步后：${h.readiness}`);
    if (h.action !== "publish") errors.push(`[J3] 主按钮应是检查并发布，实际 ${h.action}`);
    if (h.primaries !== 1) errors.push(`[J3] 主行动区应只有一个主按钮，实际 ${h.primaries}`);
    if (!/还没发布，Agent 还用不了。/.test(h.readiness)) errors.push(`[J3] 没写现在能不能用：${h.readiness}`);
    if (!(await page.locator("[data-ontology-next-assistant]").count())) errors.push("[J3] 没有次要按钮「交给构建助手继续」");
    if (await page.locator("[data-ontology-assistant]").count()) errors.push("[J3] 页头的「让助手完善」和主行动区的「交给构建助手继续」重复了");
    // 第一次起草全是新增：「还没发布」默认收起成一句摘要
    if (await page.locator("[data-ontology-unpublished] [data-ontology-diff], [data-ontology-unpublished] ul").count()) errors.push("[J3] 第一次起草的差异应默认收起");
    // 第一屏（1280×800）看得到摘要、现在能不能用、主按钮
    const above = await page.evaluate(() => {
      const b = document.querySelector("[data-ontology-next-publish]")?.getBoundingClientRect();
      return b ? b.bottom <= window.innerHeight : false;
    });
    if (!above) errors.push("[J3] 1280×800 第一屏看不到主按钮");
    await allViewports("J03-公共本体-起步后-概览");
    await tall("J03-公共本体-起步后-概览");
    await tall("J03-公共本体-起步后-概览", 420);
  });

  await journey("J4 检查并发布：基准问题能回答（另有几道接入 Shopify / GA4 后可答），发布 v1", { clicks: 2, decisions: 1 }, async () => {
    await page.locator("[data-ontology-next-publish]").click();
    await page.locator("[data-ontology-publish-headline]").waitFor({ timeout: 15000 });
    const dlg = await page.locator('[role="dialog"]').innerText();
    const line = dlg.split("\n").find((l) => l.startsWith("基准问题")) ?? "";
    notes.push(`发布确认：${line}`);
    if (!/基准问题：已接入的平台上 \d+ \/ \d+ 道能回答/.test(line) || !/接入 Shopify 后可答/.test(line)) errors.push(`[J4] 发布确认没写可答率与接入 Shopify 后可答：${line}`);
    await allViewports("J04-发布确认");
    await page.locator("[data-ontology-publish-confirm]").click();
    await page.getByText("已发布 v1").first().waitFor({ timeout: 15000 });
  });

  await journey("J5 发布后：主按钮「去接数据」，写清还缺 Shopify 与「营销活动」；数据接入清单列出能多回答的题", { clicks: 0, decisions: 0 }, async () => {
    await page.waitForTimeout(800);
    const h = await hero();
    notes.push(`发布后：${h.readiness}`);
    if (h.action !== "connect") errors.push(`[J5] 主按钮应是去接数据，实际 ${h.action}`);
    if (!/v1 已发布，还没有 Agent 在用/.test(h.readiness)) errors.push(`[J5] 现在能不能用写得不对：${h.readiness}`);
    if (!/还缺 .*Shopify.*「营销活动」/.test(h.text)) errors.push(`[J5] 没写还缺什么：${h.text.replace(/\s+/g, " ").slice(0, 300)}`);
    if (/双 11 各渠道 ROAS/.test(await page.locator("[data-ontology-questions]").innerText().catch(() => ""))) errors.push("[J5] 营销活动还没数据，「可以这样问」里不该有双 11 的问题");
    const shop = page.locator('[data-ontology-access="platform:shopify"]');
    await shop.waitFor({ timeout: 10000 });
    const st = await shop.innerText();
    if (!/接入 Shopify 后可以回答/.test(st) || !/复购/.test(st)) errors.push(`[J5] 清单里接 Shopify 一项不对：${st.replace(/\s+/g, " ")}`);
    if (!(await page.locator('[data-ontology-access="upload:marketing_initiative"]').count())) errors.push("[J5] 清单里没有上传营销活动");
    await allViewports("J05-公共本体-已发布-去接数据");
    await tall("J05-公共本体-已发布-去接数据");
  });

  let buildSid = "";
  await journey("J6 「去接数据」→ 本体构建助手：同一个对话里加载集成构建，建 Shopify 集成的确认卡", { clicks: 3, decisions: 1 }, async () => {
    await page.locator("[data-ontology-next-connect]").click();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    const prefill = await box.inputValue();
    notes.push(`去接数据的预填：${prefill}`);
    named.push(prefill);
    if (!/接入 Shopify/.test(prefill) || !/上传「营销活动」/.test(prefill)) errors.push(`[J6] 预填没写缺什么：${prefill}`);
    // 发给的是本体构建助手（第一次用时刚建好，首页要等它出现在列表里再选上）
    await page.getByText("本体构建助手", { exact: true }).first().waitFor({ timeout: 10000 });
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    buildSid = sessionIdFromUrl();
    const approval = lastApproval();
    await approval.waitFor({ timeout: 60000 });
    const text = await approval.innerText();
    if (!/Shopify/.test(text)) errors.push(`[J6] 确认卡里没有 Shopify：${text.slice(0, 200)}`);
    const transcript = await page.locator("[data-transcript]").innerText();
    if (!/盘点数据来源|盘点了/.test(transcript)) errors.push("[J6] 没有盘点数据来源的步骤");
    if (!/integration-creator|集成构建|加载技能/.test(transcript)) errors.push("[J6] 没有在同一个对话里加载集成构建");
    await convoViewports("J06-构建会话-建集成确认卡", async () => approval.scrollIntoViewIfNeeded());
    await approval.getByRole("button", { name: "允许执行" }).click();
    await page.getByText("都好了回我一句「连好了」", { exact: false }).first().waitFor({ timeout: 60000 });
    await convoViewports("J06b-构建会话-集成卡-去连接", async () => page.getByRole("button", { name: "去连接" }).last().scrollIntoViewIfNeeded());
  });

  await journey("J7 集成卡「去连接」→ 填 Client ID / Secret → 回到会话，卡片上「发布…」", { clicks: 6, decisions: 0 }, async () => {
    await page.getByRole("button", { name: "去连接" }).last().click();
    await page.waitForURL(/#\/connections\/integrations\?id=/, { timeout: 15000 });
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("button", { name: "保存并连接" }).waitFor({ timeout: 15000 });
    await allViewports("J07-集成详情-去连接");
    const idBox = dlg.getByLabel("Client ID");
    if (!(await idBox.inputValue().catch(() => ""))) await idBox.fill("shop-client-id");
    await dlg.getByLabel("Client Secret").fill("shpss_fake-secret-1");
    await dlg.getByRole("button", { name: "保存并连接" }).click();
    await dlg.getByText("已连接", { exact: true }).first().waitFor({ timeout: 15000 });
    await page.goBack();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    const publish = page.getByRole("button", { name: "发布…" }).last();
    await publish.waitFor({ timeout: 15000 });
    await publish.click();
    const pd = page.getByRole("dialog").or(page.getByRole("alertdialog")).last();
    await pd.waitFor({ timeout: 10000 });
    await allViewports("J07b-会话-发布集成");
    await pd.getByRole("button", { name: /^发布$/ }).click();
    await pd.waitFor({ state: "detached", timeout: 15000 });
    const shopify = (await ok("GET", "/bootstrap")).resources.find((r) => r.kind === "integration" && r.name === "Shopify");
    if (shopify?.data?.status !== "ready") errors.push(`[J7] Shopify 集成没发布：${shopify?.data?.status}`);
  });

  await journey("J8 「连好了」→ 试调、套 Shopify 数据包 →「本体变更」确认卡 → 写进草稿；助手请你上传营销活动清单", { clicks: 2, decisions: 1 }, async () => {
    await send("连好了，也发布了");
    const approval = lastApproval();
    await page.locator("[data-approval] [data-ontology-changes]").last().waitFor({ timeout: 60000 });
    const text = await approval.innerText();
    notes.push(`本体变更确认卡：${text.replace(/\s+/g, " ").slice(0, 200)}`);
    for (const want of ["订单", "客户", "新客复购率", "必须评审"]) if (!text.includes(want)) errors.push(`[J8] 确认卡里没有「${want}」`);
    await convoViewports("J08-构建会话-本体变更确认卡", async () => approval.scrollIntoViewIfNeeded());
    await approval.getByRole("button", { name: "允许执行" }).click();
    await page.getByText("请把营销活动清单", { exact: false }).first().waitFor({ timeout: 60000 });
    await convoViewports("J08b-构建会话-请上传营销活动清单", async () => page.getByText("请把营销活动清单", { exact: false }).first().scrollIntoViewIfNeeded());
    const core = (await ok("GET", "/ontology/core")).data;
    if (!core.draft.types.some((x) => x.name === "order")) errors.push("[J8] 草稿里没有订单");
  });

  await journey("J9 概览：「待处理」全部通过 → 检查并发布 v2", { clicks: 5, decisions: 1 }, async () => {
    await page.getByRole("button", { name: "本体", exact: true }).first().click();
    await page.locator("[data-ontology-core-card]").click();
    await page.waitForURL(/#\/ontology\/core/, { timeout: 10000 });
    const h = await hero();
    notes.push(`助手写进草稿后：${h.readiness} · 主按钮 ${h.action}`);
    if (h.action !== "review") errors.push(`[J9] 助手提的修改还没通过时主按钮应是先处理待处理，实际 ${h.action}`);
    if (!/现在能回答 \d+ 道，发布后能回答 \d+ 道/.test(h.readiness)) errors.push(`[J9] 没写现在 / 发布后能回答几道：${h.readiness}`);
    if (/复购/.test(await page.locator("[data-ontology-questions]").innerText().catch(() => ""))) errors.push("[J9] Shopify 还没发布，「可以这样问」里不该有复购的题");
    const pending = page.locator("[data-ontology-changes-pending]");
    await pending.waitFor({ timeout: 10000 });
    await allViewports("J09-概览-待处理");
    await tall("J09-概览-待处理");
    await pending.locator("[data-ontology-approve-all]").click();
    await page.getByRole("alertdialog").getByRole("button", { name: /通过/ }).last().click();
    await pending.waitFor({ state: "detached", timeout: 15000 });
    if ((await hero()).action !== "publish") errors.push("[J9] 全部通过后主按钮应变回检查并发布");
    await page.locator("[data-ontology-next-publish]").click();
    await page.locator("[data-ontology-publish-headline]").waitFor({ timeout: 15000 });
    // 新加的指标进了评审（P1 E2）：后台比较变更前后，比完前发布按钮写「正在做前后对比（约 N 分钟）」并等着；
    // 打开发布对话框就跳过 60 秒防抖立即开始，比完自动刷新——用户什么都不用点（不加步数、不加点击）
    const confirm = page.locator("[data-ontology-publish-confirm]");
    const waiting = await confirm.innerText();
    const t0 = Date.now();
    if (await confirm.isDisabled()) {
      if (!/正在做前后对比/.test(waiting)) errors.push(`[J9] 发布按钮不可点却没写正在比较：${waiting}`);
      await page.locator("[data-ontology-publish-confirm]:not([disabled])").waitFor({ timeout: 300_000 });
    }
    notes.push(`发布 v2 前等前后对比：${Math.round((Date.now() - t0) / 1000)} 秒（按钮：${waiting}）`);
    notes.push(`发布 v2 的前后对比：${await page.locator("[data-ontology-compare]").first().innerText().catch(() => "")}`);
    await allViewports("J09b-发布确认-v2");
    await confirm.click();
    await page.getByText("已发布 v2").first().waitFor({ timeout: 15000 });
  });

  await journey("J10 回到构建会话上传营销活动清单 → 预览 → 导入确认卡 → 导入；数据状态「有数据」", { clicks: 4, decisions: 1 }, async () => {
    await page.goto(base + `/#/c/${buildSid}`);
    await page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
    await page.locator('input[type="file"]').first().setInputFiles(CAMPAIGNS);
    for (let i = 0; i < 100; i++) {
      const st = await page.locator('[data-composer-chip="attachment"]').first().getAttribute("data-attachment-status").catch(() => null);
      if (st === "done") break;
      await page.waitForTimeout(150);
    }
    await send("营销活动清单在这里");
    const approval = lastApproval();
    await page.locator("[data-approval]").filter({ hasText: "营销活动" }).last().waitFor({ timeout: 60000 });
    const text = await approval.innerText();
    notes.push(`导入确认卡：${text.replace(/\s+/g, " ").slice(0, 220)}`);
    if (!/新增 3|3 行|3 个/.test(text)) errors.push(`[J10] 导入确认卡没写计数：${text.slice(0, 300)}`);
    if (!/活动名称/.test(text)) errors.push("[J10] 导入确认卡没写列和属性的对应关系");
    await convoViewports("J10-构建会话-导入确认卡", async () => approval.scrollIntoViewIfNeeded());
    await approval.getByRole("button", { name: "允许执行" }).click();
    await page.getByText("导入好了", { exact: false }).first().waitFor({ timeout: 60000 });
    await convoViewports("J10b-构建会话-导入完成", async () => page.getByText("导入好了", { exact: false }).first().scrollIntoViewIfNeeded());
    const rows = await ok("GET", "/ontology/objects/marketing_initiative?limit=10");
    const n = (rows.rows ?? rows.objects ?? []).length;
    if (n !== 3) errors.push(`[J10] 营销活动应有 3 个，实际 ${n}`);
    await page.goto(base + "/#/ontology/core?tab=types");
    await page.locator('[data-ontology-type="marketing_initiative"] [data-ontology-data-status="has_data"]').waitFor({ timeout: 15000 });
    await allViewports("J10c-类型-营销活动有数据");
  });

  await journey("J10d 概览「管理 → 分组规则」：名称以「双11」开头的广告活动归进「双 11」→ 预览 → 确认 → 发布", { clicks: 7, decisions: 1 }, async () => {
    await page.locator('[data-ontology-tab="overview"]').click();
    await page.locator("[data-ontology-grouping-new]").click();
    const dlg = page.locator("[data-ontology-grouping-dialog]");
    await dlg.waitFor({ timeout: 10000 });
    const target = dlg.locator("[data-ontology-grouping-target]");
    if (!/双 11/.test(await target.innerText())) {
      await target.click();
      await page.getByRole("option", { name: "双 11" }).click();
    }
    await dlg.locator("[data-ontology-grouping-value]").fill("双11");
    await dlg.locator("[data-ontology-grouping-sentence]").waitFor();
    await dlg.locator("[data-ontology-grouping-preview-run]").click();
    await dlg.locator("[data-ontology-grouping-preview]").waitFor({ timeout: 30000 });
    const pv = await dlg.locator("[data-ontology-grouping-preview]").innerText();
    notes.push(`分组规则预览：${pv.replace(/\s+/g, " ").slice(0, 120)}`);
    if (!/会关联 8 个/.test(pv)) errors.push(`[J10d] 预览不对：${pv.slice(0, 200)}`);
    await allViewports("J10d-分组规则-预览");
    await dlg.locator("[data-ontology-grouping-confirm]").click();
    await dlg.waitFor({ state: "detached", timeout: 30000 });
    const h = await hero();
    if (h.action !== "publish") errors.push(`[J10d] 规则进草稿后主按钮应是检查并发布，实际 ${h.action}`);
    await page.locator("[data-ontology-next-publish]").click();
    await page.locator("[data-ontology-publish-confirm]").click();
    await page.getByText("已发布 v3").first().waitFor({ timeout: 15000 });
  });

  await journey("J11 概览：主按钮「绑定到 Agent」→ 选择框里勾「投放分析」、再新建一个用这套本体回答的 Agent → 绑定，主按钮变成「去问问题」", { clicks: 4, decisions: 1 }, async () => {
    await page.locator('[data-ontology-tab="overview"]').click();
    const h = await hero();
    notes.push(`导入后：${h.readiness} · 主按钮 ${h.action}`);
    if (!["bind", "connect"].includes(h.action)) errors.push(`[J11] 主按钮应是绑定到 Agent 或去接数据，实际 ${h.action}`);
    if (await page.locator('[data-ontology-access="upload:marketing_initiative"]').count()) errors.push("[J11] 导入后清单里还有上传营销活动");
    if (!/双 11 各渠道 ROAS/.test(await page.locator("[data-ontology-questions]").innerText().catch(() => ""))) errors.push("[J11] 导入后「可以这样问」应有双 11 的问题");
    await allViewports("J11-概览-导入后");
    // 就地绑定：不跳 Agent 编辑页
    await page.locator("[data-ontology-next-bind]").click();
    const dlg = page.locator("[data-ontology-bind-dialog]");
    await dlg.waitFor({ timeout: 10000 });
    await dlg.getByText("投放分析", { exact: true }).waitFor({ timeout: 10000 });
    if (await dlg.getByText("本体构建助手", { exact: true }).count()) errors.push("[J11] 内置构建助手不该出现在绑定列表里");
    await dlg.getByText("投放分析", { exact: true }).click();
    await dlg.locator("[data-ontology-bind-new] [role=checkbox]").click();
    // 勾上新建后能改名字，默认「营销数据助手」（走查 8）
    const nameBox = dlg.locator("[data-ontology-bind-name]");
    await nameBox.waitFor({ timeout: 10000 });
    if ((await nameBox.inputValue()) !== "营销数据助手") errors.push(`[J11] 新建的默认名称应是营销数据助手：${await nameBox.inputValue()}`);
    await allViewports("J11a-绑定到Agent-选择框");
    if (!/绑定到 2 个 Agent/.test(await dlg.locator("[data-ontology-bind-confirm]").innerText())) errors.push("[J11] 确认按钮没写绑定到 2 个 Agent");
    await dlg.locator("[data-ontology-bind-confirm]").click();
    await dlg.waitFor({ state: "detached", timeout: 15000 });
    if (!page.url().includes("#/ontology/core")) errors.push(`[J11] 绑定后应留在本体概览：${page.url()}`);
    const after = await hero();
    if (after.action !== "ask") errors.push(`[J11] 绑定后主按钮应是去问问题，实际 ${after.action}`);
    const agents = (await ok("GET", "/bootstrap")).resources.filter((r) => r.kind === "agent");
    const analyst = await ok("GET", `/resources/${setup.analystId}`);
    if (!analyst.data?.ontology?.ids?.length) errors.push("[J11] 投放分析没绑上本体");
    const fresh = agents.find((r) => r.name === "营销数据助手");
    if (!fresh) errors.push("[J11] 没有新建「营销数据助手」");
    else {
      const full = await ok("GET", `/resources/${fresh.id}`);
      if (!full.data?.ontology?.ids?.length || full.data?.avatar?.value !== "chart-column" || !(full.data?.starters ?? []).length) errors.push(`[J11] 新建的 Agent 默认值不对：${JSON.stringify({ o: full.data?.ontology, a: full.data?.avatar, s: full.data?.starters })}`);
    }
  });

  let askSid = "";
  await journey("J12 概览主按钮「去问问题」→ 预填「双 11 各渠道 ROAS（平台口径）」→ 带来源的卡片", { clicks: 3, decisions: 0 }, async () => {
    await page.getByRole("button", { name: "本体", exact: true }).first().click();
    await page.locator("[data-ontology-core-card]").click();
    const h = await hero();
    if (h.action !== "ask") errors.push(`[J12] 绑定后主按钮应是去问问题，实际 ${h.action}`);
    if (!/2 个 Agent 在用/.test(h.readiness)) errors.push(`[J12] 没写有 Agent 在用：${h.readiness}`);
    await allViewports("J12-概览-去问问题");
    await page.locator("[data-ontology-next-ask]").click();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    const q = await box.inputValue();
    if (q !== "双 11 各渠道 ROAS（平台口径）") errors.push(`[J12] 预填的问题不对：${q}`);
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    askSid = sessionIdFromUrl();
    await page.getByText("选的是营销活动「双 11」", { exact: false }).first().waitFor({ timeout: 60000 });
    const card = page.locator("[data-card]").first();
    await card.waitFor({ timeout: 15000 });
    if (await card.getByText("这些数字没有找到出处").count()) errors.push("[J12] 卡片降级为文字（数字没核对上）");
    const src = await card.locator("[data-card-source]").first().innerText();
    notes.push(`ROAS 卡片来源：${src}`);
    if (!/ROAS（平台口径） · 平台口径 v\d · 实时 · 只含 Meta/.test(src)) errors.push(`[J12] 来源没写口径：${src}`);
    // 只接了 Meta、双 11 按分组规则归进了 8 个 Meta 广告活动：11,880 ÷ 3,960 = 3
    if (!/Meta 3[。，]/.test(modelTexts.at(-1) ?? "")) errors.push(`[J12] ROAS 不对：${modelTexts.at(-1)}`);
    await convoViewports("J12b-会话-ROAS卡片", async () => card.scrollIntoViewIfNeeded());
  });

  await journey("J13 同一个会话问「这批新客的复购怎么样？」→ Shopify 实时数据，邮箱打码", { clicks: 1, decisions: 0 }, async () => {
    await send("这批新客的复购怎么样？");
    await page.getByText("新客复购率", { exact: false }).last().waitFor({ timeout: 60000 });
    await page.getByText("没有存副本", { exact: false }).last().waitFor({ timeout: 60000 });
    const cards = page.locator("[data-card]");
    const n = await cards.count();
    const kpi = cards.nth(n - 2);
    const table = cards.nth(n - 1);
    if (!/新客复购率/.test(await kpi.innerText())) errors.push("[J13] 没有复购的指标卡片");
    if (await kpi.getByText("这些数字没有找到出处").count()) errors.push("[J13] 复购卡片降级为文字");
    if (/个失败/.test(await page.locator("[data-transcript]").innerText())) errors.push("[J13] 有步骤失败");
    const tt = await table.innerText();
    notes.push(`复购表格：${tt.replace(/\s+/g, " ").slice(0, 160)}`);
    if (/buyer\d@example\.com/.test(tt)) errors.push("[J13] 卡片里出现了邮箱原值");
    if (!/\*\*\*/.test(tt)) errors.push(`[J13] 卡片里的邮箱没打码：${tt.slice(0, 200)}`);
    const reply = modelTexts.at(-1) ?? "";
    if (!/33\.3%/.test(reply) || !/客户 900、901/.test(reply)) errors.push(`[J13] 复购率应是 33.3%：${reply.slice(0, 160)}`);
    await convoViewports("J13-会话-新客复购", async () => table.scrollIntoViewIfNeeded());
  });

  // =========================== 补充路径 ===========================
  await step("S0 总览与场景「大促复盘」：总览有业务摘要、公共本体卡与场景；场景页概览同样只有一个主按钮", async () => {
    await page.getByRole("button", { name: "本体", exact: true }).first().click();
    await page.locator("[data-ontology-core-card]").waitFor({ timeout: 10000 });
    await page.locator("[data-ontology-summary]").waitFor({ timeout: 10000 });
    await allViewports("S00-本体总览");
    await tall("S00-本体总览");
    await page.locator("[data-ontology-scenario]").first().click();
    await page.waitForURL(/#\/ontology\/(?!core)/, { timeout: 10000 });
    const h = await hero();
    notes.push(`场景页：${h.readiness} · 主按钮 ${h.action}`);
    if (h.primaries > 1) errors.push(`[S0] 场景页主行动区不止一个主按钮：${h.primaries}`);
    if (!(await page.locator("[data-ontology-manage]").count())) errors.push("[S0] 场景页没有「管理」");
    await allViewports("S00b-场景-大促复盘-概览");
    await tall("S00b-场景-大促复盘-概览");
  });

  await step("S1 关系图与数据视图：从「双 11」出发", async () => {
    await page.goto(base + "/#/ontology/core?tab=links");
    await page.locator("[data-ontology-graph]").waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    const st = await page.locator('[data-ontology-node="marketing_initiative"]').getAttribute("data-ontology-node-status");
    if (st !== "has_data") errors.push(`[S1] 地图上营销活动应是有数据，实际 ${st}`);
    const shop = await page.locator('[data-ontology-node="order"]').getAttribute("data-ontology-node-status");
    if (shop !== "live") errors.push(`[S1] 地图上订单应是已接通，实际 ${shop}`);
    await allViewports("S01-关系图");
    await page.getByLabel("关系的显示方式").getByText("数据视图", { exact: true }).click();
    await page.locator("[data-ontology-data-view]").waitFor({ timeout: 15000 });
    const pick = page.locator("[data-ontology-data-view-object]");
    if (!/双 11/.test(await pick.innerText())) {
      await pick.click();
      await page.getByRole("option", { name: "双 11" }).click();
    }
    await page.locator("[data-ontology-data-view-metrics]").waitFor({ timeout: 15000 });
    await page.waitForTimeout(2500);
    const tiles = (await page.locator("[data-ontology-data-view-metrics]").innerText()).replace(/\s+/g, " ");
    notes.push(`数据视图（双 11）：${tiles}`);
    if (!/花费 ¥3,960\.00/.test(tiles)) errors.push(`[S1] 数据视图里双 11 的花费应是 ¥3,960（归进来的 8 个 Meta 活动）：${tiles}`);
    await allViewports("S02-数据视图-双11");
  });

  await step("S2 含个人信息的上传要所有者同意：管理里就地同意后发布，上传达人名单时勾选同意，对象里邮箱打码", async () => {
    const cur = (await ok("GET", "/ontology/core")).data;
    await ok("PUT", "/ontology/core/draft", { definition: { ...cur.draft, types: [...cur.draft.types, INFLUENCER] }, expectedDraftHash: cur.draftHash });
    await page.goto(base + "/#/ontology/core");
    await page.reload();
    const row = page.locator("[data-ontology-consents]");
    await row.waitFor({ timeout: 15000 });
    const rt = await row.innerText();
    if (!/1 项等所有者同意/.test(rt)) errors.push(`[S2] 管理里没写等所有者同意：${rt.replace(/\s+/g, " ").slice(0, 160)}`);
    if ((await row.getAttribute("data-open")) !== "true") errors.push("[S2] 要所有者同意时「个人信息与同意」应默认展开");
    await row.scrollIntoViewIfNeeded();
    await allViewports("S03-管理-个人信息等同意", async () => row.scrollIntoViewIfNeeded());
    // 所有者同意之前：含个人信息的类型发布被拦（个人信息不经所有者同意进不了 Kumi）
    const blocked = await ok("GET", "/ontology/core/publish-check");
    if (!(blocked.problems ?? []).some((p) => p.code === "native_pii")) errors.push("[S2] 所有者同意前，发布检查应拦含个人信息的类型");
    await row.locator("[data-ontology-pii-consent-grant]").first().click();
    await page.getByRole("button", { name: "同意", exact: true }).last().click();
    await page.waitForTimeout(800);
    await page.locator("[data-ontology-next-publish]").click();
    await page.locator("[data-ontology-publish-confirm]").click();
    await page.getByText("已发布 v4").first().waitFor({ timeout: 15000 });
    await page.goto(base + "/#/ontology/core?tab=objects&type=influencer");
    await page.getByRole("button", { name: "上传文件导入" }).first().click();
    await page.locator("[data-ontology-import-input]").setInputFiles(KOLS);
    // 管理里刚同意过这一列：导入时不再问，只写明已同意过（ca7155a1，走查 8：同一列不前后同意 3 次）
    await page.locator("[data-ontology-import-consent-covered]").waitFor({ timeout: 15000 });
    if (await page.locator("[data-ontology-import-consent]").count()) errors.push("[S2] 管理里已同意过邮箱，导入时不该再出同意书");
    await allViewports("S04-上传达人-已同意过");
    await page.locator("[data-ontology-import-submit]").click();
    await page.locator('[data-ontology-import-result="done"]').waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "完成" }).click();
    // 没被同意覆盖的个人信息列，第一次导入一定要所有者先同意：撤回同意（邮箱随之清掉）后再导入，必须出同意书、不勾不能导入
    const consents = (await ok("GET", "/ontology/consents")).consents.filter((c) => !c.revokedAt && c.scope.type === "influencer");
    for (const c of consents) await ok("POST", `/ontology/consents/${c.id}/revoke`, {});
    await page.reload();
    await page.getByRole("button", { name: "上传文件导入" }).first().click();
    await page.locator("[data-ontology-import-input]").setInputFiles(KOLS);
    await page.locator("[data-ontology-import-consent]").waitFor({ timeout: 15000 });
    if (await page.locator("[data-ontology-import-consent-covered]").count()) errors.push("[S2] 撤回后不该再写已同意过");
    if (!(await page.locator("[data-ontology-import-submit]").isDisabled())) errors.push("[S2] 没勾同意时导入按钮应不可用");
    await allViewports("S04b-上传达人-没同意过的列要同意书");
    await page.locator("[data-ontology-import-consent-check]").click();
    await page.locator("[data-ontology-import-submit]").click();
    await page.locator('[data-ontology-import-result="done"]').waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "完成" }).click();
    await page.getByText("m***@example.com").first().waitFor({ timeout: 10000 });
    if (await page.getByText("mei@example.com").count()) errors.push("[S2] 对象里出现了邮箱原值");
    await allViewports("S05-达人对象-邮箱打码");
  });

  await step("S3 检查变化：第一次只记基线；Meta 新增「营销目标」字段后再查，自动应用一条", async () => {
    await page.goto(base + "/#/ontology/core");
    const drift = page.locator("[data-ontology-drift]");
    await drift.waitFor({ timeout: 15000 });
    const check = async () => {
      await drift.locator("[data-ontology-drift-check]").click();
      await page.getByText("检查完了", { exact: false }).first().waitFor({ timeout: 60000 });
      await page.waitForTimeout(800);
    };
    await check();
    for (const c of fake.meta.campaigns) c.objective = "OUTCOME_SALES";
    await check();
    const applied = await page.locator('[data-ontology-drift-group="applied"]').innerText();
    notes.push(`检查变化自动应用：${applied.replace(/\s+/g, " ")}`);
    if (!applied.includes("Meta 新增了「营销目标」字段，已自动加进广告活动")) errors.push(`[S3] 自动应用的句子不对：${applied}`);
    await allViewports("S06-管理-检查变化-自动应用", async () => drift.scrollIntoViewIfNeeded());
    await tall("S06-概览-全部管理项");
  });

  // =========================== en / ja ===========================
  await collectNames().catch((e) => errors.push("[en] 读本体名字失败：" + e.message));
  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 概览、模板对话框、构建会话、问答卡片`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.goto(base + "/#/ontology/core");
      await page.reload();
      await hero();
      await allViewports("L01-概览");
      await tall("L01-概览");
      await tall("L01-概览", 420);
      await page.locator("[data-ontology-menu]").click();
      await page.getByRole("menuitem").nth(1).click();
      await templateDialog.waitFor({ timeout: 10000 });
      await platformRow("meta").waitFor({ timeout: 10000 });
      await allViewports("L02-模板对话框");
      await page.keyboard.press("Escape");
      await page.goto(base + `/#/c/${buildSid}`);
      await page.reload();
      await page.locator("[data-approval], [data-ontology-changes]").first().waitFor({ timeout: 15000 });
      await convoViewports("L03-构建会话", async () => page.locator("[data-ontology-changes]").first().scrollIntoViewIfNeeded());
      await page.goto(base + `/#/c/${askSid}`);
      await page.reload();
      await page.locator("[data-card]").first().waitFor({ timeout: 15000 });
      await convoViewports("L04-问答卡片", async () => page.locator("[data-card]").last().scrollIntoViewIfNeeded());
    });
  }
} finally {
  await browser?.close();
  server.kill();
  model.close();
  await fake.close();
}
if (/buyer\d@example\.com|mei@example\.com|qiang@example\.com/.test(logs)) errors.push("服务器日志里有未打码的客户邮箱");
const clicks = journeyLog.reduce((n, x) => n + x.clicks, 0);
const decisions = journeyLog.reduce((n, x) => n + x.decisions, 0);
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, checks, errors, notes, journey: journeyLog, clicks, decisions }, null, 2));
console.log(`第一次使用旅程 ${journeyLog.length} 步（点击约 ${clicks} 次、决定 ${decisions} 个）；截图 ${shots} 张，几何检查 ${checks} 组：${out}`);
for (const n of notes) console.log("  · " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：\n` + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}
console.log("走查通过");
process.exit(0);
