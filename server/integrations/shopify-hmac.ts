// Shopify 的签名校验（ho 托管授权，docs/superpowers/specs/2026-10-27-ho-design.md §2.3、§2.4）：
// - 授权回调与 App URL 的查询参数：去掉 hmac（与旧的 signature），其余按键排序、k=v 用 & 连起来，HMAC-SHA256(client secret) 的十六进制；
// - webhook：原始请求体的 HMAC-SHA256(client secret) 的 base64，放在 X-Shopify-Hmac-Sha256。
// 都用常量时间比较；参数重复（数组形式）一律当作不合法。
// 依据：https://shopify.dev/docs/apps/build/authentication-authorization/get-access-tokens/auth-code-grant/implement-auth-code-grants-manually
//       https://shopify.dev/docs/apps/build/webhooks/subscribe/https
import { createHmac, timingSafeEqual } from "node:crypto";

/** 店铺域名：xxx.myshopify.com（Shopify 文档的写法；大小写不敏感，统一按小写比） */
// i18n-ignore：结构（店铺域名的格式，与语言无关；没命中 = 不是合法店铺，拒绝）
export const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
export const isShopDomain = (v: unknown): v is string => typeof v === "string" && v.length <= 255 && SHOP_DOMAIN_RE.test(v);

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** 查询参数的 HMAC 对不对（授权回调、App URL） */
export function shopifyQueryValid(q: URLSearchParams, secret: string): boolean {
  const hmac = q.get("hmac") ?? "";
  if (!secret || !/^[0-9a-f]{64}$/i.test(hmac)) return false;
  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const [k, v] of q) {
    if (seen.has(k)) return false;
    seen.add(k);
    if (k !== "hmac" && k !== "signature") pairs.push([k, v]);
  }
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const digest = createHmac("sha256", secret)
    .update(pairs.map(([k, v]) => `${k}=${v}`).join("&"))
    .digest("hex");
  return same(digest, hmac.toLowerCase());
}

/** webhook 请求体的 HMAC 对不对（X-Shopify-Hmac-Sha256，base64） */
export function shopifyBodyValid(raw: Buffer, header: unknown, secret: string): boolean {
  if (!secret || typeof header !== "string" || !header) return false;
  const digest = createHmac("sha256", secret).update(raw).digest("base64");
  return same(digest, header.trim());
}
