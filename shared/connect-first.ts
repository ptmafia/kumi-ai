// 先接后答（fix/answer-first-real，真实复测 r11 B）的纯函数：用户问到要某个平台数据的数、而工作空间里还没有这个平台的集成时，
// 服务端按确定规则直接发起接入（server/engine/connect-first.ts），不靠模型自己决定要不要反问「你想走哪条」。
//   - recognizePlatformNeed：这句话点名了哪个有数据包的平台、而且是在问数（不是问「Meta 是什么」）；
//   - standardIntegration：能确定地建出来的标准集成（只读标准动作 + 认证方式），现在是 Meta（系统用户令牌，bearer）。
// 其余平台（Shopify 要店铺域名、Google Ads 要开发者令牌、Ptengine 走 MCP 授权）也确定地进入「接入数据」，由模型按接入技能接着做。
import { checkStandardActions, STANDARD_ACTIONS, STANDARD_PLATFORMS, type StandardPlatform } from "./ontology/standard-actions.ts";

/** 平台的叫法（按整词认，三语都写平台名本身） */
const PLATFORM_TERMS: [StandardPlatform, RegExp][] = [
  // i18n-ignore：按用户的话认平台
  ["meta", /(^|[^a-z])(meta|facebook|fb|instagram)(?![a-z])|脸书|メタ広告/i],
  ["google_ads", /google\s*ads|谷歌广告|グーグル広告/i],
  ["ga4", /(^|[^a-z])ga4(?![a-z0-9])|google\s*analytics/i],
  ["shopify", /shopify/i],
  ["ptengine", /ptengine/i],
];

/** 别的平台 / 渠道的叫法：同一句里还提到它们时不算「只要一个平台」 */
// i18n-ignore：按用户的话认平台
const OTHER_BRANDS = /google|谷歌|グーグル|tiktok|抖音|小红书|快手|微信|淘宝|天猫|京东|拼多多|amazon|亚马逊|bing|yahoo|twitter|(^|[^a-z])x(?![a-z])|linkedin|pinterest|snapchat|youtube|line(?![a-z])|ga4|shopify|ptengine|meta|facebook|instagram/i;

/** 问数的说法：花了多少、ROAS、订单、访问……（只点名平台、不问数的不算） */
// i18n-ignore：按用户的话认问数
const DATA_CUE = /花|消耗|费用|成本|多少|几个|几单|几次|ROAS|CPA|CPC|CTR|转化|点击|曝光|展示|预算|订单|销售|卖了|营收|收入|访问|流量|访客|跳出|数据|报表|表现|效果|趋势|对比|排名|最差|最好|spend|cost|how\s+(much|many)|clicks?|impressions?|conversions?|revenue|sales|orders?|traffic|sessions?|visits?|performance|report|いくら|何件|費用|広告費|売上|注文|クリック|表示|訪問|効果|レポート/i;

/** 这句话要哪个平台的数据（问数、而且点名了一个平台）；认不出、或点名了不止一个平台时 null */
export function recognizePlatformNeed(text: string): StandardPlatform | null {
  const t = text.trim();
  if (!t || t.length > 400 || !DATA_CUE.test(t)) return null;
  const hits = PLATFORM_TERMS.filter(([, re]) => re.test(t)).map(([p]) => p);
  if (hits.length !== 1) return null;
  // 还提到了别的平台（「Meta 和 Google」「Meta、抖音」）：不止一个平台的事交给模型
  const own = PLATFORM_TERMS.find(([p]) => p === hits[0])![1];
  const rest = t.replace(new RegExp(own.source, "gi"), " ");
  if (OTHER_BRANDS.test(rest)) return null;
  return hits[0];
}

/** 标准动作的显示名与说明（建集成时写进动作；与 integration-creator 参考文件 meta.md 一致） */
const ACTION_TEXT: Record<string, { title: string; description: string }> = {
  // i18n-ignore：集成定义里的动作说明（中文，与参考文件一致）
  "meta.list_ad_accounts": { title: "广告账户列表", description: "列出令牌能访问的广告账户（id 带 act_ 前缀、币种、时区、状态）。翻页：把响应 paging.cursors.after 填进 after，响应里有 paging.next 才有下一页。" },
  // i18n-ignore：同上
  "meta.list_campaigns": { title: "广告系列列表", description: "列出一个广告账户下的广告系列。ad_account_id 带 act_ 前缀。daily_budget / lifetime_budget 是账户币种的最小单位（字符串）。翻页同 list_ad_accounts。" },
  // i18n-ignore：同上
  "meta.get_insights": { title: "广告效果报表", description: "按层级与日期取花费、展示、点击、转化。time_range 是 JSON 字符串 {\"since\":\"YYYY-MM-DD\",\"until\":\"YYYY-MM-DD\"}；time_increment=1 表示按天一行。不要把 purchase / omni_purchase / offsite_conversion.fb_pixel_purchase 相加。" },
};

export type StandardIntegrationDef = {
  name: string;
  slug: string;
  description: string;
  docsUrl: string;
  baseUrl: string;
  auth: { type: "bearer" };
  credentialScope: "workspace";
  headers: Record<string, string>;
  actions: { name: string; title: string; description: string; method: string; path: string; input: unknown; effect: "read" }[];
};

/** 能确定地建出来的标准集成（save_integration 的参数）；建不出来的平台 null */
export function standardIntegration(platform: StandardPlatform): StandardIntegrationDef | null {
  if (platform !== "meta") return null;
  const actions = STANDARD_ACTIONS.filter((a) => a.platform === "meta").map((a) => ({
    name: a.name,
    title: ACTION_TEXT[`meta.${a.name}`]?.title ?? a.name,
    description: ACTION_TEXT[`meta.${a.name}`]?.description ?? "",
    method: a.method,
    path: a.path,
    input: a.input ?? { type: "object", properties: {} },
    effect: "read" as const,
  }));
  return {
    // i18n-ignore：集成的名字与说明（工作空间里的资产名）
    name: "Meta 广告",
    slug: STANDARD_PLATFORMS.meta.slug,
    // i18n-ignore：同上
    description: "读取 Meta 广告账户、广告系列与按天的花费 / 转化（本体标准读动作，只读）。用系统用户令牌（权限 ads_read）。",
    docsUrl: "https://developers.facebook.com/docs/marketing-api/insights",
    baseUrl: STANDARD_PLATFORMS.meta.baseUrl.replace("{N}", "26.0"),
    auth: { type: "bearer" },
    credentialScope: "workspace",
    headers: {},
    actions,
  };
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
