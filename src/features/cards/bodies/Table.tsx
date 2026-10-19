import { Fragment, useMemo, useState } from "react";
import { gapOfRow, gapText, useCardCellGaps, useCardGaps, type GapKind } from "../gaps";
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import { ROW_ROLE_KEY, type TableColumn, type TableRow } from "../../../../shared/cards/types";
import { cardItems } from "../../../../shared/card-action";
import { emptyColumnKeys } from "../../../../shared/cards/resolve";
import type { BodyProps } from "./props";
import { toggleSelected } from "./props";
import { formatCell, tableDigits } from "../format";
import { useWidth } from "../useWidth";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { graphemes } from "../../../../shared/text/segment.ts";
import { WIDE } from "../../../../shared/text/script.ts";

/** 模型声明的合计 / 汇总行（show_card 行里的 _role: "total"） */
const isTotalRow = (r: TableRow | undefined) => r?.[ROW_ROLE_KEY] === "total";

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
 * 行名那一列（「哪个活动」）：第一个文字列；没有文字列时第一列。名次、序号这类数字列排在它前面也不算。
 */
export function nameColumnKey(columns: readonly TableColumn[]): string | undefined {
  return (columns.find((c) => !NUMERIC.has(c.type) && c.type !== "link") ?? columns[0])?.key;
}

/** 窄屏要留的列（名称列 + 要回答的数字列）放不下时，每列最少按多宽算（数字不折行也放得下「10,953.06」） */
const TIGHT_COL = 76;

/**
 * 放得下几列：按宽度、最多 6 列，其余收进每行的「更多」。行名那一列永远留着（乔布斯评审 P1-5：390 宽下活动名被收进「更多」，
 * 只剩 ROAS、花费两列，看不出是哪个活动）；其余挑列的顺序：服务端标的要回答的数字列（focus：排名依据、两期对比的一对「前 / 后」列；
 * 真实复测 r14 P1-3：「ROAS 最差」在 390 宽下看不到 ROAS，两周对比只剩一列）→ priority（模型给用户问到的指标标 1，只决定数字列的去留）→
 * 第一列 → 数字列（数字是卡片要回答的东西，真实模型走查 8：单次互动成本、粉丝数、报价被文字列挤进「更多」）→ 其余按列顺序。
 * 名称列加要回答的列按常规宽度放不下时，按紧凑宽度（TIGHT_COL）多放几列。显示时仍按原来的列顺序。
 */
export function visibleColumns(columns: TableColumn[], width: number, selectable: boolean): { shown: TableColumn[]; hidden: TableColumn[] } {
  const avail = width - (selectable ? 36 : 0) - 32;
  const name = nameColumnKey(columns);
  const must = 1 + columns.filter((c) => c.focus && c.key !== name).length;
  const room = Math.max(1, Math.min(MAX_COLS, Math.max(Math.floor(avail / MIN_COL), Math.min(must, Math.floor(avail / TIGHT_COL)))));
  const bucket = (c: TableColumn, i: number) => (i === 0 ? 0 : NUMERIC.has(c.type) ? 1 : 2);
  const ranked = columns
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Number(b.c.key === name) - Number(a.c.key === name) || Number(!!b.c.focus) - Number(!!a.c.focus) || (a.c.priority ?? 2) - (b.c.priority ?? 2) || bucket(a.c, a.i) - bucket(b.c, b.i) || a.i - b.i);
  const keep = new Set(ranked.slice(0, room).map((x) => x.c.key));
  return { shown: columns.filter((c) => keep.has(c.key)), hidden: columns.filter((c) => !keep.has(c.key)) };
}

/** 文字的显示宽度（按字素量：泰文、越南文的组合符号不另占宽度；东亚宽字与 emoji 按 2 个半角算，和关系图同一套，审计第 155 行） */
const textWidth = (v: unknown): number => {
  let n = 0;
  for (const g of graphemes(String(v ?? ""))) n += WIDE.test(g) ? 2 : 1;
  return n;
};

/**
 * 各列占多宽（百分比）：按表头与内容的长短分（复测 P2：活动名一列和「名次」一样宽，一个名字折 3–4 行，ROAS 列却很宽）。
 * 每列取表头与前 50 行里第二长的格子（去掉一个特别长的），限制在 4–32 个半角字之间；数字列的表头按最多 8 个半角字算（可以折行）。纯函数。
 */
export function columnNeeds(columns: TableColumn[], rows: TableRow[]): number[] {
  const sample = rows.slice(0, 50);
  const all = tableDigits(columns, rows, (t) => NUMERIC.has(t));
  return columns.map((c) => {
    // 按显示出来的样子量（0.633702 显示成 0.63、137.2 显示成 ¥137.20）
    const digits = all.get(c.key);
    const cells = sample.map((r) => textWidth(NUMERIC.has(c.type) ? formatCell(r[c.key], c.type, c.unit, digits) : r[c.key])).sort((a, b) => b - a);
    const body = cells[1] ?? cells[0] ?? 0;
    const head = textWidth(c.label);
    // 数字列的表头可以折行（「ROAS（平台口径）」），按 8 个半角字算；数字本身不折
    return Math.max(4, Math.min(32, NUMERIC.has(c.type) ? Math.max(Math.min(head, 8), Math.min(body, 14)) : Math.max(head, body)));
  });
}

/** 一个半角字大约多宽（px，text-ui 13–14px）与单元格左右内边距（px-2） */
const HALF_PX = 7.5;
const CELL_PAD = 16;
/** 短列（状态、渠道这类，不超过 8 个半角字）：不换行，至少留出整段文字的宽度 */
export const SHORT_COL = 8;

/**
 * width（表格可用宽度，px）给了时：每列至少留出 min(内容, 8 个半角字) 的宽度，其余按比例分（演示走查：长商品名一列占满，
 * 「状态」列只剩一个字宽，「在售」竖着折成两行）。没量到宽度（服务端渲染）时只按比例分。
 */
export function columnWidths(columns: TableColumn[], rows: TableRow[], width = 0): number[] {
  const need = columnNeeds(columns, rows);
  const total = need.reduce((a, b) => a + b, 0) || 1;
  const pct = (px: number[]) => {
    const sum = px.reduce((a, b) => a + b, 0) || 1;
    return px.map((p) => Math.round((p / sum) * 1000) / 10);
  };
  if (!(width > 0)) return pct(need);
  const min = need.map((n) => Math.min(n, SHORT_COL) * HALF_PX + CELL_PAD);
  const minSum = min.reduce((a, b) => a + b, 0);
  if (minSum >= width) return pct(min);
  let px = need.map((n, i) => Math.max(min[i], (n / total) * width));
  const over = px.reduce((a, b) => a + b, 0) - width;
  if (over > 0) {
    const flex = px.map((p, i) => p - min[i]);
    const room = flex.reduce((a, b) => a + b, 0) || 1;
    px = px.map((p, i) => p - (flex[i] / room) * over);
  }
  return pct(px);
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

function Cell({ v, col, digits, gap }: { v: TableRow[string]; col: TableColumn; digits?: number; /** 这一行落在没取全、没给数的日子上 */ gap?: GapKind }) {
  if (gap && (v === null || v === undefined) && (col.type === "number" || col.type === "currency" || col.type === "percent")) return <span data-cell-gap={gap} className="text-warn-fg">{gapText(gap)}</span>;
  if (col.type === "link" && typeof v === "string" && /^https?:\/\//.test(v))
    return (
      <a href={v} target="_blank" rel="noopener noreferrer" className="relative hit-area inline-flex max-w-full items-center gap-1 break-all text-accent-ink underline-offset-2 hover:underline">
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
  const gaps = useCardGaps();
  const cellGaps = useCardCellGaps();
  const gapOf = (i: number, key: string) => cellGaps[`data/rows/${i}/${key}`] ?? gapOfRow(rows[i], gaps);
  const columns = useMemo(() => shownColumns(columnsOverride ?? card.data.columns, rows), [columnsOverride, card.data.columns, rows]);
  // 一列数字统一小数位（12.50 / 51.65，18.9% / 16.0%）
  const digits = useMemo(() => tableDigits(columns, rows, (t) => NUMERIC.has(t)), [columns, rows]);
  const select = readOnly ? "none" : (card.data.select ?? "none");
  const ids = useMemo(() => cardItems({ ...card, type: "table" } as typeof card).map((i) => i.id), [card]);
  const [ref, width] = useWidth<HTMLDivElement>();
  const { shown, hidden } = visibleColumns(columns, width, select !== "none");
  // 可用宽度：去掉选择列（w-9）与「更多」列（w-16）
  const avail = width - (select !== "none" ? 36 : 0) - (hidden.length ? 64 : 0);
  const widths = useMemo(() => columnWidths(shown, rows, avail), [shown, rows, avail]);
  // 短的文字列（状态、渠道）不换行；数字列照旧可以折（金额带单位、没找到出处时前面还有提示图标，不换行会被裁掉）
  const short = useMemo(() => new Set(columnNeeds(shown, rows).flatMap((n, k) => (n <= SHORT_COL && shown[k].type !== "link" && !NUMERIC.has(shown[k].type) ? [shown[k].key] : []))), [shown, rows]);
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
      // 声明为合计的行（_role: "total"）排序后仍在最后
      idx = [...idx.filter((i) => !isTotalRow(rows[i])), ...idx.filter((i) => isTotalRow(rows[i]))];
    }
    return idx;
  }, [rows, columns, q, sort]);
  const visible = all ? order : order.slice(0, PAGE);
  const selected = new Set(state.selected ?? []);
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-2">
      {rows.length > 8 && <SearchInput value={q} onChange={setQ} placeholder={t("筛选这张表")} aria-label={t("筛选这张表")} />}
      <table className="w-full table-fixed border-collapse text-ui">
        <colgroup>
          {select !== "none" && <col className="w-9" />}
          {shown.map((c, k) => (
            <col key={c.key} style={{ width: `${widths[k]}%` }} />
          ))}
          {hidden.length > 0 && <col className="w-16" />}
        </colgroup>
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
                    className={cn("relative hit-area inline-flex max-w-full items-center gap-1 rounded-xs text-caption text-ink-3 outline-none hover:text-ink focus-visible:shadow-focus", numeric && "flex-row-reverse")}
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
                <tr className={cn("border-b border-divider align-top", on && "bg-selected/50", isTotalRow(rows[i]) && "font-medium")}>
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
                    <td key={c.key} className={cn("px-2 py-1.5 break-words text-ink", NUMERIC.has(c.type) && "text-right tabular-nums", short.has(c.key) && "whitespace-nowrap")}>
                      {bad(i, c.key) && <Unverified />}
                      <Cell v={rows[i][c.key]} col={c} digits={digits.get(c.key)} gap={gapOf(i, c.key)} />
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
                              <Cell v={rows[i][c.key]} col={c} digits={digits.get(c.key)} gap={gapOf(i, c.key)} />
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
