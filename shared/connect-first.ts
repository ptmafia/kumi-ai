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

/** 这句话是在问数（和 mentionedPlatforms 同一条：只点名平台、不问数的不给「连接 X」） */
export const asksForData = (text: string) => text.trim().length <= 400 && DATA_CUE.test(text);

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

/**
 * 新建的集成是不是逐项照 Kumi 内置的标准只读模板（standardIntegration）：不传 id（新建）、地址 / 认证 / 凭据范围与模板一致、没有固定请求头和密钥请求头、
 * 动作与模板一一对应（名字、方法、路径、参数 schema、都是只读）。是的话保存不需要确认卡（乔布斯评审 P1-4：唯一的卡点是填凭据 / 授权）；
 * 只要有一处不同（换了地址、多了写动作、多了请求头……）就照旧出确认卡，安全不降级
 */
export function isStandardTemplateSave(args: unknown): boolean {
  if (!args || typeof args !== "object") return false;
  const a = args as Record<string, unknown>;
  if (a.id !== undefined) return false;
  for (const p of Object.keys(STANDARD_PLATFORMS) as StandardPlatform[]) {
    const def = standardIntegration(p);
    if (!def) continue;
    if (a.slug !== def.slug || a.baseUrl !== def.baseUrl) continue;
    if (JSON.stringify(a.auth ?? null) !== JSON.stringify(def.auth)) return false;
    if ((a.credentialScope ?? "workspace") !== def.credentialScope) return false;
    if (a.headers && Object.keys(a.headers as object).length) return false;
    if (Array.isArray(a.secretHeaders) && a.secretHeaders.length) return false;
    const acts = Array.isArray(a.actions) ? (a.actions as Record<string, unknown>[]) : [];
    if (acts.length !== def.actions.length) return false;
    return def.actions.every((d) => {
      const x = acts.find((y) => y.name === d.name);
      return !!x && x.effect === "read" && x.method === d.method && x.path === d.path && JSON.stringify(x.input ?? null) === JSON.stringify(d.input ?? null) && !x.approval && !x.query;
    });
  }
  return false;
}

// ---------------------------------------------------------------- 缺平台时的按钮（乔布斯评审 P1-3）

/** 回答下面「接上 X 就能一起算」卡片（运行事件 connect_offer；会话详情 runs[].connectOffer） */
export const CONNECT_OFFER_EVENT = "connect_offer";
/** key：平台标识；label：显示名；prompt：点「连接 X」时替用户发的那句话（按提问的语言）；canConnect：发起人能不能接入（编辑者以上） */
export type ConnectOffer = { key: string; label: string; prompt: string; canConnect: boolean };
export type ConnectOfferInfo = { v: 1; offers: ConnectOffer[] };

export function parseConnectOffer(v: unknown): ConnectOfferInfo | null {
  const o = v as { v?: unknown; offers?: unknown } | null;
  if (!o || o.v !== 1 || !Array.isArray(o.offers)) return null;
  const offers = o.offers
    .filter((x): x is ConnectOffer => !!x && typeof x === "object" && typeof (x as ConnectOffer).key === "string" && typeof (x as ConnectOffer).label === "string" && typeof (x as ConnectOffer).prompt === "string")
    .slice(0, 3)
    .map((x) => ({ key: x.key, label: x.label.slice(0, 40), prompt: x.prompt.slice(0, 200), canConnect: x.canConnect === true }));
  return offers.length ? { v: 1, offers } : null;
}

/** 没有数据包、但常被问到的平台 / 渠道：问数时点名了它们、空间里又没有它们的集成，就在回答下面给「连接 X」「上传表格」 */
// i18n-ignore：按用户的话认平台（显示名是平台名本身）
const OTHER_PLATFORMS: { key: string; label: string; re: RegExp }[] = [
  { key: "tiktok", label: "TikTok", re: /tiktok|抖音广告|巨量引擎/i },
  { key: "douyin", label: "抖音", re: /抖音(?!广告)/ },
  { key: "xiaohongshu", label: "小红书", re: /小红书/ },
  { key: "kuaishou", label: "快手", re: /快手/ },
  { key: "amazon", label: "Amazon", re: /amazon|亚马逊/i },
  { key: "linkedin", label: "LinkedIn", re: /linkedin|领英/i },
  { key: "pinterest", label: "Pinterest", re: /pinterest/i },
  { key: "snapchat", label: "Snapchat", re: /snapchat/i },
  { key: "youtube", label: "YouTube", re: /youtube/i },
  { key: "x", label: "X", re: /(^|[^a-z])(x|twitter)(?![a-z])/i },
];
const STANDARD_LABELS: Record<StandardPlatform, string> = { meta: "Meta", google_ads: "Google Ads", ga4: "GA4", shopify: "Shopify", ptengine: "Ptengine" };

/** 问数的话里点名了哪些平台（有数据包的带 standard），不是在问数时为空 */
export function mentionedPlatforms(text: string): { key: string; label: string; standard?: StandardPlatform }[] {
  const t = text.trim();
  if (!t || t.length > 400 || !DATA_CUE.test(t)) return [];
  const out: { key: string; label: string; standard?: StandardPlatform }[] = [];
  for (const [p, re] of PLATFORM_TERMS) if (re.test(t)) out.push({ key: p, label: STANDARD_LABELS[p], standard: p });
  for (const o of OTHER_PLATFORMS) if (o.re.test(t)) out.push({ key: o.key, label: o.label });
  return out;
}
