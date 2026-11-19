import { useEffect, useMemo, useState } from "react";
import { BarChart3, FileText, Inbox, Sparkles } from "lucide-react";
import type { FormRecord, FormStats, SavedReport } from "../../../../shared/forms/api.ts";
import type { FormDef } from "../../../../shared/forms/form.ts";
import { go, replaceRoute } from "@/app/useRoute";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formStats, listReports } from "../api";
import { AiReportStart, SavedReportView } from "./AiReport";
import { FilterBar } from "./FilterBar";
import { DEFAULT_FILTERS, filterQuery, isNarrowed, type Filters } from "./filters";
import { Breakdown, DailyChart, Funnel, KpiRow } from "./Overview";
import { QuestionStatCard } from "./QuestionStatCard";
import { Responses } from "./Responses";

/**
 * 表单的分析页（设计 §7「分析」，静态稿 04 右下）：页签 = 概览（数字、每天、漏斗、来源、逐题）/ 单份答卷 / 存下的 AI 报告 / AI 报告。
 * 概览和答卷共用一套筛选；导出按当前筛选。页签在地址里（#/forms/:id/analytics/:tab，存下的报告用报告 id）。
 */
export function AnalyticsPage({ record, def, canEdit, canRun, tab }: { record: FormRecord; def: FormDef; canEdit: boolean; canRun: boolean; tab?: string }) {
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const query = useMemo(() => filterQuery(filters), [filters]);
  const [stats, setStats] = useState<FormStats | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const [reports, setReports] = useState<SavedReport[] | null>(null);
  const published = record.publishedVersion !== null;
  // 查看者不能生成报告（服务端 requireRun）：没有「AI 报告」页签，只看存下的报告
  const view = tab === "responses" || (tab === "ai" && canRun) ? tab : tab && reports?.some((r) => r.id === tab) ? tab : tab?.startsWith("frp_") ? tab : "summary";
  const setView = (v: string) => replaceRoute({ name: "formEdit", id: record.id, tab: "analytics", ...(v === "summary" ? {} : { section: v }) });

  useEffect(() => {
    if (!published) return;
    let alive = true;
    listReports(record.id)
      .then((r) => alive && setReports(r.reports))
      .catch(() => alive && setReports([]));
    return () => {
      alive = false;
    };
  }, [record.id, published]);

  useEffect(() => {
    if (!published) return;
    let alive = true;
    setLoading(true);
    setError("");
    formStats(record.id, query)
      .then((s) => alive && setStats(s))
      .catch((e) => alive && setError((e as Error).message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [record.id, query, tick, published]);

  const numbered = useMemo(() => {
    let n = 0;
    return (stats?.questions ?? []).map((q) => ({ q, no: q.deleted ? null : ++n }));
  }, [stats]);

  if (!published)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <EmptyState
          icon={BarChart3}
          title={t("表单还没发布")}
          description={t("发布后把链接发给填写者、放到网站上或用弹窗投放，收到的答卷会在这里汇总。")}
          action={<Button onClick={() => go({ name: "formEdit", id: record.id, tab: "publish" })}>{t("去发布")}</Button>}
        />
      </div>
    );

  const saved = reports?.find((r) => r.id === view) ?? null;
  const nothing = stats && stats.total === 0;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-form-analytics={view}>
      <div className="mx-auto flex w-full max-w-[1200px] min-w-0 flex-col gap-4 px-6 pt-4 pb-16">
        <Tabs value={view} onValueChange={setView}>
          <TabsList aria-label={t("分析页签")}>
            <TabsTrigger value="summary">{t("概览")}</TabsTrigger>
            <TabsTrigger value="responses">{t("单份答卷")}</TabsTrigger>
            {(reports ?? []).map((r) => (
              <TabsTrigger key={r.id} value={r.id} title={r.title}>
                <FileText aria-hidden className="size-3.5" />
                <span className="max-w-[12rem] truncate">{r.title}</span>
              </TabsTrigger>
            ))}
            {canRun && (
              <TabsTrigger value="ai" data-analytics-ai-tab>
                <Sparkles aria-hidden className="size-3.5" />
                {t("AI 报告")}
              </TabsTrigger>
            )}
          </TabsList>
        </Tabs>
        {(view === "summary" || view === "responses") && <FilterBar formId={record.id} name={record.name} def={def} filters={filters} onChange={setFilters} />}
        {view === "ai" ? (
          <AiReportStart
            formId={record.id}
            def={def}
            onCreated={(r) => {
              setReports((rs) => [...(rs ?? []), r]);
              setView(r.id);
            }}
          />
        ) : view !== "summary" && view !== "responses" ? (
          saved ? (
            <SavedReportView
              key={saved.id}
              formId={record.id}
              report={saved}
              canEdit={canEdit}
              canRun={canRun}
              onUpdated={(r) => setReports((rs) => rs?.map((x) => (x.id === r.id ? r : x)) ?? null)}
              onDeleted={() => {
                setReports((rs) => rs?.filter((x) => x.id !== saved.id) ?? null);
                setView(canRun ? "ai" : "summary");
              }}
            />
          ) : reports ? (
            <p className="m-0 py-10 text-center text-ui text-ink-3">{t("这份报告不存在或已删除。")}</p>
          ) : (
            <Skeleton className="h-64" />
          )
        ) : view === "responses" ? (
          <Responses formId={record.id} query={query} canEdit={canEdit} onChanged={() => setTick((x) => x + 1)} />
        ) : error ? (
          <p role="alert" className="m-0 text-ui text-err-fg">
            {t("统计没取到：{error}", { error })}
          </p>
        ) : !stats ? (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-20" />
              ))}
            </div>
            <Skeleton className="h-72" />
          </div>
        ) : nothing ? (
          <EmptyState
            icon={Inbox}
            title={isNarrowed(filters) ? t("没有符合条件的答卷") : t("这段时间还没有答卷")}
            description={isNarrowed(filters) ? t("换个筛选条件或时间范围试试。") : t("把链接发出去，或者放到网站上。答卷提交后几秒内就会出现在这里。")}
            action={!isNarrowed(filters) ? <Button variant="secondary" onClick={() => go({ name: "formEdit", id: record.id, tab: "publish" })}>{t("查看分享方式")}</Button> : undefined}
          />
        ) : (
          <div className={cn("flex min-w-0 flex-col gap-4 transition-opacity duration-fast ease-standard", loading && "opacity-60")} aria-busy={loading}>
            {stats.truncated && (
              <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-analytics-truncated>
                {t("答卷太多：逐题分布（以及按答案筛选、检索时的数字）只算了最新的 20,000 份。缩小时间范围可以得到完整结果。")}
              </p>
            )}
            <KpiRow stats={stats} />
            <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <DailyChart stats={stats} />
              <Funnel stats={stats} />
            </div>
            <Breakdown stats={stats} />
            {numbered.map(({ q, no }) => (
              <QuestionStatCard key={q.id} q={q} no={no} onSearch={(word) => setFilters((f) => ({ ...f, q: word }))} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
