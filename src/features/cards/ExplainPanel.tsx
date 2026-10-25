import { useEffect, useState } from "react";
import { BadgeCheck, CircleDashed } from "lucide-react";
import { api, post } from "@/api";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { basisConfirmed, setBasisConfirmed, useBasisConfirmed } from "./basisState";
import type { CardSourceInfo } from "../../../shared/cards/types";
import type { ExplainRow } from "../../../shared/ontology/trust.ts";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { basisSentence, certificationText, dataText, explainBlocks, formulaText, scopeParts, shortDate, techLine } from "./explain";
import { columnDigits, formatNumber } from "./format";
import { gapText } from "./gaps";

/** 展开前只列这么多行结果，「看全部」再列其余的 */
const ROWS_SHOWN = 5;

/**
 * 卡片出处的「怎么算的」（feat/trust-explain）：每个本体指标出处一块，固定三行——口径 · 范围 · 数据（没有独立核对，不写「核对」）；
 * 下面是参与计算的结果行（按天 / 按分组，前几行，「看全部」在原地展开），最底下一行灰字放技术标识，「查看步骤」滚到那次计算。
 */
export function ExplainPanel({ id, sources, onOpenStep }: { id: string; sources: CardSourceInfo[]; onOpenStep?: (stepId: string) => void }) {
  // 每次计算一块（同一指标算了几次——不同日期、不同商品——各自成块，标题写明是哪段日期或哪件）
  const blocks = explainBlocks(sources);
  return (
    <div id={id} role="region" aria-label={t("怎么算的")} data-card-explain className="@container/explain flex flex-col gap-4 rounded-b-lg border-t border-divider bg-canvas px-4 pt-3 pb-3.5">
      {blocks.map((b) => (
        <MetricExplainView key={b.source.stepId} source={b.source} heading={b.heading} onOpenStep={onOpenStep} />
      ))}
    </div>
  );
}

function MetricExplainView({ source, heading, onOpenStep }: { source: CardSourceInfo; heading: string | null; onOpenStep?: (stepId: string) => void }) {
  const m = source.metric!;
  const e = m.explain;
  const title = m.display?.title ?? m.title;
  const data = dataText(m);
  const [allRows, setAllRows] = useState(false);
  const rows = e?.rows ?? [];
  const shown = allRows ? rows : rows.slice(0, ROWS_SHOWN);
  const more = (e?.rowCount ?? rows.length) - shown.length;
  return (
    <section aria-label={heading ?? title} data-card-explain-block className="flex min-w-0 flex-col gap-2">
      {heading && <h4 className="m-0 text-caption font-semibold break-words text-ink-2">{heading}</h4>}
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui">
        <CertificationRow metric={m} />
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
      {rows.length > 0 && <RowsTable rows={shown} parts={e?.parts} format={e?.format} currency={e?.currency} byDate={!!e?.byDate} groupLabel={e?.groupBy?.join(" · ")} valueLabel={title} />}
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

/** 能不能在这里确认默认口径（GET /ontology/answer-first 的 canConfirm；同一页只取一次） */
let canConfirmOnce: Promise<boolean> | null = null;
const canConfirmBasis = () => (canConfirmOnce ??= api<{ state: string; canConfirm?: boolean }>("/ontology/answer-first").then((s) => s.state === "default" && !!s.canConfirm, () => false));

/**
 * 「认证」一行（T 可信与可控，设计 §1.2）：已认证写谁、何时认证为团队口径；默认口径写还没确认，能发布公共本体的人可以就地确认
 * （和首页的「确认」同一个接口，确认后本页的卡片标记一起变成已认证）。没有认证信息时不显示这一行。
 */
function CertificationRow({ metric }: { metric: NonNullable<CardSourceInfo["metric"]> }) {
  const confirmedNow = useBasisConfirmed();
  const [mine, setMine] = useState<number | null>(null);
  const [can, setCan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDefault = !!metric.defaultBasis && !metric.certified && !confirmedNow && mine === null;
  useEffect(() => {
    if (!isDefault) return;
    let live = true;
    void canConfirmBasis().then((x) => live && setCan(x));
    return () => {
      live = false;
    };
  }, [isDefault]);
  // 刚在这里确认的：写「你 · 今天」；别处确认过的默认口径（没有认证人信息）：不再显示这一行
  const m = mine !== null ? { ...metric, defaultBasis: undefined, certified: { by: t("你"), at: mine } } : metric.defaultBasis && confirmedNow ? { ...metric, defaultBasis: undefined } : metric;
  const text = certificationText(m);
  if (!text) return null;
  const certified = !!m.certified;
  const Icon = certified ? BadgeCheck : CircleDashed;
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await post("/ontology/answer-first/confirm", {});
      canConfirmOnce = null;
      setMine(Date.now());
      setBasisConfirmed(true);
    } catch (e) {
      setError(t("没确认上：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <dt className="text-ink-3">{t("认证")}</dt>
      <dd data-card-certification={certified ? "certified" : "default"} className="m-0 min-w-0 break-words text-ink-2">
        <span className={cn("mr-1 inline-flex items-center gap-0.5 align-[-0.125em] whitespace-nowrap", certified ? "font-medium text-ok-fg" : "text-ink-3")}>
          <Icon aria-hidden className="size-3.5 shrink-0" />
          {certified ? t("已认证") : t("默认口径")}
        </span>
        <span>· {text}</span>
        {!certified && (
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            {can ? (
              <>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void confirm()} data-card-certify>
                  {busy ? <Spinner label={t("处理中…")} /> : <BadgeCheck aria-hidden />}
                  {t("确认为团队口径")}
                </Button>
                <span className="text-caption text-ink-3">{t("公共本体里的默认口径会一起确认")}</span>
              </>
            ) : (
              <span className="text-caption text-ink-3">{t("要能发布公共本体的人来确认")}</span>
            )}
          </span>
        )}
        {error && (
          <span role="alert" className="mt-1 block text-caption text-err-fg">
            {error}
          </span>
        )}
      </dd>
    </>
  );
}

/**
 * 参与计算的结果行：分组 · 值（比率另列分子、分母，金额带币种）。分组那一格可以换行，值那一列始终在可视区里，不横向滚动；
 * 展开区窄于 28rem 时只列分组与值。按日期分组时日期写成和「范围」一样的「10/9」。
 */
function RowsTable({ rows, parts, format, currency, byDate, groupLabel, valueLabel }: { rows: ExplainRow[]; parts?: { numerator: string; denominator: string; money?: { numerator?: true; denominator?: true } }; format?: string; currency?: string; byDate: boolean; groupLabel?: string; valueLabel: string }) {
  const cur = (r: ExplainRow) => r.currency ?? currency;
  const money = (r: ExplainRow) => (cur(r) ? `currency:${cur(r)}` : undefined);
  const unitOf = (r: ExplainRow, f?: string) => (f === "currency" ? money(r) : f === "percent" ? "percent" : undefined);
  // 同一列统一小数位（真实复测 r9 q7：上千的取整、392.51 带两位）：比率两位，其余按这一列最需要的
  const colType = format === "currency" ? "currency" : format === "percent" ? "percent" : "number";
  const valueDigits = format === "ratio" ? 2 : columnDigits(rows.map((r) => r.value), colType, rows[0] ? unitOf(rows[0], format) : undefined);
  const numDigits = columnDigits(rows.map((r) => r.numerator), parts?.money?.numerator ? "currency" : "number");
  const denDigits = columnDigits(rows.map((r) => r.denominator), parts?.money?.denominator ? "currency" : "number");
  const value = (r: ExplainRow) => formatNumber(r.value, unitOf(r, format), valueDigits === undefined ? {} : { digits: valueDigits });
  const part = (r: ExplainRow, v: number | null | undefined, isMoney?: true, d?: number) => formatNumber(v ?? null, isMoney ? money(r) : undefined, d === undefined ? {} : { digits: d });
  const label = (r: ExplainRow) => (byDate && /^\d{4}-\d{2}-\d{2}$/.test(r.label) ? shortDate(r.label) : r.label || "—");
  const ratio = !!parts && rows.some((r) => r.numerator !== undefined || r.denominator !== undefined);
  const side = "hidden px-2 py-1 text-right whitespace-nowrap tabular-nums @md/explain:table-cell";
  return (
    <div data-card-explain-rows className="rounded-md border border-border-soft bg-surface">
      <table className="w-full border-collapse text-caption">
        <thead>
          <tr className="bg-canvas text-ink-3">
            <th scope="col" className="px-2 py-1 text-left font-semibold break-words">
              {groupLabel || t("分组")}
            </th>
            <th scope="col" className="w-1/3 @md/explain:w-auto px-2 py-1 text-right font-semibold break-words">
              {valueLabel}
            </th>
            {ratio && (
              <>
                <th scope="col" className={cn(side, "font-semibold")}>
                  {parts!.numerator}
                </th>
                <th scope="col" className={cn(side, "font-semibold")}>
                  {parts!.denominator}
                </th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-divider text-ink-2">
              <td className="min-w-0 px-2 py-1 break-words">{label(r)}</td>
              <td data-row-gap={r.incomplete} className={cn("px-2 py-1 text-right whitespace-nowrap tabular-nums", r.incomplete && "text-warn-fg")}>
                {r.incomplete ? gapText(r.incomplete) : value(r)}
              </td>
              {ratio && (
                <>
                  {/* 没给数的日子：分子、分母两列也写「只取到一部分 / 没取到」，不显示成「—」（真实复测 r3 q3b） */}
                  <td className={cn(side, r.incomplete && "text-warn-fg")}>{r.incomplete && r.numerator == null ? gapText(r.incomplete) : part(r, r.numerator, parts!.money?.numerator, numDigits)}</td>
                  <td className={cn(side, r.incomplete && "text-warn-fg")}>{r.incomplete && r.denominator == null ? gapText(r.incomplete) : part(r, r.denominator, parts!.money?.denominator, denDigits)}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
