// Kumi 托管的平台授权应用（docs/superpowers/specs/2026-10-27-ho-design.md）：Google（Google Ads、GA4）与 Shopify。
// 部署配了 Kumi 自己的 OAuth 客户端（KUMI_GOOGLE_CLIENT_ID / _SECRET、KUMI_SHOPIFY_CLIENT_ID / _SECRET）
// 与 KUMI_PUBLIC_URL 时，按内置模板建的集成用 Kumi 的应用授权：用户只在平台同意页点「允许」，不用建 OAuth 客户端、不用填 developer token。
// 没配：一行行为都不变（hostedView 原样返回）。
//
// 存下来的集成定义不变（内置模板原样，Client ID 空着）；托管是运行时算出来的「生效配置」（hostedView）——模型看到的定义里没有 Kumi 的
// Client ID，更没有 secret。secret 只在换 / 刷新令牌时经 hostedSecret 交给令牌请求。
// Google Ads 不再要 developer token：2026-09-09 起 Google Ads API 的访问级别跟着签发 OAuth 客户端的 Google Cloud 项目走，
// developer-token 请求头可以不带、带了也被忽略（https://developers.google.com/google-ads/api/docs/concepts/no-developer-token）——
// Kumi 的项目申请到生产权限（Basic / Standard）后，同一个 OAuth 客户端就同时管 Google Ads 与 GA4。
// 一个集成走托管要同时满足：这个平台的变量配齐、认证是 oauth2 且 Client ID 空着（填了 = 用户改用自带凭据）、凭据范围是整个工作空间、
// 按内置模板建（标准读动作都在），而且基础地址、授权 / 令牌地址、scope、授权参数、令牌请求头逐项等于官方模板——改过任何一处都不算：
// Kumi 应用签发的令牌只发往平台官方主机，只用于审核时申报的范围。
import type { Resource } from "../../shared/types";
import { SHOPIFY_PLACEHOLDER_SHOP, shopifyShopOf, standardIntegration } from "../../shared/connect-first.ts";
import { templatePlatformOf } from "../../shared/platform-guides.ts";
import { hasStandardWriteAction, STANDARD_ACTIONS, STANDARD_WRITE_ACTIONS } from "../../shared/ontology/standard-actions.ts";
import type { IntegrationConfig } from "./schema";

export type HostedPlatform = "google_ads" | "ga4" | "shopify";
export const HOSTED_PLATFORMS: readonly HostedPlatform[] = ["google_ads", "ga4", "shopify"];

/** Shopify 托管应用请求的只读权限（与 references/shopify.md、数据包要的一致；Shopify 用逗号分隔） */
export const SHOPIFY_HOSTED_SCOPES = ["read_orders", "read_customers", "read_products", "read_inventory"];
/** 回调地址（Google 与 Shopify 同一个，和自带凭据时一样） */
export const HOSTED_CALLBACK_PATH = "/api/integrations/oauth/callback";
/** 两个 secret 的环境变量名：只在服务端用，加进脱敏清单（server/redact.ts、server/log.ts） */
export const HOSTED_SECRET_ENV = ["KUMI_GOOGLE_CLIENT_SECRET", "KUMI_SHOPIFY_CLIENT_SECRET"] as const;

const env = (k: string) => String(process.env[k] ?? "").trim();
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * 托管授权用的对外地址：KUMI_PUBLIC_URL（https；本机调试允许 http://localhost / 127.0.0.1）。没配或不合法 null —— 托管授权不开：
 * 回调地址必须是固定、在平台登记过的那一个，不能按请求的 Host 拼
 */
export function hostedPublicUrl(): string | null {
  const raw = env("KUMI_PUBLIC_URL").replace(/\/+$/, "");
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash) return null;
    if (u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname))) return raw;
  } catch {
    /* 不是地址 */
  }
  return null;
}

/** 托管授权的固定回调地址；托管没开 null */
export const hostedRedirectUri = (): string | null => {
  const base = hostedPublicUrl();
  return base ? base + HOSTED_CALLBACK_PATH : null;
};

type Creds = { clientId: string; clientSecret: string };

function credsOf(p: HostedPlatform): Creds | null {
  if (!hostedPublicUrl()) return null;
  if (p === "shopify") {
    const clientId = env("KUMI_SHOPIFY_CLIENT_ID");
    const clientSecret = env("KUMI_SHOPIFY_CLIENT_SECRET");
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }
  const clientId = env("KUMI_GOOGLE_CLIENT_ID");
  const clientSecret = env("KUMI_GOOGLE_CLIENT_SECRET");
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** 这个部署哪些平台能用 Kumi 的应用授权（界面决定「连接 X」点了是直接开授权页还是打开抽屉；不含任何密钥） */
export const hostedPlatforms = (): HostedPlatform[] => HOSTED_PLATFORMS.filter((p) => !!credsOf(p));

type OAuthLike = NonNullable<IntegrationConfig["auth"]["oauth"]>;
/** OAuth 设置里要和模板逐项相同的部分（Client ID 不比：托管时是空的） */
const oauthShape = (o: Partial<OAuthLike> | Record<string, unknown> | undefined) => {
  const x = (o ?? {}) as Partial<OAuthLike>;
  return JSON.stringify([
    x.grantType ?? "authorization_code",
    x.authorizeUrl ?? "",
    x.tokenUrl ?? "",
    [...(x.scopes ?? [])],
    Object.entries(x.authParams ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    x.tokenAuth ?? "body",
    x.tokenHeader ?? "",
    x.tokenPrefix ?? null,
  ]);
};

/**
 * 基础地址去掉末尾的 API 版本号（/v25、/v1beta、/2026-10）：升版本（或平台版本下线后改地址）不让已有的托管连接掉出托管（代码复核 I1）；
 * 主机与其余路径仍逐字比
 */
// i18n-ignore：结构（API 版本号的写法，与语言无关；没命中 = 原样比较）
const versionless = (u: string | undefined) => String(u ?? "").replace(/\/(v\d+(?:beta|alpha)?|\d{4}-\d{2})$/, "/{version}");

/**
 * 这份定义如果 Client ID 空着，能不能走托管（只看定义本身与模板是否一致、平台变量是否配齐；不看 Client ID）。
 * 能的话返回平台。用来算「托管可用」（自带凭据时界面给「改回用 Kumi 的应用」）
 */
export function hostedEligible(cfg: IntegrationConfig | null | undefined): HostedPlatform | null {
  if (!cfg || cfg.auth?.type !== "oauth2" || !cfg.auth.oauth) return null;
  if ((cfg.credentialScope ?? "workspace") !== "workspace") return null;
  const p = templatePlatformOf(cfg as never);
  if (p !== "google_ads" && p !== "ga4" && p !== "shopify") return null;
  if (!credsOf(p)) return null;
  const shop = p === "shopify" ? shopifyShopOf(cfg.baseUrl) : undefined;
  if (shop === null) return null;
  const def = standardIntegration(p, shop ? { shop } : {});
  if (!def || versionless(cfg.baseUrl) !== versionless(def.baseUrl)) return null;
  if (oauthShape(cfg.auth.oauth) !== oauthShape(def.auth.oauth as Record<string, unknown>)) return null;
  // 动作只能是这个平台的标准动作（读，以及 Google Ads 的标准写动作：改状态、改预算，执行前照旧过确认卡）：
  // 多出来的自定义动作会借 Kumi 应用的令牌做申报之外的事（例如在店铺里建 webhook 订阅，安全复核 M2）。有的话就不走托管
  const ok = (cfg.actions ?? []).every(
    (a) =>
      STANDARD_ACTIONS.some((x) => x.platform === p && x.name === a.name && x.method === a.method.toUpperCase() && x.path === a.path && a.effect !== "write") ||
      STANDARD_WRITE_ACTIONS.some((x) => x.platform === p && hasStandardWriteAction(x, [a as never])),
  );
  return ok ? p : null;
}

/** 这个集成现在是不是走 Kumi 的应用：hostedEligible，且 Client ID 空着（填了就是用户改用了自带凭据） */
export function hostedPlatformOf(cfg: IntegrationConfig | null | undefined): HostedPlatform | null {
  if (cfg?.auth?.oauth?.clientId) return null;
  return hostedEligible(cfg);
}

/** 生效配置 → 是哪个托管平台（hostedView 记下的；同一个对象再次 hostedView 原样返回） */
const views = new WeakMap<object, HostedPlatform>();

/** Shopify 店铺是不是还是占位的（托管时不能发起安装：先填店铺地址） */
export const shopifyPlaceholder = (cfg: IntegrationConfig | null | undefined) => shopifyShopOf(cfg?.baseUrl) === SHOPIFY_PLACEHOLDER_SHOP;

/**
 * 托管集成的生效配置（不是托管原样返回同一个对象）：
 * - Google Ads / GA4：Client ID 换成 Kumi 的；prompt=select_account consent（每次能挑账号）；Google Ads 不再声明 developer-token 请求头
 *   （访问级别跟着 Kumi 的 Cloud 项目走，不用填）。
 * - Shopify：从客户端凭据换成授权码：授权地址在同一家店上，scope 是只读四项，令牌地址不变，令牌放 X-Shopify-Access-Token。
 * 里面没有 secret；只在服务端内存里用，不存、不返回给界面或模型
 */
export function hostedView<T extends Resource<IntegrationConfig>>(r: T): T {
  if (!r?.data || views.has(r.data)) return r;
  const p = hostedPlatformOf(r.data);
  const c = p ? credsOf(p) : null;
  if (!p || !c) return r;
  const cfg = r.data;
  const o = cfg.auth.oauth!;
  let data: IntegrationConfig;
  if (p === "shopify") {
    const shop = shopifyShopOf(cfg.baseUrl)!;
    data = {
      ...cfg,
      auth: {
        ...cfg.auth,
        oauth: {
          grantType: "authorization_code",
          authorizeUrl: `https://${shop}.myshopify.com/admin/oauth/authorize`,
          tokenUrl: o.tokenUrl,
          scopes: [...SHOPIFY_HOSTED_SCOPES],
          clientId: c.clientId,
          tokenAuth: "body",
          tokenHeader: "X-Shopify-Access-Token",
          tokenPrefix: "",
        },
      },
    };
  } else {
    data = {
      ...cfg,
      auth: { ...cfg.auth, oauth: { ...o, clientId: c.clientId, authParams: { ...(o.authParams ?? {}), prompt: "select_account consent" } } },
      ...(p === "google_ads" ? { secretHeaders: (cfg.secretHeaders ?? []).filter((h) => h.name.toLowerCase() !== "developer-token") } : {}),
    };
  }
  views.set(data, p);
  return { ...r, data };
}

/** 生效配置是哪个托管平台（hostedView 给出的才有；原定义 null） */
export const hostedOfView = (cfg: IntegrationConfig | null | undefined): HostedPlatform | null => (cfg ? (views.get(cfg) ?? null) : null);

/** 托管平台的 client secret（只给令牌请求用：换令牌、刷新令牌）。不是托管 undefined */
export function hostedSecret(p: HostedPlatform | null): string | undefined {
  return p ? credsOf(p)?.clientSecret : undefined;
}

/** 托管的 secret 本身（脱敏清单用；只有配了的） */
export function hostedSecretValues(): string[] {
  return HOSTED_SECRET_ENV.map((k) => env(k)).filter(Boolean);
}
