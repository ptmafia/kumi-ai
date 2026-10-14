// 本体首次使用的完整旅程（单一主助手设计 §5.1 / §10.1-1、计划 §V.2 的 N1–N11）：生产构建 + 假广告 / 电商平台 + 按 Kumi 系统提示词与
// 工具回话的假模型，从注册后的首页走到问出「双 11 各渠道 ROAS」和「新客复购」。每一步截图（1280×800 / 1280×640 / 420 宽）、几何断言、文字断言。
//
// 主路径（营销经理第一次用；工作空间里只接了 Meta；全程在一个 Kumi 会话里，除第三方授权与发布外不跳页）：
//   N1 首页「问 Kumi…」输入「帮我搭一个分析投放的本体」→ 回车；
//   N2 Kumi start_build("ontology") 进搭建模式（页头「正在搭建本体 · 第 1/5 步」）→ 盘点来源 → 提问卡问业务类型、用哪个已接通的广告账户；
//   N3 按营销起步模板（DTC）给出变更 → 本体变更确认卡 → 写进草稿（页头第 3/5 步）；
//   N4 缺 Shopify：同一对话里加载 integration-creator，集成创建确认卡；
//   N5 卡片「去连接」→ 填 Client ID / Secret →「回到对话」→ 卡片上「发布…」→ 发布；
//   N6 「连好了」→ 试调、套 Shopify 数据包 → 变更确认（页头第 4/5 步）；
//   N7 上传营销活动清单 → Kumi 读表、在对话里提出分组规则（名称以「双11」开头的广告活动归进「双 11」）→ 确认 → 基准问题、检查（第 5/5 步）；
//   N8 「没问题，发布吧」→ 会话里的发布确认卡（发布对话框的检查）→ 点「发布」→ 「已发布，现在就可以问」卡 + 3 个建议问题，
//      页头「本体已发布 · 5/5」；Kumi 接着导入营销活动（导入确认卡）——发布即按分组规则归类，导入后再归一次（效果图 05）；
//   N9 点卡上的建议问题 → 带「用到」出处的回答（双 11 各渠道 ROAS）；
//   N10 同一会话追问复购 → Shopify 实时数据，邮箱打码。
// 与计划 §V.2 表的差别（产品现状决定，见交回）：导入要求类型已发布，所以「导入」放到发布之后（N8），分组规则在导入前按上传的表提出（N7）。
// 会话里确认过的变更不再到本体页「待处理」里再通过（能发布的人确认即评审通过，设计 §3.3「同一张卡，不叠加」）。
// 断言：段数 ≤ 11、点击 ≤ 25、决定 ≤ 8（实测数打印出来）；每一步可见文字里没有「新建 Agent」「绑定到 Agent」「选一个 Agent」「构建助手」；
// 页头步数随进度变化；420 / 1280 宽页头标签与「结束搭建」不被遮挡（scripts/walkthrough-geometry.mjs 之外另量页头）。
// 补充路径：S1 关系图与数据视图（从「双 11」出发）；S2 含个人信息的上传要所有者同意；S3 检查变化自动应用一条。
// 三语：zh 全流程；en / ja 再看概览、模板对话框、搭建会话、问答卡片（en 里不能有汉字，用户内容除外；ja 说明文字按词组断行）。
// 最后断言服务器日志里没有未打码的客户邮箱。
// 用法：npm run build && node --import tsx scripts/ontology-journey-walkthrough.mjs（环境变量：CHROME_PATH、JOURNEY_WALK_OUT；
// 调试用 WALK_FAIL_FAST=1 第一个失败就停，WALK_UNTIL=N5 走到这一步就停）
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

const { templateCore, templateOf, templateQuestions } = await import("../server/ontology/templates/index.ts");
const { packSettingDefaults } = await import("../server/ontology/packs/index.ts");
const { mergeFragment } = await import("../shared/ontology/merge.ts");
const { emptyDef } = await import("../shared/ontology/types.ts");

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.JOURNEY_WALK_OUT || join("/tmp/kumi-journey-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const UNTIL = process.env.WALK_UNTIL || "";
const PERIOD = { from: "2026-11-01", to: "2026-11-11" };
/** 全程不能出现的引导（设计 §10.1-2） */
const FORBIDDEN = ["新建 Agent", "绑定到 Agent", "选一个 Agent", "构建助手"];
const LIMITS = { segments: 11, clicks: 25, decisions: 8 };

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

// ---- 假模型：按 Kumi 的系统提示词、这一轮的工具与用户说的话决定下一步 ----
const bodies = [];
const modelTexts = [];
/** 假模型对 Kumi 系统提示词的观察（搭建模式那一节有没有、日常问答里有没有搭建工具） */
const promptChecks = [];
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
const bare = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => !["id", "group"].includes(k)));
/** 草稿里有的类型 / 指标（挑基准问题用：引用对不上本体的题会被退回） */
const known = { types: new Set(), metrics: new Set() };
/** 最近一次 run_ontology_checks 给的建议问题（收尾的「现在就可以问」） */
let suggested = [];
const SCOPE = (account) => ({
  title: "先定范围",
  form: {
    type: "object",
    "x-kumi-accept-recommended": true,
    "x-kumi-step": 1,
    properties: {
      business: {
        type: "string",
        title: "你们的业务是哪一种？",
        "x-kumi-reason": "你说要分析投放，店铺卖货的团队最常见",
        default: "dtc",
        oneOf: [
          { const: "dtc", title: "电商卖货（DTC）", description: "广告带来订单，看 ROAS、新客与复购", "x-kumi-recommended": true },
          { const: "b2b", title: "B2B 获客", description: "广告带来线索，看线索成本与成交" },
        ],
      },
      account: {
        type: "string",
        title: "用哪个已接通的 Meta 广告账户？",
        "x-kumi-reason": "工作空间里已经接通了 Meta，只有这一个账户",
        default: account,
        oneOf: [
          { const: account, title: `Fake Meta（${account}）`, description: "币种 CNY，时区 Asia/Shanghai", "x-kumi-recommended": true },
          { const: "later", title: "先不选，之后再定", description: "先搭好结构，花费和 ROAS 等选了账户才有数" },
        ],
      },
    },
    required: ["business", "account"],
  },
});

function decide(j) {
  const msgs = j.messages ?? [];
  const system = textOf(msgs.find((m) => m.role === "system"));
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const called = after.flatMap((m) => m.tool_calls ?? []);
  const has = (name) => called.some((c) => c.function?.name === name);
  const count = (name) => called.filter((c) => c.function?.name === name).length;
  const resultOf = (name) => {
    const id = [...called].reverse().find((c) => c.function?.name === name)?.id;
    const r = after.find((m) => m.role === "tool" && m.tool_call_id === id);
    return r ? jsonOf(textOf(r)) : null;
  };
  const idOf = (name) => [...called].reverse().find((c) => c.function?.name === name)?.id;
  const call = (name, args, text) => ({ calls: [{ id: `c_${name}_${bodies.length}`, name, args }], ...(text ? { text } : {}) });
  const say = (text) => ({ text });
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return say(/搭/.test(user) ? "搭一个分析投放的本体" : /ROAS/.test(user) ? "双 11 各渠道 ROAS" : "会话");
  const building = tools.includes("update_build_progress");
  if (!/你是 Kumi/.test(system)) promptChecks.push(`不是 Kumi 的系统提示词（${user.slice(0, 20)}）`);
  if (building && !/## 搭建模式：本体/.test(system)) promptChecks.push(`有搭建工具但系统提示词没有「## 搭建模式：本体」（${user.slice(0, 20)}）`);
  if (!building && /## 搭建模式/.test(system)) promptChecks.push(`日常问答的系统提示词里还有搭建模式（${user.slice(0, 20)}）`);

  // ======== N1–N4：进入搭建模式 → 定范围 → 套模板 → 同一对话里建 Shopify 集成 ========
  if (/帮我搭一个分析投放的本体/.test(user)) {
    if (!has("start_build")) return call("start_build", { kind: "ontology" }, "好，我们一起把投放分析的本体搭起来，大概 5 步，我一步步问你。");
    if (!building) return say("没能进入搭建模式：" + JSON.stringify(resultOf("start_build")).slice(0, 300));
    if (!has("update_build_progress")) return call("update_build_progress", { step: 1, decisions: [{ id: "business", title: "业务类型" }, { id: "account", title: "用哪个广告账户" }] });
    if (!has("list_sources")) return call("list_sources", {});
    if (!has("ask_user")) return call("ask_user", SCOPE(FAKE_IDS.metaAccount), "盘点了一下：Meta 已经接通，Shopify、Google Ads、GA4 还没接。先回答两个选择题：");
    const answer = resultOf("ask_user")?.values;
    if (!answer) return say("提问没问出去：" + JSON.stringify(resultOf("ask_user")).slice(0, 400));
    // 定了范围：搭建对象的业务名（页头、会话名、侧栏「搭建 · DTC 投放」）
    if (count("update_build_progress") === 1)
      return call("update_build_progress", { step: 4, name: "DTC 投放", decisions: [{ id: "business", title: "业务类型", choice: answer.business ?? "dtc" }, { id: "account", title: "用哪个广告账户", choice: answer.account ?? FAKE_IDS.metaAccount }] });
    if (!has("save_ontology")) {
      const meta = resultOf("list_sources")?.platforms?.find((p) => p.platform === "meta");
      const slug = meta?.integration?.slug;
      if (!slug) return say("没找到 Meta 集成：" + JSON.stringify(resultOf("list_sources")).slice(0, 300));
      const settings = { ...packSettingDefaults("meta"), meta_account_id: String(answer.account ?? FAKE_IDS.metaAccount) };
      const def = templateCore(templateOf("dtc"), { platforms: { meta: slug }, settings, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
      for (const t of def.types) known.types.add(t.name);
      for (const m of def.metrics) known.metrics.add(m.name);
      const changes = [
        ...mergeFragment(emptyDef(), def).map(bare),
        { op: "update", kind: "setting", name: "timezone", value: "Asia/Shanghai" },
        { op: "update", kind: "setting", name: "currency", value: "CNY" },
        ...Object.entries(settings).map(([k, v]) => ({ op: "update", kind: "setting", name: `values.${k}`, value: v })),
      ];
      return call("save_ontology", { summary: "按营销起步模板（DTC 电商）起步：广告账户、广告活动、每日花费、营销活动，以及花费、ROAS（平台口径）等指标", changes });
    }
    const saved = resultOf("save_ontology");
    if (saved?.error || saved?.raw) return say("没能写进草稿：" + JSON.stringify(saved).slice(0, 400));
    if (!has("load_skill")) return call("load_skill", { name: "integration-creator" });
    if (!has("save_integration")) {
      const { status: _s, ...def } = SHOPIFY.data;
      return call("save_integration", { name: "Shopify", ...def });
    }
    const r = resultOf("save_integration");
    if (!r?.saved) return say("没能建好 Shopify 集成：" + JSON.stringify(r).slice(0, 200));
    return say(
      "模板套好了：广告活动、每日花费、营销活动和 ROAS（平台口径）等指标写进了草稿。\n\n" +
        "还缺店铺数据：「这批新客的复购怎么样？」要 Shopify。我按 Shopify 的标准读动作（订单、客户、店铺信息）建好了集成「Shopify」，现在还是草稿。接下来两步要你来点：\n" +
        "1. 在上面的卡片上点「去连接」，填 Shopify 应用的 Client ID 和 Client Secret（凭据只在集成页面填，我看不到）；\n" +
        "2. 回到这里，在卡片上点「发布…」。\n\n都好了回我一句「连好了」。",
    );
  }

  // ======== N6：连好了 → 试调、套 Shopify 数据包 → 变更确认 ========
  if (/连好了/.test(user) && building) {
    if (!has("list_sources")) return call("list_sources", {});
    if (!has("test_integration")) {
      const shop = resultOf("list_sources")?.platforms?.find((p) => p.platform === "shopify");
      if (!shop?.ready) return say("Shopify 还没接好：" + JSON.stringify(shop?.problems ?? []).slice(0, 300));
      return call("test_integration", { id: shop.integration.id, action: "get_shop" });
    }
    if (!has("update_build_progress")) return call("update_build_progress", { step: 7 });
    if (!has("apply_platform_pack")) return call("apply_platform_pack", { platform: "shopify" });
    if (!has("save_ontology")) {
      const pack = resultOf("apply_platform_pack");
      if (!pack?.changes?.length) return say("Shopify 的数据包没给出变更：" + JSON.stringify(pack).slice(0, 300));
      for (const c of pack.changes) if (c.op === "add" && c.kind === "type") known.types.add(c.name);
      for (const c of pack.changes) if (c.op === "add" && c.kind === "metric") known.metrics.add(c.name);
      return call("save_ontology", { summary: "接入 Shopify：订单、客户、店铺，以及订单数、客单价、新客复购率等指标", changes: pack.changes.map(bare) });
    }
    const saved = resultOf("save_ontology");
    if (saved?.error || saved?.raw) return say("没能写进草稿：" + JSON.stringify(saved).slice(0, 300));
    return say(
      "Shopify 接通了，试调了一次，能取到店铺信息；订单、客户、店铺和新客复购率等指标写进了草稿。\n\n" +
        "还缺一样：团队自己维护的「营销活动」还没有数据，所以「双 11 各渠道 ROAS」现在答不了。请把营销活动清单（CSV 或 Excel，每行一个活动：编号、名称、起止日期、预算）拖进下面的输入框发给我。",
    );
  }

  // ======== N7：读营销活动清单 → 对话里提出分组规则 → 基准问题、检查 → 给发布链接 ========
  if (/营销活动清单在这里/.test(user) && building) {
    if (!has("list_import_files")) return call("list_import_files", {});
    const list = resultOf("list_import_files");
    if (!list?.attachments?.length) return say("没找到你上传的表格：" + JSON.stringify(list).slice(0, 300));
    if (!has("save_ontology"))
      return call(
        "save_ontology",
        {
          summary: "分组规则：名称以「双11」开头的广告活动归进营销活动「双 11」",
          changes: [
            {
              op: "add",
              kind: "groupingRule",
              name: "double11_campaigns",
              value: { name: "double11_campaigns", title: "双 11 的广告活动", link: "initiative_campaigns", target: { type: "marketing_initiative", key: "2611" }, match: { property: "name", prefix: "双11" } },
              reason: "你的清单里「双 11」的活动编号是 2611；Meta 上这次大促的广告活动名称都以「双11」开头",
            },
          ],
        },
        "清单里有 3 个营销活动（双 11、618 年中大促、春季上新）。Meta 上的广告活动名称以「双11」开头的，我提议归进「双 11」：",
      );
    const saved = resultOf("save_ontology");
    if (saved?.error || saved?.raw) return say("分组规则没写进草稿：" + JSON.stringify(saved).slice(0, 400));
    if (count("update_build_progress") === 0) return call("update_build_progress", { step: 9 });
    if (!has("save_benchmark_questions")) {
      const qs = templateQuestions(templateOf("dtc"), "zh")
        .filter((q) => !q.needsStored && (q.ontologyRefs?.types ?? []).every((t) => known.types.has(t)) && (q.ontologyRefs?.metrics ?? []).every((m) => known.metrics.has(m)))
        .map((q) => ({ input: q.input, types: q.ontologyRefs?.types ?? [], metrics: q.ontologyRefs?.metrics ?? [] }));
      return call("save_benchmark_questions", { questions: qs });
    }
    if (!has("run_ontology_checks")) return call("run_ontology_checks", {});
    const checks = resultOf("run_ontology_checks");
    if (!has("show_card")) {
      if (!checks?.card) return say("检查没给出结果：" + JSON.stringify(checks).slice(0, 400));
      return call("show_card", checks.card);
    }
    suggested = checks?.questions ?? [];
    const b = checks?.benchmark ?? {};
    return say(
      `检查都过了：基准问题 ${b.answerable ?? "?"} / ${b.total ?? "?"} 道现在能回答。\n\n` +
        "可以发布了：说「发布吧」，我就在这里发布（发布前给你看要发布的内容）。营销活动清单发布后我接着导进去，你就可以直接问「双 11 各渠道 ROAS」。",
    );
  }

  // ======== N8：发布吧 → publish_ontology（会话里的发布确认卡）→ 「已发布，现在就可以问」卡 → 接着导入营销活动 ========
  if (/发布吧/.test(user)) {
    if (!has("publish_ontology")) {
      if (!tools.includes("publish_ontology")) return say("发布工具不在：" + tools.join(",").slice(0, 300));
      return call("publish_ontology", {}, "好，我先把要发布的内容给你看一下：");
    }
    const pub = resultOf("publish_ontology");
    if (!pub?.published) return say("没能发布：" + JSON.stringify(pub).slice(0, 300));
    suggested = pub.questions ?? suggested;
    if (!tools.includes("list_import_files")) return say("导入工具不在：" + tools.join(",").slice(0, 300));
    if (!has("list_import_files")) return call("list_import_files", {});
    const list = resultOf("list_import_files");
    const file = list?.attachments?.[0];
    const type = list?.types?.find((t) => /marketing_initiative$/.test(t.name));
    if (!file || !type) return say("没找到你上传的表格或营销活动：" + JSON.stringify(list).slice(0, 300));
    if (!has("preview_import")) return call("preview_import", { file: file.id, type: type.name });
    if (!has("import_objects")) {
      const pv = resultOf("preview_import");
      if (!pv?.importArgs) return say("预览没成功：" + JSON.stringify(pv).slice(0, 300));
      return call("import_objects", pv.importArgs, "发布好了。接着把营销活动清单导进去：");
    }
    const done = resultOf("import_objects");
    if (done?.status !== "done") return say("导入没完成：" + JSON.stringify(done).slice(0, 300));
    return say(
      `营销活动导好了：新增 ${done.counts?.create ?? 0} 个（双 11、618 年中大促、春季上新），名称以「双11」开头的广告活动已经按分组规则归进了「双 11」。` +
        "上面卡片里的问题点一下就能问；之后在任何会话里问，我都按这套本体回答，不需要再做任何设置。",
    );
  }

  // ======== N11：Kumi 用已发布的本体回答 ========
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
  if (/ROAS/.test(user)) return roas(has, resultOf, idOf, call, say);
  return say("好的。");
}
/** 「双 11 各渠道 ROAS」：认出营销活动 → 取起止日期 → 按平台算 ROAS（平台口径）→ 卡片 */
function roas(has, resultOf, idOf, call, say) {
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
      "算的是归进双 11 的广告活动（按分组规则，名称以「双11」开头的那些）。现在只接了 Meta 一个广告平台，所以只有 Meta 一行。平台口径是各平台自报的转化价值除以花费，只做参考。",
  );
}
/** 假模型收到的每一轮最后一条（调试用，写进 trace.txt） */
const trace = [];
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const last = (j.messages ?? []).at(-1);
    trace.push(`${last?.role}: ${textOf(last).slice(0, 300)}`);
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

// ---- Kumi：起生产构建的服务；所有者与模型连接经接口建（等同注册与首次设置），之后全程走界面 ----
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-journey-"));
const EMAIL = "owner@example.com";
const PASSWORD = "journey-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 300 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1280x640", width: 1280, height: 640 },
  { name: "420", width: 420, height: 860 },
];
const errors = [];
const notes = [];
/** 每一段：实测点击（含输入后回车）、要做几个决定 */
const journeyLog = [];
let clickCount = 0;
let shots = 0;
let checks = 0;
let browser;
let stopped = false;
try {
  const setupRes = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "所有者", email: EMAIL, password: PASSWORD }) });
  if (!setupRes.ok) throw new Error("建所有者失败：" + (await setupRes.text()));
  const cookie = setupRes.headers.get("set-cookie").split(";")[0];
  const boot0 = await (await fetch(base + "/api/bootstrap", { headers: { cookie, origin: base } })).json();
  const nodeApi = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": boot0.workspace.id }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  await nodeApi("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-journey" }, secret: "sk-walk" });
  // 工作空间里只接了 Meta（早先接好的）
  const integ = fake.integrations();
  await nodeApi("POST", "/resources", { kind: "integration", name: integ.meta.name, data: integ.meta.data, secret: integ.meta.secret });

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
  /** 用户的一次点击（含输入后回车）：计数后再点 */
  const uclick = async (locator, opts) => {
    clickCount++;
    await locator.click(opts);
  };
  /** 补充路径的点击（不计入首次旅程） */
  const uclickFree = async (locator) => locator.click({ timeout: 15000 });
  const uenter = async () => {
    clickCount++;
    await page.keyboard.press("Enter");
  };
  /** 主路径的一段：clicks 实测；decisions = 这一段要做几个决定 */
  const journey = async (name, decisions, fn) => {
    if (stopped) return;
    const before = clickCount;
    await step(name, fn);
    journeyLog.push({ name, clicks: clickCount - before, decisions });
    await noAgentWords(name.split(" ")[0]);
  };
  /** 可见文字（含提示、占位）里没有引导建 / 选 / 绑定 Agent 的话，也没有「构建助手」 */
  const noAgentWords = async (label) => {
    const found = await page.evaluate((words) => {
      const text = [document.body.innerText, ...[...document.querySelectorAll("[placeholder],[aria-label],[title]")].flatMap((el) => ["placeholder", "aria-label", "title"].map((a) => el.getAttribute(a) ?? ""))].join("\n");
      return words.filter((w) => text.includes(w));
    }, FORBIDDEN);
    for (const w of found) errors.push(`[${label}] 可见文字里出现「${w}」`);
  };
  /** 页头：搭建标签与「结束搭建」整个在窗口里、不被别的东西盖住、文字不被裁 */
  const headerGeom = async (label, { needEnd }) => {
    checks++;
    const r = await page.evaluate((needEnd) => {
      const bad = [];
      const vw = innerWidth;
      const one = (sel, name, required) => {
        const el = document.querySelector(sel);
        if (!el || !el.getBoundingClientRect().width) {
          if (required) bad.push(`没有${name}`);
          return null;
        }
        const b = el.getBoundingClientRect();
        if (b.left < -1 || b.right > vw + 1 || b.top < -1 || b.bottom > innerHeight + 1) bad.push(`${name}出了窗口（${Math.round(b.left)}–${Math.round(b.right)} / ${vw}）`);
        for (const x of [el, ...el.querySelectorAll("*")]) if (x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflow !== "visible") bad.push(`${name}的文字被裁掉「${x.textContent.trim().slice(0, 20)}」`);
        for (const [fx, fy] of [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5]]) {
          const top = document.elementFromPoint(b.left + b.width * fx, b.top + b.height * fy);
          if (!top || !(el === top || el.contains(top))) bad.push(`${name}被遮挡（盖在上面的是 ${top?.tagName?.toLowerCase()}.${String(top?.className ?? "").split(" ").slice(0, 3).join(".")}）`);
        }
        return b;
      };
      const badge = one("[data-build-badge]", "页头搭建标签", true);
      const end = one("[data-build-end]", "「结束搭建」", needEnd);
      if (!needEnd && end) bad.push("发布后不该再有「结束搭建」");
      if (badge && end && badge.right > end.left + 1 && badge.top < end.bottom && end.top < badge.bottom) bad.push("标签和「结束搭建」叠在一起");
      return { bad: [...new Set(bad)], text: document.querySelector("[data-build-badge]")?.textContent?.trim() ?? "" };
    }, needEnd);
    for (const x of r.bad) errors.push(`[页头 ${label}] ${x}`);
    return r.text;
  };
  const badgeText = async () => (await page.locator("[data-build-badge]").first().innerText({ timeout: 15000 }).catch(() => "")).trim();
  const waitBadge = async (re, ms = 30000) => {
    for (let i = 0; i < ms / 200; i++) {
      const t = await badgeText();
      if (re.test(t)) return t;
      await page.waitForTimeout(200);
    }
    return badgeText();
  };

  /** 非会话页的几何 */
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
      for (const row of document.querySelectorAll("[data-ontology-access], [data-ontology-manage-row], [data-ontology-hero-actions]")) {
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
  const named = [];
  const collectNames = async () => {
    const core = (await ok("GET", "/ontology/core")).data.published;
    for (const ty of core.types) named.push(ty.title, ...ty.properties.map((p) => p.title));
    for (const m of core.metrics) if (m.title) named.push(m.title);
    for (const m of core.measures) if (m.title) named.push(m.title);
    for (const s of (await ok("GET", "/bootstrap")).sessions ?? []) if (s.title) named.push(s.title, s.title.slice(0, 8));
    for (const m of core.metrics) if (m.description) named.push(m.description);
    for (const ty of core.types) if (ty.description) named.push(ty.description);
    named.push("双 11 期间的新客复购（Shopify 实时）", "这批新客（邮箱已打码）", "双 11 各渠道 ROAS（平台口径）", "搭一个分析投放的本体", "帮我搭一个分析投放的本体");
    named.push("连好了，也发布了", "营销活动清单在这里", "没问题，发布吧", "DTC 投放", "双 11 的广告活动", "这批新客的复购怎么样？", "先定范围", "你们的业务是哪一种？", "用哪个已接通的 Meta 广告账户？", "电商卖货（DTC）", "现在就可以问", "先问哪一道？");
    named.push(...suggested);
  };
  const userText = () =>
    [...modelTexts, ...named.filter(Boolean), "所有者的工作空间", "营销活动清单.csv", "达人名单.csv", "所有者", "公共本体", "营销活动", "双 11", "达人", "所"].sort((a, b) => b.length - a.length);
  const langCheck = async (label) => {
    if (LANG === "en") {
      const han = await page.evaluate((USER_TEXT) => {
        const strip = (s) => USER_TEXT.reduce((acc, u) => acc.split(u).join(""), s);
        const out = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || el.closest("[data-user-content], script, style, textarea, code, [data-sonner-toaster], .prose-chat, [data-content]") || !el.getClientRects().length) continue;
          if (/[一-鿿]/.test(strip(n.textContent))) out.push(n.textContent.trim().slice(0, 40));
        }
        for (const el of document.querySelectorAll("[placeholder],[aria-label],[title]"))
          for (const a of ["placeholder", "aria-label", "title"]) {
            const v = el.getAttribute(a);
            // 卡片（工具按运行时的语言生成的内容，例如检查结果卡）算内容
            if (v && /[一-鿿]/.test(strip(v)) && !el.closest("[data-user-content], [data-card], [data-content]") && el.getClientRects().length) out.push(`${a}=${v.slice(0, 30)}`);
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
  /** 会话页：正文几何 + 搭建页头几何（header：null = 不量页头；{ needEnd } = 量） */
  const convoViewports = async (name, prepare, header = null) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (prepare) await prepare(v);
      checks++;
      for (const b of await page.evaluate(geometry)) errors.push(`[会话几何 ${LANG} ${name} ${v.name}] ${b}`);
      if (header) await headerGeom(`${name} ${v.name}`, header);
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
  const sessionIdFromUrl = () => page.url().split("#/c/")[1]?.split(/[/?]/)[0] ?? "";
  const send = async (text) => {
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    await box.fill(text);
    await uenter();
  };
  const approval = (hasText) => page.locator("[data-approval]").filter({ hasText }).last();
  const allow = async (a) => uclick(a.locator("[data-approval-allow]"));
  /** 「+ → 上传附件」选文件（两下点击） */
  const attach = async (file) => {
    await uclick(page.getByRole("button", { name: /^添加附件、引用资产/ }).first());
    const chooser = page.waitForEvent("filechooser", { timeout: 10000 });
    await uclick(page.getByRole("menuitem", { name: /上传附件/ }).first());
    await (await chooser).setFiles(file);
    for (let i = 0; i < 100; i++) {
      const st = await page.locator('[data-composer-chip="attachment"]').first().getAttribute("data-attachment-status").catch(() => null);
      if (st === "done") break;
      await page.waitForTimeout(150);
    }
  };
  /** 回到会话：集成抽屉顶上「回到对话」；本体页没有，用浏览器后退（都算一下点击） */
  const backToChat = async () => {
    const back = page.getByRole("button", { name: "回到对话" }).or(page.getByRole("link", { name: "回到对话" })).first();
    if (await back.count()) await uclick(back);
    else {
      clickCount++;
      await page.goBack();
    }
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
  };

  // ---- 登录（注册后第一次进来：首页） ----
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  // =========================== 主路径 ===========================
  let buildSid = "";
  const box = page.locator("textarea[data-composer]");
  await journey("N1 首页「问 Kumi…」输入「帮我搭一个分析投放的本体」", 0, async () => {
    await page.goto(base + "/#/");
    await page.reload();
    await box.waitFor({ timeout: 15000 });
    const ph = await box.getAttribute("placeholder");
    if (ph !== "问 Kumi…") errors.push(`[N1] 输入框占位应是「问 Kumi…」：${ph}`);
    if (await page.locator('[role="combobox"][aria-label*="Agent"]').count()) errors.push("[N1] 首页还有 Agent 选择器");
    const onboarding = page.locator("[data-home-onboarding]");
    await onboarding.waitFor({ timeout: 15000 });
    const ot = await onboarding.innerText();
    if (!/先让 Kumi 认识你的业务/.test(ot) || !/新建本体/.test(ot) || !/接入数据/.test(ot)) errors.push(`[N1] 新用户卡不对：${ot.replace(/\s+/g, " ")}`);
    await box.fill("帮我搭一个分析投放的本体");
    await allViewports("N01-首页-问Kumi");
    await uenter();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    buildSid = sessionIdFromUrl();
  });

  await journey("N2 进入搭建模式（页头 1/5）→ 盘点来源 → 提问卡：业务类型、广告账户", 2, async () => {
    const q = page.locator("[data-question]").last();
    await q.waitFor({ timeout: 60000 });
    const t = await waitBadge(/第 1\/5 步/);
    if (t !== "正在搭建本体 · 第 1/5 步") errors.push(`[N2] 页头应是「正在搭建本体 · 第 1/5 步」：${t}`);
    const b = (await ok("GET", `/sessions/${buildSid}`)).session.build;
    if (!b?.active || b.kind !== "ontology") errors.push(`[N2] 会话没进本体搭建模式：${JSON.stringify(b)}`);
    const transcript = await page.locator("[data-transcript]").innerText();
    if (!/盘点数据来源|盘点了/.test(transcript)) errors.push("[N2] 没有盘点数据来源的步骤");
    // 提问卡的跳过按回答者写名字；Kumi 会话的输入框占位一律「问 Kumi…」，与首页同一句（一致性审查附录 A-2）
    const qt0 = await q.innerText();
    if (!/跳过，让 Kumi 自己判断/.test(qt0) || /让 Agent 自己判断/.test(qt0)) errors.push(`[N2] 提问卡的跳过应写「让 Kumi 自己判断」：${qt0.replace(/\s+/g, " ").slice(-80)}`);
    const ph2 = await page.locator("textarea[data-composer]").getAttribute("placeholder").catch(() => "");
    if (ph2 !== "问 Kumi…") errors.push(`[N2] Kumi 会话的输入框占位应是「问 Kumi…」：${ph2}`);
    await convoViewports("N02-搭建会话-第1步-提问卡", async () => q.scrollIntoViewIfNeeded(), { needEnd: true });
    await uclick(q.getByRole("button", { name: "提交" }));
  });

  await journey("N3 套模板 → 本体变更确认卡 → 写进草稿（页头 3/5）", 1, async () => {
    const a = approval("营销活动");
    await a.waitFor({ timeout: 60000 });
    const t = await waitBadge(/第 3\/5 步/);
    if (t !== "正在搭建本体 · 第 3/5 步") errors.push(`[N3] 页头应随进度变成第 3/5 步：${t}`);
    const text = await a.innerText();
    notes.push(`模板变更确认卡：${text.replace(/\s+/g, " ").slice(0, 160)}`);
    for (const want of ["广告活动", "营销活动"]) if (!text.includes(want)) errors.push(`[N3] 确认卡里没有「${want}」`);
    // 同一批提交里带着广告账户：预览不该再写「本体设置里还没填」（走查 walk-final3）
    if (/还没填/.test(text)) errors.push(`[N3] 模板确认卡误报设置还没填：${text.replace(/\s+/g, " ").match(/.{0,40}还没填.{0,10}/)?.[0]}`);
    // 能发布的人确认即评审通过：确认卡写明（§3.3「同一张卡，不叠加」）
    if (!/确认即评审通过/.test(text)) errors.push("[N3] 确认卡没写「确认即评审通过」");
    await convoViewports("N03-搭建会话-第3步-模板变更确认卡", async () => a.scrollIntoViewIfNeeded(), { needEnd: true });
    await allow(a);
  });

  await journey("N4 缺 Shopify：同一对话里加载集成构建，集成创建确认卡", 1, async () => {
    const a = approval("Shopify");
    await a.waitFor({ timeout: 60000 });
    const transcript = await page.locator("[data-transcript]").innerText();
    if (!/integration-creator|集成|加载技能/.test(transcript)) errors.push("[N4] 没有在同一个对话里加载集成构建");
    await convoViewports("N04-搭建会话-建Shopify集成确认卡", async () => a.scrollIntoViewIfNeeded(), { needEnd: true });
    await allow(a);
    await page.getByText("都好了回我一句「连好了」", { exact: false }).first().waitFor({ timeout: 60000 });
    await convoViewports("N04b-搭建会话-集成卡-去连接", async () => page.getByRole("button", { name: "去连接" }).last().scrollIntoViewIfNeeded(), { needEnd: true });
  });

  await journey("N5 卡片「去连接」→ 填 Client ID / Secret →「回到对话」→「发布…」→ 发布", 0, async () => {
    await uclick(page.getByRole("button", { name: "去连接" }).last());
    await page.waitForURL(/#\/connections\/integrations\?id=/, { timeout: 15000 });
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("button", { name: "保存并连接" }).waitFor({ timeout: 15000 });
    await allViewports("N05-集成详情-去连接");
    const idBox = dlg.getByLabel("Client ID");
    if (!(await idBox.inputValue().catch(() => ""))) {
      await uclick(idBox);
      await idBox.fill("shop-client-id");
    }
    const secret = dlg.getByLabel("Client Secret");
    await uclick(secret);
    await secret.fill("shpss_fake-secret-1");
    await uclick(dlg.getByRole("button", { name: "保存并连接" }));
    await dlg.getByText("已连接", { exact: true }).first().waitFor({ timeout: 15000 });
    await backToChat();
    const publish = page.getByRole("button", { name: "发布…" }).last();
    await publish.waitFor({ timeout: 15000 });
    await uclick(publish);
    const pd = page.getByRole("dialog").or(page.getByRole("alertdialog")).last();
    await pd.waitFor({ timeout: 10000 });
    await allViewports("N05b-会话-发布集成");
    await uclick(pd.getByRole("button", { name: /^发布$/ }));
    await pd.waitFor({ state: "detached", timeout: 15000 });
    const shopify = (await ok("GET", "/bootstrap")).resources.find((r) => r.kind === "integration" && r.name === "Shopify");
    if (shopify?.data?.status !== "ready") errors.push(`[N5] Shopify 集成没发布：${shopify?.data?.status}`);
  });

  await journey("N6 「连好了」→ 试调、套 Shopify 数据包 → 变更确认（页头 4/5）", 1, async () => {
    await send("连好了，也发布了");
    await page.locator("[data-approval] [data-ontology-changes]").last().waitFor({ timeout: 60000 });
    const a = approval("订单");
    const text = await a.innerText();
    notes.push(`Shopify 变更确认卡：${text.replace(/\s+/g, " ").slice(0, 160)}`);
    for (const want of ["订单", "客户"]) if (!text.includes(want)) errors.push(`[N6] 确认卡里没有「${want}」`);
    const t = await waitBadge(/第 4\/5 步/);
    if (t !== "正在搭建本体 · 第 4/5 步") errors.push(`[N6] 页头应随进度变成第 4/5 步：${t}`);
    await convoViewports("N06-搭建会话-第4步-Shopify变更确认卡", async () => a.scrollIntoViewIfNeeded(), { needEnd: true });
    await allow(a);
    await page.getByText("请把营销活动清单", { exact: false }).first().waitFor({ timeout: 60000 });
    const core = (await ok("GET", "/ontology/core")).data;
    if (!core.draft.types.some((x) => x.name === "order")) errors.push("[N6] 草稿里没有订单");
  });

  await journey("N7 上传营销活动清单 → 对话里提出分组规则（双 11）→ 确认 → 基准问题、检查（页头 5/5）", 1, async () => {
    await attach(CAMPAIGNS);
    await send("营销活动清单在这里");
    const a = approval("双11");
    await a.waitFor({ timeout: 60000 });
    const text = await a.innerText();
    notes.push(`分组规则确认卡：${text.replace(/\s+/g, " ").slice(0, 160)}`);
    if (/double11_campaigns/.test(text) || !/双 11 的广告活动/.test(text)) errors.push(`[N7] 分组规则确认卡应显示标题「双 11 的广告活动」，不露出标识：${text.replace(/\s+/g, " ").slice(0, 160)}`);
    await convoViewports("N07-搭建会话-分组规则确认卡", async () => a.scrollIntoViewIfNeeded(), { needEnd: true });
    await allow(a);
    await page.getByText("说「发布吧」", { exact: false }).first().waitFor({ timeout: 60000 });
    const t = await waitBadge(/第 5\/5 步/);
    if (t !== "正在搭建本体 · 第 5/5 步") errors.push(`[N7] 页头应随进度变成第 5/5 步：${t}`);
    const groups = (await ok("GET", "/ontology/core")).data.draft.groupingRules ?? [];
    if (!groups.some((g) => g.match?.prefix === "双11")) errors.push(`[N7] 草稿里没有双 11 的分组规则：${JSON.stringify(groups).slice(0, 200)}`);
    // 会话里确认过的变更已经记为评审通过：本体页「待处理」里没有要再通过的
    const pend = await ok("GET", "/ontology/core/changes");
    if (pend.pending) errors.push(`[N7] 会话里确认过的变更在「待处理」里还有 ${pend.pending} 条要通过（确认卡与评审叠加了）`);
    await convoViewports("N07b-搭建会话-第5步-检查都过了", async () => page.getByText("说「发布吧」", { exact: false }).last().scrollIntoViewIfNeeded(), { needEnd: true });
  });

  await journey("N8 「没问题，发布吧」→ 会话里的发布确认卡 → 发布 →「已发布，现在就可以问」卡；接着导入营销活动", 2, async () => {
    await send("没问题，发布吧");
    // 发布确认卡：和本体页的发布对话框同一套检查（版本、要发布的内容、基准问题），主按钮「发布」
    const a = page.locator("[data-approval]").filter({ has: page.locator("[data-ontology-publish-preview]") }).last();
    await a.waitFor({ timeout: 60000 });
    await a.locator("[data-ontology-publish-headline]").waitFor({ timeout: 30000 });
    const pt = (await a.innerText()).replace(/\s+/g, " ");
    notes.push(`发布确认卡：${pt.slice(0, 220)}`);
    if (!/将发布 v1/.test(pt)) errors.push(`[N8] 发布确认卡没写要发布的版本：${pt.slice(0, 200)}`);
    if (/还不能发布/.test(pt)) errors.push(`[N8] 会话里确认过的变更还拦发布：${pt.slice(0, 300)}`);
    const allowBtn = a.locator("[data-approval-allow]");
    if ((await allowBtn.innerText()).trim() !== "发布") errors.push(`[N8] 发布确认卡的主按钮应是「发布」：${await allowBtn.innerText()}`);
    await convoViewports("N08-会话-发布确认卡", async () => a.scrollIntoViewIfNeeded(), { needEnd: true });
    await allow(a);
    // 「已发布，现在就可以问」卡（效果图 05）
    const card = page.locator("[data-ontology-published]").last();
    await card.waitFor({ timeout: 60000 });
    const ct = (await card.innerText()).replace(/\s+/g, " ");
    notes.push(`已发布卡：${ct.slice(0, 220)}`);
    if (!/已发布，现在就可以问/.test(ct)) errors.push(`[N8] 发布后的卡片不对：${ct.slice(0, 200)}`);
    if (!/DTC 投放 v1/.test(ct)) errors.push(`[N8] 卡片应写搭建对象的名字与版本「DTC 投放 v1」：${ct.slice(0, 120)}`);
    const qs = await card.locator("[data-published-question]").count();
    if (qs !== 3) errors.push(`[N8] 卡片上应有 3 个建议问题，实际 ${qs}`);
    if (!(await card.locator('[data-published-question="双 11 各渠道 ROAS（平台口径）"]').count())) errors.push(`[N8] 建议问题里没有双 11 的 ROAS：${ct.slice(0, 200)}`);
    const t = await waitBadge(/本体已发布/);
    if (t !== "本体已发布 · 5/5") errors.push(`[N8] 发布后页头应是「本体已发布 · 5/5」：${t}`);
    const b = (await ok("GET", `/sessions/${buildSid}`)).session.build;
    if (b?.active !== false || b?.outcome !== "published") errors.push(`[N8] 发布后应退出搭建（published）：${JSON.stringify(b)}`);
    if (b?.target?.name !== "DTC 投放") errors.push(`[N8] 搭建对象的名字应是「DTC 投放」：${JSON.stringify(b?.target)}`);
    // 接着导入营销活动
    const imp = approval("营销活动");
    await imp.waitFor({ timeout: 60000 });
    const it = await imp.innerText();
    notes.push(`导入确认卡：${it.replace(/\s+/g, " ").slice(0, 200)}`);
    if (!/新增 3|3 行|3 个/.test(it)) errors.push(`[N8] 导入确认卡没写计数：${it.slice(0, 300)}`);
    if (!/活动名称/.test(it)) errors.push("[N8] 导入确认卡没写列和属性的对应关系");
    await convoViewports("N08b-会话-导入确认卡", async () => imp.scrollIntoViewIfNeeded());
    await allow(imp);
    await page.getByText("上面卡片里的问题点一下就能问", { exact: false }).last().waitFor({ timeout: 60000 });
    const rows = await ok("GET", "/ontology/objects/marketing_initiative?limit=10");
    const n = (rows.rows ?? rows.objects ?? []).length;
    if (n !== 3) errors.push(`[N8] 营销活动应有 3 个，实际 ${n}`);
    await convoViewports("N08c-会话-已发布现在就可以问", async () => card.scrollIntoViewIfNeeded(), { needEnd: false });
    // 会话标题与侧栏「搭建 · X」用搭建对象的名字（效果图 04）
    const title = (await ok("GET", `/sessions/${buildSid}`)).session.name;
    notes.push(`会话名：${title}`);
    if (title !== "DTC 投放") errors.push(`[N8] 搭建会话的名字应是「DTC 投放」：${title}`);
    await page.reload();
    const row = page.locator("[data-session-build]").first();
    await row.waitFor({ timeout: 10000 });
    // UX 审查 #10：行文字是会话名，搭建状态是旁边的小标签（与全部会话页一致）
    const rt = (await row.innerText()).trim();
    const rowText = (await row.locator("xpath=..").innerText()).trim();
    notes.push(`会话列表：${rowText}`);
    if (!/^搭建/.test(rt)) errors.push(`[N8] 会话列表的搭建标签应是「搭建中 / 搭建」：${rt}`);
    if (!rowText.includes("DTC 投放")) errors.push(`[N8] 会话列表的行文字应是会话名「DTC 投放」：${rowText}`);
  });

  await journey("N9 点卡上的建议问题 → 带「用到」出处的回答（双 11 各渠道 ROAS）", 0, async () => {
    const card = page.locator("[data-ontology-published]").last();
    await card.waitFor({ timeout: 15000 });
    await card.scrollIntoViewIfNeeded();
    await uclick(card.locator('[data-published-question="双 11 各渠道 ROAS（平台口径）"]'));
    await page.getByText("选的是营销活动「双 11」", { exact: false }).first().waitFor({ timeout: 60000 });
    const roasCard = page.locator("[data-card]").last();
    await roasCard.waitFor({ timeout: 15000 });
    if (await roasCard.getByText("这些数字没有找到出处").count()) errors.push("[N9] 卡片降级为文字（数字没核对上）");
    const src = await roasCard.locator("[data-card-source]").first().innerText().catch(() => "");
    notes.push(`ROAS 卡片来源：${src}`);
    if (!/ROAS（平台口径） · 平台口径 v\d · 实时 · 只含 Meta/.test(src)) errors.push(`[N9] 来源没写口径：${src}`);
    if (!/Meta 3[。，]/.test(modelTexts.at(-1) ?? "")) errors.push(`[N9] ROAS 不对：${modelTexts.at(-1)}`);
    const used = page.locator("[data-sources-line]").last();
    await used.waitFor({ timeout: 15000 });
    const ut = (await used.innerText()).replace(/\s+/g, " ");
    notes.push(`「用到」一行：${ut}`);
    if (!/用到：/.test(ut) || !/本体/.test(ut)) errors.push(`[N9] 回答上方没写用到的本体：${ut}`);
    const b = (await ok("GET", `/sessions/${buildSid}`)).session.build;
    if (b?.active) errors.push("[N9] 回答时还在搭建模式");
    await convoViewports("N09-会话-ROAS回答-用到", async () => used.scrollIntoViewIfNeeded());
  });

  await journey("N10 同一个会话追问「这批新客的复购怎么样？」→ Shopify 实时数据，邮箱打码", 0, async () => {
    await send("这批新客的复购怎么样？");
    await page.getByText("没有存副本", { exact: false }).last().waitFor({ timeout: 60000 });
    const cards = page.locator("[data-card]");
    const n = await cards.count();
    const kpi = cards.nth(n - 2);
    const table = cards.nth(n - 1);
    if (!/新客复购率/.test(await kpi.innerText())) errors.push("[N10] 没有复购的指标卡片");
    if (await kpi.getByText("这些数字没有找到出处").count()) errors.push("[N10] 复购卡片降级为文字");
    const tt = await table.innerText();
    notes.push(`复购表格：${tt.replace(/\s+/g, " ").slice(0, 160)}`);
    if (/buyer\d@example\.com/.test(tt)) errors.push("[N10] 卡片里出现了邮箱原值");
    if (!/\*\*\*/.test(tt)) errors.push(`[N10] 卡片里的邮箱没打码：${tt.slice(0, 200)}`);
    const reply = modelTexts.at(-1) ?? "";
    if (!/33\.3%/.test(reply) || !/客户 900、901/.test(reply)) errors.push(`[N10] 复购率应是 33.3%：${reply.slice(0, 160)}`);
    await convoViewports("N10-会话-新客复购", async () => table.scrollIntoViewIfNeeded());
  });

  // =========================== 补充路径 ===========================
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
    const blocked = await ok("GET", "/ontology/core/publish-check");
    if (!(blocked.problems ?? []).some((p) => p.code === "native_pii")) errors.push("[S2] 所有者同意前，发布检查应拦含个人信息的类型");
    await row.locator("[data-ontology-pii-consent-grant]").first().click();
    await page.getByRole("button", { name: "同意", exact: true }).last().click();
    await page.waitForTimeout(800);
    await page.locator("[data-ontology-next-publish]").click();
    const confirm = page.locator("[data-ontology-publish-confirm]");
    await confirm.waitFor({ timeout: 15000 });
    if (await confirm.isDisabled()) await page.locator("[data-ontology-publish-confirm]:not([disabled])").waitFor({ timeout: 300_000 });
    await confirm.click();
    await page.getByText(/已发布 v\d/).first().waitFor({ timeout: 15000 });
    await page.goto(base + "/#/ontology/core?tab=objects&type=influencer");
    await page.getByRole("button", { name: "上传文件导入" }).first().click();
    await page.locator("[data-ontology-import-input]").setInputFiles(KOLS);
    await page.locator("[data-ontology-import-consent-covered]").waitFor({ timeout: 15000 });
    if (await page.locator("[data-ontology-import-consent]").count()) errors.push("[S2] 管理里已同意过邮箱，导入时不该再出同意书");
    await allViewports("S04-上传达人-已同意过");
    await page.locator("[data-ontology-import-submit]").click();
    await page.locator('[data-ontology-import-result="done"]').waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "完成" }).click();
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

  await step("S4 入口按钮：本体页「新建本体」→ 回首页、输入框里预选「搭本体」标签 + 预填（× 可取消）", async () => {
    // 「新建本体」在本体页空状态（已有公共本体后页头是「新建场景本体」）：到另一个空工作空间里看
    const ws = await ok("POST", "/workspaces", { name: "空工作空间" });
    const home = await page.evaluate(() => localStorage.getItem("kumi-workspace"));
    await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), ws.id ?? ws.workspace?.id);
    await page.goto(base + "/#/ontology");
    await page.reload();
    await uclickFree(page.getByRole("button", { name: "新建本体" }).first());
    const chip = page.locator('[data-composer-chip="build"][data-build-capability="ontology"]');
    await chip.waitFor({ timeout: 15000 });
    const ct = (await chip.innerText()).trim();
    if (!/新建本体/.test(ct)) errors.push(`[S4] 输入框里的能力标签应是「新建本体」（与页面按钮同名，一致性审查附录 A-4）：${ct}`);
    if (await page.locator("[data-home-build-intent]").count()) errors.push("[S4] 输入框上方不该再有搭建意图那一行");
    const v = await box.inputValue();
    if (v !== "帮我新建一个本体") errors.push(`[S4] 预填不对：${v}`);
    await allViewports("S07-新建本体-首页搭本体标签与预填");
    await noAgentWords("S4");
    await chip.getByRole("button", { name: "取消「新建本体」" }).click();
    await chip.waitFor({ state: "detached", timeout: 5000 });
    // 「+」菜单里「让 Kumi 搭」：所有者能看到全部五种
    await page.getByRole("button", { name: /^添加附件、引用资产/ }).first().click();
    const opts = await page.locator("[data-build-option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-build-option")));
    if (!["ontology", "integration", "app", "skill", "mcp"].every((k) => opts.includes(k))) errors.push(`[S4] 「+ → 让 Kumi 搭」应有五种：${opts.join(",")}`);
    if (!(await page.getByText("让 Kumi 搭", { exact: true }).count())) errors.push("[S4] 「+」菜单里没有「让 Kumi 搭」分组");
    await allViewports("S08-首页加号菜单-让Kumi搭");
    await page.keyboard.press("Escape");
    await box.fill("");
    await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), home);
  });

  // =========================== en / ja ===========================
  await collectNames().catch((e) => errors.push("[en] 读本体名字失败：" + e.message));
  const templateDialog = page.locator("[data-ontology-template-dialog]");
  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 概览、模板对话框、搭建会话、问答卡片`, async () => {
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
      await page.locator("[data-ontology-menu-template]").click();
      await templateDialog.waitFor({ timeout: 10000 });
      await templateDialog.locator('[data-ontology-template-platform="meta"]').waitFor({ timeout: 10000 });
      await allViewports("L02-模板对话框");
      await page.keyboard.press("Escape");
      await page.goto(base + `/#/c/${buildSid}`);
      await page.reload();
      await page.locator("[data-approval], [data-ontology-changes]").first().waitFor({ timeout: 15000 });
      const t = await badgeText();
      if (!/5\/5/.test(t) || t === "本体已发布 · 5/5" || (lang === "en" && /[一-鿿]/.test(t))) errors.push(`[${lang}] 搭建会话页头没翻译：${t}`);
      await convoViewports("L03-搭建会话", async () => page.locator("[data-ontology-changes]").first().scrollIntoViewIfNeeded(), { needEnd: false });
      await page.locator("[data-card]").last().scrollIntoViewIfNeeded();
      await convoViewports("L04-问答卡片", async () => page.locator("[data-card]").last().scrollIntoViewIfNeeded());
    });
  }
} finally {
  writeFileSync(join(out, "trace.txt"), trace.join("\n"));
  writeFileSync(join(out, "model-texts.txt"), modelTexts.join("\n---\n"));
  await browser?.close();
  server.kill();
  model.close();
  await fake.close();
}
for (const p of [...new Set(promptChecks)]) errors.push(`[系统提示词] ${p}`);
if (/buyer\d@example\.com|mei@example\.com|qiang@example\.com/.test(logs)) errors.push("服务器日志里有未打码的客户邮箱");
const clicks = journeyLog.reduce((n, x) => n + x.clicks, 0);
const decisions = journeyLog.reduce((n, x) => n + x.decisions, 0);
const segments = journeyLog.length;
if (!stopped) {
  if (segments > LIMITS.segments) errors.push(`[硬指标] 段数 ${segments} > ${LIMITS.segments}`);
  if (clicks > LIMITS.clicks) errors.push(`[硬指标] 点击 ${clicks} > ${LIMITS.clicks}`);
  if (decisions > LIMITS.decisions) errors.push(`[硬指标] 决定 ${decisions} > ${LIMITS.decisions}`);
}
writeFileSync(join(out, "trace.txt"), trace.join("\n"));
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, checks, errors, notes, journey: journeyLog, segments, clicks, decisions }, null, 2));
console.log(`第一次使用旅程 ${segments} 段（实测点击 ${clicks} 次、决定 ${decisions} 个；上限 ${LIMITS.segments} / ${LIMITS.clicks} / ${LIMITS.decisions}）；截图 ${shots} 张，几何检查 ${checks} 组：${out}`);
for (const x of journeyLog) console.log(`  ${x.name.split(" ")[0]} 点击 ${x.clicks} · 决定 ${x.decisions}`);
for (const n of notes) console.log("  · " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：\n` + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}
console.log("走查通过");
process.exit(0);
