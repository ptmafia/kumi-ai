// 平台返回的错误 → 给人看的一句话（真实复测 r12：填错账户编号时提示里夹着「(#200) Ad account owner has NOT grant ads_management…」英文原文、链接被截断）。
// 常见的错误码映射成人话（msg 源文案，按语言翻译）；平台原文完整留着，界面收进可展开的「技术细节」，不截断。
// Meta 错误码：https://developers.facebook.com/docs/marketing-api/error-reference/
import { msg } from "../i18n/index.ts";
import { STANDARD_PLATFORMS } from "./standard-actions.ts";

export type PlatformErrorView = {
  /** msg 源文案（参数见 params） */
  key: string;
  params?: Record<string, string | number>;
  /** 平台原文（错误信息 + 错误码），技术细节里显示；没有时不给 */
  detail?: string;
  /**
   * 卡在哪：value = 填的编号本身不对（找不到、不存在、选了经理账号）；setup = 编号没法验证，问题在平台那边的凭据、权限、开通或限流
   * （界面不把输入框标红，改在卡片上写修法、给「打开集成」，设计复核 C4）
   */
  kind?: "value" | "setup";
};

type MetaError = { message?: unknown; code?: unknown; error_subcode?: unknown; type?: unknown; fbtrace_id?: unknown };

const metaErrorOf = (body: unknown): MetaError | null => {
  const e = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
  return e && typeof e === "object" ? (e as MetaError) : null;
};

/** 平台原文：错误信息 + 码（原样、不截断） */
function detailOf(e: MetaError | null, status: number, body: unknown): string | undefined {
  if (e) {
    const parts = [typeof e.message === "string" ? e.message : "", e.code !== undefined ? `code ${String(e.code)}` : "", e.error_subcode !== undefined ? `subcode ${String(e.error_subcode)}` : "", typeof e.type === "string" ? e.type : ""].filter(Boolean);
    return parts.length ? `HTTP ${status} · ${parts.join(" · ")}` : `HTTP ${status}`;
  }
  if (typeof body === "string" && body.trim()) return `HTTP ${status} · ${body.trim().slice(0, 2000)}`;
  return status ? `HTTP ${status}` : undefined;
}

/**
 * 用一个账户编号试调用没通过时的说法。value：人填的编号（「act_1」）。
 * Meta：200 / 10 / 294（权限）、100（对象不存在 / 参数不对）、190（令牌失效）、4 / 17 / 32 / 613 / 80004（限流）、1 / 2（平台临时出错）；
 * 其余按 HTTP 状态：401 / 403（拒绝）、404（找不到）、429（限流）、5xx（平台出错）。
 */
export function accountCheckError(platform: string, status: number, body: unknown, o: { hosted?: boolean } = {}): PlatformErrorView {
  // 能说出具体修法的先说（Google Ads、GA4、Shopify 的开通与权限问题；Meta 的版本下线）；Meta 的其余错误按下面账户编号的说法
  const fix = platformFix(platform, status, body, o);
  if (fix && (platform !== "meta" || fix.kind === "version"))
    return { key: fix.key, ...(fix.params ? { params: fix.params } : {}), ...(fix.detail ? { detail: fix.detail } : {}), kind: fix.kind === "not_found" ? "value" : "setup" };
  const e = platform === "meta" ? metaErrorOf(body) : null;
  const detail = detailOf(e ?? metaErrorOf(body), status, body);
  const code = e ? Number(e.code) : NaN;
  const text = typeof e?.message === "string" ? e.message : "";
  const v = (key: string, kind: "value" | "setup" = "setup"): PlatformErrorView => ({ key, ...(detail ? { detail } : {}), kind });
  if (platform === "meta" && Number.isFinite(code)) {
    if (code === 190) return v(msg("这个令牌已经失效或被撤销：请在集成页面重新填一份令牌"));
    if (code === 200 || code === 10 || code === 294 || /ads_read|ads_management|permission/i.test(text))
      return v(msg("这个令牌没有这个广告账户的读取权限（ads_read）：请在 Business Manager 里把这个广告账户分配给令牌所属的系统用户，并勾选 ads_read，或者换一个能访问它的令牌"));
    if (code === 100) return v(msg("找不到这个广告账户：编号可能写错了，或者这个令牌看不到它。请对照 Ads Manager 里的账户编号再填一次"), "value");
    if ([4, 17, 32, 613, 80004].includes(code)) return v(msg("Meta 暂时限流了：请过几分钟再试"));
    if (code === 1 || code === 2) return v(msg("Meta 暂时出错了：请稍后再试"));
  }
  if (status === 401 || status === 403) return v(msg("平台拒绝了这次调用：这个令牌可能没有这个账户的权限，请确认令牌能访问它"));
  if (status === 404) return v(msg("找不到这个账户：编号可能写错了，或者这个令牌看不到它"), "value");
  if (status === 429) return v(msg("平台暂时限流了：请过几分钟再试"));
  if (status >= 500) return v(msg("平台暂时出错了：请稍后再试"));
  return { key: msg("试调用没通过（平台返回 {status}）：请核对编号，并确认这个令牌能访问这个账户"), params: { status }, ...(detail ? { detail } : {}), kind: "value" };
}

// ---------------------------------------------------------------- 平台错误 → 具体修法（C 成熟连接）

/**
 * auth：凭据 / 授权失效（去集成页面重新连接）；setup：平台那边的开通、权限、账号设置（照修法改，多半也在集成页面）；
 * not_found：编号、店铺、媒体资源对不上（改设置）；rate：限流（退避重试）；version：API 版本下线
 */
export type FixKind = "auth" | "setup" | "not_found" | "rate" | "version";
export type PlatformFix = Omit<PlatformErrorView, "kind"> & { kind: FixKind };

type GoogleErr = { code?: unknown; message?: unknown; status?: unknown; details?: unknown };
const googleErrOf = (body: unknown): GoogleErr | null => {
  const e = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
  return e && typeof e === "object" ? (e as GoogleErr) : null;
};
/** Google 错误里的机器码：GoogleAdsFailure 的 errorCode 取值、ErrorInfo 的 reason、gRPC 状态 */
function googleCodes(e: GoogleErr): string[] {
  const out: string[] = [];
  if (typeof e.status === "string") out.push(e.status);
  for (const d of Array.isArray(e.details) ? e.details : []) {
    if (!d || typeof d !== "object") continue;
    const r = (d as { reason?: unknown }).reason;
    if (typeof r === "string") out.push(r);
    for (const x of Array.isArray((d as { errors?: unknown }).errors) ? ((d as { errors: unknown[] }).errors as { errorCode?: Record<string, unknown> }[]) : [])
      for (const v of Object.values(x?.errorCode ?? {})) if (typeof v === "string") out.push(v);
  }
  return out;
}

/** GraphQL 的 errors（Shopify：限流、没权限时 HTTP 仍是 200，错误在 errors 数组里） */
type GqlErr = { message?: unknown; extensions?: { code?: unknown } };
export const graphqlErrorsOf = (body: unknown): GqlErr[] => {
  const e = body && typeof body === "object" ? (body as { errors?: unknown }).errors : null;
  return Array.isArray(e) ? (e.filter((x) => x && typeof x === "object") as GqlErr[]) : [];
};
/** GraphQL 出错时按哪个 HTTP 状态处理：限流 429、没权限 403，其余 400 */
export function graphqlStatus(body: unknown): number {
  const codes = graphqlErrorsOf(body).map((x) => String(x.extensions?.code ?? ""));
  return codes.includes("THROTTLED") ? 429 : codes.includes("ACCESS_DENIED") ? 403 : 400;
}

const GOOGLE_API: Record<string, string> = { google_ads: "Google Ads API", ga4: "Google Analytics Data API" };

/**
 * 平台返回的错误 → 具体修法（是什么 + 去哪改）。认不出、或是平台临时出错（5xx、超时）时 null，由调用方按 HTTP 状态说。
 * 实时取数（server/ontology/live.ts）、填编号验证与自动发布的试调用（accountCheckError）共用。
 * 依据：Google Ads 错误码 https://developers.google.com/google-ads/api/docs/common-errors ；GA4 https://developers.google.com/analytics/devguides/reporting/data/v1/errors ；
 * Shopify https://shopify.dev/docs/api/usage/response-codes ；Meta https://developers.facebook.com/docs/marketing-api/error-reference/
 */
export function platformFix(platform: string, status: number, body: unknown, o: { hosted?: boolean } = {}): PlatformFix | null {
  const f = (kind: FixKind, key: string, params?: Record<string, string | number>): PlatformFix => {
    const detail = detailOf(metaErrorOf(body), status, typeof body === "string" ? body : JSON.stringify(body ?? "").slice(0, 2000));
    return { kind, key, ...(params ? { params } : {}), ...(detail ? { detail } : {}) };
  };
  if (platform === "google_ads" || platform === "ga4") {
    const e = googleErrOf(body);
    if (!e) return status === 401 ? f("auth", msg("Google 授权已经失效：在集成页面重新授权")) : status === 429 ? f("rate", msg("平台暂时限流了：请过几分钟再试")) : null;
    const codes = googleCodes(e);
    const text = typeof e.message === "string" ? e.message : "";
    const has = (c: string) => codes.includes(c);
    if (has("RESOURCE_EXHAUSTED") || status === 429) return f("rate", msg("平台暂时限流了：请过几分钟再试"));
    // i18n-ignore：结构（平台英文错误原文的固定写法，与用户语言无关；没命中 = 不给这条修法，按 HTTP 状态说）
    const disabled = has("SERVICE_DISABLED") || /has not been used in project|it is disabled/i.test(text);
    // 2026-09 起 Google Ads API 的访问级别跟着签发 OAuth 客户端的 Cloud 项目走：项目只有测试 / Explorer 权限时读不了正式账户
    const notApproved = codes.some((c) => c.startsWith("CLOUD_PROJECT_NOT_APPROVED") || c.includes("DEVELOPER_TOKEN"));
    // 用 Kumi 的应用授权（托管）时，这两类卡在 Kumi 的 Cloud 项目上：不叫用户去改他没有的设置，给「改用自己的项目」的出路
    if (o.hosted && (disabled || (platform === "google_ads" && notApproved)))
      return f("setup", msg("Kumi 的 {platform} 接入这会儿用不了，不是你这边的设置问题，我们会尽快处理；急用的话，可以在集成里「改用自己的 OAuth 应用」，用自己的 Google Cloud 项目接"), { platform: platform === "ga4" ? "GA4" : "Google Ads" });
    if (disabled) return f("setup", msg("Google Cloud 项目里还没启用 {api}：到 Cloud Console「API 和服务 → 库」里启用它（几分钟后生效），再试一次"), { api: GOOGLE_API[platform] });
    if (has("ACCESS_TOKEN_SCOPE_INSUFFICIENT")) return f("auth", msg("授权时没有勾上需要的权限：在集成页面重新授权，授权页上全部勾选"));
    if (platform === "google_ads") {
      if (codes.some((c) => c.startsWith("CLOUD_PROJECT_NOT_APPROVED"))) return f("setup", msg("这个 Google Cloud 项目还没有 Google Ads API 的生产权限，只能读测试账号：到 Cloud Console「Google Ads API → 概览」申请基本权限（Basic access），批下来后不用改任何设置"));
      if (has("DEVELOPER_TOKEN_NOT_APPROVED")) return f("setup", msg("Google Ads 的 developer token 只有测试权限，只能读测试账号：在 Google Ads 经理账号的「工具 → API 中心」申请基本权限（Basic access），批下来后不用改任何设置"));
      if (codes.some((c) => c.includes("DEVELOPER_TOKEN"))) return f("setup", msg("Google Ads 不认这个 developer token：在 API 中心重新复制一份，填到集成「额外请求头」的 developer-token 里"));
      if (has("REQUESTED_METRICS_FOR_MANAGER")) return f("not_found", msg("选的是经理账号（MCC），经理账号本身没有投放数据：换成它下面的客户账号编号，并在集成「额外请求头」的 login-customer-id 里填这个经理账号的编号"));
      if (has("USER_PERMISSION_DENIED")) return f("setup", msg("授权的 Google 账号不能直接访问这个客户账号：经理账号代管时，在集成「额外请求头」的 login-customer-id 里填经理账号的 10 位编号；或者用能直接访问它的账号重新授权"));
      if (has("NOT_ADS_USER")) return f("auth", msg("授权的 Google 账号没有关联任何 Google Ads 账号：换一个能登录 Google Ads 的账号重新授权"));
      if (has("CUSTOMER_NOT_ENABLED")) return f("not_found", msg("这个 Google Ads 客户账号没有启用（被取消或还没开通）：换一个在用的客户账号"));
      if (has("CUSTOMER_NOT_FOUND") || has("INVALID_CUSTOMER_ID")) return f("not_found", msg("找不到这个 Google Ads 客户账号：核对 10 位客户编号（Google Ads 右上角账户名下面那串）"));
    }
    if (platform === "ga4") {
      // i18n-ignore：结构（GA4 英文错误原文的固定写法；没命中 = 按 HTTP 状态说）
      if (/sufficient permissions for this property/i.test(text)) return f("setup", msg("授权的 Google 账号在这个 GA4 媒体资源上没有权限：在 GA4「管理 → 媒体资源访问权限管理」里给它「查看者」以上的角色，或者核对媒体资源编号"));
      // i18n-ignore：结构（GA4 英文错误原文的固定写法；没命中 = 按 HTTP 状态说）
      if ((has("NOT_FOUND") || has("INVALID_ARGUMENT") || status === 404) && /propert/i.test(text) && /invalid|not found|not a valid|does not exist/i.test(text)) return f("not_found", msg("找不到这个 GA4 媒体资源：编号是「管理 → 媒体资源设置」里的纯数字，不是 G- 开头的衡量 ID"));
    }
    if (status === 401 || has("UNAUTHENTICATED")) return f("auth", msg("Google 授权已经失效：在集成页面重新授权"));
    return null;
  }
  if (platform === "shopify") {
    const gql = graphqlErrorsOf(body);
    const codes = gql.map((x) => String(x.extensions?.code ?? ""));
    if (codes.includes("THROTTLED") || status === 429) return f("rate", msg("平台暂时限流了：请过几分钟再试"));
    if (codes.includes("ACCESS_DENIED") || status === 403) {
      const m = gql.map((x) => String(x.message ?? "")).join(" ");
      const scope = /`?(read_[a-z_]+)`?/.exec(m)?.[1];
      // 托管：Kumi 的应用申请的权限是固定的，缺了多半是安装时没同意全部——重新安装
      if (o.hosted) return f("setup", msg("Kumi 的 Shopify 应用缺少读取权限{scope}：在集成里点「在 Shopify 安装」重新安装，安装页上同意全部权限"), { scope: scope ? ` ${scope}` : "" });
      return scope ? f("setup", msg("Shopify 应用缺少读取权限 {scope}：在开发者后台给应用的新版本勾上它，发布并重新安装到店铺"), { scope }) : f("setup", msg("Shopify 应用缺少读取权限：在开发者后台给应用勾上 read_orders、read_customers、read_products、read_inventory，发布新版本并重新安装到店铺"));
    }
    if (status === 401 && o.hosted) return f("auth", msg("这家店上 Kumi 的 Shopify 应用授权失效了（可能被卸载了）：在集成里点「在 Shopify 安装」重新安装"));
    if (status === 401) return f("auth", msg("Shopify 不认这个访问令牌：应用可能被卸载了，或 Client Secret 换过了。在集成页面重新填 Client ID 与 Client Secret"));
    if (status === 402) return f("setup", msg("Shopify 店铺处于冻结状态（账单没付或已暂停）：在 Shopify 后台恢复店铺后再试"));
    if (status === 404) return f("not_found", msg("找不到这家 Shopify 店铺：核对集成里的店铺地址（xxx.myshopify.com）"));
    if (status === 423) return f("setup", msg("Shopify 店铺被锁定了：联系 Shopify 支持解锁后再试"));
    return null;
  }
  if (platform === "meta") {
    const e = metaErrorOf(body);
    const code = Number(e?.code);
    const text = typeof e?.message === "string" ? e.message : "";
    // i18n-ignore：结构（Meta 英文错误原文的固定写法；没命中且没有 2635 码 = 按其余错误码说）
    if (code === 2635 || /deprecated version/i.test(text)) return f("version", msg("这个集成用的 Meta API 版本已经下线：打开集成，点「让 Kumi 完善」把版本升到 {version}"), { version: STANDARD_PLATFORMS.meta.apiVersion ?? "" });
    if (code === 190) return f("auth", msg("这个令牌已经失效或被撤销：请在集成页面重新填一份令牌"));
    if ([4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014)) return f("rate", msg("Meta 暂时限流了：请过几分钟再试"));
    if (code === 200 || code === 10 || code === 294)
      return f("setup", msg("这个令牌没有这个广告账户的读取权限（ads_read）：请在 Business Manager 里把这个广告账户分配给令牌所属的系统用户，并勾选 ads_read，或者换一个能访问它的令牌"));
    return null;
  }
  return null;
}
