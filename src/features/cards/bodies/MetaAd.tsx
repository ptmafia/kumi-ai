import { useState } from "react";
import { Globe, MoreHorizontal, ThumbsUp, MessageCircle, Share2 } from "lucide-react";
import type { MetaCta } from "../../../../shared/cards/types";
import type { BodyProps } from "./props";
import { CardImage } from "../CardImage";
import { DeviceFrame, Warned } from "./channel";
import { hostOf } from "../format";
import { Segmented } from "@/components/ui/segmented";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** Meta 平台自己的按钮文字按界面语言显示（广告正文原样） */
export function metaCtaLabel(c: MetaCta): string {
  const map: Record<MetaCta, () => string> = {
    LEARN_MORE: () => t("cta::了解更多"),
    SHOP_NOW: () => t("cta::立即购买"),
    SIGN_UP: () => t("cta::注册"),
    SUBSCRIBE: () => t("cta::订阅"),
    CONTACT_US: () => t("cta::联系我们"),
    DOWNLOAD: () => t("cta::下载"),
    BOOK_TRAVEL: () => t("cta::立即预订"),
    GET_OFFER: () => t("cta::获取优惠"),
    GET_QUOTE: () => t("cta::获取报价"),
    APPLY_NOW: () => t("cta::立即申请"),
    ORDER_NOW: () => t("cta::立即订购"),
    WATCH_MORE: () => t("cta::观看更多"),
    SEND_MESSAGE: () => t("cta::发消息"),
    NO_BUTTON: () => "",
  };
  return map[c]();
}

/** Facebook / Instagram 广告的样子：桌面 / 手机切换；正文超过 125 字时像平台一样折叠，可展开 */
export function MetaAdBody({ card, warnAt }: BodyProps<"meta_ad">) {
  const d = card.data;
  const [device, setDevice] = useState<"desktop" | "mobile">("mobile");
  const [more, setMore] = useState(false);
  const [slide, setSlide] = useState(0);
  const long = [...d.primaryText].length > 125;
  const text = long && !more ? [...d.primaryText].slice(0, 125).join("") + "…" : d.primaryText;
  const media = d.media[Math.min(slide, d.media.length - 1)];
  const cta = metaCtaLabel(d.cta);
  const story = d.placement === "story";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex justify-end">
        <Segmented aria-label={t("预览设备")} value={device} onChange={setDevice} options={[{ value: "mobile", label: t("手机") }, { value: "desktop", label: t("桌面") }]} />
      </div>
      <DeviceFrame device={device}>
        <div className="flex items-center gap-2 px-3 pt-3">
          {d.pageAvatar ? <CardImage image={d.pageAvatar} alt={d.pageName} className="size-9 shrink-0 rounded-full" /> : <span aria-hidden className="size-9 shrink-0 rounded-full bg-surface-2" />}
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-ui font-semibold text-ink" title={d.pageName}>{d.pageName}</span>
            <span className="flex items-center gap-1 text-micro text-ink-3">
              {t("赞助内容")} · <Globe aria-hidden className="size-3" />
            </span>
          </div>
          <MoreHorizontal aria-hidden className="size-4 text-ink-4" />
        </div>
        {!story && (
          <p className="m-0 px-3 py-2 text-ui break-words whitespace-pre-wrap text-ink">
            <Warned w={warnAt?.("primaryText")}>{text}</Warned>
            {long && (
              <button type="button" onClick={() => setMore(!more)} className="relative hit-area ml-1 rounded-xs text-ink-3 outline-none hover:underline focus-visible:shadow-focus">
                {more ? t("收起") : t("查看更多")}
              </button>
            )}
          </p>
        )}
        <div className="relative">
          {media && <CardImage image={media} alt={d.headline || d.pageName} className={cn("w-full", story ? "aspect-[9/16]" : "aspect-square")} />}
          {d.media.length > 1 && (
            <div className="absolute inset-x-0 bottom-2 flex justify-center gap-1">
              {d.media.map((_, i) => (
                <button key={i} type="button" aria-label={t("第 {n} 张", { n: i + 1 })} aria-pressed={i === slide} onClick={() => setSlide(i)} className={cn("relative hit-area size-2 rounded-full outline-none focus-visible:shadow-focus", i === slide ? "bg-surface" : "bg-surface/50")} />
              ))}
            </div>
          )}
          {story && (
            <p className="absolute inset-x-0 bottom-8 m-0 px-3 text-ui break-words text-ink-inverse">
              <Warned w={warnAt?.("primaryText")}>{text}</Warned>
            </p>
          )}
        </div>
        <div className="flex items-center gap-3 bg-surface-2 px-3 py-2">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-micro text-ink-3 uppercase" title={d.displayUrl || d.linkUrl}>{d.displayUrl || hostOf(d.linkUrl)}</span>
            {d.headline && (
              <span className="text-ui font-semibold break-words text-ink">
                <Warned w={warnAt?.("headline")}>{d.headline}</Warned>
              </span>
            )}
            {d.description && (
              <span className="text-caption break-words text-ink-3">
                <Warned w={warnAt?.("description")}>{d.description}</Warned>
              </span>
            )}
          </div>
          {cta && (
            <Button variant="secondary" size="sm" tabIndex={-1} className="pointer-events-none">
              {cta}
            </Button>
          )}
        </div>
        <div aria-hidden className="flex justify-around border-t border-divider px-3 py-1.5 text-caption text-ink-3">
          <ThumbsUp className="size-4" />
          <MessageCircle className="size-4" />
          <Share2 className="size-4" />
        </div>
      </DeviceFrame>
    </div>
  );
}
