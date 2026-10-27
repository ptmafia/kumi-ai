# Shopify（Admin GraphQL API）

官方文档：

- Admin GraphQL API：https://shopify.dev/docs/api/admin-graphql
- 访问令牌与认证：https://shopify.dev/docs/apps/build/authentication-authorization
- 访问范围（scope）：https://shopify.dev/docs/api/usage/access-scopes
- 版本：https://shopify.dev/docs/api/usage/versioning
- 查询成本与限流：https://shopify.dev/docs/api/usage/limits

## 地址与版本

- 基础地址：`https://{店铺}.myshopify.com/admin/api/{版本}`，所有查询都是 `POST /graphql.json`。`{店铺}` 是后台网址里的店铺标识（不是自定义域名），请用户提供。
- 版本形如 `2026-10`，每季度发布一个、约一年后下线。建之前到版本页确认当前稳定版，写进 `baseUrl`（2026-10 核对时最新是 `2026-10`）。

## 认证：OAuth 客户端凭据，令牌放在 `X-Shopify-Access-Token`

官方说明：https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant

2026-01-01 起 Shopify 后台不能再新建「自定义应用」（legacy custom app），新应用都在 Shopify 开发者后台（Dev Dashboard）建。这种应用用 **客户端凭据**（OAuth 2.0 client credentials）换访问令牌：

- 令牌地址：`POST https://{店铺}.myshopify.com/admin/oauth/access_token`，表单（`application/x-www-form-urlencoded`）带 `grant_type=client_credentials`、`client_id`、`client_secret`。
- 返回 `access_token`、`scope`、`expires_in`（固定 86399，即 **24 小时过期**），没有 refresh token。
- 调 Admin API 时令牌放在 `X-Shopify-Access-Token: <令牌>` 请求头，Shopify **不认** `Authorization: Bearer`。
- 只有应用和店铺属于同一个 Shopify 组织（organization）才能用；不是的话令牌地址回 `shop_not_permitted`。

Kumi 会用存好的 Client ID 与 Client Secret 自动换令牌、过期前续期，用户只填一次。**推荐这样配**：

```json
"auth": {
  "type": "oauth2",
  "oauth": {
    "grantType": "client_credentials",
    "tokenUrl": "https://example-store.myshopify.com/admin/oauth/access_token",
    "scopes": [],
    "clientId": "",
    "tokenHeader": "X-Shopify-Access-Token",
    "tokenPrefix": ""
  }
},
"credentialScope": "workspace"
```

- `tokenUrl` 与 `baseUrl` 里的 `example-store` 换成同一个店铺标识。
- `scopes` 写 `[]`：权限在开发者后台的应用版本里配，换令牌时不传 `scope`。
- `clientId` 留空，由工作空间所有者在界面里填（一家店一个集成，团队共用）。

告诉用户怎么准备（在 Shopify 开发者后台做，要店铺所在组织的权限）：

1. 在 Dev Dashboard 新建应用。
2. 在应用的版本里勾选下面「权限」一节列出的只读 scope，发布这个版本。
3. 把应用安装到自己的店铺。
4. 在应用的「设置」里复制 Client ID 与 Client Secret，到 `connectUrl` 打开的集成详情里填进去。保存后显示「已连接」就好了。

**备选：店铺后台已有的旧自定义应用。** 2026-01-01 之前在后台「设置 → 应用和销售渠道 → 开发应用」建好的自定义应用，在「API 凭据」里有「Admin API 访问令牌」（`shpat_` 开头，不过期）。用户只有这种令牌、没有开发者后台的应用时，改用 `api_key`：

```json
"auth": { "type": "api_key", "in": "header", "name": "X-Shopify-Access-Token" },
"credentialScope": "workspace"
```

令牌由所有者在界面里填。不要把开发者后台换来的 24 小时令牌填进 `api_key`：第二天就失效，用户得每天重填。

## 权限（scope）

| 用途 | scope |
|---|---|
| 订单（默认只能读最近 60 天） | `read_orders`（`list_orders` 里有 `customer { id }`，还要 `read_customers`） |
| 60 天以前的订单 | `read_all_orders`（另外申请） |
| 客户 | `read_customers` |
| 商品、款式与库存（主推款缺货提醒用） | `read_products`；库存数量建议同时勾上 `read_inventory` |

只要只读权限。订单和客户里的邮箱、姓名、地址属于受保护的客户数据，应用要在开发者后台声明用途后才能读到这些字段。

## 本体标准读动作

要给本体（Kumi 的业务模型）用的 Shopify 集成，按下面的**动作名和查询原文**建，不要改名、不要改查询：本体的 Shopify 数据包只认这些名字和字段（约定的唯一出处是 Kumi 代码里的 `shared/ontology/standard-actions.ts`）。

| 动作 | 用途 | 分页 |
|---|---|---|
| `get_shop` | 店铺时区、币种 | 无 |
| `list_orders` | 订单（金额、取消、测试单、客户、首单序号、最后一次访问的 UTM） | 游标 |
| `list_customers` | 客户（订单数、累计消费） | 游标 |
| `list_products` | 商品（链接名、状态、品类、库存合计） | 游标 |
| `list_product_variants` | 商品款式与库存（可售数量、能不能下单、价格、主图、商品链接） | 游标 |
| `get_product_inventory` | 按商品直接读库存：几件商品（按链接名 / 编号）连同各自的款式与可售数量，一次调用 | 无（一次最多 5 件商品） |
| `count_orders` | 订单数（对账用） | 无 |

`list_products`、`list_product_variants`、`get_product_inventory` 是可选的：集成里没有前两个时，本体照样能用订单和客户，只是没有商品与库存（看不到「主推款缺货」）；没有 `get_product_inventory` 时，问某件商品的库存要多调一次（先查商品编号再查款式）。新建集成时一起建上。

规则：

- **不建通用的 `graphql` 读动作**（让调用方自己传任意查询）。GraphQL 的 mutation 也走 `POST /graphql.json`，一个「读」动作如果能传任意查询，就能被拿去发 mutation（取消订单、改价格），而读动作不需要用户确认。所以每个动作的 `query` 参数写成 **`const`**（固定查询），调用时 Kumi 一律按 `const` 发出，传别的也会被覆盖。
- 可变的只有 `variables`：`first`（每页条数，见下一条）、`after`（游标）、`query`（Shopify 搜索语法，例如 `created_at:>=2026-11-01 created_at:<2026-11-12`）。
- 分页（游标）：响应 `data.<连接>.pageInfo.endCursor` 填回 `variables.after`，`pageInfo.hasNextPage` 为 `true` 才有下一页。
- 要别的字段或别的对象时，**另建一个固定查询的动作**（例如 `list_refunds`），不要改这些动作的查询。
- 金额是 `MoneyBag`：`shopMoney`（店铺币种）与 `presentmentMoney`（顾客付款币种）；`amount` 是字符串。
- 查询有成本上限：按请求的字段算，每个对象 1 点、列表按 `first` 乘，**单次不能超过 1,000 点**（超了直接报错，不执行）。`list_orders` 每条约 21 点，所以 `first` **最多 40**；`list_customers` 每条约 3 点、`list_products` 每条约 1 点，`first` 可以到 250；`list_product_variants` 每条约 5 点，`first` **最多 100**；`get_product_inventory` 每件商品带 100 个款式，`first` **最多 5**（`variables.query` 写 `handle:a,b` 或 `(id:1 OR id:2)`，一次最多 5 件）。

七个查询的原文（`query` 参数的 `const` 值；写进定义时是一行 JSON 字符串，换行写成空格即可）：

`get_shop`：

```graphql
query KumiGetShop { shop { id name myshopifyDomain ianaTimezone currencyCode } }
```

`list_orders`：

```graphql
query KumiListOrders($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT) {
    nodes {
      id legacyResourceId name createdAt processedAt updatedAt test cancelledAt
      currencyCode presentmentCurrencyCode sourceName email
      totalPriceSet { shopMoney { amount currencyCode } }
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      subtotalPriceSet { shopMoney { amount currencyCode } }
      totalTaxSet { shopMoney { amount currencyCode } }
      totalShippingPriceSet { shopMoney { amount currencyCode } }
      totalDiscountsSet { shopMoney { amount currencyCode } }
      totalRefundedSet { shopMoney { amount currencyCode } }
      customer { id }
      customerJourneySummary {
        ready customerOrderIndex daysToConversion
        firstVisit { source landingPage occurredAt utmParameters { source medium campaign content term } }
        lastVisit { source landingPage occurredAt utmParameters { source medium campaign content term } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}
```

`list_customers`：

```graphql
query KumiListCustomers($first: Int!, $after: String, $query: String) {
  customers(first: $first, after: $after, query: $query) {
    nodes {
      id legacyResourceId createdAt updatedAt state numberOfOrders
      amountSpent { amount currencyCode }
      defaultEmailAddress { emailAddress }
    }
    pageInfo { hasNextPage endCursor }
  }
}
```

`list_products`：

```graphql
query KumiListProducts($first: Int!, $after: String, $query: String) {
  products(first: $first, after: $after, query: $query) {
    nodes { id legacyResourceId title handle status productType vendor createdAt updatedAt totalInventory }
    pageInfo { hasNextPage endCursor }
  }
}
```

`list_product_variants`：

```graphql
query KumiListProductVariants($first: Int!, $after: String, $query: String) {
  productVariants(first: $first, after: $after, query: $query) {
    nodes {
      id legacyResourceId title displayName sku price availableForSale inventoryQuantity
      product {
        id legacyResourceId title handle status productType tracksInventory onlineStoreUrl
        featuredMedia { preview { image { url } } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}
```

`get_product_inventory`：

```graphql
query KumiGetProductInventory($first: Int!, $query: String!) {
  products(first: $first, query: $query) {
    nodes {
      id legacyResourceId title handle status productType tracksInventory totalInventory onlineStoreUrl
      featuredMedia { preview { image { url } } }
      variants(first: 100) {
        nodes { id legacyResourceId title displayName sku price availableForSale inventoryQuantity inventoryPolicy }
        pageInfo { hasNextPage }
      }
    }
  }
}
```

`count_orders`：

```graphql
query KumiCountOrders($query: String) { ordersCount(query: $query, limit: null) { count precision } }
```

完整定义（`baseUrl` 与 `tokenUrl` 里的 `example-store` 换成真实的店铺标识）：

```json
{
  "name": "Shopify",
  "slug": "shopify",
  "description": "读取 Shopify 店铺、订单、客户、商品与库存（本体标准读动作，固定查询）",
  "docsUrl": "https://shopify.dev/docs/api/admin-graphql",
  "baseUrl": "https://example-store.myshopify.com/admin/api/2026-10",
  "auth": {
    "type": "oauth2",
    "oauth": {
      "grantType": "client_credentials",
      "tokenUrl": "https://example-store.myshopify.com/admin/oauth/access_token",
      "scopes": [],
      "clientId": "",
      "tokenHeader": "X-Shopify-Access-Token",
      "tokenPrefix": ""
    }
  },
  "credentialScope": "workspace",
  "headers": {},
  "actions": [
    {
      "name": "get_shop",
      "title": "店铺信息",
      "description": "读店铺名称、时区（ianaTimezone）与币种（currencyCode）。不用传参数。",
      "method": "POST",
      "path": "/graphql.json",
      "input": {
        "type": "object",
        "properties": { "query": { "type": "string", "const": "query KumiGetShop { shop { id name myshopifyDomain ianaTimezone currencyCode } }" } }
      },
      "effect": "read"
    },
    {
      "name": "list_orders",
      "title": "订单列表",
      "description": "按创建时间列订单。variables.query 用 Shopify 搜索语法筛选，例如 created_at:>=2026-11-01 created_at:<2026-11-12；variables.first 每页条数（最多 40）；翻页把 pageInfo.endCursor 填进 variables.after，hasNextPage 为 true 才有下一页。金额是字符串。默认只能读最近 60 天。",
      "method": "POST",
      "path": "/graphql.json",
      "input": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "const": "query KumiListOrders($first: Int!, $after: String, $query: String) { orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT) { nodes { id legacyResourceId name createdAt processedAt updatedAt test cancelledAt currencyCode presentmentCurrencyCode sourceName email totalPriceSet { shopMoney { amount currencyCode } } currentTotalPriceSet { shopMoney { amount currencyCode } } subtotalPriceSet { shopMoney { amount currencyCode } } totalTaxSet { shopMoney { amount currencyCode } } totalShippingPriceSet { shopMoney { amount currencyCode } } totalDiscountsSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount currencyCode } } customer { id } customerJourneySummary { ready customerOrderIndex daysToConversion firstVisit { source landingPage occurredAt utmParameters { source medium campaign content term } } lastVisit { source landingPage occurredAt utmParameters { source medium campaign content term } } } } pageInfo { hasNextPage endCursor } } }" },
          "variables": {
            "type": "object",
            "properties": {
              "first": { "type": "integer", "minimum": 1, "maximum": 40, "default": 40, "description": "每页条数，最多 40（查询成本上限）" },
              "after": { "type": "string", "description": "上一页的 pageInfo.endCursor" },
              "query": { "type": "string", "description": "Shopify 搜索语法，例如 created_at:>=2026-11-01" }
            },
            "required": ["first"]
          }
        },
        "required": ["variables"]
      },
      "effect": "read"
    },
    {
      "name": "list_customers",
      "title": "客户列表",
      "description": "列客户（订单数、累计消费、默认邮箱）。variables.query 用 Shopify 搜索语法，例如 updated_at:>=2026-11-01；variables.first 每页条数（最多 250）；翻页把 pageInfo.endCursor 填进 variables.after。",
      "method": "POST",
      "path": "/graphql.json",
      "input": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "const": "query KumiListCustomers($first: Int!, $after: String, $query: String) { customers(first: $first, after: $after, query: $query) { nodes { id legacyResourceId createdAt updatedAt state numberOfOrders amountSpent { amount currencyCode } defaultEmailAddress { emailAddress } } pageInfo { hasNextPage endCursor } } }" },
          "variables": {
            "type": "object",
            "properties": {
              "first": { "type": "integer", "minimum": 1, "maximum": 250, "default": 250 },
              "after": { "type": "string" },
              "query": { "type": "string" }
            },
            "required": ["first"]
          }
        },
        "required": ["variables"]
      },
      "effect": "read"
    },
    {
      "name": "list_products",
      "title": "商品列表",
      "description": "列商品（标题、状态、类型、品牌、库存合计）。variables.query 用 Shopify 搜索语法，例如 status:active；variables.first 每页条数（最多 250）；翻页把 pageInfo.endCursor 填进 variables.after。",
      "method": "POST",
      "path": "/graphql.json",
      "input": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "const": "query KumiListProducts($first: Int!, $after: String, $query: String) { products(first: $first, after: $after, query: $query) { nodes { id legacyResourceId title handle status productType vendor createdAt updatedAt totalInventory } pageInfo { hasNextPage endCursor } } }" },
          "variables": {
            "type": "object",
            "properties": {
              "first": { "type": "integer", "minimum": 1, "maximum": 250, "default": 250 },
              "after": { "type": "string" },
              "query": { "type": "string" }
            },
            "required": ["first"]
          }
        },
        "required": ["variables"]
      },
      "effect": "read"
    },
    {
      "name": "list_product_variants",
      "title": "商品款式与库存",
      "description": "列商品款式（可售数量 inventoryQuantity、能不能下单、价格、所属商品的链接名 / 状态 / 品类 / 网店地址 / 主图）。variables.query 用 Shopify 搜索语法，例如 product_status:active；variables.first 每页条数（最多 100）；翻页把 pageInfo.endCursor 填进 variables.after。",
      "method": "POST",
      "path": "/graphql.json",
      "input": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "const": "query KumiListProductVariants($first: Int!, $after: String, $query: String) { productVariants(first: $first, after: $after, query: $query) { nodes { id legacyResourceId title displayName sku price availableForSale inventoryQuantity product { id legacyResourceId title handle status productType tracksInventory onlineStoreUrl featuredMedia { preview { image { url } } } } } pageInfo { hasNextPage endCursor } } }" },
          "variables": {
            "type": "object",
            "properties": {
              "first": { "type": "integer", "minimum": 1, "maximum": 100, "default": 100 },
              "after": { "type": "string" },
              "query": { "type": "string" }
            },
            "required": ["first"]
          }
        },
        "required": ["variables"]
      },
      "effect": "read"
    },
    {
      "name": "get_product_inventory",
      "title": "按商品读库存",
      "description": "按商品直接读库存：一次取几件商品（最多 5 件）连同各自的款式（可售数量 inventoryQuantity、能不能下单、缺货后是否继续卖 inventoryPolicy）。variables.query 用 Shopify 搜索语法，例如 handle:boots-a,boots-b 或 (id:101 OR id:102)；variables.first 填商品件数（最多 5）。每件商品最多返回 100 个款式，variants.pageInfo.hasNextPage 为 true 时改用 list_product_variants 逐页取。",
      "method": "POST",
      "path": "/graphql.json",
      "input": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "const": "query KumiGetProductInventory($first: Int!, $query: String!) { products(first: $first, query: $query) { nodes { id legacyResourceId title handle status productType tracksInventory totalInventory onlineStoreUrl featuredMedia { preview { image { url } } } variants(first: 100) { nodes { id legacyResourceId title displayName sku price availableForSale inventoryQuantity inventoryPolicy } pageInfo { hasNextPage } } } } }" },
          "variables": {
            "type": "object",
            "properties": {
              "first": { "type": "integer", "minimum": 1, "maximum": 5, "default": 5 },
              "query": { "type": "string" }
            },
            "required": ["first", "query"]
          }
        },
        "required": ["variables"]
      },
      "effect": "read"
    },
    {
      "name": "count_orders",
      "title": "订单数",
      "description": "按 Shopify 搜索语法数订单（不限 10,000 上限），用来核对订单总数。",
      "method": "POST",
      "path": "/graphql.json",
      "input": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "const": "query KumiCountOrders($query: String) { ordersCount(query: $query, limit: null) { count precision } }" },
          "variables": { "type": "object", "properties": { "query": { "type": "string" } } }
        }
      },
      "effect": "read"
    }
  ],
  "status": "draft"
}
```

## 字段说明与陷阱

- 订单号：`legacyResourceId` 是数字 id（各处对得上的那个），`id` 是 GID（`gid://shopify/Order/…`），`name` 是店里显示的「#1001」（受前缀设置影响、只在本店唯一）。
- `test: true` 是测试单，`cancelledAt` 有值是已取消：算收入时都要排除。
- 归因：用 `customerJourneySummary`（`ready` 为 `false` 时还在处理，稍后再读）。订单上的 `landingPageUrl` / `referrerUrl` 已弃用。订单上的 `attribution` 只有渠道的显示名、标识和图标（`displayName`、`handle`、`icon`），没有 UTM，不能代替 `customerJourneySummary`。
- `customerOrderIndex = 1` 表示这个客户的第一单（新客）。
- 按注册时间筛客户用 `customer_date:>=2026-11-01`（`customers` 查询不认 `created_at`，写了不筛、从最早的客户翻起）；订单照旧用 `created_at`。
- 客户的 `email` 字段已弃用，用 `defaultEmailAddress.emailAddress`；订单上的 `email` 仍可用。邮箱是个人信息，本体里标为联系方式，展示时打码。
- 店铺时区用 `shop.ianaTimezone`；日期筛选按这个时区。
- 库存：`inventoryQuantity` 是这个款式各地点可售数量的合计（实时，不能按历史日期查）；商品没开库存跟踪（`tracksInventory: false`）时数量恒为 0，不算缺货。款式上的 `image` 已弃用，主图用商品的 `featuredMedia`。`handle` 是商品网址 `/products/<handle>` 里那一段，广告落地页按它对到商品。
- 错误：GraphQL 出错时 HTTP 仍可能是 200，错误在响应的 `errors` 数组里（例如权限不够：`Access denied for orders field`），把它告诉用户补权限。限流时 `errors[].extensions.code` 是 `THROTTLED`，等一会儿再试。
