// Shopify 映射包（设计 §2.5；计划 M2-2）：店铺、订单、客户（Admin GraphQL 的五个固定查询，见 standard-actions.ts SHOPIFY_QUERIES）。
// 官方文档：Order https://shopify.dev/docs/api/admin-graphql/latest/objects/Order ，
// CustomerJourneySummary https://shopify.dev/docs/api/admin-graphql/latest/objects/CustomerJourneySummary ，
// 查询成本 https://shopify.dev/docs/api/usage/limits ，read_all_orders https://shopify.dev/docs/api/usage/access-scopes
import { msg } from "../../../shared/i18n/index.ts";
import { standardAction } from "../../../shared/ontology/standard-actions.ts";
import type { MapExpr, OntologyDef, SourceBinding } from "../../../shared/ontology/types.ts";
import { metric, prop, txOf } from "./build.ts";
import type { PlatformPack } from "./types.ts";

export const SHOPIFY_PACK_VERSION = "1";
const pack = { platform: "shopify" as const, version: SHOPIFY_PACK_VERSION };
const RANGE_QUERY = "created_at:>={{range.from}} created_at:<={{range.to}}";
const money = (field: string): MapExpr => ({ path: `/${field}/shopMoney/amount`, scale: 1 });
const utm = (k: string): string => `/customerJourneySummary/lastVisit/utmParameters/${k}`;
/** 有效订单：不含测试单与已取消的单 */
const VALID = "is_test == false && cancelled_at == null";

export const shopifyPack: PlatformPack = {
  platform: "shopify",
  version: SHOPIFY_PACK_VERSION,
  apiVersion: "2026-10",
  verifiedAt: "2026-10-10",
  detect: () => 0,
  requiredActions: [],
  scopes: ["read_orders", "read_customers"],
  settings: [],
  fragment(o): OntologyDef {
    const tx = txOf(o.locale);
    const s = (x: Omit<SourceBinding, "integration" | "pack">): SourceBinding => ({ ...x, integration: o.integration, pack });
    const orderDims = ["date", "source_name", "utm_source", "utm_medium", "utm_campaign"];
    return {
      types: [
        {
          name: "shop",
          title: tx(msg("店铺")),
          synonyms: ["店铺", "网店", "shop", "store", "ストア"],
          description: tx(msg("你的 Shopify 店铺。订单按店铺的时区划分日期、按店铺币种记金额。")),
          kind: "entity",
          origin: "source",
          storage: "live",
          primaryKey: ["shop_id"],
          titleProperty: "name",
          properties: [
            prop(tx, "shop_id", "identifier", msg("店铺编号"), msg("Shopify 给店铺的编号。")),
            prop(tx, "name", "text", msg("店铺名称"), msg("店铺在 Shopify 后台的名称。")),
            prop(tx, "domain", "text", msg("店铺域名"), msg("店铺在 Shopify 的固定地址（xxx.myshopify.com）。")),
            prop(tx, "shop_timezone", "text", msg("店铺时区"), msg("店铺设置的时区，订单按它划分每一天。")),
            prop(tx, "currency", "text", msg("店铺币种"), msg("店铺记账用的币种。")),
          ],
          sources: [
            s({
              id: "shopify_shop",
              action: "get_shop",
              input: {},
              items: "/data/shop",
              map: { shop_id: { path: "/id", regex: "(\\d+)$" }, name: "/name", domain: "/myshopifyDomain", shop_timezone: "/ianaTimezone", currency: "/currencyCode" },
            }),
          ],
        },
        {
          name: "order",
          title: tx(msg("订单")),
          synonyms: ["订单", "order", "注文"],
          description: tx(msg("顾客在 Shopify 店铺下的一笔订单。订单数、销售额、客单价、新客首单都从这里算。")),
          kind: "event",
          origin: "source",
          storage: "live",
          primaryKey: ["order_id"],
          titleProperty: "order_name",
          timeProperty: "created_at",
          properties: [
            prop(tx, "order_id", "identifier", msg("订单编号"), msg("Shopify 给订单的编号。")),
            prop(tx, "order_name", "identifier", msg("订单号"), msg("顾客和客服看到的订单号，例如 #1001。")),
            prop(tx, "created_at", "datetime", msg("下单时间"), msg("顾客下单的时间。")),
            prop(tx, "total", "currency", msg("订单金额"), msg("顾客实际支付的总额，含运费和税、扣了折扣，按店铺币种。"), { synonyms: ["销售额", "实付", "revenue"] }),
            prop(tx, "subtotal", "currency", msg("商品小计"), msg("商品金额合计，扣了折扣，不含运费和税。")),
            prop(tx, "discounts", "currency", msg("折扣"), msg("这笔订单用掉的折扣金额。")),
            prop(tx, "shipping", "currency", msg("运费"), msg("顾客付的运费。")),
            prop(tx, "tax", "currency", msg("税费"), msg("订单里的税费。")),
            prop(tx, "refunded", "currency", msg("已退款"), msg("这笔订单已经退给顾客的金额。")),
            prop(tx, "currency", "text", msg("币种"), msg("订单金额用的币种（店铺币种）。")),
            prop(tx, "customer_id", "identifier", msg("客户编号"), msg("下单客户的编号；游客下单时是空的。")),
            prop(tx, "customer_order_index", "number", msg("第几单"), msg("这是该客户的第几笔订单，1 表示首单。")),
            prop(tx, "email", "email", msg("邮箱"), msg("下单时留的邮箱。是个人信息，Agent 只能看到打码后的值。"), { pii: "contact" }),
            prop(tx, "is_test", "boolean", msg("测试订单"), msg("是不是测试时下的单；算销售额时排除。")),
            prop(tx, "cancelled_at", "datetime", msg("取消时间"), msg("订单被取消的时间；没取消是空的。算销售额时排除已取消的单。")),
            prop(tx, "source_name", "text", msg("下单渠道"), msg("订单从哪里下的，例如 web（网店）、pos（门店）。")),
            prop(tx, "utm_source", "text", msg("来源（UTM）"), msg("顾客下单前最后一次访问带的 utm_source，例如 facebook。")),
            prop(tx, "utm_medium", "text", msg("媒介（UTM）"), msg("顾客下单前最后一次访问带的 utm_medium，例如 paid_social。")),
            prop(tx, "utm_campaign", "text", msg("活动（UTM）"), msg("顾客下单前最后一次访问带的 utm_campaign，可以用来对到广告活动。")),
          ],
          sources: [
            s({
              id: "shopify_orders",
              action: "list_orders",
              input: { variables: { first: "{{page.size}}", query: RANGE_QUERY } },
              items: "/data/orders/nodes",
              map: {
                order_id: "/legacyResourceId",
                order_name: "/name",
                created_at: { path: "/createdAt", parseDate: "iso" },
                total: money("totalPriceSet"),
                subtotal: money("subtotalPriceSet"),
                discounts: money("totalDiscountsSet"),
                shipping: money("totalShippingPriceSet"),
                tax: money("totalTaxSet"),
                refunded: money("totalRefundedSet"),
                currency: "/currencyCode",
                customer_id: { path: "/customer/id", regex: "(\\d+)$" },
                customer_order_index: "/customerJourneySummary/customerOrderIndex",
                email: "/email",
                is_test: "/test",
                cancelled_at: { path: "/cancelledAt", parseDate: "iso" },
                source_name: "/sourceName",
                utm_source: utm("source"),
                utm_medium: utm("medium"),
                utm_campaign: utm("campaign"),
              },
              page: standardAction("shopify", "list_orders")!.page,
              filters: [{ property: "order_name", ops: ["eq"], param: "/variables/query", template: "name:{{value}}" }],
            }),
          ],
        },
        {
          name: "customer",
          title: tx(msg("客户")),
          synonyms: ["客户", "顾客", "customer", "顧客"],
          description: tx(msg("在店铺注册或下过单的顾客。新客数和新客复购率从这里算。")),
          kind: "entity",
          origin: "source",
          storage: "live",
          primaryKey: ["customer_id"],
          titleProperty: "customer_id",
          timeProperty: "created_at",
          properties: [
            prop(tx, "customer_id", "identifier", msg("客户编号"), msg("Shopify 给客户的编号。")),
            prop(tx, "created_at", "datetime", msg("首次出现时间"), msg("客户在店铺第一次出现（注册或第一次下单）的时间。")),
            prop(tx, "orders_count", "number", msg("累计订单数"), msg("客户到现在一共下过几单。")),
            prop(tx, "amount_spent", "currency", msg("累计消费"), msg("客户到现在一共花了多少钱，按店铺币种。")),
            prop(tx, "currency", "text", msg("币种"), msg("累计消费用的币种。")),
            prop(tx, "email", "email", msg("邮箱"), msg("客户的邮箱。是个人信息，Agent 只能看到打码后的值。"), { pii: "contact" }),
          ],
          sources: [
            s({
              id: "shopify_customers",
              action: "list_customers",
              input: { variables: { first: "{{page.size}}", query: RANGE_QUERY } },
              items: "/data/customers/nodes",
              map: {
                customer_id: "/legacyResourceId",
                created_at: { path: "/createdAt", parseDate: "iso" },
                orders_count: { path: "/numberOfOrders", scale: 1 },
                amount_spent: { path: "/amountSpent/amount", scale: 1 },
                currency: "/amountSpent/currencyCode",
                email: "/defaultEmailAddress/emailAddress",
              },
              page: standardAction("shopify", "list_customers")!.page,
            }),
          ],
        },
      ],
      links: [
        {
          name: "order_customer",
          from: "order",
          to: "customer",
          title: tx(msg("link-verb::属于")),
          inverseTitle: tx(msg("link-verb::下了")),
          cardinality: "many_to_one",
          basis: "foreign_key",
          foreignKey: { from: ["customer_id"], to: ["customer_id"] },
          description: tx(msg("订单按客户编号自动对应到下单的客户；游客下的单没有客户。")),
        },
      ],
      constraints: [],
      guidance: [
        { name: "shop_timezone_note", on: "shop", text: tx(msg("订单的日期按店铺时区划分；和广告账户的时区不一样时，同一天的数字会有出入。")) },
        { name: "order_validity_note", on: "order", text: tx(msg("订单数和销售额只算有效订单：不含测试单和已取消的单。已退款的金额没有扣掉，要看退款单独问。")) },
      ],
      measures: [
        { name: "orders", on: "order", agg: "count", filter: VALID, title: tx(msg("订单数")) },
        { name: "order_total", on: "order", agg: "sum", property: "total", filter: VALID, title: tx(msg("订单金额")) },
        { name: "first_orders", on: "order", agg: "count", filter: `${VALID} && customer_order_index == 1`, title: tx(msg("新客首单数")) },
        { name: "new_customers", on: "customer", agg: "count", title: tx(msg("新客数")) },
        { name: "returning_customers", on: "customer", agg: "count", filter: "orders_count >= 2", title: tx(msg("复购客户数")) },
      ],
      metrics: [
        metric(tx, o, { name: "orders", title: msg("订单数"), synonyms: ["单量", "orders", "注文数"], description: msg("期间里的有效订单数，不含测试单和已取消的单。"), type: "simple", measure: "orders", dimensions: orderDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "order_total", title: msg("订单金额"), synonyms: ["销售额", "GMV", "收入", "revenue", "sales", "売上"], description: msg("期间里有效订单的实付金额合计（含运费和税），不含测试单和已取消的单。"), type: "simple", measure: "order_total", dimensions: orderDims, perspective: "ours", format: "currency" }),
        metric(tx, o, { name: "aov", title: msg("客单价"), synonyms: ["AOV", "平均订单金额", "客単価"], description: msg("平均每笔订单多少钱：订单金额 ÷ 订单数。"), type: "ratio", numerator: "order_total", denominator: "orders", dimensions: orderDims, perspective: "ours", format: "currency" }),
        metric(tx, o, { name: "first_orders", title: msg("新客首单数"), synonyms: ["首单", "first orders", "初回注文"], description: msg("期间里客户的第一笔订单有多少笔，看拉新带来多少新买家。"), type: "simple", measure: "first_orders", dimensions: orderDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "new_customers", title: msg("新客数"), synonyms: ["新客", "new customers", "新規顧客"], description: msg("期间里第一次出现的客户数。"), type: "simple", measure: "new_customers", dimensions: ["date"], perspective: "ours", format: "number" }),
        metric(tx, o, { name: "returning_customers", title: msg("复购客户数"), synonyms: ["复购客户", "returning customers", "リピーター"], description: msg("期间里第一次出现、到现在下过至少 2 单的客户数。"), type: "simple", measure: "returning_customers", dimensions: ["date"], perspective: "ours", format: "number" }),
        metric(tx, o, { name: "repeat_rate", title: msg("新客复购率"), synonyms: ["复购率", "repeat rate", "リピート率"], description: msg("期间里的新客有多少后来又买了：复购客户数 ÷ 新客数。"), type: "ratio", numerator: "returning_customers", denominator: "new_customers", dimensions: ["date"], perspective: "ours", format: "percent" }),
      ],
      actions: [],
    };
  },
  sampleChecks: [
    { source: "shopify_shop", items: "/data/shop", required: ["/id", "/ianaTimezone", "/currencyCode"], types: { "/currencyCode": "string" } },
    { source: "shopify_orders", items: "/data/orders/nodes", required: ["/legacyResourceId", "/name", "/createdAt", "/totalPriceSet/shopMoney/amount", "/currencyCode", "/test"], types: { "/totalPriceSet/shopMoney/amount": "string", "/test": "boolean" } },
    { source: "shopify_customers", items: "/data/customers/nodes", required: ["/legacyResourceId", "/createdAt", "/numberOfOrders"], types: { "/numberOfOrders": "string" } },
  ],
  reconcile: [{ measure: "orders", action: "count_orders", input: { variables: { query: `${RANGE_QUERY} test:false -status:cancelled` } }, total: "/data/ordersCount/count", tolerance: 0.02 }],
  backfill: { days: 0, reason: msg("订单按实时读取；退款和取消会改动历史订单，旧日期的数字也可能变。") },
  pitfalls: [
    { id: "read_all_orders", text: msg("默认只能读最近 60 天的订单；要看更早的，应用要申请 read_all_orders 权限。") },
    { id: "query_cost", text: msg("单次查询成本不能超过 1,000 点，订单每页最多 40 条；一次实时查询最多取 1,000 条订单。") },
    { id: "test_cancelled", text: msg("测试订单和已取消的订单也在列表里，算销售额时要排除（映射包的度量已经排除）。") },
    { id: "pii", text: msg("邮箱等客户信息是个人信息，实时查询时打码，不落盘。") },
  ],
  decisions: ["order_revenue_basis", "exclude_test_and_cancelled"],
};
