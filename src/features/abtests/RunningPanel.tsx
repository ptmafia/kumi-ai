// A/B 测试进行中面板的主体（计划 2026-11-22-ptengine-native Task 23 的 AbTestView 里抽出来；Task 32 站内触达的数据页签复用同一个组件）：
//   结论一句（样本不足 / 等胜率或天数 / 判出胜者）与估计还需几天 → 两个版本的数（看到的人、达成、达成率、提升、胜率、流量；样本不足时「—」并说还差多少）
//   → 判胜条件逐项进度（天数、每版看到的人、每版达成、胜率）。结论框里放调用方的收尾按钮（actions）。
// 两个版本怎么称呼由调用方给（落地页：原版 / 版本 B；站内触达：不显示 / 显示 或 原版 / 版本 B）。窄（320px）与宽都按一列排，表格是「指标 × 两个版本」。
import type { ReactNode, Ref } from "react";
import { Check } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AbJudgement } from "../../../shared/abtests/winrule.ts";
import { conditionView, DASH, estimateLine, verdictLine, versionCells, type VariantNames } from "./reportModel";

export type RunningPanelProps = {
  judgement: AbJudgement;
  /** 两边的流量（百分比） */
  traffic: { control: number; b: number };
  /** 不给 = 落地页 A/B 的「原版 / 版本 B」与原来的说法 */
  names?: VariantNames;
  /** 结论框的锚点（提醒通知打开到这里并给焦点） */
  resultRef?: Ref<HTMLDivElement>;
  resultId?: string;
  /** 从提醒通知打开的：结论框高亮 */
  highlight?: boolean;
  /** 结论框里的收尾按钮 */
  actions?: ReactNode;
};

export function RunningPanel({ judgement: j, traffic, names, resultRef, resultId, highlight, actions }: RunningPanelProps) {
  const verdict = verdictLine(j, names);
  const estimate = estimateLine(j);
  return (
    <>
      <div
        ref={resultRef}
        tabIndex={-1}
        id={resultId}
        className={cn("flex min-w-0 flex-col gap-1 rounded-md border p-3 outline-none focus-visible:shadow-focus", verdict.tone === "ok" ? "border-ok-fg/30 bg-ok-bg" : verdict.tone === "info" ? "border-divider bg-info-bg" : "border-divider bg-surface-2", highlight && "shadow-focus")}
        data-abtest-result={j.status}
      >
        <span className="text-ui font-medium text-ink" role="status">
          {verdict.title}
        </span>
        <span className="text-caption text-ink-2">{verdict.detail}</span>
        {estimate && (
          <span className="text-caption text-ink-3" data-abtest-estimate>
            {estimate}
          </span>
        )}
        {actions}
      </div>
      <VersionsTable judgement={j} traffic={traffic} names={names} />
      <section aria-label={t("判胜条件")} className="flex min-w-0 flex-col gap-1.5" data-abtest-conditions>
        <h4 className="m-0 text-caption font-medium text-ink">{t("判胜条件 · 都满足才判出胜者")}</h4>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {j.conditions.map((c) => {
            const v = conditionView(c);
            return (
              <li key={v.key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1" data-abtest-condition={v.key} data-met={v.met}>
                <span className="flex min-w-0 items-center gap-1.5 text-caption text-ink-2">
                  {v.met ? <Check aria-hidden className="size-3.5 shrink-0 text-ok-fg" /> : <span aria-hidden className="size-3.5 shrink-0" />}
                  <span className="truncate">{v.label}</span>
                  <span className="sr-only">{v.met ? t("（已满足）") : t("（未满足）")}</span>
                </span>
                <span className="text-caption text-ink tabular-nums">{v.value}</span>
                <span aria-hidden className="col-span-2 h-1 overflow-hidden rounded-full bg-surface-2">
                  <span className={cn("block h-full rounded-full", v.met ? "bg-ok-fg" : "bg-data-1")} style={{ width: `${Math.round(v.ratio * 100)}%` }} />
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

/** 两个版本的数：行是指标、列是两个版本（窄也放得下）；样本不足的版本下面写还差多少 */
function VersionsTable({ judgement: j, traffic, names }: { judgement: AbJudgement; traffic: { control: number; b: number }; names?: VariantNames }) {
  const cols = j.versions.map((v) => ({ v, c: versionCells(v, j) }));
  const nameOf = (k: "control" | "b") => (names ? names[k] : k === "b" ? t("abtest-variant::版本 B") : t("abtest-variant::原版"));
  const rows: { key: string; label: string; cell: (x: (typeof cols)[number]) => string }[] = [
    { key: "visitors", label: t("看到的人"), cell: (x) => x.c.visitors },
    { key: "conversions", label: t("达成"), cell: (x) => x.c.conversions },
    { key: "rate", label: t("达成率"), cell: (x) => x.c.rate },
    { key: "uplift", label: t("提升"), cell: (x) => x.c.uplift },
    { key: "win_rate", label: t("胜率"), cell: (x) => x.c.winRate },
    { key: "traffic", label: t("流量"), cell: (x) => `${x.v.key === "b" ? traffic.b : traffic.control}%` },
  ];
  const shorts = cols.filter((x) => x.c.short);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <table className="w-full min-w-0 table-fixed border-collapse text-caption" data-abtest-versions>
        <caption className="sr-only">{t("两个版本的成绩")}</caption>
        <thead>
          <tr className="border-b border-divider">
            <th scope="col" className="w-[38%] py-1.5 pr-2 text-left font-normal text-ink-3">
              <span className="sr-only">{t("指标")}</span>
            </th>
            {cols.map((x) => (
              <th key={x.v.key} scope="col" className={cn("py-1.5 pl-2 text-right font-medium", x.v.key === "b" ? "text-accent-ink" : "text-ink")} data-abtest-col={x.v.key}>
                {nameOf(x.v.key)}
                {j.winner === x.v.key && <span className="ml-1 text-ok-fg">{t("· 胜出")}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-divider last:border-b-0" data-abtest-row={r.key}>
              <th scope="row" className="truncate py-1.5 pr-2 text-left font-normal text-ink-2">
                {r.label}
              </th>
              {cols.map((x) => {
                const v = r.cell(x);
                return (
                  <td key={x.v.key} className={cn("py-1.5 pl-2 text-right tabular-nums", v === DASH ? "text-ink-3" : "text-ink")} data-abtest-cell={`${r.key}:${x.v.key}`}>
                    {v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {shorts.length > 0 && (
        <p className="m-0 text-micro text-ink-3" data-abtest-short>
          {shorts.map((x) => t("{version}：{short}", { version: nameOf(x.v.key), short: x.c.short })).join(t("；"))}
          {t("（「—」是样本还不够，先不算）")}
        </p>
      )}
    </div>
  );
}
