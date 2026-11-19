import type { ReactNode } from "react";
import type { AiReport } from "../../../../shared/forms/api.ts";
import { verdictOf, type AnalysisResult, type Test } from "../../../../shared/forms/aiReport.ts";
import { Chart } from "@/features/cards/charts/Chart";
import { formatNumber } from "@/features/cards/format";
import { t } from "@/lib/i18n";

const num = (v: number | null | undefined, digits = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(digits));

/** 检验结果翻成人话：差异明显 / 有差异但幅度小 / 看不出差异（样本少时加「仅供参考」） */
function TestLine({ test, label }: { test: Test | null; label?: string }) {
  if (!test) return null;
  const v = verdictOf(test);
  const text = v.verdict === "clear" ? t("差异明显") : v.verdict === "small" ? t("有差异，但幅度小") : t("看不出差异");
  return (
    <p className="m-0 text-caption text-ink-2">
      {label && <span className="text-ink-3">{t("{label}：", { label })}</span>}
      <span className={v.verdict === "clear" ? "font-medium text-ink" : undefined}>{text}</span>
      {v.fewSamples && <span className="text-ink-3">{t("（样本少，仅供参考）")}</span>}
      <span className="ml-2 text-micro text-ink-3">
        {test.name} · p = {test.p < 0.001 ? "< 0.001" : test.p.toFixed(3)}
        {test.effect && ` · ${test.effect.name} = ${test.effect.value.toFixed(2)}`}
      </span>
    </p>
  );
}

function Grid({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) {
  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full border-collapse text-caption">
        <thead>
          <tr className="text-ink-3">
            {head.map((h, i) => (
              <th key={i} className={i === 0 ? "py-1 pr-3 text-left font-normal" : "px-2 py-1 text-right font-normal"}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-divider">
              {r.map((c, k) =>
                k === 0 ? (
                  <th key={k} scope="row" className="py-1.5 pr-3 text-left font-normal text-ink-2">
                    {c}
                  </th>
                ) : (
                  <td key={k} className="px-2 py-1.5 text-right text-ink tabular-nums">
                    {c}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 一节分析的图表 / 表格：数字全部来自程序（shared/forms/aiReport.ts 的计算） */
export function ResultView({ r }: { r: AnalysisResult }) {
  switch (r.type) {
    case "means":
      return (
        <>
          <Chart
            title={r.title}
            data={{
              kind: r.chart,
              x: { key: "x", label: r.xLabel ?? "", type: "category" },
              series: r.series.map((s, i) => ({ key: `s${i}`, label: s.name })),
              rows: r.categories.map((c, k) => ({ x: c, ...Object.fromEntries(r.series.map((s, i) => [`s${i}`, s.cells[k]?.mean ?? null])) })),
            }}
          />
          {r.tests.map((x, i) => (
            <TestLine key={i} test={x.test} label={x.label} />
          ))}
        </>
      );
    case "group":
      return (
        <>
          <Chart
            title={r.title}
            data={{
              kind: "bar",
              x: { key: "x", label: r.byLabel, type: "category" },
              series: r.vars.map((v, i) => ({ key: `s${i}`, label: v.label })),
              rows: r.groups.map((g, k) => ({ x: g, ...Object.fromEntries(r.vars.map((v, i) => [`s${i}`, v.cells[k]?.mean ?? null])) })),
            }}
          />
          <Grid head={[r.byLabel, ...r.vars.map((v) => v.label), t("人数")]} rows={r.groups.map((g, k) => [g, ...r.vars.map((v) => num(v.cells[k]?.mean)), r.vars[0]?.cells[k]?.n ?? 0])} />
          {r.vars.map((v, i) => (
            <TestLine key={i} test={v.test} label={v.label} />
          ))}
        </>
      );
    case "crosstab": {
      return (
        <>
          <Grid
            head={[`${r.rowLabel} \\ ${r.colLabel}`, ...r.cols, t("合计")]}
            rows={r.rows.map((row, i) => {
              const sum = (r.counts[i] ?? []).reduce((a, b) => a + b, 0);
              return [row, ...(r.counts[i] ?? []).map((n) => `${n} (${formatNumber(sum ? n / sum : 0, "percent")})`), sum];
            })}
          />
          <TestLine test={r.test} />
        </>
      );
    }
    case "correlation":
      return (
        <>
          <Grid head={["", ...r.vars]} rows={r.vars.map((v, i) => [v, ...r.vars.map((_, k) => (i === k ? "—" : num(r.r[i]?.[k])))])} />
          <p className="m-0 text-micro text-ink-3">{t("相关系数 r：越接近 1 越同向变化，越接近 −1 越反向，接近 0 没有关系。")}</p>
        </>
      );
    case "distribution":
      return (
        <>
          <Chart title={r.title} data={{ kind: "bar", x: { key: "x", label: r.varLabel, type: "category" }, series: [{ key: "n", label: t("人数") }], rows: r.buckets.map((b) => ({ x: b.label, n: b.count })) }} />
          {r.stats && <p className="m-0 text-caption text-ink-2">{t("平均 {m}（95% 置信区间 {lo} – {hi}），{n} 人", { m: num(r.stats.mean), lo: num(r.stats.ciLow), hi: num(r.stats.ciHigh), n: r.stats.n })}</p>}
        </>
      );
    case "error":
      return <p className="m-0 text-caption text-err-fg">{t("这一节没算出来：{message}", { message: r.message })}</p>;
  }
}

/** AI 报告正文：摘要、逐节（图表 + 给普通人的解读 + 可展开的统计依据）、注意事项 */
export function ReportView({ report }: { report: AiReport }) {
  return (
    <article className="flex min-w-0 flex-col gap-4" data-ai-report>
      <header className="flex min-w-0 flex-col gap-1">
        <h3 className="m-0 font-serif text-title-sm font-semibold text-ink">{report.title}</h3>
        <p className="m-0 text-caption text-ink-3">{t("基于 {n} 份完成的答卷。数字由程序按原始答卷算出，AI 只写解读。", { n: report.n })}</p>
      </header>
      {report.summary.length > 0 && (
        <ul className="m-0 flex flex-col gap-1 rounded-lg border border-border-soft bg-surface-2 py-3 pr-4 pl-8 text-ui text-ink">
          {report.summary.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      )}
      {report.sections.map((s, i) => (
        <section key={i} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4">
          <h4 className="m-0 text-ui font-medium text-ink">{s.result.title}</h4>
          <ResultView r={s.result} />
          {s.insight && <p className="m-0 text-ui text-ink">{s.insight}</p>}
          {s.technical && (
            <details className="text-caption text-ink-3">
              <summary className="cursor-pointer select-none">{t("统计依据")}</summary>
              <p className="m-0 mt-1 whitespace-pre-wrap">{s.technical}</p>
            </details>
          )}
        </section>
      ))}
      {report.caveats.length > 0 && (
        <div className="rounded-lg border border-warn-border bg-warn-surface px-4 py-3">
          <p className="m-0 text-caption font-medium text-warn-fg">{t("看这份报告时注意")}</p>
          <ul className="m-0 mt-1 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
            {report.caveats.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}
