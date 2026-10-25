import { useCallback, useEffect, useState } from "react";
import { BarChart3, Download } from "lucide-react";
import { toast } from "sonner";
import { download } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { canEdit } from "@/app/permissions";
import { EmptyState } from "@/components/EmptyState";
import { Pick } from "@/components/Field";
import { FilterRow, useStickyBelow } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatTokens } from "@/lib/format";
import { totalTokens } from "../../../shared/billing/credits";
import { locale, localeTag, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LoadError, SettingsHeader } from "@/features/settings/SettingsHeader";
import { usageApi, type UsageBy, type UsageRange, type UsageResponse, type UsageRowView } from "./api";
import { formatUsageCredits } from "./format";
import { forecastView } from "./billingCopy";
import { KeepDates } from "./KeepDates";

/**
 * 设置 · 用量（计费 B8；设计 7.2）：所有角色都有。所有者、编辑者看整个工作空间，成员与查看者只看自己（没有「按成员」）。
 * 自上而下：本周期积分进度条 + 预计用完日期（够用时不显示）→ 时间范围 + 分组 + 导出 CSV → 一张表（名称、积分、tokens 与次数、占比）。
 * 自带 API Key 的调用按所选维度拆开（走查 12 N3），积分列写「不扣积分」；不限额度（内部套餐）没有进度条，只写本周期已用多少。
 * 分组很多（40+ 个 Agent、很多成员）时：按积分从高到低排，表头吸顶在页头下面，整页滚动（同操作审计）；不分页、不折叠，
 * 明细去导出的 CSV 里看。存储用量继续看「数据与存储」，这里不重复。
 */

const RANGE_LABEL: Record<UsageRange, string> = { period: t("本周期"), last_period: t("上周期"), "30d": t("近 30 天") };
const BY_LABEL: Record<UsageBy, string> = { source: t("按来源"), member: t("按成员"), agent: t("按助手"), model: t("按模型") };
const NAME_HEAD: Record<UsageBy, string> = { source: t("usage::来源"), member: t("usage::成员"), agent: t("usage::助手名称"), model: t("usage::模型") };

/** 能选的分组：成员、查看者没有「按成员」 */
export const usageGroupings = (self: boolean): UsageBy[] => (self ? ["source", "agent", "model"] : ["source", "member", "agent", "model"]);

const monthDay = (ms: number) => new Date(ms).toLocaleDateString(localeTag(), { month: "long", day: "numeric" });

/**
 * 进度条下面的那句话：用完了 / 本周期预计（与「套餐与账单」同一句：按近 N 天的用法大约用多少、够用到哪天或约哪天用完）/
 * 没有预测时（不限额、旧接口）写周期哪天结束
 */
export function usageForecast(r: Pick<UsageResponse, "balance" | "runOutAt"> & { forecast?: UsageResponse["forecast"] }, now = Date.now()): string {
  if (r.balance.unlimited) return t("本周期到 {date} 结束", { date: monthDay(r.balance.periodEnd) });
  const left = r.balance.total - r.balance.used;
  if (left <= 0) return t("本月积分已用完");
  const f = forecastView(r.forecast ?? null, now);
  if (f) return f.text;
  if (r.runOutAt) return t("按近 7 天的速度，约 {date} 用完", { date: monthDay(r.runOutAt) });
  return t("本周期到 {date} 结束", { date: monthDay(r.balance.periodEnd) });
}

/** 占比：一位小数的百分数；不扣积分的行（自带 Key）与合计为 0 时是「—」 */
export function usageShare(row: Pick<UsageRowView, "credits" | "byok">, total: number): string {
  if (row.byok || total <= 0) return "—";
  return new Intl.NumberFormat(localeTag(), { style: "percent", maximumFractionDigits: 1 }).format(row.credits / total);
}

/** 「用量」一列的几段：执行服务写分钟；模型行写 tokens（口径同会话页：含缓存命中与写入）+ 请求次数；都没有是「—」 */
export function usageAmountParts(row: UsageRowView): string[] {
  if (row.key === "sandbox") return [t("{n} 分钟", { n: row.minutes })];
  const tokens = totalTokens(row);
  const parts = [tokens ? `${formatTokens(tokens)} tokens` : null, row.calls ? t("{n} 次", { n: row.calls.toLocaleString(localeTag()) }) : null].filter((x): x is string => !!x);
  return parts.length ? parts : ["—"];
}
export const usageAmount = (row: UsageRowView): string => usageAmountParts(row).join(" · ");

export type UsageViewProps = {
  report: UsageResponse | null;
  /** 成员、查看者：只看自己 */
  self: boolean;
  range: UsageRange;
  by: UsageBy;
  onRange: (r: UsageRange) => void;
  onBy: (b: UsageBy) => void;
  onExport: () => void;
  exporting?: boolean;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
};

/** 页面本体（纯展示，组件测试直接渲染） */
export function UsageView(p: UsageViewProps) {
  const stickyHead = useStickyBelow<HTMLTableSectionElement>();
  const r = p.report;
  const lang = locale();
  const groupings = usageGroupings(p.self);
  const by = groupings.includes(p.by) ? p.by : "source";
  return (
    <>
      <SettingsHeader
        title={t("用量")}
        description={p.self ? t("你自己用了多少积分，按来源、助手或模型查看。") : t("本周期的积分用量，按来源、成员、助手或模型查看")}
        action={
          <Button variant="secondary" disabled={p.exporting || !r} onClick={p.onExport} data-usage-export>
            {p.exporting ? <Spinner label={t("正在导出…")} className="size-3.5" /> : <Download />}
            {t("导出 CSV")}
          </Button>
        }
      >
        <FilterRow role="group" aria-label={t("筛选")}>
          <div className="w-36">
            <Pick label={t("时间范围")} value={p.range} onChange={(v) => p.onRange(v as UsageRange)} options={(Object.keys(RANGE_LABEL) as UsageRange[]).map((v) => ({ value: v, label: RANGE_LABEL[v] }))} />
          </div>
          <Segmented aria-label={t("分组方式")} value={by} onChange={p.onBy} options={groupings.map((v) => ({ value: v, label: BY_LABEL[v] }))} />
        </FilterRow>
      </SettingsHeader>

      {r && <UsageMeter report={r} self={p.self} />}

      {p.error && <LoadError what={t("用量")} message={p.error} onRetry={p.onRetry ?? (() => undefined)} />}
      {!r && p.loading && !p.error && (
        <div className="mx-4 md:mx-8 flex flex-col gap-2" aria-label={t("正在加载用量")}>
          <Skeleton className="h-14" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {r && r.rows.length === 0 && (
        <EmptyState
          className="flex-none"
          icon={BarChart3}
          title={p.self ? (p.range === "period" ? t("你本周期还没有用量") : t("你这段时间还没有用量")) : p.range === "period" ? t("本周期还没有用量") : t("这段时间还没有用量")}
          description={p.self ? t("你和 Agent 对话、运行应用后，这里会按来源、Agent、模型列出用了多少积分。") : t("成员和 Agent 对话、运行应用或评估后，这里会列出用了多少积分。")}
        />
      )}
      {r && r.rows.length > 0 && (
        <div className={cn("mx-4 md:mx-8 mt-3 mb-6 shrink-0 overflow-hidden rounded-lg border border-border-soft bg-surface md:overflow-visible", p.loading && "opacity-60")} aria-busy={p.loading || undefined}>
          <Table aria-label={t("用量")} className="md:min-w-[560px]" containerClassName="md:overflow-visible" data-usage-table={by}>
            <TableHeader ref={stickyHead} className="z-10 bg-surface md:sticky md:top-(--page-header-h)">
              <TableRow>
                <TableHead>{NAME_HEAD[by]}</TableHead>
                <TableHead className="text-right">{t("积分")}</TableHead>
                <TableHead className="text-right">{t("usage::用量")}</TableHead>
                <TableHead className="w-20 text-right">{t("占比")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.rows.map((row) => (
                <TableRow key={row.key} data-usage-row={row.key}>
                  <TableCell className={cn("max-w-[9rem] truncate sm:max-w-[16rem] md:max-w-[24rem]", row.key === "sandbox" && "text-ink-2")} title={row.label}>
                    {row.label}
                  </TableCell>
                  <TableCell className={cn("text-right whitespace-nowrap tabular-nums", row.byok && "text-ink-3")} data-usage-credits>
                    {row.byok ? t("不扣积分") : formatUsageCredits(row.credits, lang)}
                  </TableCell>
                  {/* 窄屏（420 宽）tokens 与次数上下两行，整张表不横向滚动；宽屏一行用「·」隔开 */}
                  <TableCell className="text-right whitespace-nowrap text-ink-2 tabular-nums">
                    {usageAmountParts(row).map((part, i) => (
                      <span key={i} className="block md:inline">
                        {i > 0 && <span className="hidden md:inline"> · </span>}
                        {part}
                      </span>
                    ))}
                  </TableCell>
                  <TableCell className="text-right text-ink-3 tabular-nums">{usageShare(row, r.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow className="hover:bg-transparent">
                <TableCell>{t("合计")}</TableCell>
                <TableCell className="text-right tabular-nums">{formatUsageCredits(r.total, lang)}</TableCell>
                <TableCell />
                <TableCell />
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      )}
      {r && r.rows.length > 0 && (
        <p className="mx-4 md:mx-8 mt-0 mb-6 max-w-2xl text-caption text-ink-3" data-usage-note>
          {t("「用量」一列：模型那几行是模型读写的文字量（tokens，1k 约等于几百个汉字，含重复读取的上下文，和会话里显示的一致）和调用次数；「执行服务」是 Kumi 和 Agent 在云端运行代码、处理文件的分钟数，每分钟 1 积分；积分写「不扣积分」的是用你们公司自己的模型账号（自带 API Key），不扣 Kumi 的积分。积分按实际用量显示（不取整）。")}
        </p>
      )}
    </>
  );
}

/** 顶部：本周期积分「已用 / 总额」进度条 + 一句预计（整个工作空间的积分池；成员看到的表只是自己的） */
function UsageMeter({ report: r, self }: { report: UsageResponse; self: boolean }) {
  const lang = locale();
  const { used, total, unlimited } = r.balance;
  const pct = total > 0 ? Math.min(100, Math.round((used * 100) / total)) : used > 0 ? 100 : 0;
  const out = !unlimited && total - used <= 0;
  // 预计会在周期结束前用完：与「套餐与账单」同一个提醒色（编辑者从提醒点进来看到的是这里）
  const warn = !out && !unlimited && !!r.forecast?.runOutAt;
  return (
    <section aria-label={t("本周期积分")} data-usage-meter={unlimited ? "unlimited" : "limited"} className="mx-4 md:mx-8 mb-2 flex max-w-2xl flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-ui">
        <span className="text-ink-2">{self ? t("工作空间本周期的积分") : t("本周期积分")}</span>
        {/* 不限额度（内部套餐，走查 12 N2）：不写「还剩」「用完」，与「套餐与账单」的「不限额度」一致 */}
        <span className="font-medium text-ink tabular-nums">
          {unlimited ? t("本周期已用 {used} 积分 · 不限额度", { used: formatUsageCredits(used, lang) }) : t("已用 {used} · 还剩 {left}", { used: formatUsageCredits(used, lang), left: formatUsageCredits(Math.max(0, total - used), lang) })}
        </span>
      </div>
      {!unlimited && (
        <>
          <div role="progressbar" aria-label={t("本周期积分")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div className={cn("h-full rounded-full", out ? "bg-err-fg" : warn || pct >= 80 ? "bg-warn-fg" : "bg-accent-ink")} style={{ width: `${pct}%` }} />
          </div>
          <p className={cn("m-0 text-caption", out ? "text-err-fg" : warn ? "text-warn-fg" : "text-ink-3")} data-usage-forecast data-usage-forecast-tone={out ? "out" : warn ? "warn" : "neutral"}>
            <KeepDates text={usageForecast(r)} />
          </p>
        </>
      )}
    </section>
  );
}

/** 设置分区「用量」：取数 + 导出 */
export function UsagePage({ data }: { data: Bootstrap }) {
  const self = !canEdit(data.workspace.role);
  const [range, setRange] = useState<UsageRange>("period");
  const [by, setBy] = useState<UsageBy>("source");
  const [report, setReport] = useState<UsageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const load = useCallback(() => {
    let live = true;
    setLoading(true);
    setError(null);
    usageApi
      .report(range, by)
      .then((r) => live && setReport(r))
      .catch((e) => live && setError((e as Error).message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [range, by]);
  useEffect(load, [load]);
  const exportCsv = async () => {
    setExporting(true);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      await download(usageApi.csvPath(range, tz), `usage-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (e) {
      toast.error(t("导出失败：{message}", { message: (e as Error).message }));
    } finally {
      setExporting(false);
    }
  };
  return (
    <UsageView
      report={report}
      self={self}
      range={range}
      by={by}
      onRange={setRange}
      onBy={setBy}
      onExport={() => void exportCsv()}
      exporting={exporting}
      loading={loading}
      error={error}
      onRetry={load}
    />
  );
}
