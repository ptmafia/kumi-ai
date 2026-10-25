import { AlertTriangle } from "lucide-react";
import { t } from "@/lib/i18n";
import type { SyncCardData } from "../../../../shared/ontology/sync-card";
import { syncCardRows, SYNC_STOP_ROW } from "@/features/ontology/syncModel";
import { toHash } from "@/app/routes";

/**
 * 把数据同步到 Kumi 的确认卡（sync_data，组件 ontology_sync；S 按需同步，设计 §6）：为了算哪个指标、同步什么、回填多久、
 * 大约多少条与占多少容量、之后怎么更新、用谁的连接、怎么停。会超过容量时提醒色写一句。没有可改的字段（「修改」改的是对话里的说法）。
 */
export function SyncCardView({ data }: { data: SyncCardData }) {
  const { rows, note, warnings } = syncCardRows(data);
  return (
    <div data-sync-preview className="flex min-w-0 flex-col gap-3 rounded-md border border-border-soft bg-surface p-3">
      {data.metric && <p className="m-0 break-words text-ui text-ink">{t("要算「{metric}」，需要先把下面的数据同步到 Kumi。", { metric: data.metric })}</p>}
      <dl className="m-0 grid grid-cols-[minmax(56px,auto)_minmax(0,1fr)] gap-x-3 gap-y-2 text-ui">
        {rows.map(([k, v], i) => (
          <div key={k} className="contents">
            <dt className="text-ink-3">{k}</dt>
            <dd className="m-0 min-w-0 break-words text-ink" data-sync-row={i}>
              {k === t(SYNC_STOP_ROW) ? (
                <a href={toHash({ name: "ontologyCore", open: "sync" })} className="text-accent-ink underline-offset-2 hover:underline focus-visible:underline" data-sync-manage-link>
                  {v}
                </a>
              ) : (
                v
              )}
              {i === 0 && <span className="block text-caption text-ink-3">{note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {warnings.map((w) => (
        <p key={w} className="m-0 flex items-start gap-1.5 break-words text-caption text-warn-fg" data-sync-warning>
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {w}
        </p>
      ))}
    </div>
  );
}
