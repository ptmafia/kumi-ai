// Shopify 店铺地址（C 成熟连接，设计 §2.1）：人在「去连接」第一步填的店铺地址 → 店铺名（xxx.myshopify.com 里的 xxx）。
// 认：xxx、xxx.myshopify.com、带 https / 路径的地址、后台网址 admin.shopify.com/store/xxx。自定义域名（www.brand.com）认不出店铺名：
// 给出 custom_domain，界面说要 myshopify.com 地址（在 Shopify 后台「Shopify 设置 → 域名」里能看到）。语言无关的确定性解析
import { SHOPIFY_SHOP_RE } from "./connect-first.ts";

export function normalizeShop(input: string): { shop: string } | { error: "custom_domain" | "format" } {
  const raw = String(input ?? "").trim().toLowerCase();
  if (!raw) return { error: "format" };
  const noProto = raw.replace(/^https?:\/\//, "");
  // i18n-ignore：结构（后台网址的格式，与语言无关；没命中就按域名认）
  const admin = /^admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]{0,59})(?:[/?#]|$)/.exec(noProto);
  if (admin) return { shop: admin[1] };
  const host = noProto.split(/[/?#]/)[0];
  // i18n-ignore：结构（myshopify.com 域名格式；没命中 = 自定义域名或格式不对，给出修法）
  const my = /^([a-z0-9][a-z0-9-]{0,59})\.myshopify\.com$/.exec(host);
  if (my) return { shop: my[1] };
  if (host.includes(".")) return /^[a-z0-9.-]+$/.test(host) ? { error: "custom_domain" } : { error: "format" };
  return SHOPIFY_SHOP_RE.test(host) && host === noProto.replace(/\/$/, "") ? { shop: host } : { error: "format" };
}
