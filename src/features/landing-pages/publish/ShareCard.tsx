import type { LandingPageSeo } from "../../../../shared/landing-pages/seo.ts";
import { shareDescription, shareTitle } from "../../../../shared/landing-pages/seo.ts";
import { ImageOff } from "lucide-react";
import { t } from "@/lib/i18n";
import { Thumb } from "@/features/images/ImageTile";

/**
 * 分享卡片的实时预览（发到 LINE、X、微信、Slack 时显示；设计 §2「预览」）：1.91:1 的分享图、标题、描述、主机。
 * 分享标题 / 描述留空时用页面的标题 / 描述；没有分享图时说明会显示成没有大图的小卡片。
 */
export function ShareCard({ seo, url }: { seo: LandingPageSeo; url: string }) {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* 原样 */
  }
  const title = shareTitle(seo);
  const desc = shareDescription(seo);
  return (
    <div className="w-full max-w-[32rem] min-w-0 overflow-hidden rounded-lg border border-border-soft bg-paper" data-lp-share-card aria-label={t("分享卡片预览")}>
      {seo.og.imageUrl ? (
        <Thumb src={seo.og.imageUrl} alt="" fit="cover" className="aspect-[1.91/1] w-full" />
      ) : (
        <div className="flex aspect-[1.91/1] w-full flex-col items-center justify-center gap-1 bg-surface-2 px-4 text-center text-caption text-ink-3">
          <ImageOff aria-hidden className="size-5" />
          {t("没有分享图：多数应用会显示成没有大图的小卡片")}
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-0.5 border-t border-border-soft px-3 py-2">
        <span className="line-clamp-2 text-ui font-medium text-ink">{title || t("还没填页面标题")}</span>
        {desc && <span className="line-clamp-2 text-caption text-ink-2">{desc}</span>}
        <span className="truncate text-micro text-ink-3">{host}</span>
      </div>
    </div>
  );
}
