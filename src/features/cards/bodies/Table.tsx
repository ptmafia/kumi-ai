import { Fragment, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import type { TableColumn, TableRow } from "../../../../shared/cards/types";
import { cardItems } from "../../../../shared/card-action";
import { emptyColumnKeys } from "../../../../shared/cards/resolve";
import type { BodyProps } from "./props";
import { toggleSelected } from "./props";
import { columnDigits, formatCell } from "../format";
import { useWidth } from "../useWidth";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

const MIN_COL = 100;
const MAX_COLS = 6;
const PAGE = 20;
const NUMERIC = new Set(["number", "currency", "percent"]);

/** 要显示的列：每行都空的列不显示（模型声明了却没给值，整列都是「—」；工具结果已经告诉它补上或去掉）。全都空时照常显示 */
export function shownColumns(columns: TableColumn[], rows: TableRow[]): TableColumn[] {
  const empty = new Set(emptyColumnKeys(columns, rows));
  return empty.size && empty.size < columns.length ? columns.filter((c) => !empty.has(c.key)) : columns;
}

/**
 * 放得下几列：按宽度、最多 6 列，其余收进每行的「更多」。挑列的顺序：priority（模型给用户问到的指标标 1）→ 第一列（行的名字）→
 * 数字列（数字是卡片要回答的东西，真实模型走查 8：单次互动成本、粉丝数、报价被文字列挤进「更多」）→ 其余按列顺序。显示时仍按原来的列顺序。
 */
export function visibleColumns(columns: TableColumn[], width: number, selectable: boolean): { shown: TableColumn[]; hidden: TableColumn[] } {
  const room = Math.max(1, Math.min(MAX_COLS, Math.floor((width - (selectable ? 36 : 0) - 32) / MIN_COL)));
  const bucket = (c: TableColumn, i: number) => (i === 0 ? 0 : NUMERIC.has(c.type) ? 1 : 2);
  const ranked = columns.map((c, i) => ({ c, i })).sort((a, b) => (a.c.priority ?? 2) - (b.c.priority ?? 2) || bucket(a.c, a.i) - bucket(b.c, b.i) || a.i - b.i);
  const keep = new Set(ranked.slice(0, room).map((x) => x.c.key));
  return { shown: columns.filter((c) => keep.has(c.key)), hidden: columns.filter((c) => !keep.has(c.key)) };
}

/** 没找到出处的格子：数字照常显示，旁边标一个提示（只标这几个格子，整张卡片照常显示来源） */
function Unverified() {
  return (
    <span data-unverified title={t("这个数字没有找到出处")} className="mr-1 inline-flex align-middle text-warn-fg">
      <AlertTriangle aria-hidden className="size-3" />
      <span className="sr-only">{t("这个数字没有找到出处")}</span>
    </span>
  );
}

function Cell({ v, col, digits }: { v: TableRow[string]; col: TableColumn; digits?: number }) {
  if (col.type === "link" && typeof v === "string" && /^https?:\/\//.test(v))
    return (
      <a href={v} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 break-all text-accent-ink underline-offset-2 hover:underline">
        {v}
        <ExternalLink aria-hidden className="size-3 shrink-0" />
      </a>
    );
  return <>{formatCell(v, col.type, col.unit, digits)}</>;
}

/** 表格：排序、文字筛选、行选择（none / single / multi）；列放不下时低优先级的收进「更多」；超过 20 行先显示 20 行。 */
export function TableBody({ card, state, setState, readOnly, columnsOverride, unverified }: BodyProps<"table"> & { columnsOverride?: TableColumn[] }) {
  const bad = (i: number, key: string) => !!unverified?.has(`data/rows/${i}/${key}`);
  const rows = card.data.rows;
  const columns = useMemo(() => shownColumns(columnsOverride ?? card.data.columns, rows), [columnsOverride, card.data.columns, rows]);
  // 一列数字统一小数位（12.50 / 51.65，18.9% / 16.0%）
  const digits = useMemo(() => new Map(columns.filter((c) => NUMERIC.has(c.type)).map((c) => [c.key, columnDigits(rows.map((r) => r[c.key]), c.type, c.unit)])), [columns, rows]);
  const select = readOnly ? "none" : (card.data.select ?? "none");
  const ids = useMemo(() => cardItems({ ...card, type: "table" } as typeof card).map((i) => i.id), [card]);
  const [ref, width] = useWidth<HTMLDivElement>();
  const { shown, hidden } = visibleColumns(columns, width, select !== "none");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [all, setAll] = useState(false);
  const order = useMemo(() => {
    let idx = rows.map((_, i) => i);
    const needle = q.trim().toLowerCase();
    if (needle) idx = idx.filter((i) => columns.some((c) => String(rows[i][c.key] ?? "").toLowerCase().includes(needle)));
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      const numeric = col && NUMERIC.has(col.type);
      idx.sort((a, b) => {
        const x = rows[a][sort.key];
        const y = rows[b][sort.key];
        if (x === null || x === undefined) return 1;
        if (y === null || y === undefined) return -1;
        return (numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y))) * sort.dir;
      });
    }
    return idx;
  }, [rows, columns, q, sort]);
  const visible = all ? order : order.slice(0, PAGE);
  const selected = new Set(state.selected ?? []);
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-2">
      {rows.length > 8 && <SearchInput value={q} onChange={setQ} placeholder={t("筛选这张表")} aria-label={t("筛选这张表")} />}
      <table className="w-full table-fixed border-collapse text-ui">
        <thead>
          <tr className="border-b border-divider">
            {select !== "none" && (
              <th scope="col" className="w-9 py-1.5">
                <span className="sr-only">{t("选择")}</span>
              </th>
            )}
            {shown.map((c) => {
              const numeric = NUMERIC.has(c.type);
              const dir = sort?.key === c.key ? sort.dir : null;
              return (
                <th key={c.key} scope="col" aria-sort={dir === 1 ? "ascending" : dir === -1 ? "descending" : "none"} className={cn("px-2 py-1.5 align-bottom font-medium", numeric ? "text-right" : "text-left")}>
                  <button
                    type="button"
                    onClick={() => setSort(dir === null ? { key: c.key, dir: numeric ? -1 : 1 } : dir === (numeric ? -1 : 1) ? { key: c.key, dir: numeric ? 1 : -1 } : null)}
                    className={cn("inline-flex max-w-full items-center gap-1 rounded-xs text-caption text-ink-3 outline-none hover:text-ink focus-visible:shadow-focus", numeric && "flex-row-reverse")}
                  >
                    <span className="break-words">{c.label}</span>
                    {dir === 1 ? <ArrowUp aria-hidden className="size-3 shrink-0" /> : dir === -1 ? <ArrowDown aria-hidden className="size-3 shrink-0" /> : null}
                  </button>
                </th>
              );
            })}
            {hidden.length > 0 && (
              <th scope="col" className="w-16 py-1.5">
                <span className="sr-only">{t("更多")}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {visible.map((i) => {
            const id = ids[i];
            const on = selected.has(id);
            const expanded = open.has(i);
            return (
              <Fragment key={i}>
                <tr className={cn("border-b border-divider align-top", on && "bg-selected/50")}>
                  {select !== "none" && (
                    <td className="py-1.5 pl-1">
                      <Checkbox
                        checked={on}
                        aria-label={t("选择第 {n} 行", { n: i + 1 })}
                        onCheckedChange={() => setState((s) => toggleSelected(s, id, select === "single"))}
                        className={select === "single" ? "rounded-full" : undefined}
                      />
                    </td>
                  )}
                  {shown.map((c) => (
                    <td key={c.key} className={cn("px-2 py-1.5 break-words text-ink", NUMERIC.has(c.type) && "text-right tabular-nums")}>
                      {bad(i, c.key) && <Unverified />}
                      <Cell v={rows[i][c.key]} col={c} digits={digits.get(c.key)} />
                    </td>
                  ))}
                  {hidden.length > 0 && (
                    <td className="py-1 text-right">
                      <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(i)) n.delete(i); else n.add(i); return n; })}>
                        {expanded ? <ChevronDown /> : <ChevronRight />}
                        {t("更多")}
                      </Button>
                    </td>
                  )}
                </tr>
                {expanded && (
                  <tr className="border-b border-divider bg-surface-2/60">
                    <td colSpan={shown.length + (select !== "none" ? 1 : 0) + 1} className="px-3 py-2">
                      <dl className="m-0 grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption">
                        {hidden.map((c) => (
                          <div key={c.key} className="contents">
                            <dt className="break-words text-ink-3">{c.label}</dt>
                            <dd className="m-0 break-words text-ink">
                              {bad(i, c.key) && <Unverified />}
                              <Cell v={rows[i][c.key]} col={c} digits={digits.get(c.key)} />
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {!order.length && <p className="m-0 text-caption text-ink-3">{q ? t("没有符合筛选的行") : t("没有数据")}</p>}
      {order.length > PAGE && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(!all)}>
          {all ? t("只显示前 {n} 行", { n: PAGE }) : t("显示全部 {n} 行", { n: order.length })}
        </Button>
      )}
    </div>
  );
}
