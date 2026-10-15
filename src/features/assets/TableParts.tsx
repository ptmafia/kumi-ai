/**
 * 数据表视图的零件（从 TableGrid 拆出，本体的对象表格也用，计划 M1-10）：列类型图标、单元格显示、筛选弹层。
 * 只依赖列定义（TableColumn）与 tableModel 的纯函数，不依赖数据表接口。
 */
import { useEffect, useState } from "react";
import { AlignLeft, AtSign, Braces, Calendar, CalendarClock, CircleDollarSign, CircleDot, Filter, Hash, Link2, Percent, Plus, Tags, ToggleLeft, Type, User, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ColumnType, FilterOp, TableColumn } from "../../../shared/tables.ts";
import { OP_LABEL, filterOpsOf, formatCell, type Condition } from "./tableModel";

export const TYPE_ICON: Record<ColumnType, LucideIcon> = {
  text: Type,
  long_text: AlignLeft,
  number: Hash,
  currency: CircleDollarSign,
  percentage: Percent,
  date: Calendar,
  datetime: CalendarClock,
  boolean: ToggleLeft,
  single_select: CircleDot,
  multi_select: Tags,
  link: Link2,
  email: AtSign,
  user: User,
  json: Braces,
};

export function Cell({ col, value, users }: { col: TableColumn; value: unknown; users: Record<string, string> }) {
  if (value === null || value === undefined || value === "") return <span className="text-ink-4">—</span>;
  const text = formatCell(col, value, users);
  if (col.type === "single_select")
    return (
      <Badge variant="neutral" className="max-w-full truncate" title={text}>
        {text}
      </Badge>
    );
  if (col.type === "multi_select" && Array.isArray(value))
    return (
      <span className="flex flex-wrap gap-1">
        {value.map((v) => (
          <Badge key={String(v)} variant="neutral" className="max-w-full truncate">
            {col.options?.find((o) => o.value === v)?.label || String(v)}
          </Badge>
        ))}
      </span>
    );
  if (col.type === "link")
    return (
      <a href={String(value)} target="_blank" rel="noopener noreferrer" title={text} className="relative hit-area flex min-w-0 text-accent-ink hover:underline" onClick={(e) => e.stopPropagation()}>
        <span className="min-w-0 truncate">{text}</span>
      </a>
    );
  if (col.type === "datetime")
    return (
      <span title={formatFullTime(new Date(String(value)).getTime())} className="whitespace-nowrap">
        {text}
      </span>
    );
  // 截断时悬停看全文（门槛 M03）
  return <span title={text} className={cn("block truncate", col.type === "json" && "font-mono text-caption")}>{text}</span>;
}

// ---------------------------------------------------------------- 筛选

/** opsOf：某一列能用的条件（不传按列类型；本体的个人信息属性只给「等于 / 为空」） */
export function FilterPopover({ columns, conds, onChange, opsOf }: { columns: TableColumn[]; conds: Condition[]; onChange: (c: Condition[]) => void; opsOf?: (col: TableColumn) => FilterOp[] }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Condition[]>(conds);
  const opsFor = (col: TableColumn) => (opsOf ? opsOf(col) : filterOpsOf(col.type));
  const blank = (cols: TableColumn[]): Condition => ({ column: cols[0]?.name ?? "", op: cols[0] ? opsFor(cols[0])[0] : filterOpsOf("text")[0], value: "" });
  useEffect(() => {
    if (open) setDraft(conds.length ? conds : [blank(columns)]);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, c: Partial<Condition>) => setDraft(draft.map((x, j) => (j === i ? { ...x, ...c } : x)));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm">
          <Filter aria-hidden />
          {conds.length ? t("筛选 · {n}", { n: conds.length }) : t("筛选")}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(560px,calc(100vw-24px))]">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onChange(draft.filter((d) => d.op === "empty" || d.value.trim() !== ""));
            setOpen(false);
          }}
        >
          <p className="m-0 text-caption text-ink-3">{t("同时满足以下所有条件")}</p>
          {draft.map((d, i) => {
            const col = columns.find((c) => c.name === d.column) ?? columns[0];
            const ops = opsFor(col);
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Select
                  value={col.name}
                  onValueChange={(v) =>
                    set(i, {
                      column: v,
                      op: opsFor(columns.find((c) => c.name === v)!)[0],
                      value: "",
                    })
                  }
                >
                  <SelectTrigger size="sm" className="w-36" aria-label={t("列")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {columns.map((c) => (
                      <SelectItem key={c.name} value={c.name}>
                        {c.title || c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={ops.includes(d.op) ? (d.op === "empty" && d.value === "false" ? "not_empty" : d.op) : ops[0]}
                  onValueChange={(v) =>
                    set(
                      i,
                      v === "not_empty"
                        ? { op: "empty", value: "false" }
                        : {
                            op: v as FilterOp,
                            value: v === "empty" ? "true" : d.op === "empty" ? "" : d.value,
                          },
                    )
                  }
                >
                  <SelectTrigger size="sm" className="w-32" aria-label={t("条件")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ops.map((o) => (
                      <SelectItem key={o} value={o}>
                        {OP_LABEL[o]}
                      </SelectItem>
                    ))}
                    {ops.includes("empty") && <SelectItem value="not_empty">{t("filter-op::不为空")}</SelectItem>}
                  </SelectContent>
                </Select>
                {d.op !== "empty" && <ValueInput col={col} value={d.value} onChange={(value) => set(i, { value })} />}
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("去掉这个条件")} onClick={() => setDraft(draft.filter((_, j) => j !== i))}>
                  <X aria-hidden />
                </Button>
              </div>
            );
          })}
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setDraft([...draft, blank(columns)])}>
              <Plus aria-hidden />
              {t("添加条件")}
            </Button>
            <span className="ml-auto flex gap-2">
              {conds.length > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onChange([]);
                    setOpen(false);
                  }}
                >
                  {t("清空筛选")}
                </Button>
              )}
              <Button type="submit" size="sm">
                {t("应用")}
              </Button>
            </span>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function ValueInput({ col, value, onChange }: { col: TableColumn; value: string; onChange: (v: string) => void }) {
  if (col.type === "boolean" || col.type === "single_select" || col.type === "multi_select") {
    const options =
      col.type === "boolean"
        ? [
            { value: "true", label: t("是") },
            { value: "false", label: t("否") },
          ]
        : (col.options ?? []).map((o) => ({
            value: o.value,
            label: o.label || o.value,
          }));
    return (
      <Select value={value || undefined} onValueChange={onChange}>
        <SelectTrigger size="sm" className="w-40" aria-label={t("值")}>
          <SelectValue placeholder={t("选择…")} />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  const type = col.type === "date" ? "date" : col.type === "datetime" ? "datetime-local" : col.type === "number" || col.type === "currency" || col.type === "percentage" ? "number" : "text";
  return <Input className="h-8 w-40" type={type} aria-label={t("值")} value={value} placeholder={col.type === "percentage" ? "%" : undefined} onChange={(e) => onChange(e.target.value)} />;
}
