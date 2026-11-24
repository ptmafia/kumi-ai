import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3 } from "lucide-react";
import type { LandingPageRecord, LandingPageStats } from "../../../../shared/landing-pages/api.ts";
import { go } from "@/app/useRoute";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { Chart } from "@/features/cards/charts/Chart";
import { formatNumber } from "@/features/cards/format";
import { Panel } from "@/features/forms/analytics/Overview";
import { useDomainList } from "@/features/domains/DomainList";
import { landingStats } from "../api";
import { statsSeries, submitRate } from "../model";
import { PtengineSection } from "./PtengineSection";

const RANGES = [7, 30, 90] as const;
type Range = (typeof RANGES)[number];

/**
 * 落地页的数据（设计 §8「数据」页签、§14-1）：
 *   上面「Ptengine 分析」——这一版上线以来的访客、平均停留、转化率与热图（没接上 Ptengine 时是与「优化」页签同一张前提卡）；还没发布过时不出（下面的空状态已经说了先发布）；
 *   下面 Kumi 自己的数据信标按天记的打开、CTA 点击（按埋点名）、Kumi 表单提交（按表单），提交率 = 提交 ÷ 打开。区间里没有数据的日子补 0（statsSeries）。
 */
export function LandingPageDataPage({ record, canEdit, onRecord, onPublish, onPickDomain }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void; onPublish: () => void; onPickDomain: () => void }) {
  const domains = useDomainList(false);
  const [days, setDays] = useState<Range>(7);
  const [stats, setStats] = useState<LandingPageStats | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      setStats(await landingStats(record.id, days));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [record.id, days]);
  useEffect(() => void load(), [load]);
  // 首尾由服务端按工作空间时区定（stats.from / to）
  const series = useMemo(() => (stats?.from && stats.to ? statsSeries(stats.days, stats.from, stats.to) : []), [stats]);
  const totals = stats?.totals;
  const neverPublished = record.publishedVersion === null && (!totals || totals.views + totals.clicks + totals.submits === 0);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-lp-data-page>
      <div className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-4 px-4 pt-5 pb-16 md:px-6">
        {record.publishedVersion !== null && <PtengineSection record={record} canEdit={canEdit} onRecord={onRecord} domainsEnabled={domains.data ? domains.enabled : domains.error ? false : null} onPublish={onPublish} onPickDomain={onPickDomain} />}
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <p className="m-0 min-w-0 flex-1 text-caption text-ink-3">{t("页面里的数据信标记的数：每次打开、带埋点名的按钮被点、Kumi 表单被提交。按工作空间时区分天。")}</p>
          <Segmented aria-label={t("时间范围")} value={String(days) as `${Range}`} onChange={(v) => setDays(Number(v) as Range)} options={RANGES.map((n) => ({ value: String(n) as `${Range}`, label: t("近 {n} 天", { n }) }))} />
        </div>
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
            <span className="min-w-0 flex-1">{t("数据没取到：{error}", { error })}</span>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              {t("重试")}
            </Button>
          </div>
        ) : !stats || !totals ? (
          <div className="flex flex-col gap-3" aria-label={t("加载中…")}>
            <Skeleton className="h-20" />
            <Skeleton className="h-64" />
          </div>
        ) : neverPublished ? (
          <EmptyState
            icon={BarChart3}
            title={t("发布后开始记数")}
            description={t("这页还没发布。发布后，打开、CTA 点击和表单提交按天记在这里，也写进本体。")}
            action={<Button onClick={() => go({ name: "landingPageEdit", id: record.id, tab: "publish" })}>{t("去发布")}</Button>}
          />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-lp-kpis>
              <Kpi label={t("打开")} value={formatNumber(totals.views)} data="views" />
              <Kpi label={t("CTA 点击")} value={formatNumber(totals.clicks)} data="clicks" />
              <Kpi label={t("表单提交")} value={formatNumber(totals.submits)} data="submits" />
              <Kpi label={t("提交率")} value={formatNumber(submitRate(totals.views, totals.submits), "percent")} sub={t("提交 ÷ 打开")} data="rate" />
            </div>
            <Panel title={t("每天")}>
              <Chart
                title={t("每天的打开、点击与提交")}
                integer
                data={{
                  kind: series.length > 45 ? "line" : "bar",
                  x: { key: "day", label: t("日期"), type: "time" },
                  series: [
                    { key: "views", label: t("打开") },
                    { key: "clicks", label: t("CTA 点击") },
                    { key: "submits", label: t("表单提交") },
                  ],
                  rows: series.map((d) => ({ day: d.day, views: d.views, clicks: d.clicks, submits: d.submits })),
                }}
              />
            </Panel>
            <div className="grid min-w-0 gap-3 md:grid-cols-2">
              <Panel title={t("CTA 点击（按埋点名）")}>
                <KeyList
                  rows={stats.clicksByKey.map((r) => ({ key: r.key, label: r.key, count: r.count }))}
                  total={totals.clicks}
                  empty={t("还没有点击。按钮要有埋点名才会记：在编辑器的「页面检查 → 埋点」里一键命名。")}
                  data="clicks"
                  mono
                />
              </Panel>
              <Panel title={t("表单提交（按表单）")}>
                <KeyList
                  rows={stats.submitsByKey.map((r) => ({ key: r.key, label: r.name ?? t("表单 {code}", { code: r.key }), count: r.count }))}
                  total={totals.submits}
                  empty={t("还没有提交。页面里放了 Kumi 表单，访客提交后记在这里。")}
                  data="submits"
                />
              </Panel>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Kpi({ label, value, sub, data }: { label: string; value: string; sub?: string; data: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border-soft bg-surface px-4 py-3" data-lp-kpi={data}>
      <span className="truncate text-caption text-ink-3">{label}</span>
      <span className="truncate font-serif text-title-sm font-semibold text-ink tabular-nums">{value}</span>
      {sub && <span className="truncate text-micro text-ink-3">{sub}</span>}
    </div>
  );
}

function KeyList({ rows, total, empty, data, mono }: { rows: { key: string; label: string; count: number }[]; total: number; empty: string; data: string; mono?: boolean }) {
  if (rows.length === 0) return <p className="m-0 text-caption text-ink-3">{empty}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-lp-keys={data}>
      {rows.slice(0, 12).map((r) => {
        const share = total > 0 ? r.count / total : 0;
        return (
          <li key={r.key} className="grid min-w-0 grid-cols-[minmax(6rem,12rem)_minmax(0,1fr)_auto] items-center gap-3" data-lp-key={r.key}>
            <span className={mono ? "truncate font-mono text-caption text-ink-2" : "truncate text-caption text-ink-2"} title={r.label}>
              {r.label}
            </span>
            <span className="h-2.5 min-w-0 overflow-hidden rounded-xs bg-surface-2">
              <span className="block h-full rounded-xs bg-data-1" style={{ width: `${Math.max(share * 100, r.count ? 1.5 : 0)}%` }} />
            </span>
            <span className="w-20 text-right text-caption text-ink tabular-nums">
              {formatNumber(r.count)} <span className="text-ink-3">{formatNumber(share, "percent")}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
