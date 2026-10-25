// 先接后答（fix/answer-first-real，真实复测 r11 B）的纯函数：用户要某个有数据包的平台的数据（或要接它）、而工作空间里还没有这个平台可用的集成时，
// 服务端按确定规则直接发起接入（server/engine/connect-first.ts），不靠模型自己决定要不要反问「你想走哪条」——需要啥就在对话里接通啥，人只做填令牌这个卡点。
//   - connectFirstPlatform（WP13，审计 #18）：两种情况走，都要意图判断有把握（过这一类的阈值，server/engine/decide/kinds/intent.ts）：
//       问数（ask_data）——平台按专名点名（shared/platform-names.ts：只点名了一个平台、是标准平台；「¿Vamos bien con la meta de ROAS?」的 meta 是目标，不算点名）；
//       要接平台（connect_platform:<平台> ≥ 0.85）——平台就是意图判断给的那个。
//     不再按中英日的词认「在问数」（DATA_CUE 已删）。意图判断拿不准、超时、关着时不代答：交给主模型（常驻信息写着哪些平台没接），回答下面照样给「连接 X」；
//   - standardIntegration：代码内置的标准只读集成（C 成熟连接）：Meta（系统用户令牌）、Google Ads（Google 授权 + developer token）、GA4（Google 授权）、
//     Shopify（开发者后台应用的客户端凭据）。Ptengine 走 MCP 授权，确定地进入「接入 MCP」，由模型按接入技能接着做。
import { checkStandardActions, STANDARD_ACTIONS, STANDARD_PLATFORMS, type StandardPlatform } from "./ontology/standard-actions.ts";
import { namedPlatforms, platformOfIntent } from "./platform-names.ts";

/** 要接平台时代答接入要的把握（意图判断 connect_platform 的阈值；这里再守一道） */
export const CONNECT_FIRST_MIN_P = 0.85;

/** 要不要代答接入、接哪个：asked = data（问到它的数）/ connect（要接它）；不走时 null。平台没不没接由调用方查 */
export function connectFirstPlatform(intent: { value: string; p: number } | null | undefined, text: string): { platform: StandardPlatform; asked: "data" | "connect" } | null {
  if (!intent) return null;
  if (intent.value === "ask_data") {
    const named = namedPlatforms(text);
    // 只点名了一个平台、而且是有数据包的平台；几个平台的事交给模型
    return named.length === 1 && named[0].standard ? { platform: named[0].standard, asked: "data" } : null;
  }
  if (intent.p < CONNECT_FIRST_MIN_P) return null;
  const p = platformOfIntent(intent.value)?.standard;
  return p ? { platform: p, asked: "connect" } : null;
}

/** 标准动作的显示名与说明（建集成时写进动作；与 integration-creator 的参考文件一致） */
const ACTION_TEXT: Record<string, { title: string; description: string }> = {
  // i18n-ignore：集成定义里的动作说明（中文，与参考文件一致）
  "meta.list_ad_accounts": { title: "广告账户列表", description: "列出令牌能访问的广告账户（id 带 act_ 前缀、币种、时区、状态）。翻页：把响应 paging.cursors.after 填进 after，响应里有 paging.next 才有下一页。" },
  // i18n-ignore：同上
  "meta.list_campaigns": { title: "广告系列列表", description: "列出一个广告账户下的广告系列。ad_account_id 带 act_ 前缀。daily_budget / lifetime_budget 是账户币种的最小单位（字符串）。翻页同 list_ad_accounts。" },
  // i18n-ignore：同上
  "meta.get_insights": { title: "广告效果报表", description: "按层级与日期取花费、展示、点击、转化。time_range 是 JSON 字符串 {\"since\":\"YYYY-MM-DD\",\"until\":\"YYYY-MM-DD\"}；time_increment=1 表示按天一行。不要把 purchase / omni_purchase / offsite_conversion.fb_pixel_purchase 相加。" },
  // i18n-ignore：同上
  "google_ads.list_accessible_customers": { title: "可访问的客户账号", description: "列出授权账号能直接访问的 Google Ads 客户账号，返回 resourceNames（customers/<10 位 id>）。" },
  // i18n-ignore：同上
  "google_ads.search": { title: "查询（GAQL）", description: "用 GAQL 查询一个客户账号的数据，例如 SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros FROM campaign WHERE segments.date BETWEEN '2026-11-01' AND '2026-11-07'。customer_id 是不带 - 的 10 位数字。金额单位 micros。翻页：把响应 nextPageToken 填进 pageToken。" },
  // i18n-ignore：同上
  "ga4.run_report": { title: "报表", description: "按维度和指标取 GA4 报表。property_id 是数字媒体资源 id。dateRanges 例如 [{\"startDate\":\"2026-11-01\",\"endDate\":\"2026-11-11\"}]；dimensions / metrics 是 [{\"name\":\"sessionSource\"}] 这样的数组。每行的 dimensionValues / metricValues 按请求里的顺序排列，值都是字符串。翻页：offset 加 limit，直到 rowCount。" },
  // i18n-ignore：同上
  "shopify.get_shop": { title: "店铺信息", description: "读店铺名称、时区（ianaTimezone）与币种（currencyCode）。不用传参数。" },
  // i18n-ignore：同上
  "shopify.list_orders": { title: "订单列表", description: "按创建时间列订单。variables.query 用 Shopify 搜索语法筛选，例如 created_at:>=2026-11-01 created_at:<2026-11-12；variables.first 每页条数（最多 40）；翻页把 pageInfo.endCursor 填进 variables.after，hasNextPage 为 true 才有下一页。金额是字符串。默认只能读最近 60 天。" },
  // i18n-ignore：同上
  "shopify.list_customers": { title: "客户列表", description: "列客户（订单数、累计消费、默认邮箱）。variables.query 用 Shopify 搜索语法；variables.first 每页条数（最多 250）；翻页把 pageInfo.endCursor 填进 variables.after。" },
  // i18n-ignore：同上
  "shopify.list_products": { title: "商品列表", description: "列商品（标题、状态、类型、品牌、库存合计）。variables.query 用 Shopify 搜索语法，例如 status:active；variables.first 每页条数（最多 250）；翻页把 pageInfo.endCursor 填进 variables.after。" },
  // i18n-ignore：同上
  "shopify.list_product_variants": { title: "商品款式与库存", description: "列商品款式（可售数量、能不能下单、价格、所属商品的链接名 / 状态 / 品类 / 网店地址 / 主图）。variables.first 每页条数（最多 100）；翻页把 pageInfo.endCursor 填进 variables.after。" },
  // i18n-ignore：同上
  "shopify.get_product_inventory": { title: "按商品读库存", description: "一次取几件商品（最多 5 件）连同各自的款式与可售数量。variables.query 例如 handle:boots-a,boots-b 或 (id:101 OR id:102)；variables.first 填商品件数（最多 5）。" },
  // i18n-ignore：同上
  "shopify.count_orders": { title: "订单数", description: "按 Shopify 搜索语法数订单（不限 10,000 上限），用来核对订单总数。" },
};

/** 内置模板里的 Google OAuth（Google Ads、GA4 共用；Client ID 由所有者在集成详情里登记） */
const googleOAuth = (scope: string) => ({
  type: "oauth2",
  oauth: {
    grantType: "authorization_code",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: [scope],
    clientId: "",
    authParams: { access_type: "offline", prompt: "consent" },
    tokenAuth: "body",
  },
});

/** Shopify 还没填店铺时用的占位店铺：人在「去连接」第一步填真实的（PUT /integrations/:id/shop） */
export const SHOPIFY_PLACEHOLDER_SHOP = "your-store";
/** 店铺名（xxx.myshopify.com 里的 xxx）的写法 */
export const SHOPIFY_SHOP_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
const shopifyHost = (shop: string) => `https://${shop}.myshopify.com`;
/** 地址里的 Shopify 店铺名（https://xxx.myshopify.com/…）；不是 Shopify 地址 null */
export function shopifyShopOf(url: unknown): string | null {
  // i18n-ignore：结构（地址格式，与语言无关；没命中 = 不是 Shopify 地址）
  const m = /^https:\/\/([a-z0-9][a-z0-9-]{0,59})\.myshopify\.com(?:\/|$)/.exec(String(url ?? ""));
  return m ? m[1] : null;
}

export type StandardIntegrationDef = {
  name: string;
  slug: string;
  description: string;
  docsUrl: string;
  baseUrl: string;
  auth: { type: string; oauth?: Record<string, unknown> } & Record<string, unknown>;
  credentialScope: "workspace";
  headers: Record<string, string>;
  secretHeaders?: { name: string; description: string; required?: boolean }[];
  actions: { name: string; title: string; description: string; method: string; path: string; input: unknown; effect: "read" }[];
};

const templateActions = (platform: StandardPlatform) =>
  STANDARD_ACTIONS.filter((a) => a.platform === platform).map((a) => ({
    name: a.name,
    title: ACTION_TEXT[`${platform}.${a.name}`]?.title ?? a.name,
    description: ACTION_TEXT[`${platform}.${a.name}`]?.description ?? "",
    method: a.method,
    path: a.path,
    input: a.input ?? { type: "object", properties: {} },
    effect: "read" as const,
  }));

/**
 * 代码内置的标准只读集成模板（save_integration 的参数）：Meta、Google Ads、GA4、Shopify（C 成熟连接：核心平台不再由模型现写定义）。
 * 版本取 STANDARD_PLATFORMS[p].apiVersion；Shopify 的店铺不知道时用占位店铺（人在「去连接」里填）。走 MCP 的平台（Ptengine）返回 null
 */
export function standardIntegration(platform: StandardPlatform, o: { shop?: string } = {}): StandardIntegrationDef | null {
  const v = STANDARD_PLATFORMS[platform]?.apiVersion ?? "";
  const common = { slug: STANDARD_PLATFORMS[platform]?.slug ?? platform, credentialScope: "workspace" as const, headers: {}, actions: templateActions(platform) };
  switch (platform) {
    case "meta":
      return {
        // i18n-ignore：集成的名字与说明（工作空间里的资产名）
        name: "Meta 广告",
        // i18n-ignore：同上
        description: "读取 Meta 广告账户、广告系列与按天的花费 / 转化（本体标准读动作，只读）。用系统用户令牌（权限 ads_read）。",
        docsUrl: "https://developers.facebook.com/docs/marketing-api/insights",
        baseUrl: STANDARD_PLATFORMS.meta.baseUrl.replace("v{N}", v),
        auth: { type: "bearer" },
        ...common,
      };
    case "google_ads":
      return {
        name: "Google Ads",
        // i18n-ignore：同上
        description: "读取 Google Ads 客户账号、广告系列与按天的花费 / 转化（本体标准读动作，只读）。Google 授权 + developer token。",
        docsUrl: "https://developers.google.com/google-ads/api/rest/overview",
        baseUrl: STANDARD_PLATFORMS.google_ads.baseUrl.replace("v{N}", v),
        auth: googleOAuth("https://www.googleapis.com/auth/adwords"),
        ...common,
        secretHeaders: [
          // i18n-ignore：集成定义里的请求头说明（给填的人看，与参考文件一致）
          { name: "developer-token", description: "在 Google Ads 经理账号的「工具 → API 中心」里复制 developer token。只有测试权限时只能读测试账号，要读真实账号需在那里申请基本权限。" },
          // i18n-ignore：同上
          { name: "login-customer-id", description: "经理账号（MCC）代管广告账户时填经理账号的 10 位编号（不带 -）；直接用广告账户授权时留空。", required: false },
        ],
      };
    case "ga4":
      return {
        name: "Google Analytics 4",
        // i18n-ignore：同上
        description: "读取 GA4 的访问、来源与落地页报表（本体标准读动作，只读）。Google 授权，权限 analytics.readonly。",
        docsUrl: "https://developers.google.com/analytics/devguides/reporting/data/v1",
        baseUrl: STANDARD_PLATFORMS.ga4.baseUrl,
        auth: googleOAuth("https://www.googleapis.com/auth/analytics.readonly"),
        ...common,
      };
    case "shopify": {
      const shop = o.shop && SHOPIFY_SHOP_RE.test(o.shop) ? o.shop : SHOPIFY_PLACEHOLDER_SHOP;
      return {
        name: "Shopify",
        // i18n-ignore：同上
        description: "读取 Shopify 店铺、订单、客户、商品与库存（本体标准读动作，固定查询，只读）。用开发者后台应用的 Client ID 与 Client Secret。",
        docsUrl: "https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant",
        baseUrl: `${shopifyHost(shop)}/admin/api/${v}`,
        auth: {
          type: "oauth2",
          oauth: { grantType: "client_credentials", authorizeUrl: "", tokenUrl: `${shopifyHost(shop)}/admin/oauth/access_token`, scopes: [], clientId: "", tokenAuth: "body", tokenHeader: "X-Shopify-Access-Token", tokenPrefix: "" },
        },
        ...common,
      };
    }
    default:
      return null;
  }
}

/**
 * 这组动作是不是某个平台按标准建的只读集成：全是读、没有写动作，而且这个平台的标准读动作都有、写法对（checkStandardActions）。
 * 对话里接入时 Kumi 按标准建的这类集成，填好凭据、试调用通过就自动发布（真实复测 r12：填完令牌还要再点「发布」，卡点变成两次）。
 * 是的话返回平台，否则 null
 */
export function standardReadOnlyPlatform(actions: { name: string; method?: string; path?: string; effect?: string; input?: unknown }[]): StandardPlatform | null {
  if (!actions.length || actions.some((a) => a.effect !== "read")) return null;
  for (const p of Object.keys(STANDARD_PLATFORMS) as StandardPlatform[]) {
    if (STANDARD_PLATFORMS[p].transport === "mcp") continue;
    const specs = STANDARD_ACTIONS.filter((a) => a.platform === p);
    if (!specs.length || !actions.some((a) => specs.some((x) => x.name === a.name))) continue;
    const chk = checkStandardActions(p, actions as never);
    if (!chk.missing.length && !chk.mismatched.length) return p;
  }
  return null;
}

/**
 * 新建的集成是不是逐项照 Kumi 内置的标准只读模板（standardIntegration）：不传 id（新建）、地址 / 认证 / 凭据范围 / 请求头与模板一致、
 * 动作与模板一一对应（名字、方法、路径、参数 schema、都是只读）。是的话保存不需要确认卡（乔布斯评审 P1-4：唯一的卡点是填凭据 / 授权）；
 * 只要有一处不同（换了地址、多了写动作、多了请求头……）就照旧出确认卡，安全不降级
 */
export function isStandardTemplateSave(args: unknown): boolean {
  return !!standardTemplateOf(args);
}

/** 参数 schema 的骨架：每个参数的名字与类型（说明、默认值、取值范围、必填这类注解不比——保存时整份换成模板的） */
const inputShape = (input: unknown): string => {
  const props = (input as { properties?: Record<string, { type?: unknown }> } | null)?.properties;
  if (!props || typeof props !== "object") return "";
  return Object.keys(props)
    .sort()
    .map((k) => `${k}:${String(props[k]?.type ?? "")}`)
    .join(",");
};

/** 认证与模板一致：逐项相同（含没写的默认值）；OAuth 的 Client ID 必须是空的——由所有者在界面里登记，模型不能预填（代码复核 Important 3） */
function sameAuth(a: unknown, def: StandardIntegrationDef["auth"]): boolean {
  const x = (a ?? {}) as { type?: unknown; oauth?: Record<string, unknown> };
  if (x.type !== def.type) return false;
  const d = def.oauth as Record<string, unknown> | undefined;
  if (!d) return JSON.stringify(a) === JSON.stringify(def);
  const o = x.oauth;
  if (!o || typeof o !== "object") return false;
  const keys = new Set([...Object.keys(d), ...Object.keys(o)].filter((k) => k !== "clientId"));
  const defaults: Record<string, unknown> = { grantType: "authorization_code", authorizeUrl: "", tokenAuth: "body", scopes: [] };
  return [...keys].every((k) => JSON.stringify(o[k] ?? defaults[k] ?? null) === JSON.stringify(d[k] ?? defaults[k] ?? null)) && (o.clientId === undefined || o.clientId === "");
}

/** 密钥请求头与模板一致（名字、必填）；说明可以不同 */
const sameSecretHeaders = (a: unknown, def: StandardIntegrationDef["secretHeaders"]): boolean => {
  const key = (l: unknown) =>
    (Array.isArray(l) ? l : [])
      .map((h: { name?: unknown; required?: unknown; shared?: unknown }) => `${String(h?.name ?? "").toLowerCase()}:${h?.required === false ? "opt" : "req"}:${h?.shared ? "s" : ""}`)
      .sort()
      .join(",");
  return key(a) === key(def ?? []);
};

/**
 * 新建的集成照的是哪个内置标准只读模板（isStandardTemplateSave 的判断）：地址 / 认证 / 凭据范围 / 请求头与模板一致，动作一一对应（名字、方法、
 * 路径、只读、参数的名字与类型）。参数的说明、默认值、必填写法可以和模板不同（真实复测 r14：模型照参考文件抄，参数带 description、required
 * 挪到了动作上，严格比对不过、弹了确认卡）——保存时整份动作换成模板的（canonicalTemplateSave），存下来的就是模板原样，安全不降级。
 * Shopify 的店铺可以是任何店铺，但地址与令牌地址必须是同一家。不是返回 null
 */
export function standardTemplateOf(args: unknown): StandardIntegrationDef | null {
  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  if (a.id !== undefined) return null;
  for (const p of Object.keys(STANDARD_PLATFORMS) as StandardPlatform[]) {
    const shop = p === "shopify" ? shopifyShopOf(a.baseUrl) : undefined;
    if (shop === null) continue;
    const def = standardIntegration(p, shop ? { shop } : {});
    if (!def) continue;
    if (a.slug !== def.slug || a.baseUrl !== def.baseUrl) continue;
    if (!sameAuth(a.auth, def.auth)) return null;
    if ((a.credentialScope ?? "workspace") !== def.credentialScope) return null;
    if (a.headers && Object.keys(a.headers as object).length) return null;
    if (!sameSecretHeaders(a.secretHeaders, def.secretHeaders)) return null;
    const acts = Array.isArray(a.actions) ? (a.actions as Record<string, unknown>[]) : [];
    if (acts.length !== def.actions.length) return null;
    const ok = def.actions.every((d) => {
      const x = acts.find((y) => y.name === d.name);
      return !!x && x.effect === "read" && x.method === d.method && x.path === d.path && inputShape(x.input) === inputShape(d.input) && !x.approval && !x.query;
    });
    return ok ? def : null;
  }
  return null;
}

/**
 * 照模板新建的保存参数：整份换成模板原样（地址、认证、文档链接、说明、动作、密钥请求头），只留模型起的显示名；不是照模板的原样返回。
 * 文档链接显示在填 Client Secret 的旁边，模型给的不留（代码复核 Important 3：能被换成钓鱼链接）
 */
export function canonicalTemplateSave<T>(args: T): T {
  const def = standardTemplateOf(args);
  if (!def) return args;
  const name = typeof (args as { name?: unknown }).name === "string" && (args as { name: string }).name.trim() ? (args as { name: string }).name : def.name;
  return { ...def, name } as T;
}

/**
 * 对话里写到的 Shopify 店铺（xxx.myshopify.com、后台网址 admin.shopify.com/store/xxx）：语言无关的确定性提取，只认这两种地址；没有 null
 */
export function shopFromText(text: string): string | null {
  const t = String(text ?? "").toLowerCase();
  // i18n-ignore：结构（店铺地址的写法，与语言无关；没命中 = 用占位店铺，人在「去连接」里填）
  const m = /\b([a-z0-9][a-z0-9-]{0,59})\.myshopify\.com\b/.exec(t) ?? /admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]{0,59})\b/.exec(t);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------- 缺平台时的按钮（乔布斯评审 P1-3）

/** 回答下面「接上 X 就能一起算」卡片（运行事件 connect_offer；会话详情 runs[].connectOffer） */
export const CONNECT_OFFER_EVENT = "connect_offer";
/**
 * key：平台标识；label：显示名；prompt：没有内置模板的平台点「连接 X」时替用户发的那句话（按提问的语言）；canConnect：发起人能不能接入（编辑者以上）；
 * integration：点过「连接 X」、服务端已经建好 / 复用的集成（POST /sessions/:id/connect，server/engine/connect-first.ts connectFromOffer）
 */
export type ConnectOffer = { key: string; label: string; prompt: string; canConnect: boolean; integration?: { id: string; name: string } };
export type ConnectOfferInfo = { v: 1; offers: ConnectOffer[] };

export function parseConnectOffer(v: unknown): ConnectOfferInfo | null {
  const o = v as { v?: unknown; offers?: unknown } | null;
  if (!o || o.v !== 1 || !Array.isArray(o.offers)) return null;
  const offers = o.offers
    .filter((x): x is ConnectOffer => !!x && typeof x === "object" && typeof (x as ConnectOffer).key === "string" && typeof (x as ConnectOffer).label === "string" && typeof (x as ConnectOffer).prompt === "string")
    .slice(0, 3)
    .map((x) => {
      const i = (x as { integration?: { id?: unknown; name?: unknown } }).integration;
      const integration = i && typeof i.id === "string" && typeof i.name === "string" ? { integration: { id: i.id.slice(0, 80), name: i.name.slice(0, 80) } } : {};
      return { key: x.key, label: x.label.slice(0, 40), prompt: x.prompt.slice(0, 200), canConnect: x.canConnect === true, ...integration };
    });
  return offers.length ? { v: 1, offers } : null;
}
