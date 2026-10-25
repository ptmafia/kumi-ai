// 孵化：模板对不上时（docs/superpowers/specs/2026-10-25-h-design.md 第三节）——模型从白名单里声明孵化内容，服务端校验；
// 任何一项不合法就用最接近角色的模板值；整体读不了 → 失败（调用方退回通用模板）。不靠规则猜：这里只做白名单与长度校验。
import test from "node:test";
import assert from "node:assert/strict";
import { GENERIC_TEMPLATE, genericPlan, planFromDeclared, rolePlan, ROLE_TEMPLATES } from "../shared/hatch.ts";
import { parseUiConfig, REQUIRED_TODAY_SECTIONS } from "../shared/ui-config.ts";

const ok = { describes_work: true, role: "content", summary: "护肤品牌的小红书和抖音投放", sidebar: ["assets", "automations"], today: ["anomaly", "pending", "rule", "connection"], source: "other", source_name: "小红书" };

test("读懂了：角色、概括、侧栏、「今天」顺序、其他来源的名字；配置过界面 schema", () => {
  const r = planFromDeclared(JSON.stringify(ok))!;
  assert.equal(r.work, true);
  assert.equal(r.plan.via, "describe");
  assert.equal(r.plan.role, "content");
  assert.equal(r.plan.summary, "护肤品牌的小红书和抖音投放");
  assert.deepEqual(r.plan.config.sidebar.promoted.map((x) => (x.kind === "nav" ? x.key : x.ref)), ["assets", "automations"]);
  // 模型只从四个板块里挑；「广告落地页」（site，接好广告平台和 Ptengine 才有）按模板的位置补上（排在「等你处理」后面）
  assert.deepEqual(r.plan.config.today.sections, ["anomaly", "pending", "site", "rule", "connection"]);
  assert.equal(r.plan.platform, null);
  assert.equal(r.plan.source, "小红书");
  parseUiConfig(r.plan.config);
});

test("模型多写了围栏或前后的话也认；内置平台不带名字；没提到来源时用角色的首选平台", () => {
  const fenced = "好的：\n```json\n" + JSON.stringify({ ...ok, source: "shopify", source_name: "我的店" }) + "\n```\n";
  const r = planFromDeclared(fenced)!;
  assert.equal(r.plan.platform, "shopify");
  assert.equal(r.plan.source, undefined);
  const none = planFromDeclared({ ...ok, role: "ecommerce", source: "none" })!;
  assert.equal(none.plan.platform, rolePlan("ecommerce").platform);
  const ga = planFromDeclared({ ...ok, source: "google_ads" })!;
  assert.equal(ga.plan.platform, "google_ads");
  // 写了 other 却没有名字：当没提到
  assert.equal(planFromDeclared({ ...ok, source: "other", source_name: " " })!.plan.platform, "ptengine");
});

test("越界的项回落：未知入口去掉、超过 3 个截断；「今天」缺了等你处理 / 连接授权就补上、未知板块去掉；概括太长不要", () => {
  const r = planFromDeclared({ ...ok, role: "ads", sidebar: ["billing", "ontology", "assets", "automations", "connections"], today: ["goal", "anomaly"], summary: "x".repeat(80) })!;
  assert.deepEqual(r.plan.config.sidebar.promoted.map((x) => (x.kind === "nav" ? x.key : "")), ["ontology", "assets", "automations"]);
  for (const k of REQUIRED_TODAY_SECTIONS) assert.ok(r.plan.config.today.sections.includes(k), k);
  assert.ok(!r.plan.config.today.sections.includes("goal" as never));
  assert.equal(r.plan.summary, undefined);
  // 侧栏不是数组：用角色模板
  const t2 = planFromDeclared({ ...ok, role: "ads", sidebar: "automations" })!;
  assert.deepEqual(t2.plan.config.sidebar, ROLE_TEMPLATES.ads.sidebar);
  // 角色不认识：没有角色，侧栏 / 「今天」缺省用通用模板
  const t3 = planFromDeclared({ describes_work: true, role: "ceo" })!;
  assert.equal(t3.plan.role, null);
  assert.deepEqual(t3.plan.config, GENERIC_TEMPLATE);
});

test("不是在说自己做什么 → work = false；读不了（不是 JSON、没有 describes_work）→ null", () => {
  assert.equal(planFromDeclared({ describes_work: false })!.work, false);
  assert.equal(planFromDeclared("我不知道"), null);
  assert.equal(planFromDeclared({ role: "ads" }), null);
  assert.equal(planFromDeclared(null), null);
});

test("通用模板：自动化与连接提到侧栏、「今天」四个板块；没有角色、没有首选平台", () => {
  const g = genericPlan();
  assert.equal(g.via, "generic");
  assert.equal(g.role, null);
  assert.equal(g.platform, null);
  parseUiConfig(g.config);
  assert.deepEqual(g.config.sidebar.promoted.map((x) => (x.kind === "nav" ? x.key : "")), ["automations", "connections"]);
  assert.equal(genericPlan("fallback").via, "fallback");
});

const { declareHatch } = await import("../server/onboarding/describe.ts");
const ctx = { workspaceId: "w", userId: "u", role: "owner" as const };

test("declareHatch：读懂 → work；不是描述 → other；模型出错、超时、回了读不了的东西 → failed（调用方退回通用模板）", async () => {
  let seen = "";
  const work = await declareHatch(ctx, "我负责护肤品牌的小红书", "zh", { complete: async (_c, system, user) => ((seen = system + user), JSON.stringify(ok)) });
  assert.equal(work.kind, "work");
  assert.match(seen, /describes_work/);
  assert.match(seen, /我负责护肤品牌的小红书/);
  assert.equal((await declareHatch(ctx, "你能做什么", "zh", { complete: async () => JSON.stringify({ describes_work: false }) })).kind, "other");
  assert.equal((await declareHatch(ctx, "x", "zh", { complete: async () => Promise.reject(new Error("boom")) })).kind, "failed");
  assert.equal((await declareHatch(ctx, "x", "zh", { complete: async () => "嗯" })).kind, "failed");
  const slow = await declareHatch(ctx, "x", "zh", { complete: (_c, _s, _u, signal) => new Promise((_r, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))), timeoutMs: 30 });
  assert.equal(slow.kind, "failed");
});

test("思考型模型：思考算在输出里、关不掉（真实对照 Sonnet 5.5：300 tokens 截断回空、10–20 秒），输出上限与时限给足", async () => {
  const d = await import("../server/onboarding/describe.ts");
  assert.ok(d.DECLARE_MAX_TOKENS >= 2000, String(d.DECLARE_MAX_TOKENS));
  assert.ok(d.DECLARE_TIMEOUT_MS >= 25_000, String(d.DECLARE_TIMEOUT_MS));
});
