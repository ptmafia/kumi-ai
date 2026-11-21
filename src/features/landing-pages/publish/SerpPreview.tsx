import type { LandingPageSeo } from "../../../../shared/landing-pages/seo.ts";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** 搜索结果里网址那一行：主机 › 路径（与常见搜索引擎的写法一致） */
export function serpUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.split("/").filter(Boolean);
    return [u.host, ...path].join(" › ");
  } catch {
    return url;
  }
}

/**
 * 搜索结果卡的实时预览（设计 §2「预览」）：网站图标 + 网址、标题、描述，按搜索引擎大致的显示长度截断。
 * 只是示意：实际怎么显示由搜索引擎决定。关闭收录时说明这页不会出现在搜索结果里。
 */
export function SerpPreview({ seo, url, favicon }: { seo: LandingPageSeo; url: string; favicon: string | null }) {
  const title = seo.title.trim();
  const desc = seo.description.trim();
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border-soft bg-paper p-3" data-lp-serp aria-label={t("搜索结果预览")}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border-soft bg-surface-2">
          {favicon ? <img src={favicon} alt="" className="size-4 object-contain" /> : <span className="size-2 rounded-full bg-ink-4" aria-hidden />}
        </span>
        <span className="min-w-0 truncate text-caption text-ok-fg" title={url}>
          {serpUrl(url)}
        </span>
      </div>
      <div className={cn("line-clamp-1 text-body", title ? "text-info-fg" : "text-ink-4")}>{title || t("还没填页面标题")}</div>
      <p className={cn("m-0 line-clamp-2 text-caption", desc ? "text-ink-2" : "text-ink-4")}>{desc || t("还没填描述：搜索引擎会自己从页面里摘一段")}</p>
      {seo.noIndex && <p className="m-0 mt-1 text-micro text-warn-fg">{t("关闭了收录：这页不会出现在搜索结果里")}</p>}
    </div>
  );
}
