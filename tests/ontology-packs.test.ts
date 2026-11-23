// 平台数据包与平台识别（计划 M2-2）：四个包（Meta 广告、Google Ads、Shopify、GA4）的片段在三种语言下都能过 validateDef 与 lint
// （0 error、没有缺业务说明），只引用标准读动作；录制样本按映射取值后的类型与数值和手算一致（含空页、最后一页、(not set)）；
// 平台识别不看集成名；缺集成 / 缺动作 / 草稿 / 没连接 / 缺设置给结构化的下一步；两个广告包合并后 campaign 只有一个类型、两个来源。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACKS, packOf, detectPlatform, detectScores, applyPack, mapResponse, runSampleChecks, packSettingDefaults } from "../server/ontology/packs/index.ts";
import { mergeDefs, mergeFragment } from "../shared/ontology/merge.ts";
import { parseDef } from "../shared/ontology/schema.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { lintDef } from "../shared/ontology/lint.ts";
import { lintExpr } from "../shared/ontology/expr.ts";
import { isStepNext } from "../shared/ontology/step-next.ts";
import { flattenTabular } from "../server/ontology/mcp-source.ts";
import { KUMI_READ_ACTIONS } from "../server/ontology/packs/ptengine.ts";
import { STANDARD_ACTIONS, STANDARD_PLATFORMS, standardActionNames, type StandardPlatform } from "../shared/ontology/standard-actions.ts";
import { emptyDef, isMetricReuse, type MetricDef, type OntologyDef } from "../shared/ontology/types.ts";
import type { IntegrationConfig } from "../shared/types.ts";
import type { Locale } from "../shared/i18n/index.ts";

const FIX = join(import.meta.dirname, "fixtures/ontology/packs");
const sample = (file: string) => JSON.parse(readFileSync(join(FIX, file), "utf8")) as Record<string, unknown[]>;
const PLATFORMS: StandardPlatform[] = ["meta", "google_ads", "shopify", "ga4", "ptengine"];
const SETTINGS: Record<StandardPlatform, Record<string, string>> = {
  meta: { meta_account_id: "act_1001" },
  google_ads: { google_customer_id: "1234567890" },
  shopify: {},
  ga4: { ga4_property_id: "555000" },
  ptengine: { ptengine_profile_id: "pt_demo01", ptengine_goal_id: "goal-lead-1" },
};
const frag = (p: StandardPlatform, locale: Locale = "zh", settings: Record<string, string> = SETTINGS[p]) =>
  packOf(p).fragment({ integration: STANDARD_PLATFORMS[p].slug, settings: { ...packSettingDefaults(p), ...settings }, locale, timezone: "Asia/Shanghai", currency: "CNY" });
const metricsOf = (d: OntologyDef) => d.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[];
const CJK = /[぀-ヿ㐀-鿿]/;

/** 一份定义里所有给人看的文字（标题、说明、关系两头的说法、度量标题、说明条目） */
function texts(d: OntologyDef): string[] {
  const out: string[] = [];
  for (const t of d.types) {
    out.push(t.title, t.description ?? "");
    for (const p of t.properties) out.push(p.title, p.description ?? "", ...(p.options ?? []).map((o) => o.label ?? ""));
  }
  for (const l of d.links) out.push(l.title, l.inverseTitle, l.description ?? "");
  for (const m of d.measures) out.push(m.title);
  for (const m of metricsOf(d)) out.push(m.title, m.description);
  for (const g of d.guidance) out.push(g.text);
  return out.filter(Boolean);
}

const validate = (d: OntologyDef) => validateDef(d, { layer: "core", slug: "core", checkExpr: lintExpr as never }).filter((i) => i.severity === "error");

test("五个包都在：平台、版本、API 版本、核对日期、维护节奏（每季度核一次）", () => {
  assert.deepEqual(PACKS.map((p) => p.platform), PLATFORMS);
  for (const p of PACKS) {
    assert.match(p.version, /^\d+$/);
    assert.ok(p.apiVersion, p.platform);
    assert.match(p.verifiedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(p.pitfalls.length >= 2, `${p.platform} 至少写两条陷阱`);
    assert.ok(p.backfill.days >= 0 && p.backfill.reason);
    for (const x of p.pitfalls) assert.ok(x.id && x.text);
  }
});

for (const p of PLATFORMS)
  test(`${p}：中英日三种语言的片段都能过 schema、validateDef、lint（0 error，没有缺业务说明），英文里没有中文`, () => {
    for (const locale of ["zh", "en", "ja"] as Locale[]) {
      const d = frag(p, locale);
      parseDef(d);
      assert.deepEqual(validate(d), [], `${p}/${locale} validateDef`);
      const lint = lintDef(d);
      assert.deepEqual(lint.filter((i) => i.severity === "error"), [], `${p}/${locale} lint error`);
      assert.deepEqual(lint.filter((i) => i.code === "lint_no_description"), [], `${p}/${locale} 缺业务说明`);
      // 每个属性也有说明（lint 只查类型、关系、指标、验证规则）
      for (const t of d.types) for (const pr of t.properties) assert.ok(pr.description?.trim(), `${p}/${locale} ${t.name}.${pr.name} 没有说明`);
      if (locale === "en") for (const s of texts(d)) assert.doesNotMatch(s, CJK, `${p}/en 没翻译：${s}`);
      if (locale === "ja") {
        const zh = texts(frag(p, "zh"));
        const ja = texts(d);
        const same = ja.filter((s, i) => s === zh[i] && CJK.test(s));
        assert.deepEqual(same, [], `${p}/ja 没翻译`);
      }
    }
  });

test("只引用标准读动作：每个来源的动作都是这个平台的标准读动作，带 pack 标记；requiredActions = 来源 + 设置候选 + 对账要用的", () => {
  for (const pack of PACKS) {
    const d = frag(pack.platform);
    const std = new Set(standardActionNames(pack.platform));
    const used = new Set<string>();
    for (const t of d.types)
      for (const s of t.sources ?? []) {
        // Kumi 自己答的读动作（Ptengine 数据包的落地页区块）不是平台的动作，也不要求集成里有
        const kumi = KUMI_READ_ACTIONS.some((a) => a.name === s.action);
        assert.ok(std.has(s.action) || (pack.platform === "ptengine" && kumi), `${pack.platform} ${s.id} 用了非标准动作 ${s.action}`);
        assert.deepEqual(s.pack, { platform: pack.platform, version: pack.version });
        assert.equal(s.integration, STANDARD_PLATFORMS[pack.platform].slug);
        if (!kumi) used.add(s.action);
      }
    for (const st of pack.settings) if (st.from) used.add(st.from.action);
    for (const r of pack.reconcile ?? []) used.add(r.action);
    // 可选动作（Shopify 的商品与库存）不算必需：集成里没有时不挡套用
    const optional = new Set(pack.optionalActions ?? []);
    assert.deepEqual([...pack.requiredActions].sort(), [...used].filter((a) => !optional.has(a)).sort(), pack.platform);
    // get_product_inventory 不是哪个来源的动作：款式来源按商品取时直接读用（live.ts directInventory）
    for (const a of optional) assert.ok((used.has(a) || (pack.platform === "shopify" && a === "get_product_inventory")) && std.has(a), `${pack.platform} 可选动作 ${a}`);
    for (const a of pack.requiredActions) assert.ok(std.has(a));
  }
  // 集成标识跟着用户的集成走
  const d = packOf("meta").fragment({ integration: "my-fb", settings: SETTINGS.meta });
  assert.ok(d.types.every((t) => (t.sources ?? []).every((s) => s.integration === "my-fb")));
});

// ---------------------------------------------------------------- 录制样本 → 属性值（手算）

test("Meta：账户主键用不带 act_ 的编号（和活动、花费对得上）；预算是最小单位 ×0.01（日元等无小数币种 ×1）；花费是字符串转数字；转化只取一种（默认 omni_purchase），不把 purchase / omni_purchase / pixel_purchase 相加", () => {
  const s = sample("meta.json");
  const d = frag("meta");
  const accounts = mapResponse(d, "meta_accounts", s.meta_accounts[0], SETTINGS.meta);
  assert.deepEqual(accounts.rows, [{ platform: "meta", external_id: "1001", name: "Kumi 旗舰店", currency: "CNY", account_timezone: "Asia/Shanghai" }]);

  const camps = s.meta_campaigns.flatMap((page) => mapResponse(d, "meta_campaigns", page, SETTINGS.meta).rows);
  assert.deepEqual(
    camps.map((r) => [r.external_id, r.account_id, r.name, r.status, r.daily_budget]),
    [
      ["23850000001", "1001", "双11 拉新", "active", 500],
      ["23850000002", "1001", "双11 再营销", "paused", null],
      ["23850000003", "1001", "日常 品牌", "active", 88.88],
    ],
  );
  assert.deepEqual(mapResponse(d, "meta_campaigns", s.meta_campaigns[2], SETTINGS.meta).rows, [], "空页");
  // 日元账户：预算不除 100
  const jpy = frag("meta", "zh", { ...SETTINGS.meta, meta_account_currency: "JPY" });
  assert.equal(mapResponse(jpy, "meta_campaigns", s.meta_campaigns[1], SETTINGS.meta).rows[0].daily_budget, 8888);

  const settings = { ...packSettingDefaults("meta"), ...SETTINGS.meta };
  const spend = s.meta_insights.flatMap((page) => mapResponse(d, "meta_insights", page, settings).rows);
  assert.deepEqual(spend, [
    { platform: "meta", account_id: "1001", campaign_id: "23850000001", campaign_name: "双11 拉新", spend_date: "2026-11-01", spend: 123.45, impressions: 10000, clicks: 250, conversions: 9, conversion_value: 450.75, currency: "CNY" },
    { platform: "meta", account_id: "1001", campaign_id: "23850000003", campaign_name: "日常 品牌", spend_date: "2026-11-02", spend: 0.5, impressions: 40, clicks: 0, conversions: 0, conversion_value: 0, currency: "CNY" },
  ]);
  // 改成按 purchase 算：只取 purchase 那一项
  const p2 = mapResponse(d, "meta_insights", s.meta_insights[0], { ...settings, meta_conversion_action: "purchase" }).rows[0];
  assert.deepEqual([p2.conversions, p2.conversion_value], [8, 400.5]);
  // 不请求 7d_view / 28d_view
  const insights = d.types.find((t) => t.name === "ad_spend_daily")!.sources![0];
  assert.doesNotMatch(JSON.stringify(insights.input), /7d_view|28d_view/);
});

test("Google Ads：micros ÷ 1,000,000；省略的 0 指标按 0；没有 results 键的空页是 0 条；7 天切块；账户来自 customer 查询", () => {
  const s = sample("google-ads.json");
  const d = frag("google_ads");
  assert.deepEqual(mapResponse(d, "google_accounts", s.google_accounts[0], SETTINGS.google_ads).rows, [
    { platform: "google_ads", external_id: "1234567890", name: "Kumi Google", currency: "USD", account_timezone: "America/Los_Angeles" },
  ]);
  const camps = s.google_campaigns.flatMap((page) => mapResponse(d, "google_campaigns", page, SETTINGS.google_ads).rows);
  assert.deepEqual(
    camps.map((r) => [r.platform, r.external_id, r.account_id, r.name, r.status, r.daily_budget]),
    [
      ["google_ads", "9001", "1234567890", "Brand Search", "enabled", 25],
      ["google_ads", "9002", "1234567890", "双11 PMax", "paused", 1.5],
    ],
  );
  const spend = s.google_spend.flatMap((page) => mapResponse(d, "google_spend", page, SETTINGS.google_ads).rows);
  assert.deepEqual(spend, [
    { platform: "google_ads", account_id: "1234567890", campaign_id: "9001", campaign_name: "Brand Search", spend_date: "2026-11-01", spend: 1.23, impressions: 2000, clicks: 80, conversions: 3.5, conversion_value: 210.25, currency: "USD" },
    { platform: "google_ads", account_id: "1234567890", campaign_id: "9002", campaign_name: "双11 PMax", spend_date: "2026-11-02", spend: 0.99, impressions: 15, clicks: 0, conversions: 0, conversion_value: 0, currency: "USD" },
  ]);
  const src = d.types.find((t) => t.name === "ad_spend_daily")!.sources![0];
  assert.equal(src.rangeChunkDays, 7);
  assert.match(String(src.input.query), /BETWEEN '\{\{range\.from\}\}' AND '\{\{range\.to\}\}'/);
});

test("Shopify：金额字符串转数字；客户编号取 gid 末尾的数字；游客订单客户为空；第几单、末次访问的 UTM；测试与取消的订单有标记；邮箱是联系方式（实时查询时打码）", () => {
  const s = sample("shopify.json");
  const d = frag("shopify");
  assert.deepEqual(mapResponse(d, "shopify_shop", s.shopify_shop[0], {}).rows, [{ shop_id: "1", name: "Kumi Store", domain: "kumi-store.myshopify.com", shop_timezone: "Asia/Tokyo", currency: "JPY" }]);
  const orders = s.shopify_orders.flatMap((page) => mapResponse(d, "shopify_orders", page, {}).rows);
  assert.equal(orders.length, 2, "第一页 + 最后一页，空页 0 条");
  assert.deepEqual(orders[0], {
    order_id: "5001", order_name: "#1001", created_at: "2026-11-01T15:30:00.000Z", total: 12800, subtotal: 12000, discounts: 1000, shipping: 1800, tax: 1163, refunded: 0, currency: "JPY",
    customer_id: "701", customer_order_index: 1, email: "hanako@example.com", is_test: false, cancelled_at: null, source_name: "web", utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "双11 拉新",
  });
  assert.deepEqual([orders[1].customer_id, orders[1].customer_order_index, orders[1].is_test, orders[1].cancelled_at, orders[1].refunded, orders[1].utm_source], [null, null, true, "2026-11-03T00:00:00.000Z", 5400, null]);
  const order = d.types.find((t) => t.name === "order")!;
  assert.equal(order.properties.find((p) => p.name === "email")!.pii, "contact");
  const customers = s.shopify_customers.flatMap((page) => mapResponse(d, "shopify_customers", page, {}).rows);
  assert.deepEqual(customers.map((c) => [c.customer_id, c.orders_count, c.amount_spent, c.currency, c.email]), [["701", 3, 38400, "JPY", "hanako@example.com"], ["702", 0, 0, "JPY", null]]);
  assert.equal(d.types.find((t) => t.name === "customer")!.properties.find((p) => p.name === "email")!.pii, "contact");
});

test("GA4：日期 YYYYMMDD → YYYY-MM-DD；来源 / 媒介拆成两列；(not set) 照常保留（是正常取值，也是主键的一部分）；没有 rows 键的空页是 0 条；值是字符串转数字", () => {
  const s = sample("ga4.json");
  const d = frag("ga4");
  const sessions = s.ga4_sessions.flatMap((page) => mapResponse(d, "ga4_sessions", page, SETTINGS.ga4).rows);
  assert.deepEqual(sessions, [
    { session_date: "2026-11-01", source_medium: "google / cpc", source: "google", medium: "cpc", campaign_name: "双11 Search", sessions: 1200, engaged_sessions: 800, key_events: 36 },
    { session_date: "2026-11-01", source_medium: "(direct) / (none)", source: "(direct)", medium: "(none)", campaign_name: "(not set)", sessions: 300, engaged_sessions: 120, key_events: 4.5 },
    { session_date: "2026-11-02", source_medium: "facebook / paid_social", source: "facebook", medium: "paid_social", campaign_name: "双11 拉新", sessions: 450, engaged_sessions: 200, key_events: 9 },
  ]);
  const pages = s.ga4_landing_pages.flatMap((page) => mapResponse(d, "ga4_landing_pages", page, SETTINGS.ga4).rows);
  assert.deepEqual(pages, [
    { session_date: "2026-11-01", landing_page: "/products/kumi-tee", sessions: 640, engaged_sessions: 400, key_events: 21 },
    { session_date: "2026-11-01", landing_page: "(not set)", sessions: 12, engaged_sessions: 0, key_events: 0 },
  ]);
  // 维度顺序和映射的位置一致
  const src = d.types.find((t) => t.name === "session_daily")!.sources![0];
  assert.deepEqual((src.input.dimensions as { name: string }[]).map((x) => x.name), ["date", "sessionSourceMedium", "sessionCampaignName"]);
  assert.equal(src.page?.style, "offset");
});

test("样本校验：录制样本全过；字段缺了、类型不对时按来源指出（只给字段和条数，不带值）", () => {
  const files: Record<StandardPlatform, string> = { meta: "meta.json", google_ads: "google-ads.json", shopify: "shopify.json", ga4: "ga4.json", ptengine: "ptengine.json" };
  for (const p of PLATFORMS) {
    const s = sample(files[p]);
    // Ptengine（MCP）：表格形状的返回由 mcp-source.ts 摊成 records 再交给数据包
    for (const chk of packOf(p).sampleChecks) assert.deepEqual(runSampleChecks(p, chk.source, p === "ptengine" ? flattenTabular(s[chk.source][0]) : s[chk.source][0]), [], `${p} ${chk.source}`);
  }
  const bad = { data: [{ campaign_id: "1", date_start: "2026-11-01", spend: 12 }, { campaign_id: "2", date_start: "2026-11-01" }] };
  const issues = runSampleChecks("meta", "meta_insights", bad);
  assert.deepEqual(
    issues.map((i) => [i.field, i.problem, i.count]),
    [
      ["/spend", "type", 1],
      ["/spend", "missing", 1],
      ["/account_currency", "missing", 2],
    ].sort(),
  );
  assert.ok(!JSON.stringify(issues).includes("2026-11-01"), "不带值");
});

// ---------------------------------------------------------------- 平台识别

type IntegrationAction = IntegrationConfig["actions"][number];
const action = (name: string, method: string, path: string, input?: unknown) =>
  ({ name, title: name, description: "", method, path, input: input ?? { type: "object", properties: {} }, effect: "read" }) as IntegrationAction;
const stdActions = (p: StandardPlatform, only?: string[]) =>
  STANDARD_ACTIONS.filter((a) => a.platform === p && (!only || only.includes(a.name))).map((a) => action(a.name, a.method, a.path, a.input));
const cfg = (baseUrl: string, actions: ReturnType<typeof action>[], slug = "whatever-1"): IntegrationConfig => ({ slug, description: "", baseUrl, auth: { type: "bearer" }, credentialScope: "workspace", headers: {}, actions, status: "ready" });

test("平台识别：看地址与动作指纹，集成名 / 标识乱写也认得出；只认地址时也给平台；不相干的集成是 unknown", () => {
  assert.equal(detectPlatform(cfg("https://graph.facebook.com/v26.0", [], "fb-xyz")).platform, "meta");
  assert.equal(detectPlatform(cfg("https://googleads.googleapis.com/v25", [])).platform, "google_ads");
  assert.equal(detectPlatform(cfg("https://kumi-store.myshopify.com/admin/api/2026-10", [])).platform, "shopify");
  assert.equal(detectPlatform(cfg("https://analyticsdata.googleapis.com/v1beta", [])).platform, "ga4");
  // 本地假平台（地址认不出）：按动作指纹
  for (const p of PLATFORMS) {
    const r = detectPlatform(cfg("http://127.0.0.1:9999/x", stdActions(p), "zz-" + p));
    assert.equal(r.platform, p, p);
    assert.ok(r.confidence >= 0.4 && r.confidence <= 1);
  }
  // 动作名改了，但方法 + 路径一样：也认得出
  const renamed = stdActions("meta").map((a) => ({ ...a, name: "a_" + a.name }));
  assert.equal(detectPlatform(cfg("http://127.0.0.1/x", renamed)).platform, "meta");
  // 地址 + 全部标准动作 + 建议标识 → 满分
  assert.equal(detectPlatform(cfg("https://graph.facebook.com/v26.0", stdActions("meta"), "meta-ads")).confidence, 1);
  // 不相干
  assert.deepEqual(detectPlatform(cfg("https://api.github.com", [action("list_issues", "GET", "/repos/{owner}/{repo}/issues")])), { platform: "unknown", confidence: 0 });
  // GitHub 的 GraphQL 也是 /graphql，不能当成 Shopify
  assert.equal(detectPlatform(cfg("https://api.github.com", [action("graphql", "POST", "/graphql.json")])).platform, "unknown");
  // 每个平台都有分数
  assert.deepEqual(Object.keys(detectScores(cfg("https://graph.facebook.com/v26.0", []))).sort(), [...PLATFORMS].sort());
});

// ---------------------------------------------------------------- 套用：问题与下一步

const integ = (p: StandardPlatform, over: Partial<IntegrationConfig> = {}, only?: string[]) => ({ id: "integration_" + p, name: "我的 " + p, data: { ...cfg("http://127.0.0.1/x", stdActions(p, only), STANDARD_PLATFORMS[p].slug), ...over } });

test("套用：没有集成 → 用集成构建助手接入（预填平台与要建的标准读动作）；片段照样给出，按建议标识引用", () => {
  const r = applyPack("meta", null, {});
  assert.equal(r.problems[0].code, "integration_missing");
  const next = r.problems[0].next!;
  assert.ok(isStepNext(next));
  assert.deepEqual(next, { kind: "build_integration", integration: "meta-ads", platform: "meta", actions: ["get_insights", "list_ad_accounts", "list_campaigns"] });
  assert.ok(r.fragment.types.length >= 3);
  assert.equal(r.fragment.types[0].sources![0].integration, "meta-ads");
  // 缺集成时不再报缺设置之外的东西（先接入）
  assert.deepEqual(r.problems.map((p) => p.code), ["integration_missing", "setting_missing"]);
});

test("套用：集成已有、少了标准动作 → 让集成构建助手给这个集成补上（add_actions，不另建）；同名但写法不对的也一起补", () => {
  const r = applyPack("meta", integ("meta", {}, ["list_ad_accounts"]), SETTINGS.meta);
  const p = r.problems.find((x) => x.code === "actions_missing")!;
  assert.deepEqual(p.next, { kind: "add_actions", integrationId: "integration_meta", integration: "meta-ads", name: "我的 meta", platform: "meta", actions: ["get_insights", "list_campaigns"] });
  assert.ok(isStepNext(p.next));
  assert.ok(!r.problems.some((x) => x.next?.kind === "build_integration"), "不另建集成");
  assert.deepEqual(r.missing, ["get_insights", "list_campaigns"]);

  const wrong = integ("meta");
  wrong.data.actions = wrong.data.actions.map((a) => (a.name === "get_insights" ? { ...a, path: "/{ad_account_id}/stats" } : a));
  const r2 = applyPack("meta", wrong, SETTINGS.meta);
  const p2 = r2.problems.find((x) => x.code === "actions_mismatch")!;
  assert.deepEqual(p2.params?.actions, "get_insights");
  assert.equal(p2.next?.kind, "add_actions");
  assert.deepEqual((p2.next as { actions: string[] }).actions, ["get_insights"]);
});

test("套用：集成还是草稿 → 去发布；没连接 → 去连接；缺设置 → 去填写（有默认值的设置自动补上）；全齐时没有问题", () => {
  const draft = applyPack("google_ads", integ("google_ads", { status: "draft" }), SETTINGS.google_ads);
  assert.deepEqual(draft.problems.map((p) => [p.code, p.next?.kind]), [["integration_draft", "fix_integration"]]);
  const off = applyPack("google_ads", integ("google_ads"), SETTINGS.google_ads, { connected: false });
  assert.deepEqual(off.problems.map((p) => [p.code, p.next]), [["not_connected", { kind: "connect", integrationId: "integration_google_ads", connectUrl: "#/connections/integrations?id=integration_google_ads" }]]);
  const noSetting = applyPack("ga4", integ("ga4"), {});
  assert.deepEqual(noSetting.problems.map((p) => [p.code, p.next]), [["setting_missing", { kind: "settings", setting: "ga4_property_id" }]]);
  const ok = applyPack("meta", integ("meta"), SETTINGS.meta, { connected: true });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.settings.meta_conversion_action, "omni_purchase", "默认值");
  assert.equal(ok.settings.meta_account_id, "act_1001");
  // 用户的集成标识不是建议的那个：片段跟着用户的走
  const mine = applyPack("shopify", { ...integ("shopify"), data: { ...integ("shopify").data, slug: "kumi-shop" } }, {});
  assert.ok(mine.fragment.types.every((t) => (t.sources ?? []).every((s) => s.integration === "kumi-shop")));
  // 问题文案是源文案，参数不含凭据
  for (const p of [...draft.problems, ...off.problems, ...noSetting.problems]) assert.ok(CJK.test(p.message));
});

test("设置：账户从标准动作里选（Meta 广告账户、Google 客户账号），GA4 媒体资源编号让用户填并说明在哪找", () => {
  const meta = packOf("meta").settings.find((s) => s.key === "meta_account_id")!;
  assert.equal(meta.required, true);
  assert.equal(meta.from?.action, "list_ad_accounts");
  const g = packOf("google_ads").settings.find((s) => s.key === "google_customer_id")!;
  assert.equal(g.from?.action, "list_accessible_customers");
  const ga4 = packOf("ga4").settings.find((s) => s.key === "ga4_property_id")!;
  assert.equal(ga4.from, undefined);
  assert.ok(ga4.help);
  for (const pack of PACKS) for (const s of pack.settings) assert.ok(s.title && s.help, `${pack.platform}.${s.key}`);
});

// ---------------------------------------------------------------- 合并

test("合并两个广告包：campaign 只有一个类型、两个来源；平台选项合在一起；指标不重复；整份能过校验与 lint", () => {
  let d = emptyDef();
  for (const p of ["meta", "google_ads"] as StandardPlatform[]) d = mergeDefs(d, frag(p));
  const campaign = d.types.filter((t) => t.name === "campaign");
  assert.equal(campaign.length, 1);
  assert.deepEqual(campaign[0].sources!.map((s) => s.id), ["meta_campaigns", "google_campaigns"]);
  assert.deepEqual(campaign[0].properties.find((p) => p.name === "platform")!.options!.map((o) => o.value), ["meta", "google_ads"]);
  assert.deepEqual(d.types.find((t) => t.name === "ad_spend_daily")!.sources!.map((s) => s.id), ["meta_insights", "google_spend"]);
  // 按日期切块：Google 7 天（每页固定 10,000 行）、Meta insights 31 天（官方最佳实践：单次数据量有上限，按日期范围拆小）
  assert.deepEqual(d.types.find((t) => t.name === "ad_spend_daily")!.sources!.map((s) => s.rangeChunkDays), [31, 7]);
  const names = metricsOf(d).map((m) => m.name);
  assert.equal(new Set(names).size, names.length);
  assert.equal(new Set(d.links.map((l) => l.name)).size, d.links.length);
  // 全部包合并（GA4 与 Ptengine 同时在也不撞名）
  for (const p of ["shopify", "ga4", "ptengine"] as StandardPlatform[]) d = mergeDefs(d, frag(p));
  assert.deepEqual(validate(d), []);
  assert.deepEqual(lintDef(d).filter((i) => i.severity === "error" || i.code === "lint_no_description"), []);
  assert.deepEqual(d.types.map((t) => t.name).sort(), ["ab_test", "ab_test_daily", "ab_test_variant", "ad_account", "ad_spend_daily", "audience_segment", "campaign", "campaign_landing", "campaign_param", "campaign_visit_daily", "channel_visit_daily", "customer", "goal_conversion_daily", "landing_page_block", "landing_page_daily", "landing_page_visit_daily", "onsite_daily", "onsite_message", "order", "product", "product_variant", "session_daily", "shop", "site_visit_daily"]);
});

test("合并进已有公共本体：不改用户写的标题和说明、已有指标不覆盖；只补缺的属性、来源、选项；产出变更（ChangeOp）", () => {
  const core = mergeDefs(emptyDef(), frag("meta"));
  const camp = core.types.find((t) => t.name === "campaign")!;
  camp.title = "我们的广告活动";
  camp.description = "团队自己写的说明";
  const spend = metricsOf(core).find((m) => m.name === "spend")!;
  spend.description = "团队口径";
  const changes = mergeFragment(core, frag("google_ads"));
  const merged = mergeDefs(core, frag("google_ads"));
  assert.equal(merged.types.find((t) => t.name === "campaign")!.title, "我们的广告活动");
  assert.equal(merged.types.find((t) => t.name === "campaign")!.description, "团队自己写的说明");
  assert.equal(metricsOf(merged).find((m) => m.name === "spend")!.description, "团队口径");
  assert.ok(changes.some((c) => c.op === "add" && c.kind === "source" && c.name === "google_campaigns"));
  assert.ok(changes.some((c) => c.kind === "property" && c.type === "campaign" && c.name === "platform" && c.op === "update"), "平台选项放宽");
  assert.ok(!changes.some((c) => c.op === "remove"), "合并不删东西");
  assert.ok(!changes.some((c) => c.kind === "metric"), "已有指标不动");
  // 再合并一次同一个包：没有变更
  assert.deepEqual(mergeFragment(merged, frag("google_ads")), []);
});

test("集成动作（P1 N3）：两个广告包各带暂停 / 恢复 / 调整日预算，绑定自己平台的标准写动作；合并后同名动作带两个平台的绑定、过校验；反向动作互指；默认不能自动执行", () => {
  for (const p of ["meta", "google_ads"] as const) {
    const d = frag(p);
    assert.deepEqual(d.actions.map((a) => a.name), ["pause_campaign", "resume_campaign", "adjust_campaign_budget"]);
    for (const a of d.actions) {
      assert.equal(a.kind, "integration");
      assert.equal(a.automatable, false);
      assert.deepEqual(a.integration!.map((b) => b.when), [`platform == '${p}'`]);
      assert.ok(a.integration!.every((b) => b.standard.startsWith(`${p}.`)));
    }
  }
  const merged = mergeDefs(mergeDefs(emptyDef(), frag("meta")), frag("google_ads"));
  const by = (n: string) => merged.actions.find((a) => a.name === n)!;
  assert.deepEqual(by("pause_campaign").integration!.map((b) => b.standard), ["meta.update_campaign_status", "google_ads.mutate_campaign_status"]);
  assert.deepEqual(by("adjust_campaign_budget").integration!.map((b) => b.standard), ["meta.update_campaign_budget", "google_ads.mutate_campaign_budget"]);
  assert.equal(by("pause_campaign").inverse, "resume_campaign");
  assert.equal(by("resume_campaign").inverse, "pause_campaign");
  assert.equal(by("adjust_campaign_budget").approval!.note, "调整超过 20% 时先请你确认");
  const budget = (by("adjust_campaign_budget").parameters.properties as Record<string, { minimum?: number; maximum?: number }>).daily_budget;
  assert.ok(budget.minimum! > 0 && budget.maximum! > budget.minimum!);
  const issues = validate(merged).filter((i) => i.path.startsWith("actions"));
  assert.deepEqual(issues, []);
  // 再合并一次不重复绑定
  assert.equal(mergeDefs(merged, frag("meta")).actions.find((a) => a.name === "pause_campaign")!.integration!.length, 2);
});

test("广告包只带自己平台的字段（演示走查：只接了 Meta，重新套用时变更卡冒出「广告活动 · 预算编号（Google Ads）」）", () => {
  const campaignProps = (d: OntologyDef) => d.types.find((t) => t.name === "campaign")!.properties.map((p) => p.name);
  assert.ok(!campaignProps(frag("meta")).includes("budget_id"), "预算编号只有 Google Ads 有");
  assert.ok(campaignProps(frag("google_ads")).includes("budget_id"));
  // 只接 Meta 的公共本体（不带预算编号）：再套一次 Meta 包没有任何变更
  const core = mergeDefs(emptyDef(), frag("meta"));
  const camp = core.types.find((t) => t.name === "campaign")!;
  camp.properties = camp.properties.filter((p) => p.name !== "budget_id");
  assert.deepEqual(mergeFragment(core, frag("meta")), []);
  // 两个都接时照样有（Google Ads 调整日预算要用）
  assert.ok(campaignProps(mergeDefs(core, frag("google_ads"))).includes("budget_id"));
});

// ---------------------------------------------------------------- Ptengine（走 MCP）

test("Ptengine：表格（columns + rows）摊成按列名取值的记录；按天的来源日期取自 time_range；比例按访问次数折算成次数；留资按设置里的目标列取", () => {
  const s = sample("ptengine.json");
  const d = frag("ptengine");
  const rows = (src: string) => mapResponse(d, src, flattenTabular(s[src][0]), SETTINGS.ptengine).rows;
  assert.deepEqual(rows("ptengine_site_daily"), [
    { visit_date: "2026-11-02", sessions: 1200, visitors: 1000, bounced_sessions: 720, pageviews: 3600, clicks: 3610, duration_seconds: 108000 },
    { visit_date: "2026-11-01", sessions: 1000, visitors: 800, bounced_sessions: 500, pageviews: 3000, clicks: 3010, duration_seconds: 60000 },
  ]);
  const ch = rows("ptengine_channel_daily");
  assert.deepEqual(
    ch.map((r) => [r.visit_date, r.source_channel, r.channel_type, r.source, r.sessions, r.bounced_sessions]),
    [
      ["2026-11-01", "Campaign $$ facebook", "Campaign", "facebook", 600, 420],
      ["2026-11-01", "Direct", "Direct", null, 300, 120],
      ["2026-11-01", "Search $$ google", "Search", "google", 100, 50],
    ],
  );
  // 没带活动参数（平台回空串）记成 (not set)：也是主键的一部分，不然整组被丢掉
  assert.deepEqual(rows("ptengine_campaign_daily").map((r) => [r.visit_date, r.utm_campaign, r.sessions]), [["2026-11-01", "2611_retarget", 400], ["2026-11-01", "(not set)", 600]]);
  // 商品页的落地页认出商品链接名（小写）；首页没有
  assert.deepEqual(rows("ptengine_landing_daily").map((r) => [r.landing_page, r.product_handle]), [["/products/Kumi-Tee", "kumi-tee"], ["/", null]]);
  assert.deepEqual(rows("ptengine_goal_daily").map((r) => [r.utm_campaign, r.converters, r.active_visitors]), [["2611_retarget", 17, 340], ["(not set)", 4, 440]]);
  assert.deepEqual(rows("ptengine_utm_campaigns").map((r) => [r.utm_campaign, r.sessions_90d]), [["2611_retarget", 8000], ["2611_prospecting", 5000]]);
  // 来源的入参：站点来自设置、按天的来源一块一天，日期写进 timeRange（{ key: "custom", startTime, endTime }，含两端）；留资带上目标
  const src = (id: string) => d.types.flatMap((t) => t.sources ?? []).find((x) => x.id === id)!;
  assert.deepEqual(src("ptengine_channel_daily").input, { queryType: "traffic_insight", profileId: "{{setting.ptengine_profile_id}}", params: { dimension: "source_channel", timeRange: { key: "custom", startTime: "{{range.from}}", endTime: "{{range.to}}" }, limit: 500 } });
  assert.equal(src("ptengine_channel_daily").rangeChunkDays, 1);
  assert.deepEqual((src("ptengine_goal_daily").input.params as { conversions: string[] }).conversions, ["{{setting.ptengine_goal_id}}"]);
  assert.equal(src("ptengine_site_daily").rangeChunkDays, undefined, "按日期分组的整段取（标准动作 31 天一块）");
});

test("Ptengine：业务名指标（访问次数、跳出率按访问加权、留资数 / 留资率）；活动参数（UTM）是实体，按天的活动访问与留资都连到它；没有预设写动作", async () => {
  const d = frag("ptengine");
  const m = (n: string) => metricsOf(d).find((x) => x.name === n)!;
  assert.deepEqual([m("site_bounce_rate").numerator, m("site_bounce_rate").denominator], ["site_bounced", "site_visits"]);
  assert.equal(m("site_bounce_rate").format, "percent");
  assert.deepEqual([m("goal_conversion_rate").numerator, m("goal_conversion_rate").denominator], ["goal_converters", "goal_active_visitors"]);
  assert.ok(m("goal_conversions").dimensions.includes("utm_campaign"));
  assert.ok(m("campaign_visits").synonyms!.some((x) => /UTM/.test(x)));
  assert.equal(d.types.find((t) => t.name === "campaign_param")!.kind, "entity");
  assert.deepEqual(d.links.map((l) => [l.from, l.to, l.foreignKey]), [
    ["campaign_visit_daily", "campaign_param", { from: ["utm_campaign"], to: ["utm_campaign"] }],
    ["goal_conversion_daily", "campaign_param", { from: ["utm_campaign"], to: ["utm_campaign"] }],
    // A/B 测试（v4，Task 23）：测试版本 → A/B 测试、测试日成绩 → 测试版本
    ["ab_test_variant", "ab_test", { from: ["test_id"], to: ["test_id"] }],
    ["ab_test_daily", "ab_test_variant", { from: ["test_id", "variant"], to: ["test_id", "variant"] }],
    // 站内触达（v6，Task 31）：触达日成绩 → 站内触达、站内触达 → 人群（按站点 + 分群编号）
    ["onsite_daily", "onsite_message", { from: ["onsite_id"], to: ["onsite_id"] }],
    ["onsite_message", "audience_segment", { from: ["site", "segment_id"], to: ["site", "segment_id"] }],
  ]);
  // A/B 测试三个类型是 Kumi 原生类型（Kumi 自己写对象，server/abtests/ontology.ts），不绑来源、不要求集成里有动作
  for (const n of ["ab_test", "ab_test_variant", "ab_test_daily", "onsite_message", "onsite_daily"]) {
    const t = d.types.find((x) => x.name === n)!;
    assert.deepEqual([t.origin, t.storage, t.sources ?? []], ["native", "stored", []], n);
  }
  assert.equal(d.types.find((x) => x.name === "ab_test")!.owner?.property, "owner", "判出胜者的提醒发给负责人（建测试的人）");
  // 数据包升级的「待处理」说明靠这张表认出只带原生类型的升级（shared/ontology/pack-upgrade.ts）
  const { PACK_NATIVE_TYPES } = await import("../shared/ontology/pack-upgrade.ts");
  assert.deepEqual([...(PACK_NATIVE_TYPES.ptengine ?? [])].sort(), d.types.filter((x) => x.origin === "native").map((x) => x.name).sort());
  assert.deepEqual(d.actions, [], "Ptengine MCP 只开放读取：不预设动作");
  // 站点从 List-Profiles 里选；目标从 List-Catalog(goals) 里选，参数要先有站点
  const site = packOf("ptengine").settings.find((x) => x.key === "ptengine_profile_id")!;
  assert.equal(site.required, true);
  assert.equal(site.from?.action, "List-Profiles");
  const goal = packOf("ptengine").settings.find((x) => x.key === "ptengine_goal_id")!;
  assert.equal(goal.required, false);
  assert.deepEqual(goal.from?.input, { kind: "goals", profileId: "{{setting.ptengine_profile_id}}" });
  assert.deepEqual(packOf("ptengine").requiredActions, ["List-Catalog", "List-Profiles", "Run-Query"]);
});

test("Ptengine 套用：没有 MCP 连接 → 交给 Kumi 接入 MCP（build_mcp，不建系统集成）；连接没授权 → 去 MCP 连接页授权；工具清单缺了 → 去连接测试刷新；全齐时只差设置", () => {
  const none = applyPack("ptengine", null, {});
  assert.equal(none.problems[0].code, "integration_missing");
  assert.deepEqual(none.problems[0].next, { kind: "build_mcp", integration: "ptengine", platform: "ptengine" });
  assert.ok(isStepNext(none.problems[0].next));
  const mcp = (tools: string[], over: Partial<IntegrationConfig> = {}) => ({
    id: "mcp_pt1",
    name: "ptengine",
    data: { ...cfg("https://mcp.ptengine.com/open-api/v1/mcp", tools.map((n) => action(n, "MCP", "", STANDARD_ACTIONS.find((a) => a.platform === "ptengine" && a.name === n)?.input)), "ptengine"), transport: "mcp" as const, ...over },
  });
  const all = ["Run-Query", "List-Profiles", "List-Catalog", "Get-Query-Schema"];
  const off = applyPack("ptengine", mcp(all), SETTINGS.ptengine, { connected: false });
  assert.deepEqual(off.problems.map((p) => [p.code, p.next]), [["not_connected", { kind: "connect", integrationId: "mcp_pt1", connectUrl: "#/connections/mcp?id=mcp_pt1" }]]);
  const lacking = applyPack("ptengine", mcp(["List-Profiles"]), SETTINGS.ptengine, { connected: true });
  assert.deepEqual(lacking.problems.map((p) => [p.code, p.next?.kind]), [["actions_missing", "fix_integration"]]);
  assert.ok(!lacking.problems.some((p) => p.next?.kind === "add_actions" || p.next?.kind === "build_integration"), "MCP 不让集成构建去补");
  const broken = applyPack("ptengine", mcp(all, { status: "draft" }), SETTINGS.ptengine, { connected: true });
  assert.equal(broken.problems[0].code, "integration_draft");
  const noSite = applyPack("ptengine", mcp(all), {}, { connected: true });
  assert.deepEqual(noSite.problems.map((p) => [p.code, p.next]), [["setting_missing", { kind: "settings", setting: "ptengine_profile_id" }]]);
  assert.deepEqual(applyPack("ptengine", mcp(all), SETTINGS.ptengine, { connected: true }).problems, []);
  // 平台识别：MCP 地址的主机
  assert.equal(detectPlatform(cfg("https://mcp.ptengine.com/open-api/v1/mcp", [])).platform, "ptengine");
});
