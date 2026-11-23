// 站内触达编辑页的「数据」页签（计划 2026-11-22-ptengine-native Task 31；设计 §9.11；静态稿 p5-06「数据页签」）。Task 30 在编辑页「投放后」显示「数据」页签并渲染它。
// 一屏讲清：这条投给谁、在哪、多少人看到 / 点了 / 关掉 / 提交（Kumi 表单）/ 达成目标，按天怎么走、电脑和手机差多少；样本少时只报数不下结论；
// 取数失败就地重试。下面两件事：AI 解读（1–2 条建议，每条 = 一处可撤回的草稿改动，上线仍走「更新投放」卡）与结论（停止时或手动记，以后企划、提方案时检索）。
// 图表遵循 dataviz：一个图一个量、一根纵轴（曝光人数与点击率分两张，不做双轴）、单系列不放图例、悬停读数，另有按天的表格视图。
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ExternalLink,
  Info,
  Lightbulb,
  NotebookPen,
  RefreshCw,
  Sparkles,
  Trash2,
  TrendingDown,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { locale, t } from "@/lib/i18n";
import { go } from "@/app/useRoute";
import { formatFullTime, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Chart } from "@/features/cards/charts/Chart";
import { formatNumber } from "@/features/cards/format";
import { msg } from "../../../shared/i18n/index.ts";
import type {
  OnsiteUpdateInput,
  OnsiteView,
} from "../../../shared/onsite/api.ts";
import { frequencyText, startText } from "../../../shared/onsite/describe.ts";
import type { OnsiteRules } from "../../../shared/onsite/rules.ts";
import {
  ONSITE_MIN_SAMPLE,
  type OnsiteInsightsView,
  type OnsiteLearningView,
  type OnsiteNumbers,
  type OnsitePeriod,
  type OnsiteReport,
} from "../../../shared/onsite/report.ts";
import { OnsiteAbPanel } from "./AbPanel";
import { getOnsite } from "./api";
import {
  adoptOnsiteInsight,
  deleteOnsiteLearning,
  generateOnsiteInsights,
  getOnsiteInsights,
  getOnsiteReport,
  recordOnsiteLearning,
  undoOnsiteInsight,
} from "./dataApi";
import { PublishDialog, type OnsiteDialogMode } from "./PublishDialog";

const PERIOD_LABEL: Record<OnsitePeriod, string> = {
  all: msg("onsite-data::投放以来"),
  "30d": msg("onsite-data::近 30 天"),
  "7d": msg("onsite-data::近 7 天"),
};
const FIELD_LABEL: Record<string, string> = {
  audience: msg("onsite-data::人群"),
  pages: msg("onsite-data::页面"),
  start: msg("onsite-data::出现时机"),
  creative: msg("onsite-data::文案"),
  frequency: msg("onsite-data::频次"),
};

const n0 = (v: number) => formatNumber(v);
const pct = (v: number | null) =>
  v === null ? "—" : formatNumber(v, "percent");

/**
 * id：这条站内触达。view：编辑页手里的这条（状态决定建议是「采用」还是「更新投放…」）；不给时自己取。
 * onChange：更新投放 / 采用建议后拿到新的视图；onCreativeChanged：采用 / 撤回文案建议后（创意页签要重新读）。
 */
export function OnsiteDataTab({
  id,
  view: given,
  onChange,
  onCreativeChanged,
}: {
  id: string;
  view?: OnsiteView | null;
  onChange?: (v: OnsiteView) => void;
  onCreativeChanged?: () => void;
}) {
  const [period, setPeriod] = useState<OnsitePeriod>("all");
  const [report, setReport] = useState<OnsiteReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [own, setOwn] = useState<OnsiteView | null>(null);
  const view = given ?? own;
  const seq = useRef(0);
  // A/B 面板出现过就一直挂着（结束 A/B 后面板自己收起，确认对话框还要留着显示「已结束」）
  const abShown = useRef(false);
  if (view?.ab) abShown.current = true;

  const load = useCallback(
    async (refresh = false) => {
      const my = ++seq.current;
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const r = await getOnsiteReport(id, period, refresh);
        if (my === seq.current) setReport(r);
      } catch (e) {
        const err = e as { code?: string; message?: string };
        if (my !== seq.current) return;
        if (refresh && err.code === "onsite_report_throttled")
          toast.info(err.message ?? t("onsite-data::刚刚刷新过，稍后再试"));
        else setError(err.message ?? t("onsite-data::没能取到数据"));
      } finally {
        if (my === seq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [id, period],
  );
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (given !== undefined) return;
    void getOnsite(id).then(setOwn, () => setOwn(null));
  }, [id, given]);

  const titleId = useId();
  // 页签区自己滚动（编辑页把它盖在画布上，外层不滚）：与「投放」页签同一种写法
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-canvas"
      data-onsite-data-scroll
    >
      <section
        aria-labelledby={titleId}
        data-onsite-data={report?.state ?? (loading ? "loading" : "error")}
        className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-5 px-4 py-5 @container/data sm:px-6"
      >
        <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <h2 id={titleId} className="m-0 text-title font-semibold text-ink">
            {t("onsite-data::数据")}
          </h2>
          {report?.range && (
            <span className="text-caption text-ink-3 tabular-nums">
              {t("onsite-data::{start} – {end}（档案时区）", {
                start: report.range.start,
                end: report.range.end,
              })}
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Segmented<OnsitePeriod>
              aria-label={t("onsite-data::时间范围")}
              value={period}
              onChange={setPeriod}
              options={(["all", "30d", "7d"] as const).map((p) => ({
                value: p,
                label: t(PERIOD_LABEL[p]),
              }))}
            />
            {report?.state === "ready" && (
              <span
                className="text-caption text-ink-3"
                data-onsite-fetched
                title={formatFullTime(report.fetchedAt)}
              >
                {t("onsite-data::数据更新于 {time}", {
                  time: formatTime(report.fetchedAt),
                })}
              </span>
            )}
            {report && report.state !== "not_started" && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("onsite-data::刷新数据")}
                title={t("onsite-data::刷新数据（Ptengine 的数约每小时更新）")}
                disabled={refreshing || loading}
                onClick={() => void load(true)}
                data-onsite-refresh
              >
                {refreshing ? <Spinner className="size-3.5" /> : <RefreshCw />}
              </Button>
            )}
            {report?.openInPtengine && (
              <Button asChild variant="ghost" size="sm">
                <a
                  href={report.openInPtengine}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink />
                  {t("onsite-data::在 Ptengine 打开报告")}
                </a>
              </Button>
            )}
          </div>
        </header>

        {/* 可选 A/B（Task 32）：开着时进行中面板在最上面（复用第 3 期 RunningPanel），收尾按钮在结论框里 */}
        {view && (view.ab || abShown.current) && <OnsiteAbPanel view={view} canEdit={!!report?.canEdit} onChange={(v) => (given === undefined ? setOwn(v) : onChange?.(v))} onEnded={() => void load()} />}

        {loading && !report ? (
          <Loading />
        ) : error && !report ? (
          <Alert variant="destructive" data-onsite-data-error>
            <AlertTriangle />
            <AlertTitle>{t("onsite-data::没能取到数据")}</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              <span>{error}</span>
              <Button size="sm" variant="secondary" onClick={() => void load()}>
                {t("onsite-data::重试")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : report ? (
          <Body
            report={report}
            loading={loading}
            onRetry={() => void load()}
            view={view}
            onChange={(v) => (given === undefined ? setOwn(v) : onChange?.(v))}
            onCreativeChanged={onCreativeChanged}
            onReload={() => void load()}
          />
        ) : null}
      </section>
    </div>
  );
}

function Loading() {
  return (
    <div
      aria-busy="true"
      aria-label={t("onsite-data::正在取数据")}
      className="flex flex-col gap-4"
    >
      <div className="grid grid-cols-2 gap-3 @min-[44rem]/data:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-[84px] rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-[280px] rounded-lg" />
    </div>
  );
}

function Body({
  report: r,
  loading,
  onRetry,
  view,
  onChange,
  onCreativeChanged,
  onReload,
}: {
  report: OnsiteReport;
  loading: boolean;
  onRetry: () => void;
  view: OnsiteView | null;
  onChange: (v: OnsiteView) => void;
  onCreativeChanged?: () => void;
  onReload: () => void;
}) {
  if (r.state === "not_started")
    return (
      <>
        <Empty
          className="border border-dashed border-border-soft"
          data-onsite-data-empty
        >
          <EmptyHeader>
            <EmptyMedia>
              <Info />
            </EmptyMedia>
            <EmptyTitle>{t("onsite-data::开始投放后这里会有数据")}</EmptyTitle>
            <EmptyDescription>
              {t(
                "onsite-data::曝光、点击率、关闭率、表单提交和目标达成率，按天、按电脑 / 手机。",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
        <Learnings report={r} onReload={onReload} />
      </>
    );
  if (r.state !== "ready")
    return (
      <>
        <Alert
          variant={r.state === "no_access" ? "default" : "destructive"}
          data-onsite-data-problem={r.state}
        >
          <AlertTriangle />
          <AlertTitle>
            {r.state === "no_access"
              ? t("onsite-data::看不到这个档案的数据")
              : r.state === "reconnect"
                ? t("onsite-data::档案需要重新连接")
                : t("onsite-data::这次没取到数据")}
          </AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{r.problem?.message}</span>
            {r.state === "unavailable" && (
              <Button
                size="sm"
                variant="secondary"
                disabled={loading}
                onClick={onRetry}
                data-onsite-data-retry
              >
                {loading && <Spinner className="size-3.5" />}
                {t("onsite-data::重试")}
              </Button>
            )}
            {r.state === "reconnect" && r.profileId && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => go({ name: "asset", assetId: r.profileId! })}
                data-onsite-data-reconnect
              >
                {t("onsite-data::去重新连接")}
              </Button>
            )}
          </AlertDescription>
        </Alert>
        <Learnings report={r} onReload={onReload} />
      </>
    );
  const t0 = r.totals!;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-5",
        loading && "opacity-60 transition-opacity duration-fast",
      )}
      aria-busy={loading || undefined}
    >
      {r.quiet && (
        <Alert variant="warning" data-onsite-quiet>
          <AlertTriangle />
          <AlertTitle>
            {t("onsite-data::投放 24 小时还没有一个人看到它")}
          </AlertTitle>
          <AlertDescription>
            {t(
              "onsite-data::常见原因：页面上没装上这个档案的 Ptengine 追踪代码（客户站用标签管理器装的要确认已发布），或页面地址、人群规则对不上。先在「投放」里重新检测追踪代码。",
            )}
          </AlertDescription>
        </Alert>
      )}
      {r.smallSample && !r.quiet && (
        <Alert data-onsite-small-sample>
          <Info />
          <AlertTitle>{t("onsite-data::数据还少，先不下结论")}</AlertTitle>
          <AlertDescription>
            {t(
              "onsite-data::曝光不到 {n} 人：数字会随着更多访客变动，先看着，别急着改。",
              { n: ONSITE_MIN_SAMPLE },
            )}
          </AlertDescription>
        </Alert>
      )}
      <Kpis report={r} />
      <Trend report={r} />
      <div className="grid min-w-0 gap-5 @min-[60rem]/data:grid-cols-2">
        <Devices report={r} />
        <Facts report={r} totals={t0} />
      </div>
      <Insights
        report={r}
        view={view}
        onChange={onChange}
        onCreativeChanged={onCreativeChanged}
      />
      <Learnings report={r} onReload={onReload} />
      {r.ontology && (
        <p
          className="m-0 text-caption text-ink-3"
          data-onsite-ontology-note={r.ontology.state}
        >
          {r.ontology.state === "draft"
            ? t(
                "onsite-data::每天的成绩和「点击率下降 / 没有曝光」提醒还没开始：本体升级在公共本体草稿里等发布{who}。",
                {
                  who: r.ontology.publishers.length
                    ? t("onsite-data::（能发布的人：{names}）", {
                        names: r.ontology.publishers.join(t("、")),
                      })
                    : "",
                },
              )
            : t(
                "onsite-data::每天的成绩和「点击率下降 / 没有曝光」提醒还没开始：公共本体里还没有「站内触达」类型。",
              )}
        </p>
      )}
    </div>
  );
}

/** 一格大数（stat tile：不是图表；值用正文墨色，说明在下面） */
function Tile({
  label,
  value,
  sub,
  attr,
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  attr: string;
}) {
  return (
    <div
      data-onsite-kpi={attr}
      className="flex h-full min-w-0 flex-col gap-1 rounded-lg border border-border-soft bg-surface px-3.5 py-3"
    >
      <span className="truncate text-caption text-ink-3">{label}</span>
      <span className="text-title font-semibold text-ink tabular-nums">
        {value}
      </span>
      {sub && (
        <span className="line-clamp-2 text-caption text-ink-3">{sub}</span>
      )}
    </div>
  );
}

/** 目标名：Ptengine 目标前加「Ptengine 目标：」（目标名常和 KPI 撞名，例如也叫「表单提交」）；Kumi 表单本来就写着「Kumi 表单「…」提交」 */
const goalLabel = (g: NonNullable<OnsiteReport["goal"]>) => (g.source === "ptengine" ? t("onsite-data::Ptengine 目标：{name}", { name: g.label }) : g.label);

function Kpis({ report: r }: { report: OnsiteReport }) {
  const t0 = r.totals!;
  return (
    <div
      className="grid min-w-0 grid-cols-2 gap-3 @min-[34rem]/data:grid-cols-3 @min-[60rem]/data:grid-cols-5"
      role="list"
      aria-label={t("onsite-data::合计")}
    >
      <div role="listitem" className="min-w-0">
        <Tile
          attr="views"
          label={t("onsite-data::曝光人数")}
          value={n0(t0.views)}
          sub={t("onsite-data::看到它的人（去重）")}
        />
      </div>
      <div role="listitem" className="min-w-0">
        <Tile
          attr="ctr"
          label={t("onsite-data::点击率")}
          value={pct(t0.clickRate)}
          sub={t("onsite-data::{n} 人点了里面的按钮", { n: n0(t0.clicks) })}
        />
      </div>
      <div role="listitem" className="min-w-0">
        <Tile
          attr="close"
          label={t("onsite-data::关闭率")}
          value={pct(t0.closeRate)}
          sub={t("onsite-data::{n} 人主动关掉（越低越好）", {
            n: n0(t0.closes),
          })}
        />
      </div>
      <div role="listitem" className="min-w-0">
        <Tile
          attr="submits"
          label={t("onsite-data::表单提交")}
          value={n0(t0.submits)}
          sub={
            r.form
              ? t(
                  "onsite-data::Kumi 表单「{name}」收到的答卷 · 提交率 {rate}",
                  {
                    name: r.form.name,
                    rate: pct(t0.views ? t0.submits / t0.views : null),
                  },
                )
              : t("onsite-data::这条里没有 Kumi 表单")
          }
        />
      </div>
      <div role="listitem" className="min-w-0">
        <Tile
          attr="goal"
          label={t("onsite-data::目标达成率")}
          value={r.goal ? pct(r.goal.rate) : "—"}
          sub={
            r.goal
              ? t("onsite-data::{label} · {n} 人", {
                  label: goalLabel(r.goal),
                  n: n0(r.goal.conversions),
                })
              : t("onsite-data::没设转化目标（在「投放」里设）")
          }
        />
      </div>
    </div>
  );
}

function Trend({ report: r }: { report: OnsiteReport }) {
  const [table, setTable] = useState(false);
  const days = r.days;
  const views = {
    kind: "bar" as const,
    x: { key: "day", label: t("onsite-data::日期"), type: "time" as const },
    series: [{ key: "views", label: t("onsite-data::曝光人数") }],
    rows: days.map((d) => ({ day: d.day, views: d.views })),
  };
  const ctr = {
    kind: "line" as const,
    x: { key: "day", label: t("onsite-data::日期"), type: "time" as const },
    series: [{ key: "ctr", label: t("onsite-data::点击率") }],
    rows: days.map((d) => ({ day: d.day, ctr: d.clickRate })),
    unit: "percent",
  };
  return (
    <section
      aria-label={t("onsite-data::按天")}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4"
      data-onsite-trend
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-ui font-medium text-ink">
          {t("onsite-data::按天")}
        </h3>
        {r.ctrDownDays >= 3 && (
          <span
            className="inline-flex items-center gap-1 rounded-xs bg-warn-surface px-1.5 py-0.5 text-caption text-warn-fg"
            data-onsite-ctr-down
          >
            <TrendingDown className="size-3.5" aria-hidden />
            {t("onsite-data::点击率连续 {n} 天下降", { n: r.ctrDownDays })}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          aria-pressed={table}
          onClick={() => setTable((x) => !x)}
          data-onsite-trend-table-toggle
        >
          {table ? t("onsite-data::看图") : t("onsite-data::看表格")}
        </Button>
      </div>
      {days.length < 2 && !table ? (
        <p className="m-0 text-caption text-ink-3">
          {t("onsite-data::投放满两天后画按天的走势。")}
        </p>
      ) : table ? (
        <DaysTable report={r} />
      ) : (
        <div className="grid min-w-0 gap-4 @min-[52rem]/data:grid-cols-2">
          <figure className="m-0 min-w-0">
            <figcaption className="mb-1 text-caption text-ink-2">
              {t("onsite-data::每天曝光人数")}
            </figcaption>
            <Chart
              data={views}
              title={t("onsite-data::每天曝光人数")}
              integer
            />
          </figure>
          <figure className="m-0 min-w-0">
            <figcaption className="mb-1 text-caption text-ink-2">
              {t("onsite-data::每天点击率")}
            </figcaption>
            <Chart data={ctr} title={t("onsite-data::每天点击率")} />
          </figure>
        </div>
      )}
      {r.changes.length > 0 && (
        <ul
          className="m-0 flex list-none flex-col gap-0.5 p-0 text-caption text-ink-3"
          aria-label={t("onsite-data::投放期间的改动")}
          data-onsite-changes
        >
          {r.changes.map((c, i) => (
            <li key={i}>
              {t(
                "onsite-data::{day} 更新了投放（{fields}）：这天前后的数不完全可比",
                {
                  day: c.day,
                  fields: c.fields
                    .map((f) => t(FIELD_LABEL[f] ?? f))
                    .join(t("、")),
                },
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 text-caption text-ink-3">
        {t(
          "onsite-data::每天的人数各自去重，几天相加会比合计的人数多；最近两天的数 Ptengine 还会补。",
        )}
      </p>
    </section>
  );
}

function DaysTable({ report: r }: { report: OnsiteReport }) {
  return (
    <div className="max-h-80 min-w-0 overflow-auto rounded-md border border-border-soft">
      <Table>
        <TableCaption className="sr-only">
          {t("onsite-data::按天的曝光人数、点击率、关闭率、表单提交{goal}，新的在前", {
            goal: r.goal ? t("onsite-data::与目标达成") : "",
          })}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t("onsite-data::日期")}</TableHead>
            <TableHead scope="col" className="text-right">
              {t("onsite-data::曝光人数")}
            </TableHead>
            <TableHead scope="col" className="text-right">
              {t("onsite-data::点击率")}
            </TableHead>
            <TableHead scope="col" className="text-right">
              {t("onsite-data::关闭率")}
            </TableHead>
            <TableHead scope="col" className="text-right">
              {t("onsite-data::表单提交")}
            </TableHead>
            {r.goal && (
              <TableHead scope="col" className="text-right" title={goalLabel(r.goal)} data-onsite-days-goal>
                {t("onsite-data::目标达成")}
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...r.days].reverse().map((d) => (
            <TableRow key={d.day}>
              <TableHead scope="row" className="h-auto py-2.5 text-ui font-normal text-ink tabular-nums">
                {d.day}
              </TableHead>
              <TableCell className="text-right tabular-nums">
                {n0(d.views)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {pct(d.clickRate)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {pct(d.closeRate)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {n0(d.submits)}
              </TableCell>
              {r.goal && (
                <TableCell className="text-right tabular-nums">
                  {d.goal === null ? "—" : n0(d.goal)}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Devices({ report: r }: { report: OnsiteReport }) {
  const d = r.devices!;
  const rows: [string, OnsiteNumbers & { submits: number }][] = [
    [t("onsite-data::电脑"), d.pc],
    [t("onsite-data::手机"), d.mobile],
    ...(d.other
      ? ([[t("onsite-data::平板等"), d.other]] as [
          string,
          OnsiteNumbers & { submits: number },
        ][])
      : []),
  ];
  // 两种设备的点击率差得多（样本够时）：写一句，不让人自己比
  const gap =
    d.pc.views >= ONSITE_MIN_SAMPLE &&
    d.mobile.views >= ONSITE_MIN_SAMPLE &&
    d.pc.clickRate !== null &&
    d.mobile.clickRate !== null &&
    Math.abs(d.pc.clickRate - d.mobile.clickRate) >= 0.02
      ? d.pc.clickRate > d.mobile.clickRate
        ? "pc"
        : "mobile"
      : null;
  // 有平板等时小节叫「按设备」（不只电脑 / 手机）
  const title = d.other ? t("onsite-data::按设备") : t("onsite-data::电脑 / 手机");
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4"
      data-onsite-devices
    >
      <h3 className="m-0 text-ui font-medium text-ink">{title}</h3>
      <div className="min-w-0 overflow-x-auto">
        <Table>
          <TableCaption className="sr-only">{t("onsite-data::每种设备的曝光人数、点击率、关闭率、表单提交")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("onsite-data::设备")}</TableHead>
              <TableHead scope="col" className="text-right">
                {t("onsite-data::曝光人数")}
              </TableHead>
              <TableHead scope="col" className="text-right">
                {t("onsite-data::点击率")}
              </TableHead>
              <TableHead scope="col" className="text-right">
                {t("onsite-data::关闭率")}
              </TableHead>
              <TableHead scope="col" className="text-right">
                {t("onsite-data::表单提交")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(([label, x]) => (
              <TableRow key={label}>
                <TableHead scope="row" className="h-auto py-2.5 text-ui font-normal text-ink">{label}</TableHead>
                <TableCell className="text-right tabular-nums">
                  {n0(x.views)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {pct(x.clickRate)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {pct(x.closeRate)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {n0(x.submits)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {gap && (
        <p className="m-0 text-caption text-ink-2">
          {gap === "pc"
            ? t(
                "onsite-data::手机上的点击率明显低于电脑：看看手机上出现的时机和大小。",
              )
            : t(
                "onsite-data::电脑上的点击率明显低于手机：看看电脑上出现的时机和位置。",
              )}
        </p>
      )}
    </section>
  );
}

/** 这些数从哪来（口径说明，一次说清，不重复在每格里） */
function Facts({
  report: r,
  totals,
}: {
  report: OnsiteReport;
  totals: NonNullable<OnsiteReport["totals"]>;
}) {
  return (
    <section
      aria-label={t("onsite-data::数从哪来")}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4 text-caption text-ink-2"
      data-onsite-facts
    >
      <h3 className="m-0 text-ui font-medium text-ink">
        {t("onsite-data::数从哪来")}
      </h3>
      <p className="m-0">
        {t(
          "onsite-data::曝光、点击、关闭来自 Ptengine（人数去重，率 = 人数 ÷ 曝光人数）。",
        )}
      </p>
      <p className="m-0">
        {totals.submits || r.form
          ? t(
              "onsite-data::表单提交按 Kumi 收到的答卷数：弹窗里的表单在 Kumi 里，答卷、线索和通知都带着这条站内触达的来源。",
            )
          : t("onsite-data::这条里没有 Kumi 表单，所以没有表单提交。")}
      </p>
      {r.goal && (
        <p className="m-0">
          {r.goal.source === "kumi_form"
            ? t(
                "onsite-data::目标是弹窗里的 Kumi 表单：达成 = Kumi 答卷数，不进 Ptengine 施策报告。",
              )
            : t("onsite-data::目标「{label}」按 Ptengine 记到的达成人数算。", {
                label: r.goal.label,
              })}
        </p>
      )}
    </section>
  );
}

// ── AI 解读 ─────────────────────────────────────────────

function changeText(
  it: OnsiteInsightsView["items"][number],
  view: OnsiteView | null,
): ReactNode {
  const ui = locale();
  const c = it.change;
  if (c.kind === "copy")
    return (
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {c.texts.map((x) => (
          <li
            key={x.id}
            className="flex min-w-0 flex-wrap items-baseline gap-1.5"
            data-user-content
          >
            <span className="break-words text-ink-3 line-through">
              {x.before}
            </span>
            <span aria-hidden className="text-ink-3">
              →
            </span>
            <span className="break-words text-ink">{x.after}</span>
          </li>
        ))}
      </ul>
    );
  const rules = view?.rules as OnsiteRules | undefined;
  if (c.kind === "timing" && rules) {
    if (c.start)
      return t("onsite-data::出现时机：{before} → {after}", {
        before: startText(ui, rules),
        after: startText(ui, {
          ...rules,
          start: c.start as OnsiteRules["start"],
        }),
      });
    if (c.frequency)
      return t("onsite-data::频次：{before} → {after}", {
        before: frequencyText(ui, rules),
        after: frequencyText(ui, {
          ...rules,
          frequency: c.frequency as OnsiteRules["frequency"],
        }),
      });
  }
  if (c.kind === "audience")
    return t("onsite-data::人群收窄到「{name}」", { name: c.segment.name });
  return null;
}

function Insights({
  report: r,
  view,
  onChange,
  onCreativeChanged,
}: {
  report: OnsiteReport;
  view: OnsiteView | null;
  onChange: (v: OnsiteView) => void;
  onCreativeChanged?: () => void;
}) {
  const [data, setData] = useState<OnsiteInsightsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<OnsiteDialogMode | null>(null);
  /** 从哪条建议打开的「更新投放」卡：确认之后把这条记成已采用 */
  const [updateFor, setUpdateFor] = useState<string | null>(null);
  useEffect(() => {
    void getOnsiteInsights(r.id).then(setData, () => setData(null));
  }, [r.id]);
  const live = view?.status === "live" || view?.status === "scheduled";
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await generateOnsiteInsights(r.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openUpdate = (input: OnsiteUpdateInput | null, key: string | null = null) => {
    if (!view) return;
    setUpdateFor(key);
    setDialog({ kind: "update", id: view.id, input: input ?? {} });
  };
  /** 更新投放确认了（行上已经是建议的那一份）：服务端核对后记成已采用 */
  const markAdopted = async (key: string) => {
    try {
      const res = await adoptOnsiteInsight(r.id, key);
      if (res.view) setData(res.view);
    } catch {
      /* 更新还没带上这条（例如确认前又改了设置）：保持「采用」可点 */
    }
  };
  const adopt = async (it: OnsiteInsightsView["items"][number]) => {
    if (it.change.kind !== "copy" && live) return openUpdate(it.input, it.key);
    setActing(it.key);
    try {
      const res = await adoptOnsiteInsight(r.id, it.key);
      if (res.view) setData(res.view);
      if (it.change.kind === "copy") onCreativeChanged?.();
      else void getOnsite(r.id).then(onChange, () => undefined);
      const undo = async () => {
        try {
          const u = await undoOnsiteInsight(r.id, it.key);
          if (u.view) setData(u.view);
          if (it.change.kind === "copy") onCreativeChanged?.();
          else void getOnsite(r.id).then(onChange, () => undefined);
          toast.success(t("onsite-data::已撤回"));
        } catch (e) {
          toast.error((e as Error).message);
        }
      };
      toast.success(
        it.change.kind === "copy" && live
          ? t("onsite-data::已改进草稿：访客看到的还没变，点「更新投放…」上线")
          : t("onsite-data::已改进草稿：{title}", { title: it.title }),
        {
          action: { label: t("撤回"), onClick: () => void undo() },
          ...(it.change.kind === "copy" && live
            ? {
                cancel: {
                  label: t("onsite-data::更新投放…"),
                  onClick: () => openUpdate(null),
                },
              }
            : {}),
        },
      );
    } catch (e) {
      const err = e as {
        code?: string;
        message?: string;
        details?: { input?: OnsiteUpdateInput };
      };
      if (err.code === "onsite_insight_live")
        openUpdate(err.details?.input ?? it.input, it.key);
      else toast.error(err.message ?? t("onsite-data::没能采用"));
    } finally {
      setActing(null);
    }
  };
  return (
    <section
      aria-label={t("onsite-data::AI 解读")}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4"
      data-onsite-insights
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 inline-flex items-center gap-1.5 text-ui font-medium text-ink">
          <Sparkles className="size-4 text-accent-ink" aria-hidden />
          {t("onsite-data::AI 解读")}
        </h3>
        <span className="text-caption text-ink-3">
          {t(
            "onsite-data::最多两条建议，每条是一处草稿改动，可撤回；上线还要你确认「更新投放」。",
          )}
        </span>
        {r.canEdit && (
          <Button
            size="sm"
            variant={data?.items.length ? "secondary" : "primary"}
            className="ml-auto"
            disabled={busy || r.smallSample}
            title={
              r.smallSample ? t("onsite-data::数据还少，先不下结论") : undefined
            }
            onClick={() => void run()}
            data-onsite-insights-run
          >
            {busy ? <Spinner className="size-3.5" /> : <Lightbulb />}
            {data?.items.length
              ? t("onsite-data::重新解读")
              : t("onsite-data::让 AI 解读")}
          </Button>
        )}
      </div>
      {busy && (
        <p
          role="status"
          className="m-0 flex items-center gap-2 text-caption text-ink-3"
        >
          <Spinner className="size-3.5" />
          {t("onsite-data::正在读这条的数据、文案与以前的结论…")}
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 text-caption text-err-fg"
        >
          <span>{error}</span>
          <Button size="sm" variant="secondary" onClick={() => void run()}>
            {t("onsite-data::重试")}
          </Button>
        </div>
      )}
      {r.smallSample ? (
        <p className="m-0 text-caption text-ink-3">
          {t("onsite-data::曝光满 {n} 人后再解读：现在的差别可能只是偶然。", {
            n: ONSITE_MIN_SAMPLE,
          })}
        </p>
      ) : !data?.items.length ? (
        busy ? null : (
          <p className="m-0 text-caption text-ink-3">
            {r.canEdit
              ? t(
                  "onsite-data::AI 会看点击率、关闭率、电脑 / 手机的差别和以前对同一人群的结论，给出最值得改的一两处。",
                )
              : t("onsite-data::能编辑这条的人可以让 AI 解读。")}
          </p>
        )
      ) : (
        <ol
          className={cn(
            "m-0 flex list-none flex-col gap-3 p-0",
            busy && "opacity-60",
          )}
          aria-busy={busy || undefined}
        >
          {data.items.map((it, i) => (
            <li
              key={it.key}
              data-onsite-insight={it.status}
              className="flex min-w-0 flex-col gap-2 rounded-md border border-border-soft p-3"
            >
              <div className="flex min-w-0 flex-wrap items-start gap-2">
                <span
                  className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-2 text-micro font-medium text-ink-2"
                  aria-hidden
                >
                  {i + 1}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="m-0 text-ui font-medium text-ink">{it.title}</p>
                  <p className="m-0 text-caption text-ink-2">{it.why}</p>
                  {it.evidence.length > 0 && (
                    <ul
                      className="m-0 flex list-none flex-wrap gap-1.5 p-0"
                      aria-label={t("onsite-data::依据")}
                    >
                      {it.evidence.map((e, k) => (
                        <li
                          key={k}
                          className="max-w-full truncate rounded-xs bg-surface-2 px-1.5 py-0.5 text-caption text-ink-2"
                          title={
                            e.kind === "metric"
                              ? `${e.label} ${e.value}`
                              : e.label
                          }
                        >
                          {e.kind === "metric"
                            ? t("onsite-data::{label} {value}", {
                                label: e.label,
                                value: e.value,
                              })
                            : e.label}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="text-caption text-ink-2">
                    {changeText(it, view)}
                  </div>
                </div>
              </div>
              {r.canEdit && (
                <div className="flex flex-wrap items-center gap-2 pl-7">
                  {it.status === "adopted" ? (
                    <span className="text-caption text-ok-fg">
                      {t("onsite-data::已采用")}
                    </span>
                  ) : it.status === "stale" ? (
                    <span className="text-caption text-ink-3">
                      {t(
                        "onsite-data::这处文字在建议之后改过了：点「重新解读」按现在的内容再看",
                      )}
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={acting === it.key}
                      onClick={() => void adopt(it)}
                      data-onsite-insight-adopt
                    >
                      {acting === it.key && <Spinner className="size-3.5" />}
                      {it.change.kind !== "copy" && live
                        ? t("onsite-data::更新投放…")
                        : it.status === "undone"
                          ? t("onsite-data::再采用")
                          : t("onsite-data::采用")}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {dialog && view && (
        <PublishDialog
          mode={dialog}
          canEdit={r.canEdit}
          onClose={() => (setDialog(null), setUpdateFor(null))}
          onChange={(v) => {
            onChange(v);
            // 更新投放开始了（或做完）：这条建议记成已采用（只记一次）
            if (updateFor && (v.status === "updating" || v.status === "live")) {
              const key = updateFor;
              setUpdateFor(null);
              void markAdopted(key);
            }
          }}
        />
      )}
    </section>
  );
}

// ── 结论 ─────────────────────────────────────────────

function Learnings({
  report: r,
  onReload,
}: {
  report: OnsiteReport;
  onReload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [del, setDel] = useState<OnsiteLearningView | null>(null);
  // 曝光满 ONSITE_MIN_SAMPLE 人才记（与停止时同一个门槛：样本太少的结论会带偏以后的企划）
  const canRecord =
    r.canEdit && r.state === "ready" && !!r.totals && r.totals.views >= ONSITE_MIN_SAMPLE;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await recordOnsiteLearning(r.id, note.trim() || null);
      setOpen(false);
      setNote("");
      toast.success(
        t("onsite-data::结论记好了：以后做企划、提方案时 Kumi 会查到它"),
      );
      onReload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!r.learnings.length && !r.canEdit) return null;
  return (
    <section
      aria-label={t("onsite-data::结论")}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4"
      data-onsite-learnings
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 inline-flex items-center gap-1.5 text-ui font-medium text-ink">
          <NotebookPen className="size-4 text-ink-3" aria-hidden />
          {t("onsite-data::结论")}
        </h3>
        <span className="text-caption text-ink-3">
          {t(
            "onsite-data::记下对谁、在哪、什么时候说了什么、效果如何；以后做企划、对同一人群提方案时会用到。",
          )}
        </span>
        {r.canEdit && (
          <span className="ml-auto inline-flex items-center gap-2">
            {!canRecord && r.state === "ready" && (
              <span className="text-caption text-ink-3" data-onsite-learning-min>
                {t("onsite-data::曝光满 {n} 人才能记", { n: ONSITE_MIN_SAMPLE })}
              </span>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={!canRecord}
              onClick={() => setOpen(true)}
              data-onsite-learning-add
            >
              {t("onsite-data::记一条结论…")}
            </Button>
          </span>
        )}
      </div>
      {r.learnings.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {r.learnings.map((l) => (
            <li
              key={l.id}
              data-onsite-learning={l.trigger}
              className="flex min-w-0 items-start gap-2 rounded-md bg-surface-2 px-3 py-2"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p
                  className="m-0 break-words text-ui text-ink"
                  data-user-content
                >
                  {l.sentence}
                </p>
                {l.note && (
                  <p
                    className="m-0 break-words text-caption text-ink-2"
                    data-user-content
                  >
                    {l.note}
                  </p>
                )}
                <p className="m-0 text-caption text-ink-3">
                  {[
                    l.trigger === "stop"
                      ? t("onsite-data::停止时记的")
                      : l.trigger === "ab_end"
                        ? t("onsite-data::结束 A/B 测试时记的")
                        : t("onsite-data::手动记的"),
                    l.byName,
                    formatTime(l.at),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              {r.canEdit && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0 text-ink-3"
                  aria-label={t("onsite-data::删掉这条结论")}
                  title={t("onsite-data::删掉这条结论")}
                  onClick={() => setDel(l)}
                >
                  <Trash2 />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-caption text-ink-3">
          {t("onsite-data::还没有结论。停止时可以顺手记一条（曝光满 100 人才记），也可以现在手动记。")}
        </p>
      )}
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent size="md" data-onsite-learning-dialog>
          <DialogHeader>
            <DialogTitle>{t("onsite-data::记一条结论")}</DialogTitle>
            <DialogDescription>
              {t(
                "onsite-data::Kumi 会把现在的数（曝光、点击率、表单提交、目标达成率）和人群、页面、出现时机写成一句话，冻结下来。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-2">
            <label htmlFor={`${r.id}-note`} className="text-caption text-ink-2">
              {t("onsite-data::备注（可选）：你觉得为什么是这个结果")}
            </label>
            <Textarea
              id={`${r.id}-note`}
              value={note}
              maxLength={500}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t(
                "onsite-data::例如：库存提醒比折扣更能让犹豫的人点",
              )}
            />
            {error && (
              <p role="alert" className="m-0 text-caption text-err-fg">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {t("取消")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => void save()}
              data-onsite-learning-save
            >
              {busy && <Spinner className="size-3.5" />}
              {t("onsite-data::记下")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!del}
        onClose={() => setDel(null)}
        title={t("onsite-data::删掉这条结论？")}
        description={del ? <span data-user-content>{del.sentence}</span> : null}
        confirmLabel={t("onsite-data::删掉")}
        successMessage={t("onsite-data::结论已删掉")}
        onConfirm={async () => {
          await deleteOnsiteLearning(r.id, del!.id);
          onReload();
        }}
      />
    </section>
  );
}
