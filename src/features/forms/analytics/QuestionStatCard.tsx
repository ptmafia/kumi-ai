import type { ChoiceSummary, MatrixSummary, NpsSummary, NumericSummary, QuestionStat, TextAnswer, TextSummary } from "../../../../shared/forms/api.ts";
import { formatNumber } from "@/features/cards/format";
import { formatFullTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { Panel, pct } from "./Overview";

/** 一条横向分布条（单系列，数据色 1） */
function Bar({ label, count, ratio }: { label: string; count: number; ratio: number }) {
  return (
    <li className="grid min-w-0 grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] items-center gap-3">
      <span className="truncate text-caption text-ink-2" title={label}>
        {label}
      </span>
      <span className="h-2.5 min-w-0 overflow-hidden rounded-xs bg-surface-2">
        <span className="block h-full rounded-xs bg-data-1" style={{ width: `${Math.max(ratio * 100, count ? 1.5 : 0)}%` }} />
      </span>
      <span className="w-24 text-right text-caption text-ink tabular-nums">
        {formatNumber(count)} <span className="text-ink-3">{formatNumber(ratio, "percent")}</span>
      </span>
    </li>
  );
}

function Recent({ items }: { items: TextAnswer[] }) {
  if (!items.length) return null;
  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-divider rounded-md border border-border-soft p-0">
      {items.map((a) => (
        <li key={a.responseId} className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
          <span className="text-ui break-words whitespace-pre-wrap text-ink">{a.text}</span>
          <span className="text-micro text-ink-3">
            {formatFullTime(a.submittedAt)}
            {a.nps !== null && ` · NPS ${a.nps}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Keywords({ list, onSearch }: { list: Array<{ word: string; count: number }>; onSearch: (q: string) => void }) {
  if (!list.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5" aria-label={t("高频词")}>
      {list.slice(0, 16).map((k) => (
        <button
          key={k.word}
          type="button"
          onClick={() => onSearch(k.word)}
          className="relative hit-area inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-caption text-ink-2 outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus"
          title={t("搜索含「{word}」的答卷", { word: k.word })}
        >
          {k.word}
          <span className="text-ink-3 tabular-nums">{k.count}</span>
        </button>
      ))}
    </div>
  );
}

function ChoiceBody({ d, answered, onSearch }: { d: ChoiceSummary; answered: number; onSearch: (q: string) => void }) {
  return (
    <>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {d.options.map((o) => (
          <Bar key={o.value} label={o.label} count={o.count} ratio={o.pct} />
        ))}
      </ul>
      {d.multiple && <p className="m-0 text-micro text-ink-3">{t("多选：百分比按作答人数算，加起来会超过 100%（{n} 人作答）", { n: answered })}</p>}
      {d.other && d.other.filled > 0 && (
        <div className="flex flex-col gap-2 border-t border-divider pt-2">
          <p className="m-0 text-caption text-ink-2">{t("「{label}」里写的内容（{n} 份）", { label: d.other.label, n: d.other.filled })}</p>
          <Keywords list={d.other.keywords} onSearch={onSearch} />
          <Recent items={d.other.recent} />
        </div>
      )}
    </>
  );
}

function NpsBody({ d }: { d: NpsSummary }) {
  const total = d.dist.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...d.dist);
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-serif text-title-sm font-semibold text-ink tabular-nums">{d.score === null ? "—" : Math.round(d.score)}</span>
        <span className="text-caption text-ink-3">
          {t("推荐 {p}（{pp}）· 中立 {m} · 贬损 {d}（{dp}）", { p: d.promoters, pp: formatNumber(pct(d.promoters, total), "percent"), m: d.passives, d: d.detractors, dp: formatNumber(pct(d.detractors, total), "percent") })}
        </span>
      </div>
      <div className="grid grid-cols-11 items-end gap-1" role="img" aria-label={t("0 到 10 分的分布：{list}", { list: d.dist.map((n, i) => `${i}: ${n}`).join(", ") })}>
        {d.dist.map((n, i) => (
          <div key={i} className="flex min-w-0 flex-col items-center gap-1">
            <span className="text-micro text-ink-3 tabular-nums">{n || ""}</span>
            <span className={cn("w-full rounded-t-xs", i <= 6 ? "bg-err-fg" : i <= 8 ? "bg-border-strong" : "bg-ok-mark")} style={{ height: `${Math.max(2, (n / max) * 72)}px` }} />
            <span className="text-micro text-ink-2 tabular-nums">{i}</span>
          </div>
        ))}
      </div>
      <p className="m-0 text-micro text-ink-3">{t("0–6 分是贬损者，7–8 分中立，9–10 分推荐者；NPS = 推荐者占比 − 贬损者占比。")}</p>
    </>
  );
}

function NumericBody({ d }: { d: NumericSummary }) {
  const total = d.dist.reduce((a, b) => a + b.count, 0);
  return (
    <>
      <dl className="m-0 grid grid-cols-4 gap-2">
        {[
          [t("平均"), d.avg],
          [t("中位数"), d.median],
          [t("最小"), d.min],
          [t("最大"), d.max],
        ].map(([k, v]) => (
          <div key={k as string} className="flex min-w-0 flex-col">
            <dt className="text-micro text-ink-3">{k}</dt>
            <dd className="m-0 text-ui text-ink tabular-nums">{formatNumber(v as number | null, undefined, { digits: typeof v === "number" && !Number.isInteger(v) ? 1 : 0 })}</dd>
          </div>
        ))}
      </dl>
      {d.dist.length > 0 && d.dist.length <= 24 && (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {d.dist.map((x) => (
            <Bar key={x.value} label={String(x.value)} count={x.count} ratio={pct(x.count, total)} />
          ))}
        </ul>
      )}
    </>
  );
}

function MatrixBody({ d }: { d: MatrixSummary }) {
  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full border-collapse text-caption">
        <thead>
          <tr className="text-ink-3">
            <th className="py-1 pr-3 text-left font-normal" />
            {d.columns.map((c) => (
              <th key={c.value} className="px-2 py-1 text-right font-normal">
                {c.label}
              </th>
            ))}
            <th className="py-1 pl-3 text-right font-normal">{t("平均")}</th>
          </tr>
        </thead>
        <tbody>
          {d.rows.map((r) => (
            <tr key={r.value} className="border-t border-divider">
              <th scope="row" className="py-1.5 pr-3 text-left font-normal text-ink-2">
                {r.label}
              </th>
              {r.counts.map((n, i) => (
                <td key={i} className="px-2 py-1.5 text-right text-ink tabular-nums">
                  {n}
                  <span className="ml-1 text-ink-3">{formatNumber(pct(n, r.answered), "percent")}</span>
                </td>
              ))}
              <td className="py-1.5 pl-3 text-right font-medium text-ink tabular-nums">{r.avg === null ? "—" : r.avg.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TextBody({ d, onSearch }: { d: TextSummary; onSearch: (q: string) => void }) {
  return (
    <>
      <Keywords list={d.keywords} onSearch={onSearch} />
      {d.recent.length ? <Recent items={d.recent} /> : <p className="m-0 text-caption text-ink-3">{t("还没有人填这道题。")}</p>}
    </>
  );
}

/** 逐题统计的一张卡：题号、题目、作答 / 跳过；按题型画分布（数字全由服务端按原始答卷算好） */
export function QuestionStatCard({ q, no, onSearch }: { q: QuestionStat; no: number | null; onSearch: (q: string) => void }) {
  const d = q.data;
  return (
    <Panel
      title={
        <span className="flex min-w-0 items-baseline gap-2">
          {no !== null && <span className="shrink-0 text-ink-3 tabular-nums">Q{no}</span>}
          <span className="min-w-0 break-words">{q.title || q.key}</span>
          {q.deleted && <span className="shrink-0 rounded-full bg-surface-2 px-2 text-micro font-normal text-ink-3">{t("已删除")}</span>}
        </span>
      }
      aside={<span className="shrink-0 text-micro text-ink-3 tabular-nums">{t("{a} 人作答 · {s} 人跳过", { a: q.answered, s: q.skipped })}</span>}
    >
      <div data-question-stat={q.key} className="flex min-w-0 flex-col gap-3">
        {d.kind === "choice" && <ChoiceBody d={d} answered={q.answered} onSearch={onSearch} />}
        {d.kind === "nps" && <NpsBody d={d} />}
        {d.kind === "numeric" && <NumericBody d={d} />}
        {d.kind === "matrix" && <MatrixBody d={d} />}
        {d.kind === "text" && <TextBody d={d} onSearch={onSearch} />}
        {d.kind === "consent" && <p className="m-0 text-ui text-ink">{t("{n} 人同意（占作答的 {p}）", { n: d.accepted, p: formatNumber(pct(d.accepted, q.answered), "percent") })}</p>}
      </div>
    </Panel>
  );
}
