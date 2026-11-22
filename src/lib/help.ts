// 帮助站链接（服务端 KUMI_HELP_URL 经 bootstrap 的 settings.helpUrl 下发，src/app/useBootstrap.ts 设进来）。
// 界面里「怎么修 / 怎么解除」这类按原因的链接跳到帮助站对应页的稳定锚点（帮助站 <Anchor id>）；没配帮助站时返回 null，
// 调用方退回产品内的说明（例如打开接入指引）。
import { locale } from "@/lib/i18n";

let base: string | null = null;

export function setHelpBase(url: string | null | undefined): void {
  base = url && /^https?:\/\//i.test(url) ? url.replace(/\/+$/, "") : null;
}

/** 帮助站某页的地址（slug 不带语言前缀，按当前界面语言），anchor = 页内稳定锚点；没配帮助站时 null */
export function helpHref(slug: string, anchor?: string): string | null {
  if (!base) return null;
  return `${base}/${locale()}/${slug.replace(/^\/+|\/+$/g, "")}/${anchor ? `#${anchor}` : ""}`;
}
