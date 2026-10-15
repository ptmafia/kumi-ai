import { useState } from "react";
import type { CardSourceInfo } from "../../../shared/cards/types";
import type { ExplainRow } from "../../../shared/ontology/trust.ts";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { basisSentence, dataText, formulaText, scopeParts, techLine } from "./explain";
import { formatNumber } from "./format";
import { uniqueSources } from "./sources";

/** 展开前只列这么多行结果，「看全部」再列其余的 */
const ROWS_SHOWN = 5;

/**
 * 卡片出处的「怎么算的」（feat/trust-explain）：每个本体指标出处一块，固定三行——口径 · 范围 · 数据（没有独立核对，不写「核对」）；
 * 下面是参与计算的结果行（按天 / 按分组，前几行，「看全部」在原地展开），最底下一行灰字放技术标识，「查看步骤」滚到那次计算。
 */
export function ExplainPanel({ id, sources, onOpenStep }: { id: string; sources: CardSourceInfo[]; onOpenStep?: (stepId: string) => void }) {
  const metrics = uniqueSources(sources).filter((s) => s.metric);
  return (
    <div id={id} role="region" aria-label={t("怎么算的")} data-card-explain className="@container/explain flex flex-col gap-4 rounded-b-lg border-t border-divider bg-canvas px-4 pt-3 pb-3.5">
      {metrics.map((s) => (
        <MetricExplainView key={s.stepId} source={s} heading={metrics.length > 1} onOpenStep={onOpenStep} />
      ))}
    </div>
  );
}

function MetricExplainView({ source, heading, onOpenStep }: { source: CardSourceInfo; heading: boolean; onOpenStep?: (stepId: string) => void }) {
  const m = source.metric!;
  const e = m.explain;
  const title = m.display?.title ?? m.title;
  const data = dataText(m);
  const [allRows, setAllRows] = useState(false);
  const rows = e?.rows ?? [];
  const shown = allRows ? rows : rows.slice(0, ROWS_SHOWN);
  const more = (e?.rowCount ?? rows.length) - shown.length;
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      {heading && <h4 className="m-0 text-caption font-semibold text-ink-2">{title}</h4>}
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui">
        <dt className="text-ink-3">{t("口径")}</dt>
        <dd className="m-0 min-w-0 break-words text-ink-2">
          {e?.formula && <span className="mr-1 inline-block rounded-md bg-surface-2 px-2 text-ink">{formulaText(e.formula, title)}</span>}
          {basisSentence(m)}
        </dd>
        {e && (
          <>
            <dt className="text-ink-3">{t("范围")}</dt>
            <dd className="m-0 min-w-0 break-words text-ink-2">{scopeParts(e).join(t("；"))}</dd>
          </>
        )}
        <dt className="text-ink-3">{t("数据")}</dt>
        <dd className="m-0 min-w-0 break-words text-ink-2">
          {data.text}
          {data.warn && <span className="block text-warn-fg">{data.warn}</span>}
        </dd>
      </dl>
      {rows.length > 0 && <RowsTable rows={shown} parts={e?.parts} format={e?.format} currency={e?.currency} groupLabel={e?.groupBy?.join(" · ")} valueLabel={title} />}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-caption">
        <span className="min-w-0 break-all text-ink-4">{techLine(m)}</span>
        <span className="flex flex-wrap items-center gap-x-3">
          {rows.length > ROWS_SHOWN && (
            <button type="button" aria-expanded={allRows} onClick={() => setAllRows((x) => !x)} className="relative hit-area rounded-xs text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
              {allRows ? t("只看前 {n} 行", { n: ROWS_SHOWN }) : t("看全部 {n} 行", { n: e?.rowCount ?? rows.length })}
            </button>
          )}
          {onOpenStep && (
            <button type="button" onClick={() => onOpenStep(source.stepId)} className="relative hit-area rounded-xs text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
              {t("查看计算步骤")}
            </button>
          )}
        </span>
      </div>
      {allRows && more > 0 && <p className="m-0 text-caption text-ink-3">{t("这里列了前 {shown} 行，其余 {more} 行在计算步骤里", { shown: shown.length, more })}</p>}
    </section>
  );
}

/** 参与计算的结果行：分组 · 值（比率另列分子、分母；展开区窄于 28rem 时只列分组与值，不横向滚动） */
function RowsTable({ rows, parts, format, currency, groupLabel, valueLabel }: { rows: ExplainRow[]; parts?: { numerator: string; denominator: string }; format?: string; currency?: string; groupLabel?: string; valueLabel: string }) {
  const unitOf = (r: ExplainRow, f?: string) => (f === "currency" ? `currency:${r.currency ?? currency ?? ""}` : f === "percent" ? "percent" : undefined);
  const value = (r: ExplainRow) => formatNumber(r.value, unitOf(r, format), format === "ratio" ? { digits: 2 } : {});
  const plain = (v: number | null | undefined) => formatNumber(v ?? null);
  const ratio = !!parts && rows.some((r) => r.numerator !== undefined || r.denominator !== undefined);
  return (
    <div className="scroll-fade-x overflow-x-auto rounded-md border border-border-soft bg-surface">
      <table className="w-full border-collapse text-caption">
        <thead>
          <tr className="bg-canvas text-ink-3">
            <th scope="col" className="px-2 py-1 text-left font-semibold whitespace-nowrap">{groupLabel || t("分组")}</th>
            <th scope="col" className="px-2 py-1 text-right font-semibold whitespace-nowrap">{valueLabel}</th>
            {ratio && (
              <>
                <th scope="col" className="hidden px-2 py-1 text-right font-semibold whitespace-nowrap @md/explain:table-cell">{parts!.numerator}</th>
                <th scope="col" className="hidden px-2 py-1 text-right font-semibold whitespace-nowrap @md/explain:table-cell">{parts!.denominator}</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={cn("border-t border-divider text-ink-2")}>
              <td className="px-2 py-1 whitespace-nowrap">{r.label || "—"}</td>
              <td className="px-2 py-1 text-right whitespace-nowrap tabular-nums">{value(r)}</td>
              {ratio && (
                <>
                  <td className="hidden px-2 py-1 text-right whitespace-nowrap tabular-nums @md/explain:table-cell">{plain(r.numerator)}</td>
                  <td className="hidden px-2 py-1 text-right whitespace-nowrap tabular-nums @md/explain:table-cell">{plain(r.denominator)}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
