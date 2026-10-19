import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { api } from "@/api";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { localeTag, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LoadError } from "@/features/settings/SettingsHeader";

/**
 * 平台管理 · 回答质量 #/quality（设计 §3.7「记录」：上线后的哨兵；只有平台管理员能进，只读）。
 * 回答写完后的自动检查（server/engine/quality/）按天的命中率：一行一项检查，一列一天（UTC），格子是「命中的回答 ÷ 这天查过的回答」，
 * 悬停 / 读屏给出次数。试运行（决策服务 shadow）的检查只记录「本来会命中」，不改回答，单独标出。没有任何回答原文。
 * 行多（20 来项）时按最近一段的命中次数从高到低排；表格横向滚动，检查名一列吸附在左边。
 */
type Row = { checkId: string; action: string; counts: number[] };
export type Daily = { days: string[]; rows: Row[] };
type Range = "7" | "14";

/** 每项检查给人看的名字（不写技术词，不写供应商名） */
export const CHECK_LABEL: Record<string, string> = {
  markup: t("调用写成了文字"),
  swallowed: t("调用没有送达"),
  ask: t("说要提问却没提问"),
  intent: t("说要去做却没做"),
  confirmed_card: t("已确认却说还要确认"),
  phantom_card: t("提到了不存在的确认卡"),
  confirm: t("用文字请用户确认操作"),
  basis: t("数字的口径不对"),
  currency: t("金额的币种不对"),
  card_value: t("正文和指标卡不一致"),
  rank_order: t("排名先后说反"),
  card_text: t("正文和卡片不一致"),
  claims: t("高低说法和数据不符"),
  ungrounded: t("数字找不到出处"),
  ungrounded_retry: t("数字找不到出处（重写后）"),
  leak: t("露出了内部名称"),
  leak_judged: t("写了给系统看的话"),
  copy_rule: t("绝对化用语（中文）"),
  copy_judged: t("绝对化用语（各语言）"),
  count: t("个数说错"),
  total: t("合计说错"),
  fetch: t("问数却只讲了算法"),
};
/** 结果的叫法：命中（让助手重写或补做一次）、试运行（只记录）、只记录、没判断出来 */
const ACTION_LABEL: Record<string, string> = { hit: "", shadow: t("试运行"), log: t("只记录"), failed: t("没判断出来") };
const SHOWN = new Set(Object.keys(ACTION_LABEL));

export function AnswerQualityPage({ isPlatformAdmin }: { isPlatformAdmin: boolean }) {
  const [range, setRange] = useState<Range>("7");
  const [data, setData] = useState<Daily | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!isPlatformAdmin) return;
    let live = true;
    setData(null);
    setError(null);
    api<Daily>(`/admin/quality?days=${range}`).then(
      (d) => live && setData(d),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [isPlatformAdmin, range, attempt]);

  if (!isPlatformAdmin) return <EmptyState icon={ShieldCheck} title={t("只有平台管理员可以查看回答质量")} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title={t("回答质量")} description={t("回答写完后的自动检查。每格是这一天被这项检查拦下的回答占全部回答的比例；拦下后助手会重写或补做一次。标「试运行」的只记录、不改回答。日期按 UTC。")}>
        <Segmented aria-label={t("时间范围")} value={range} onChange={setRange} options={[{ value: "7", label: t("近 7 天") }, { value: "14", label: t("近 14 天") }]} />
      </PageHeader>
      {error ? <LoadError what={t("回答质量")} message={error} onRetry={() => setAttempt((n) => n + 1)} /> : <div className="px-4 pb-8 md:px-8">{!data ? <Skeleton className="h-48 w-full" /> : <QualityTable data={data} />}</div>}
    </div>
  );
}

/** 一格的写法：一位小数的百分数；这天没有回答是「—」 */
export function rateText(hits: number, checked: number): string {
  if (!checked) return "—";
  return new Intl.NumberFormat(localeTag(), { style: "percent", maximumFractionDigits: 1 }).format(hits / checked);
}

/** 要显示的行：有过命中的（检查 × 结果），按这段时间的次数从高到低 */
export function qualityRows(d: Daily): Row[] {
  return d.rows.filter((r) => r.checkId !== "*" && SHOWN.has(r.action) && r.counts.some((n) => n > 0)).sort((a, b) => b.counts.reduce((x, y) => x + y, 0) - a.counts.reduce((x, y) => x + y, 0) || a.checkId.localeCompare(b.checkId));
}

export function QualityTable({ data }: { data: Daily }) {
  const checked = data.rows.find((r) => r.checkId === "*" && r.action === "checked")?.counts ?? data.days.map(() => 0);
  const rows = qualityRows(data);
  const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(localeTag(), { month: "numeric", day: "numeric", timeZone: "UTC" });
  if (!checked.some((n) => n > 0)) return <EmptyState icon={ShieldCheck} title={t("这段时间还没有回答")} description={t("有回答之后，这里按天显示每项检查拦下了多少。")} />;
  const sticky = "sticky left-0 z-10 bg-surface";
  return (
    <div className="overflow-x-auto max-md:scroll-fade-x">
      <Table className="min-w-max">
        <TableHeader>
          <TableRow>
            <TableHead className={cn(sticky, "min-w-48")}>{t("检查")}</TableHead>
            {data.days.map((d) => (
              <TableHead key={d} className="text-right tabular-nums">
                {day(d)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell className={cn(sticky, "text-ink-2")}>{t("查过的回答")}</TableCell>
            {checked.map((n, i) => (
              <TableCell key={data.days[i]} className="text-right tabular-nums text-ink-2">
                {n.toLocaleString(localeTag())}
              </TableCell>
            ))}
          </TableRow>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={data.days.length + 1} className="text-ink-3">
                {t("这段时间没有回答被拦下。")}
              </TableCell>
            </TableRow>
          ) : (
            rows.map((r) => (
              <TableRow key={`${r.checkId}:${r.action}`}>
                <TableCell className={sticky}>
                  <span>{CHECK_LABEL[r.checkId] ?? r.checkId}</span>
                  {ACTION_LABEL[r.action] && <span className="ml-2 rounded-xs bg-surface-2 px-1.5 py-0.5 text-micro text-ink-3">{ACTION_LABEL[r.action]}</span>}
                </TableCell>
                {r.counts.map((n, i) => (
                  <TableCell key={data.days[i]} className={cn("text-right tabular-nums", !n && "text-ink-3")} title={t("{n} 次 / {total} 条回答", { n, total: checked[i] })}>
                    <span className="sr-only">{t("{n} 次 / {total} 条回答", { n, total: checked[i] })}: </span>
                    {n ? rateText(n, checked[i]) : "—"}
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}
