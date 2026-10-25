// live / 指标 / 解析测试共用（计划 M1-6）：在一个工作空间里建好假平台的集成（标准读动作）、发布 DTC 公共本体与「大促复盘」场景、填好设置。
// 调用前要先 setupTestDb（这里的 server 模块都是动态 import）。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_IDS, type FakePlatform, type FakePlatforms } from "./fake-ad-platforms.ts";
import type { Context } from "../../server/store.ts";
import type { OntologyDef } from "../../shared/ontology/types.ts";

const FIXTURES = join(import.meta.dirname, "../fixtures/ontology");
export const dtcCore = (): OntologyDef => JSON.parse(readFileSync(join(FIXTURES, "dtc-core.json"), "utf8"));
export const promoScenario = (): OntologyDef => JSON.parse(readFileSync(join(FIXTURES, "promo-scenario.json"), "utf8"));

export const DTC_SETTINGS = { meta_account_id: FAKE_IDS.metaAccount, google_customer_id: FAKE_IDS.googleCustomer, ga4_property_id: FAKE_IDS.ga4Property };

/** 建集成（全空间凭据），返回 平台 → 集成 id */
export async function addFakeIntegrations(ctx: Context, fake: FakePlatforms, only: FakePlatform[] = ["meta", "google_ads", "shopify", "ga4"]): Promise<Record<string, string>> {
  const { addResource } = await import("../../server/store.ts");
  const defs = fake.integrations();
  const out: Record<string, string> = {};
  for (const p of only) {
    const d = defs[p];
    const r = await addResource(ctx, "integration", d.name, d.data, d.secret);
    out[p] = r.id;
  }
  return out;
}

/** 发布 DTC 公共本体（可以先改定义），填设置；返回公共本体 id */
export async function publishDtcCore(ctx: Context, edit?: (d: OntologyDef) => void, settings: Record<string, unknown> = {}): Promise<string> {
  const { saveDraft, getOntology, patchOntology } = await import("../../server/ontology/defs.ts");
  const { publish } = await import("../../server/ontology/publish.ts");
  const def = dtcCore();
  edit?.(def);
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  // 设置先填：发布前检查要求来源用到的设置都有值（演示主线缺陷 4）
  await patchOntology(ctx, "core", { settings: { values: DTC_SETTINGS, timezone: "Asia/Shanghai", currency: "CNY", ...settings } as never });
  await publish(ctx, "core");
  return (await getOntology(ctx, "core")).id;
}

/** 建并发布「大促复盘」场景；返回场景 id */
export async function publishPromo(ctx: Context): Promise<string> {
  const { saveDraft, createScenario, getOntology } = await import("../../server/ontology/defs.ts");
  const { publish } = await import("../../server/ontology/publish.ts");
  const def = promoScenario();
  const a = await createScenario(ctx, { name: "大促复盘", slug: "promo", uses: def.uses });
  const cur = await getOntology(ctx, a.id);
  await saveDraft(ctx, a.id, { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, a.id);
  return a.id;
}

/** 订单带商品小计、退款、UTM；MER（扣退款）= 净销售额（扣退款）÷ 花费 */
export function withStoreMetrics(d: OntologyDef): void {
  const order = d.types.find((t) => t.name === "order")!;
  order.properties.push({ name: "subtotal", title: "商品小计", type: "currency" }, { name: "refunded", title: "已退款", type: "currency" }, { name: "utm_campaign", title: "活动（UTM）", type: "text" });
  Object.assign(order.sources![0].map, { subtotal: { path: "/subtotalPriceSet/shopMoney/amount", scale: 1 }, refunded: { path: "/totalRefundedSet/shopMoney/amount", scale: 1 }, utm_campaign: "/customerJourneySummary/lastVisit/utmParameters/campaign" });
  d.measures.push({ name: "goods", on: "order", agg: "sum", property: "subtotal", filter: "is_test == false", title: "净销售额" }, { name: "refunds", on: "order", agg: "sum", property: "refunded", filter: "is_test == false", title: "退款金额" });
  const base = { dimensions: ["date"], grains: ["day", "month"] as ("day" | "month")[], timezone: "Asia/Shanghai", perspective: "ours" as const };
  d.metrics.push(
    { ...base, name: "goods", title: "净销售额", description: "商品小计", type: "simple", measure: "goods", currency: "CNY", format: "currency" },
    { ...base, name: "refunds", title: "退款金额", description: "已退款", type: "simple", measure: "refunds", currency: "CNY", format: "currency" },
    { ...base, name: "net_after", title: "净销售额（扣退款）", description: "净销售额 − 退款", type: "derived", expr: "goods - refunds", currency: "CNY", format: "currency" },
    { ...base, name: "mer", title: "MER（扣退款）", description: "净销售额（扣退款）÷ 花费", type: "derived", expr: "net_after / spend", format: "ratio" },
  );
}
