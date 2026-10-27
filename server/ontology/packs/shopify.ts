// Shopify 数据包（设计 §2.5；计划 M2-2）：店铺、订单、客户，以及商品、商品款式与库存（Admin GraphQL 的固定查询，见 standard-actions.ts SHOPIFY_QUERIES）。
// 商品与款式用的两个动作是可选的（optionalActions）：老集成只有订单、客户时照样套用，只是不带商品与库存。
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
/**
 * 客户按注册时间筛用 customer_date（customers 查询不认 created_at：https://shopify.dev/docs/api/admin-graphql/latest/queries/customers ）。
 * 写成 created_at 时平台不筛、从最早的客户翻起：3008 真实店「新客数」「新客复购率」翻 50–110 秒、一条都不在期间里、结果被截断
 */
const CUSTOMER_RANGE_QUERY = "customer_date:>={{range.from}} customer_date:<={{range.to}}";
const money = (field: string): MapExpr => ({ path: `/${field}/shopMoney/amount`, scale: 1 });
const utm = (k: string): string => `/customerJourneySummary/lastVisit/utmParameters/${k}`;
/** 有效订单：不含测试单与已取消的单 */
const VALID = "is_test == false && cancelled_at == null";
/** 低库存阈值（本体设置 shopify_low_stock_threshold，默认 5）：可售数量 ≤ 它算低库存 */
export const LOW_STOCK_DEFAULT = 5;
export function lowStockThreshold(settings: Record<string, string | undefined> | undefined): number {
  const n = Number(String(settings?.shopify_low_stock_threshold ?? "").trim());
  return Number.isFinite(n) && n >= 0 && n <= 100000 && String(settings?.shopify_low_stock_threshold ?? "").trim() !== "" ? Math.floor(n) : LOW_STOCK_DEFAULT;
}
/** 在卖、跟踪库存的款式（不跟踪库存的款式数量恒为 0，不算缺货） */
const SELLING = "product_status == 'active' && tracks_inventory == true";

export const shopifyPack: PlatformPack = {
  platform: "shopify",
  version: SHOPIFY_PACK_VERSION,
  apiVersion: "2026-10",
  verifiedAt: "2026-10-10",
  detect: () => 0,
  requiredActions: [],
  scopes: ["read_orders", "read_customers", "read_products"],
  // get_product_inventory：按商品直接读库存（一次调用），集成里没有时按商品筛款式照样下推（多一次查商品编号的调用）
  optionalActions: ["list_products", "list_product_variants", "get_product_inventory"],
  settings: [
    {
      key: "shopify_low_stock_threshold",
      title: msg("低库存阈值"),
      help: msg("一个款式的可售数量不高于这个数就算低库存（默认 5）。改了以后「低库存款数」和库存提醒都按新的数算。"),
      required: false,
      default: String(LOW_STOCK_DEFAULT),
      metric: true,
      impact: msg("「低库存款数」和库存提醒都按新的数算"),
    },
  ],
  fragment(o): OntologyDef {
    const tx = txOf(o.locale);
    const s = (x: Omit<SourceBinding, "integration" | "pack">): SourceBinding => ({ ...x, integration: o.integration, pack });
    const orderDims = ["date", "source_name", "utm_source", "utm_medium", "utm_campaign"];
    const low = lowStockThreshold(o.settings);
    const statusOptions = [
      { value: "active", label: tx(msg("在售")) },
      { value: "draft", label: tx(msg("草稿")) },
      { value: "archived", label: tx(msg("已归档")) },
      { value: "unlisted", label: tx(msg("不公开")) },
    ];
    // 按商品看：product（商品，按 resolve_entity 给的商品 _oid 筛最准，同名商品也分得开）、商品链接名、商品编号、商品名、品类、商品状态
    const variantDims = ["product", "product_handle", "product_id", "product_title", "product_type", "product_status"];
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
              input: { variables: { first: "{{page.size}}", query: CUSTOMER_RANGE_QUERY } },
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
        {
          name: "product",
          title: tx(msg("商品")),
          synonyms: ["商品", "产品", "货品", "product", "商品（Shopify）"],
          description: tx(msg("店里卖的一件商品（例如「亚麻衬衫」），下面有不同尺码、颜色的款式。库存合计、在不在售都实时取自 Shopify；广告落地页按商品链接对到它。")),
          kind: "entity",
          origin: "source",
          storage: "live",
          primaryKey: ["handle"],
          titleProperty: "title",
          properties: [
            prop(tx, "handle", "identifier", msg("商品链接名"), msg("商品网址里 /products/ 后面那一段（例如 linen-shirt），在店里唯一；广告落地页按它对到商品。")),
            prop(tx, "product_id", "identifier", msg("商品编号"), msg("Shopify 给商品的编号。")),
            prop(tx, "title", "text", msg("商品名称"), msg("商品在店里显示的名称。")),
            prop(tx, "status", "single_select", msg("商品状态"), msg("在售、草稿、已归档或不公开；只有在售的商品顾客买得到。"), { options: statusOptions }),
            prop(tx, "product_type", "text", msg("品类"), msg("商品在 Shopify 里填的类型，例如「衬衫」「连衣裙」；按品类看库存、对季节主题时用它。"), { synonyms: ["类目", "品类", "category"] }),
            prop(tx, "vendor", "text", msg("品牌"), msg("商品在 Shopify 里填的品牌或供应商。")),
            prop(tx, "total_inventory", "number", msg("库存合计"), msg("这件商品所有款式的可售数量加起来（实时）。"), { synonyms: ["库存", "存货", "inventory", "在庫"] }),
            prop(tx, "created_at", "datetime", msg("上架时间"), msg("商品在 Shopify 里建好的时间。")),
          ],
          sources: [
            s({
              id: "shopify_products",
              action: "list_products",
              input: { variables: { first: "{{page.size}}" } },
              items: "/data/products/nodes",
              map: {
                handle: "/handle",
                product_id: "/legacyResourceId",
                title: "/title",
                status: { path: "/status", lower: true },
                product_type: "/productType",
                vendor: "/vendor",
                total_inventory: { path: "/totalInventory", scale: 1 },
                created_at: { path: "/createdAt", parseDate: "iso" },
              },
              page: standardAction("shopify", "list_products")!.page,
              // 按商品筛时把条件写进 Shopify 的搜索语法（只取这几件，不翻全店）：handle:a,b、(id:1 OR id:2)、status:active。
              // 商品名不下推：Shopify 的 title 搜索按词匹配，日文、带括号的名字可能对不上，漏掉就错了；商品一页 250 件，取回来按名称精确筛
              filters: [
                { property: "handle", ops: ["eq", "in"], param: "/variables/query", template: "handle:{{value}}", join: ",", append: true },
                { property: "product_id", ops: ["eq", "in"], param: "/variables/query", template: "({{value}})", each: "id:{{value}}", join: " OR ", append: true },
                { property: "status", ops: ["eq", "in"], param: "/variables/query", template: "status:{{value}}", join: ",", append: true },
              ],
            }),
          ],
        },
        {
          name: "product_variant",
          title: tx(msg("商品款式")),
          synonyms: ["款式", "SKU", "规格", "尺码", "variant", "バリエーション"],
          description: tx(msg("商品下的一个款式（尺码、颜色等，例如「亚麻衬衫 / M / 白」），带现在的可售数量、在不在卖、价格、主图和商品链接。缺货、低库存按它算，实时取自 Shopify。")),
          kind: "entity",
          origin: "source",
          storage: "live",
          primaryKey: ["variant_id"],
          titleProperty: "display_name",
          properties: [
            prop(tx, "variant_id", "identifier", msg("款式编号"), msg("Shopify 给款式的编号。")),
            prop(tx, "display_name", "text", msg("款式全称"), msg("商品名加款式名，例如「亚麻衬衫 - M / 白」。")),
            prop(tx, "variant_title", "text", msg("款式名"), msg("款式自己的名字，例如「M / 白」。")),
            prop(tx, "sku", "identifier", msg("SKU"), msg("款式的货号。")),
            prop(tx, "price", "currency", msg("售价"), msg("款式的售价，按店铺币种。")),
            prop(tx, "available", "number", msg("可售数量"), msg("这个款式现在各个仓库加起来还能卖多少件（实时）；0 或负数就是缺货。"), { synonyms: ["库存", "可售库存", "inventory", "在庫数"] }),
            prop(tx, "available_for_sale", "boolean", msg("能下单"), msg("顾客现在能不能买到这个款式（缺货但允许超卖时也能下单）。")),
            prop(tx, "tracks_inventory", "boolean", msg("跟踪库存"), msg("这件商品在 Shopify 里有没有开库存跟踪；没开的款式数量恒为 0，不算缺货。")),
            prop(tx, "product_id", "identifier", msg("商品编号"), msg("这个款式属于哪件商品（Shopify 的商品编号，纯数字）。按商品筛款式用它或商品链接名：同名商品会有好几件，按名称筛会混在一起。"), { synonyms: ["商品 ID", "product id"] }),
            prop(tx, "product_handle", "identifier", msg("商品链接名"), msg("所属商品网址里 /products/ 后面那一段，按它对到商品；在店里唯一，按商品筛款式时最准。"), { synonyms: ["handle", "商品链接"] }),
            prop(tx, "product_title", "text", msg("商品名称"), msg("所属商品的名称；可能有几件商品同名（颜色不同），要按某一件看用商品链接名或商品编号。"), { synonyms: ["商品", "商品名", "product", "product_name", "product title"] }),
            prop(tx, "product_status", "single_select", msg("商品状态"), msg("所属商品在售、草稿、已归档还是不公开。"), { options: statusOptions }),
            prop(tx, "product_type", "text", msg("品类"), msg("所属商品在 Shopify 里填的类型。"), { synonyms: ["类目", "category"] }),
            prop(tx, "product_url", "link", msg("商品链接"), msg("商品在网店的地址；没发布到网店时是空的。")),
            prop(tx, "image_url", "link", msg("主图"), msg("商品主图的地址。")),
          ],
          sources: [
            s({
              id: "shopify_variants",
              action: "list_product_variants",
              input: { variables: { first: "{{page.size}}" } },
              items: "/data/productVariants/nodes",
              map: {
                variant_id: "/legacyResourceId",
                display_name: "/displayName",
                variant_title: "/title",
                sku: "/sku",
                price: { path: "/price", scale: 1 },
                available: { path: "/inventoryQuantity", scale: 1, default: 0 },
                available_for_sale: "/availableForSale",
                tracks_inventory: "/product/tracksInventory",
                product_id: "/product/legacyResourceId",
                product_handle: "/product/handle",
                product_title: "/product/title",
                product_status: { path: "/product/status", lower: true },
                product_type: "/product/productType",
                product_url: "/product/onlineStoreUrl",
                image_url: "/product/featuredMedia/preview/image/url",
              },
              page: standardAction("shopify", "list_product_variants")!.page,
              // 按商品筛款式：商品编号直接下推（product_ids:1,2）；商品链接名、商品名先查出商品编号再下推（款式的搜索不认 handle）
              filters: [
                { property: "product_id", ops: ["eq", "in"], param: "/variables/query", template: "product_ids:{{value}}", join: ",", append: true },
                { property: "product_handle", ops: ["eq", "in"], param: "/variables/query", template: "product_ids:{{value}}", join: ",", append: true, lookup: { type: "product", by: "handle", take: "product_id" } },
                { property: "product_title", ops: ["eq", "in"], param: "/variables/query", template: "product_ids:{{value}}", join: ",", append: true, lookup: { type: "product", by: "title", take: "product_id" } },
                { property: "variant_id", ops: ["eq", "in"], param: "/variables/query", template: "({{value}})", each: "id:{{value}}", join: " OR ", append: true },
                { property: "sku", ops: ["eq", "in"], param: "/variables/query", template: "({{value}})", each: "sku:{{value}}", join: " OR ", quote: true, append: true },
                { property: "product_status", ops: ["eq", "in"], param: "/variables/query", template: "product_status:{{value}}", join: ",", append: true },
              ],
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
        {
          name: "variant_product",
          from: "product_variant",
          to: "product",
          title: tx(msg("link-verb::属于")),
          inverseTitle: tx(msg("link-verb::有")),
          cardinality: "many_to_one",
          basis: "foreign_key",
          foreignKey: { from: ["product_handle"], to: ["handle"] },
          description: tx(msg("每个款式按商品链接名自动对应到所属的商品。")),
        },
      ],
      constraints: [],
      guidance: [
        { name: "shop_timezone_note", on: "shop", text: tx(msg("订单的日期按店铺时区划分；和广告账户的时区不一样时，同一天的数字会有出入。")) },
        { name: "order_validity_note", on: "order", text: tx(msg("订单数和销售额只算有效订单：不含测试单和已取消的单。已退款的金额没有扣掉；要看退款用「退款金额」，要扣掉退款看「净销售额（扣退款）」。")) },
        {
          name: "stock_now_note",
          on: "product_variant",
          text: tx(msg("库存是现在的数（实时取自 Shopify），不按日期：问「上周缺不缺货」只能答现在的情况，并写明取数时间。缺货、低库存只算在售、开了库存跟踪的款式。")),
          triggers: ["库存", "缺货", "断货", "补货", "stock", "inventory", "在庫", "欠品"],
        },
      ],
      measures: [
        { name: "orders", on: "order", agg: "count", filter: VALID, title: tx(msg("订单数")) },
        { name: "order_total", on: "order", agg: "sum", property: "total", filter: VALID, title: tx(msg("订单金额")) },
        { name: "first_orders", on: "order", agg: "count", filter: `${VALID} && customer_order_index == 1`, title: tx(msg("新客首单数")) },
        { name: "refunds", on: "order", agg: "sum", property: "refunded", filter: VALID, title: tx(msg("退款金额")) },
        { name: "new_customers", on: "customer", agg: "count", title: tx(msg("新客数")) },
        { name: "returning_customers", on: "customer", agg: "count", filter: "orders_count >= 2", title: tx(msg("复购客户数")) },
        { name: "stock_units", on: "product_variant", agg: "sum", property: "available", filter: `${SELLING} && available > 0`, title: tx(msg("可售库存")) },
        { name: "out_of_stock_variants", on: "product_variant", agg: "count", filter: `${SELLING} && available <= 0`, title: tx(msg("缺货款数")) },
        { name: "low_stock_variants", on: "product_variant", agg: "count", filter: `${SELLING} && available > 0 && available <= ${low}`, title: tx(msg("低库存款数")) },
      ],
      metrics: [
        metric(tx, o, { name: "orders", title: msg("订单数"), synonyms: ["单量", "orders", "注文数"], description: msg("期间里的有效订单数，不含测试单和已取消的单。"), type: "simple", measure: "orders", dimensions: orderDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "order_total", title: msg("订单金额"), synonyms: ["销售额", "GMV", "收入", "revenue", "sales", "売上"], description: msg("期间里有效订单的实付金额合计（含运费和税），不含测试单和已取消的单。"), type: "simple", measure: "order_total", dimensions: orderDims, perspective: "ours", format: "currency" }),
        metric(tx, o, { name: "aov", title: msg("客单价"), synonyms: ["AOV", "平均订单金额", "客単価"], description: msg("平均每笔订单多少钱：订单金额 ÷ 订单数。"), type: "ratio", numerator: "order_total", denominator: "orders", dimensions: orderDims, perspective: "ours", format: "currency" }),
        metric(tx, o, { name: "refunds", title: msg("退款金额"), synonyms: ["退款", "refunds", "返金額"], description: msg("期间里下单的有效订单，到现在一共退给顾客多少钱（按下单日期算，不是退款发生的日期）。"), type: "simple", measure: "refunds", dimensions: orderDims, perspective: "ours", format: "currency" }),
        metric(tx, o, { name: "first_orders", title: msg("新客首单数"), synonyms: ["首单", "first orders", "初回注文"], description: msg("期间里客户的第一笔订单有多少笔，看拉新带来多少新买家。"), type: "simple", measure: "first_orders", dimensions: orderDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "new_customers", title: msg("新客数"), synonyms: ["新客", "new customers", "新規顧客"], description: msg("期间里第一次出现的客户数。"), type: "simple", measure: "new_customers", dimensions: ["date"], perspective: "ours", format: "number" }),
        metric(tx, o, { name: "returning_customers", title: msg("复购客户数"), synonyms: ["复购客户", "returning customers", "リピーター"], description: msg("期间里第一次出现、到现在下过至少 2 单的客户数。"), type: "simple", measure: "returning_customers", dimensions: ["date"], perspective: "ours", format: "number" }),
        metric(tx, o, { name: "stock_units", title: msg("可售库存"), synonyms: ["库存", "库存量", "stock", "inventory", "在庫"], description: msg("在售商品现在还能卖的件数合计（各款式可售数量加起来，实时）。不按日期，问哪天都是现在的数。"), type: "simple", measure: "stock_units", dimensions: variantDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "out_of_stock_variants", title: msg("缺货款数"), synonyms: ["缺货", "断货款数", "out of stock", "欠品数"], description: msg("在售、开了库存跟踪的款式里，现在可售数量是 0 或更少的有几款（实时）。"), type: "simple", measure: "out_of_stock_variants", dimensions: variantDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "low_stock_variants", title: msg("低库存款数"), synonyms: ["低库存", "快断货", "low stock", "在庫僅少"], description: msg("在售、开了库存跟踪的款式里，现在还有货、但可售数量不高于低库存阈值（本体设置，默认 5）的有几款（实时）。"), type: "simple", measure: "low_stock_variants", dimensions: variantDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "repeat_rate", title: msg("新客复购率"), synonyms: ["复购率", "repeat rate", "リピート率"], description: msg("期间里的新客有多少后来又买了：复购客户数 ÷ 新客数。"), type: "ratio", numerator: "returning_customers", denominator: "new_customers", dimensions: ["date"], perspective: "ours", format: "percent" }),
      ],
      actions: [],
    };
  },
  sampleChecks: [
    { source: "shopify_shop", items: "/data/shop", required: ["/id", "/ianaTimezone", "/currencyCode"], types: { "/currencyCode": "string" } },
    { source: "shopify_orders", items: "/data/orders/nodes", required: ["/legacyResourceId", "/name", "/createdAt", "/totalPriceSet/shopMoney/amount", "/currencyCode", "/test"], types: { "/totalPriceSet/shopMoney/amount": "string", "/test": "boolean" } },
    { source: "shopify_customers", items: "/data/customers/nodes", required: ["/legacyResourceId", "/createdAt", "/numberOfOrders"], types: { "/numberOfOrders": "string" } },
    { source: "shopify_products", items: "/data/products/nodes", required: ["/handle", "/title", "/status"], types: { "/handle": "string", "/totalInventory": "number" } },
    { source: "shopify_variants", items: "/data/productVariants/nodes", required: ["/legacyResourceId", "/product/handle"], types: { "/inventoryQuantity": "number" } },
  ],
  reconcile: [{ measure: "orders", action: "count_orders", input: { variables: { query: `${RANGE_QUERY} test:false -status:cancelled` } }, total: "/data/ordersCount/count", tolerance: 0.02 }],
  backfill: { days: 0, reason: msg("订单按实时读取；退款和取消会改动历史订单，旧日期的数字也可能变。") },
  pitfalls: [
    { id: "read_all_orders", text: msg("默认只能读最近 60 天的订单；要看更早的，应用要申请 read_all_orders 权限。") },
    { id: "query_cost", text: msg("单次查询成本不能超过 1,000 点，订单每页最多 40 条；一次实时查询最多取 1,000 条订单。") },
    { id: "test_cancelled", text: msg("测试订单和已取消的订单也在列表里，算销售额时要排除（数据包的度量已经排除）。") },
    { id: "pii", text: msg("邮箱等客户信息是个人信息，实时查询时打码，不落盘。") },
    { id: "inventory", text: msg("商品与库存要 read_products 权限；库存是现在的数，不能按历史日期查；没开库存跟踪的款式数量恒为 0，不算缺货。") },
  ],
  decisions: ["order_revenue_basis", "exclude_test_and_cancelled"],
};
