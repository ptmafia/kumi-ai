import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { selectedBlock } from "./BlockDataBar";
import type { DataLayerModel } from "./DataLayer";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { barNote, compareToAverage, fmtMetric, METRIC_KEYS, metricDefinition, metricLabel } from "./model";

/**
 * 检视面板顶上的「这块的数据」小卡（数据层打开、选中区块或区块里的元素时）：四项指标、与全页平均比、有冻结数据时与上一版比。
 * 颜色只是辅助：高低都写成字（「比全页平均高 12 个点」）。
 * onAskAi（能编辑时）：底部「让 AI 改这块」——把这块的数字与全页平均、数据层的设备与范围一起交给 AI，AI 回有证据的可撤回改动（Task 16）。
 */
export function BlockDataCard({ dl, onAskAi }: { dl: DataLayerModel; onAskAi?: (blockId: string) => void }) {
  if (!dl.on || (dl.mode !== "blocks" && dl.mode !== "loading")) return null;
  const id = selectedBlock(dl);
  const v = id ? dl.bars.find((b) => b.id === id) : null;
  if (dl.mode === "loading")
    return (
      <Shell title={t("这块的数据")}>
        <Skeleton className="h-16" />
      </Shell>
    );
  if (!v) return null;
  const inside = dl.handle?.selection() !== v.id;
  const avg = dl.result?.average ?? null;
  const hasPrev = !!v.previous && !dl.viewingOld;
  const prevVersion = dl.result?.previous?.version ?? null;
  return (
    <Shell title={t("这块的数据")} sub={inside ? t("所在区块：{n} · {name}", { n: v.index, name: v.name }) : `${v.index} · ${v.name}`}>
      {v.metrics ? (
        <dl className="m-0 grid grid-cols-[auto_auto_1fr] gap-x-2 gap-y-1">
          {METRIC_KEYS.map((k) => {
            const s = fmtMetric(k, v.metrics!);
            if (s === null) return null;
            const cmp = compareToAverage(k, v.metrics!, avg);
            const prev = hasPrev ? fmtMetric(k, v.previous!) : null;
            return (
              <div key={k} className="contents" data-lp-data-card-row={k}>
                <dt className="text-caption text-ink-3">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="cursor-help">{metricLabel(k)}</span>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-64">{metricDefinition(k)}</TooltipContent>
                  </Tooltip>
                  <span className="sr-only">{t("（{def}）", { def: metricDefinition(k) })}</span>
                </dt>
                <dd className={cn("m-0 text-right text-caption font-medium tabular-nums", v.notable === k ? "text-err-fg" : "text-ink")}>{s}</dd>
                <dd className="m-0 flex min-w-0 flex-col text-right text-micro">
                  {cmp && <span className={cn(cmp.tone === "bad" ? "text-err-fg" : cmp.tone === "good" ? "text-ok-fg" : "text-ink-3")}>{cmp.text}</span>}
                  {prev && <span className="text-ink-3">{t("第 {v} 版 {value}", { v: prevVersion ?? "", value: prev })}</span>}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <p className="m-0 text-caption text-ink-3">{barNote(v.kind, dl.result?.version)}</p>
      )}
      {v.kind === "low_sample" && <p className="m-0 text-micro text-warn-fg">{t("这个区块曝光少于 100 次，数字仅供参考。")}</p>}
      {v.changed && <p className="m-0 text-micro text-ink-3">{t("这块在画布上改过，数字是线上第 {v} 版的。", { v: dl.result?.state.version ?? "" })}</p>}
      {onAskAi && (
        <Button size="sm" variant="secondary" className="self-start" onClick={() => onAskAi(v.id)} data-lp-data-card-ai>
          <Sparkles className="text-accent-ink" />
          {t("让 AI 改这块")}
        </Button>
      )}
    </Shell>
  );
}

function Shell({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="m-3 mb-1 flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-3" data-lp-data-card>
      <div className="flex min-w-0 items-baseline gap-2">
        <h2 className="m-0 shrink-0 text-caption font-medium text-ink">{title}</h2>
        {sub && <span className="min-w-0 truncate text-micro text-ink-3">{sub}</span>}
      </div>
      {children}
    </section>
  );
}
