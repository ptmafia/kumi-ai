import type { BodyProps } from "./props";
import { CardImage } from "../CardImage";
import { DeviceFrame } from "./channel";
import { formatDateText, hostOf } from "../format";
import { t } from "@/lib/i18n";

/** 其他社媒的通用帖子样式：平台、账号、正文、图片、链接、排期 */
export function ChannelPostBody({ card }: BodyProps<"channel_post">) {
  const d = card.data;
  return (
    <DeviceFrame device="mobile">
      <div className="flex items-center gap-2 px-3 pt-3">
        {d.avatar ? <CardImage image={d.avatar} alt={d.account} className="size-9 shrink-0 rounded-full" /> : <span aria-hidden className="size-9 shrink-0 rounded-full bg-surface-2" />}
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-ui font-semibold text-ink" title={d.account}>{d.account}</span>
          <span className="truncate text-micro text-ink-3">{d.platform}</span>
        </div>
      </div>
      <p className="m-0 px-3 py-2 text-ui break-words whitespace-pre-wrap text-ink">{d.text}</p>
      {!!d.media?.length && (
        <div className={d.media.length > 1 ? "grid grid-cols-2 gap-0.5" : ""}>
          {d.media.slice(0, 4).map((m, i) => (
            <CardImage key={i} image={m} alt={t("图片 {n}", { n: i + 1 })} className="aspect-square w-full" />
          ))}
        </div>
      )}
      {(d.link || d.scheduledAt) && (
        <div className="flex flex-col gap-0.5 border-t border-divider px-3 py-2 text-caption text-ink-3">
          {d.link && <span className="truncate" title={d.link}>{hostOf(d.link)}</span>}
          {d.scheduledAt && <span>{t("计划发布：{time}", { time: formatDateText(d.scheduledAt, true) })}</span>}
        </div>
      )}
    </DeviceFrame>
  );
}
