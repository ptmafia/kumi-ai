import type { BodyProps } from "./props";
import { formatDateText } from "../format";
import { t } from "@/lib/i18n";

const time = (s?: string) => {
  if (!s) return NaN;
  const d = new Date(s.length === 10 ? s + "T00:00:00" : s);
  return d.getTime();
};

/** 排期：每行标题 + 日期 + 渠道 / 状态；日期都认得时，右侧画出在整个周期里的位置（只读） */
export function TimelineBody({ card }: BodyProps<"timeline">) {
  const items = card.data.items;
  const starts = items.map((i) => time(i.start));
  const ends = items.map((i, k) => (Number.isFinite(time(i.end)) ? time(i.end) : starts[k]));
  const ok = starts.every(Number.isFinite);
  const min = ok ? Math.min(...starts) : 0;
  const max = ok ? Math.max(...ends) : 0;
  const span = Math.max(1, max - min + 24 * 3600_000);
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {items.map((i, k) => (
        <li key={i.id} className="grid grid-cols-1 gap-x-3 gap-y-1 border-b border-divider py-2 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="break-words text-ui text-ink">{i.title}</span>
            <span className="break-words text-caption text-ink-3">
              {i.end ? t("{start}–{end}", { start: formatDateText(i.start), end: formatDateText(i.end) }) : formatDateText(i.start)}
              {i.channel ? ` · ${i.channel}` : ""}
              {i.status ? ` · ${i.status}` : ""}
            </span>
          </div>
          {ok && (
            <div aria-hidden className="relative hidden h-2 self-center rounded-full bg-surface-2 sm:block">
              <span
                className="absolute inset-y-0 rounded-full"
                style={{ left: `${((starts[k] - min) / span) * 100}%`, width: `${Math.max(2, ((ends[k] - starts[k] + 24 * 3600_000) / span) * 100)}%`, background: "var(--data-1)" }}
              />
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
