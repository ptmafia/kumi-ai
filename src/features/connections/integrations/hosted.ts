/**
 * 用 Kumi 的平台应用授权（托管，docs/superpowers/specs/2026-10-27-ho-design.md）在界面这边要的东西：
 * - 这个部署哪些平台能用 Kumi 的应用、当前用户是不是工作空间所有者（整个工作空间共用的授权只有所有者能做）——App 拿到 bootstrap 时设一次；
 * - 点击时先开一个空窗口：授权地址要等请求回来才有，那时再 window.open 会被浏览器当成弹窗拦下。
 */
import { t } from "@/lib/i18n";
import { templatePlatformOf } from "../../../../shared/platform-guides";
import { SHOPIFY_PLACEHOLDER_SHOP, shopifyShopOf } from "../../../../shared/connect-first";
import type { Resource } from "../../../../shared/types";

let env: { platforms: readonly string[]; owner: boolean } = { platforms: [], owner: false };

export function setHostedEnv(next: { platforms?: readonly string[] | null; owner: boolean }): void {
  env = { platforms: next.platforms ?? [], owner: next.owner };
}

/** 点「连接 X」时能不能直接开授权页：这个平台用 Kumi 的应用、当前用户是所有者（Shopify 要先有店铺，不在这里直接开） */
export const oneClickHosted = (platform: string): boolean => env.owner && platform !== "shopify" && env.platforms.includes(platform);
export const isWorkspaceOwner = (): boolean => env.owner;

/** 在用户点击的那一刻开一个空窗口，之后把授权地址填进去；被拦了返回 null（调用方退回原来的做法） */
export function openAuthWindow(): Window | null {
  let w: Window | null = null;
  try {
    w = window.open("", "_blank");
  } catch {
    return null;
  }
  if (!w) return null;
  try {
    // 授权页拿不到本页面（同 noopener）
    w.opener = null;
    w.document.title = t("正在打开授权页…");
    w.document.body.textContent = t("正在打开授权页…");
  } catch {
    /* 写不进去也不影响跳转 */
  }
  return w;
}

/** 卡片上托管授权按钮的文字：授权 Google Ads / 授权 GA4 / 在 Shopify 安装 / 重新授权；Shopify 还没填店铺时 null（先去抽屉填店铺） */
export function hostedActionLabel(r: Pick<Resource, "data"> | null | undefined, reauth: boolean): string | null {
  const d = (r?.data ?? null) as { baseUrl?: string; actions?: never[] } | null;
  const p = templatePlatformOf(d as never);
  if (p === "shopify" && shopifyShopOf(d?.baseUrl) === SHOPIFY_PLACEHOLDER_SHOP) return null;
  if (reauth) return p === "shopify" ? t("重新安装") : t("重新授权");
  if (p === "google_ads") return t("授权 {platform}", { platform: "Google Ads" });
  if (p === "ga4") return t("授权 {platform}", { platform: "GA4" });
  if (p === "shopify") return t("在 Shopify 安装");
  return null;
}
