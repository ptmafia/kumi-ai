import { useEffect, useState } from "react";
import { ExternalLink, FlaskConical, MessageSquareWarning } from "lucide-react";
import { toast } from "sonner";
import { api, setWorkspace, workspaceId } from "@/api";
import { go } from "@/app/useRoute";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDay, formatFullTime, formatListTime } from "@/lib/format";
import { localeTag, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LoadError } from "@/features/settings/SettingsHeader";

/**
 * 平台管理 · 试点 #/pilot（2026-10-27 真实试点；只有平台管理员能进，只读；数据见 server/pilot/service.ts）。
 * 上面三格是三个成功指标的汇总，表格按工作空间（最近在用的在前）列出三个指标与卡点，下面是试点用户在回答下说的「这条回答不对」。
 * 表格横向放不下时整表滚动，工作空间一列吸附在左边（与「回答质量」同一做法）。
 */
type Workspace = {
  id: string;
  name: string;
  createdAt: number;
  members: number;
  joined: boolean;
  firstAnswer: { signupAt: number; answeredAt: number | null; ms: number | null } | null;
  decisions: { week: number; total: number; approvals: number; desk: number };
  activity: { activeDays: number; activeDays7: number; lastActiveAt: number | null; ageDays: number; retained: boolean | null };
  stuck: { runs: number; failed: number; timeouts: number; corrections: number; downvotes: number };
};
type Feedback = { id: string; workspaceId: string; workspaceName: string; sessionId: string; sessionName: string | null; runId: string | null; user: { name: string; email: string } | null; note: string; answer: string; createdAt: number; joined: boolean };
export type PilotData = { days: number; from: number; workspaces: Workspace[]; feedback: Feedback[] };
type Range = "14" | "30";

/** 时长：不到 1 小时写分钟，不到 2 天写小时，再长写天 */
export function spanText(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return t("{n} 分钟", { n: min });
  const h = ms / 3_600_000;
  if (h < 48) return t("{n} 小时", { n: new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 1 }).format(h) });
  return t("{n} 天", { n: Math.round(h / 24) });
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** 三格汇总：第一次算对的数（中位数）、每周拍板（最近 7 天的中位数）、满两周后还在用的比例 */
export function pilotSummary(ws: Workspace[]) {
  const answered = ws.filter((w) => w.firstAnswer?.ms != null).map((w) => w.firstAnswer!.ms!);
  const onboarded = ws.filter((w) => w.firstAnswer).length;
  const eligible = ws.filter((w) => w.activity.retained !== null);
  return {
    firstAnswer: { median: median(answered), answered: answered.length, onboarded },
    decisions: { median: median(ws.map((w) => w.decisions.week)), total: ws.reduce((n, w) => n + w.decisions.week, 0) },
    retained: { yes: eligible.filter((w) => w.activity.retained).length, eligible: eligible.length },
  };
}

export function PilotPage({ isPlatformAdmin, refresh }: { isPlatformAdmin: boolean; refresh: () => Promise<void> }) {
  const [range, setRange] = useState<Range>("14");
  const [data, setData] = useState<PilotData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!isPlatformAdmin) return;
    let live = true;
    setData(null);
    setError(null);
    api<PilotData>(`/admin/pilot?days=${range}`).then(
      (d) => live && setData(d),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [isPlatformAdmin, range, attempt]);

  // 打开反馈所在的对话：不在当前工作空间时先切过去（与账号菜单切换工作空间同一做法，失败退回原来的）
  const open = async (f: Feedback) => {
    if (f.workspaceId !== workspaceId) {
      const prev = workspaceId;
      setWorkspace(f.workspaceId);
      try {
        await refresh();
      } catch (e) {
        setWorkspace(prev);
        toast.error(t("切换工作空间失败：{error}，请稍后重试或刷新页面。", { error: (e as Error).message }));
        return;
      }
    }
    go({ name: "chat", sessionId: f.sessionId });
  };

  if (!isPlatformAdmin) return <EmptyState icon={FlaskConical} title={t("只有平台管理员可以查看试点")} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title={t("试点")} description={t("试点的三个成功指标：第一次拿到算对的数要多久、每周真的拍板几次、两周后还在不在用；右边几列是卡点。下面是试点用户在回答下说的「这条回答不对」。日期按 UTC。")}>
        <Segmented aria-label={t("时间范围")} value={range} onChange={setRange} options={[{ value: "14", label: t("近 14 天") }, { value: "30", label: t("近 30 天") }]} />
      </PageHeader>
      {error ? (
        <LoadError what={t("试点")} message={error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : !data ? (
        <div className="flex flex-col gap-3 px-4 pb-8 md:px-8">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : (
        <div className="flex flex-col gap-8 px-4 pb-8 md:px-8">
          {data.workspaces.length === 0 ? (
            <EmptyState icon={FlaskConical} title={t("这段时间还没有工作空间在用")} description={t("有人发起对话、拍板，或新建了工作空间后，这里按工作空间列出来。")} />
          ) : (
            <>
              <Summary ws={data.workspaces} />
              <PilotTable ws={data.workspaces} />
            </>
          )}
          <FeedbackList items={data.feedback} onOpen={(f) => void open(f)} />
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <span className="text-caption text-ink-3">{label}</span>
      <span className="text-title font-medium tabular-nums text-ink">{value}</span>
      <span className="text-caption text-ink-3">{hint}</span>
    </div>
  );
}

function Summary({ ws }: { ws: Workspace[] }) {
  const s = pilotSummary(ws);
  const num = (n: number) => new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 1 }).format(n);
  return (
    <section aria-label={t("三个成功指标")} data-pilot-summary className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Stat label={t("第一次拿到算对的数")} value={s.firstAnswer.median == null ? "—" : spanText(s.firstAnswer.median)} hint={t("中位数 · 进了上手的 {n} 个工作空间里 {m} 个已拿到", { n: s.firstAnswer.onboarded, m: s.firstAnswer.answered })} />
      <Stat label={t("每周拍板")} value={s.decisions.median == null ? "—" : num(s.decisions.median)} hint={t("中位数 · 最近 7 天一共 {n} 次", { n: s.decisions.total })} />
      <Stat label={t("两周后还在用")} value={s.retained.eligible ? `${s.retained.yes} / ${s.retained.eligible}` : "—"} hint={t("满两周的工作空间里，最近 7 天还有人在用的")} />
    </section>
  );
}

/** 两周后还在不在用：没满两周写第几天；满了写最近 7 天用了几天，或上次是哪天 */
function Retention({ a }: { a: Workspace["activity"] }) {
  if (a.retained === null) return <span className="text-ink-3">{t("还没满两周 · 第 {n} 天", { n: a.ageDays + 1 })}</span>;
  if (a.retained) return <span>{t("还在用 · 最近 7 天用了 {n} 天", { n: a.activeDays7 })}</span>;
  return <span className="text-warn-fg">{a.lastActiveAt ? t("没在用 · 上次 {date}", { date: formatDay(a.lastActiveAt) }) : t("没在用")}</span>;
}

function FirstAnswer({ f }: { f: Workspace["firstAnswer"] }) {
  if (!f) return <span className="text-ink-3">{t("没进上手")}</span>;
  if (f.ms == null) return <span className="text-warn-fg">{t("还没拿到")}</span>;
  return <span title={formatFullTime(f.answeredAt!)}>{spanText(f.ms)}</span>;
}

function Count({ n, total, title }: { n: number; total?: number; title?: string }) {
  return (
    <TableCell className={cn("text-right tabular-nums", !n && "text-ink-3")} title={title}>
      {n ? (total !== undefined ? `${n} / ${total}` : n) : "—"}
    </TableCell>
  );
}

function PilotTable({ ws }: { ws: Workspace[] }) {
  // 宽屏放得下（表头、格子可以换行），不横向滚；窄屏整表横向滚动，工作空间一列吸附在左边、用页面底色盖住滑过去的格子
  const sticky = "max-md:sticky max-md:left-0 max-md:z-10 max-md:bg-canvas";
  const head = "md:whitespace-normal";
  return (
    <div data-pilot-table>
      <Table className="max-md:min-w-max" containerClassName="max-md:scroll-fade-x">
        <TableHeader>
          <TableRow>
            <TableHead className={cn(sticky, "min-w-36 md:min-w-48")}>{t("工作空间")}</TableHead>
            <TableHead className={head}>{t("第一次算对的数")}</TableHead>
            <TableHead className={cn(head, "text-right")}>{t("最近 7 天拍板")}</TableHead>
            <TableHead className={head}>{t("两周后")}</TableHead>
            <TableHead className={cn(head, "text-right")}>{t("运行失败")}</TableHead>
            <TableHead className={cn(head, "text-right")}>{t("超时")}</TableHead>
            <TableHead className={cn(head, "text-right")}>{t("被纠正")}</TableHead>
            <TableHead className={cn(head, "text-right")}>{t("点踩")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ws.map((w) => (
            <TableRow key={w.id} data-pilot-ws={w.id}>
              <TableCell className={cn(sticky, "max-w-44 md:max-w-64")}>
                <span className="block truncate font-medium text-ink" title={w.name}>
                  {w.name}
                </span>
                <span className="block text-caption text-ink-3">{t("{n} 人 · {date} 建", { n: w.members, date: formatDay(w.createdAt) })}</span>
              </TableCell>
              <TableCell className="max-md:whitespace-nowrap">
                <FirstAnswer f={w.firstAnswer} />
              </TableCell>
              <Count n={w.decisions.week} title={t("确认卡允许 {a} 次 · 等你处理 {b} 次（这段时间），最近 7 天 {n} 次", { a: w.decisions.approvals, b: w.decisions.desk, n: w.decisions.week })} />
              <TableCell className="max-md:whitespace-nowrap">
                <Retention a={w.activity} />
              </TableCell>
              <Count n={w.stuck.failed} total={w.stuck.runs} title={t("{n} 次失败 / {total} 次对话里的运行", { n: w.stuck.failed, total: w.stuck.runs })} />
              <Count n={w.stuck.timeouts} />
              <Count n={w.stuck.corrections} title={t("被用户纠正过的说法")} />
              <Count n={w.stuck.downvotes} />
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function FeedbackList({ items, onOpen }: { items: Feedback[]; onOpen: (f: Feedback) => void }) {
  return (
    <section aria-labelledby="pilot-feedback" className="flex flex-col gap-3" data-pilot-feedback>
      <h2 id="pilot-feedback" className="m-0 text-heading font-medium text-ink">
        {t("试点用户的反馈")}
      </h2>
      {items.length === 0 ? (
        <p className="m-0 text-ui text-ink-3">{t("这段时间还没有人在回答下说「这条回答不对」。")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {items.map((f) => (
            <li key={f.id} className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4" data-pilot-feedback-item>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3">
                <MessageSquareWarning aria-hidden className="size-3.5 shrink-0" />
                <span className="text-ink-2">{f.user ? f.user.name : t("已离开的成员")}</span>
                {f.user && <span className="break-all">{f.user.email}</span>}
                <span aria-hidden>·</span>
                <span>{f.workspaceName}</span>
                <span aria-hidden>·</span>
                <span title={formatFullTime(f.createdAt)}>{formatListTime(f.createdAt)}</span>
              </div>
              <p className={cn("m-0 text-body whitespace-pre-wrap break-words", f.note ? "text-ink" : "text-ink-3")}>{f.note || t("没写哪里不对")}</p>
              {f.answer && (
                <details className="group text-ui">
                  <summary className="cursor-pointer text-ink-2 outline-none hover:text-ink focus-visible:shadow-focus rounded-xs">{t("看这条回答的开头")}</summary>
                  <p className="m-0 mt-2 max-h-60 overflow-y-auto rounded-md bg-surface-2 p-3 text-ui text-ink-2 whitespace-pre-wrap break-words">{f.answer}</p>
                </details>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {f.joined ? (
                  <Button size="sm" variant="secondary" onClick={() => onOpen(f)}>
                    <ExternalLink />
                    {f.sessionName ? t("打开对话「{name}」", { name: f.sessionName }) : t("打开对话")}
                  </Button>
                ) : (
                  <span className="text-caption text-ink-3">{t("你不在这个工作空间，打不开这段对话；上面是用户反馈时附上的内容。")}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
