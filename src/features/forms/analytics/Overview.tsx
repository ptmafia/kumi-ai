import type { ReactNode } from "react";
import type { FormStats, NpsSummary } from "../../../../shared/forms/api.ts";
import { LOCALE_NAMES, isLocale } from "../../../../shared/forms/form.ts";
import { Chart } from "@/features/cards/charts/Chart";
import { formatNumber } from "@/features/cards/format";
import { formatDuration } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { deviceLabel, sourceLabel } from "./FilterBar";

export const pct = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

/** 卡片外框：分析页统一的白底细边 */
export function Panel({ title, aside, children, className }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4", className)}>
      <div className="flex min-w-0 items-baseline gap-2">
        <h3 className="m-0 min-w-0 flex-1 text-ui font-medium text-ink">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <span className="truncate text-caption text-ink-3">{label}</span>
      <span className="truncate font-serif text-title-sm font-semibold text-ink tabular-nums">{value}</span>
      {sub && <span className="truncate text-micro text-ink-3">{sub}</span>}
    </div>
  );
}

/** 概览数字（静态稿 04「分析」）：答卷、完成率、NPS（有 NPS 题时）、用时 */
export function KpiRow({ stats }: { stats: FormStats }) {
  const nps = stats.questions.find((q) => q.data.kind === "nps" && !q.deleted)?.data as NpsSummary | undefined;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-analytics-kpis>
      <Kpi label={t("完成的答卷")} value={formatNumber(stats.complete)} sub={stats.partial ? t("另有 {n} 份没填完", { n: formatNumber(stats.partial) }) : undefined} />
      <Kpi label={t("完成率")} value={stats.completionRate === null ? "—" : formatNumber(stats.completionRate, "percent")} sub={t("{n} 人开始作答", { n: formatNumber(stats.total) })} />
      {nps ? (
        <Kpi label="NPS" value={nps.score === null ? "—" : String(Math.round(nps.score))} sub={t("推荐 {p} · 中立 {m} · 贬损 {d}", { p: nps.promoters, m: nps.passives, d: nps.detractors })} />
      ) : (
        <Kpi label={t("没填完的答卷")} value={formatNumber(stats.partial)} />
      )}
      <Kpi label={t("平均用时")} value={stats.avgDurationMs === null ? "—" : formatDuration(stats.avgDurationMs)} sub={stats.medianDurationMs === null ? undefined : t("中位数 {d}", { d: formatDuration(stats.medianDurationMs) })} />
    </div>
  );
}

/** 每天完成的答卷（折线）：沿用卡片的图表组件（数据色、悬停、表格视图） */
export function DailyChart({ stats }: { stats: FormStats }) {
  const title = t("每天完成的答卷");
  return (
    <Panel title={title}>
      <Chart
        title={title}
        data={{
          kind: stats.daily.length > 45 ? "line" : "bar",
          x: { key: "day", label: t("日期"), type: "time" },
          series: [{ key: "complete", label: t("完成的答卷") }],
          rows: stats.daily.map((d) => ({ day: d.day, complete: d.complete })),
        }}
      />
    </Panel>
  );
}

/** 漏斗：有答卷的人 → 走完每一步 → 提交；流失最多的一级标出来 */
export function Funnel({ stats }: { stats: FormStats }) {
  const top = stats.funnel[0]?.count ?? 0;
  const drop = stats.biggestDrop;
  return (
    <Panel title={t("漏斗")} aside={drop && drop.count > 0 ? <span className="shrink-0 text-micro text-warn-fg">{t("「{from}」之后流失最多：{n} 人", { from: stats.funnel[drop.index]?.label ?? "", n: drop.count })}</span> : undefined}>
      <ol className="m-0 flex list-none flex-col gap-2 p-0" data-analytics-funnel>
        {stats.funnel.map((f, i) => {
          const ratio = pct(f.count, top);
          const lost = !!drop && drop.count > 0 && drop.index + 1 === i;
          return (
            <li key={i} className="grid min-w-0 grid-cols-[minmax(5rem,9rem)_minmax(0,1fr)_auto] items-center gap-3">
              <span className={cn("truncate text-caption", lost ? "font-medium text-warn-fg" : "text-ink-2")} title={f.label}>
                {f.label}
              </span>
              <span className="h-3 min-w-0 overflow-hidden rounded-xs bg-surface-2">
                <span className="block h-full rounded-xs bg-data-1" style={{ width: `${Math.max(ratio * 100, f.count ? 1.5 : 0)}%` }} />
              </span>
              <span className="w-24 text-right text-caption text-ink tabular-nums">
                {formatNumber(f.count)} <span className="text-ink-3">{formatNumber(ratio, "percent")}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {stats.funnel.length <= 2 && <p className="m-0 text-micro text-ink-3">{t("表单只有一步，或提交方式是「最后一次提交」时，看不到中途在哪一步流失。")}</p>}
    </Panel>
  );
}

/** 来源、设备、语言的分布 */
export function Breakdown({ stats }: { stats: FormStats }) {
  const groups: Array<{ title: string; data: Record<string, number>; label: (k: string) => string }> = [
    { title: t("来源"), data: stats.breakdown.sources, label: sourceLabel },
    { title: t("设备"), data: stats.breakdown.devices, label: deviceLabel },
    { title: t("语言"), data: stats.breakdown.locales, label: (l) => (isLocale(l) ? LOCALE_NAMES[l] : l || "—") },
  ];
  return (
    <div className="grid min-w-0 gap-3 md:grid-cols-3">
      {groups.map((g) => {
        const rows = Object.entries(g.data).sort((a, b) => b[1] - a[1]);
        const total = rows.reduce((s, [, n]) => s + n, 0);
        return (
          <Panel key={g.title} title={g.title}>
            {rows.length === 0 ? (
              <p className="m-0 text-caption text-ink-3">—</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {rows.slice(0, 6).map(([k, n]) => (
                  <li key={k} className="flex min-w-0 items-center gap-2 text-caption">
                    <span className="min-w-0 flex-1 truncate text-ink-2">{g.label(k)}</span>
                    <span className="text-ink tabular-nums">{formatNumber(n)}</span>
                    <span className="w-12 text-right text-ink-3 tabular-nums">{formatNumber(pct(n, total), "percent")}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        );
      })}
    </div>
  );
}
