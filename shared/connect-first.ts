// 先接后答（fix/answer-first-real，真实复测 r11 B）的纯函数：用户要某个有数据包的平台的数据（或要接它）、而工作空间里还没有这个平台可用的集成时，
// 服务端按确定规则直接发起接入（server/engine/connect-first.ts），不靠模型自己决定要不要反问「你想走哪条」——需要啥就在对话里接通啥，人只做填令牌这个卡点。
//   - connectFirstPlatform（WP13，审计 #18）：两种情况走，都要意图判断有把握（过这一类的阈值，server/engine/decide/kinds/intent.ts）：
//       问数（ask_data）——平台按专名点名（shared/platform-names.ts：只点名了一个平台、是标准平台；「¿Vamos bien con la meta de ROAS?」的 meta 是目标，不算点名）；
//       要接平台（connect_platform:<平台> ≥ 0.85）——平台就是意图判断给的那个。
//     不再按中英日的词认「在问数」（DATA_CUE 已删）。意图判断拿不准、超时、关着时不代答：交给主模型（常驻信息写着哪些平台没接），回答下面照样给「连接 X」；
//   - standardIntegration：能确定地建出来的标准集成（只读标准动作 + 认证方式），现在是 Meta（系统用户令牌，bearer）。
// 其余平台（Shopify 要店铺域名、Google Ads 要开发者令牌、Ptengine 走 MCP 授权）也确定地进入「接入数据」，由模型按接入技能接着做。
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

/**
 * 新建的集成照的是哪个内置标准只读模板（isStandardTemplateSave 的判断）：地址 / 认证 / 凭据范围 / 请求头与模板一致，动作一一对应（名字、方法、
 * 路径、只读、参数的名字与类型）。参数的说明、默认值、必填写法可以和模板不同（真实复测 r14：模型照参考文件抄，参数带 description、required
 * 挪到了动作上，严格比对不过、弹了确认卡）——保存时整份动作换成模板的（canonicalTemplateSave），存下来的就是模板原样，安全不降级。不是返回 null
 */
export function standardTemplateOf(args: unknown): StandardIntegrationDef | null {
  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  if (a.id !== undefined) return null;
  for (const p of Object.keys(STANDARD_PLATFORMS) as StandardPlatform[]) {
    const def = standardIntegration(p);
    if (!def) continue;
    if (a.slug !== def.slug || a.baseUrl !== def.baseUrl) continue;
    if (JSON.stringify(a.auth ?? null) !== JSON.stringify(def.auth)) return null;
    if ((a.credentialScope ?? "workspace") !== def.credentialScope) return null;
    if (a.headers && Object.keys(a.headers as object).length) return null;
    if (Array.isArray(a.secretHeaders) && a.secretHeaders.length) return null;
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

/** 照模板新建的保存参数：动作整份换成模板的（参数 schema、说明都是模板原样）；不是照模板的原样返回 */
export function canonicalTemplateSave<T>(args: T): T {
  const def = standardTemplateOf(args);
  return def ? ({ ...(args as object), actions: def.actions } as T) : args;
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
