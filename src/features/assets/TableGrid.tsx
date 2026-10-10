import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlignLeft,
  ArrowDown,
  ArrowUp,
  AtSign,
  Braces,
  Calendar,
  CalendarClock,
  CircleDollarSign,
  CircleDot,
  Download,
  Filter,
  Hash,
  Link2,
  Percent,
  Plus,
  Tags,
  ToggleLeft,
  Type,
  User,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api, del, download, patch, post } from "@/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SchemaForm, focusFirstError, validateFormValues, type FormValues } from "@/components/SchemaForm";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ColumnType, FilterOp, TableColumn } from "../../../shared/tables.ts";
import {
  OP_LABEL,
  TYPE_LABEL,
  alignRight,
  exportPath,
  filterOpsOf,
  formSchemaOf,
  formValuesOf,
  formatCell,
  nextSort,
  rowFromForm,
  sortParam,
  sortable,
  whereOf,
  type Condition,
  type GridRow,
  type Person,
  type SortState,
  type TableMeta,
  uniqueSummary,
} from "./tableModel";

const TYPE_ICON: Record<ColumnType, LucideIcon> = {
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
const PAGE = 50;

type Page = { rows: GridRow[]; nextCursor: string | null; users: Record<string, string>; total: number };

/**
 * 结构化数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §6）：按列显示、点列头排序、筛选、加载更多、
 * 有编辑权限的人新增 / 编辑 / 删除行（抽屉里的表单，服务端按表结构校验）、导出 CSV。
 * 表格在自己的滚动区里（横竖都能滚），表头吸顶；窄屏横向滑动。
 */
export function TableGrid({ assetId, meta, assetName, userId }: { assetId: string; meta: TableMeta; assetName: string; userId: string }) {
  const [sort, setSort] = useState<SortState>(null);
  const [conds, setConds] = useState<Condition[]>([]);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [editing, setEditing] = useState<GridRow | "new" | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const columns = meta.columns;
  const where = useMemo(() => whereOf(conds, columns), [conds, columns]);
  const whereKey = JSON.stringify(where);

  const query = useCallback(
    (cursor?: string | null) => post<Page>(`/assets/${assetId}/table/query`, { where, ...(sort ? { sort: sortParam(sort) } : {}), limit: PAGE, ...(cursor ? { cursor } : {}) }),
    // where 用 whereKey 比较
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assetId, whereKey, sort],
  );
  const reload = useCallback(() => {
    setError("");
    query().then(setPage, (e) => setError((e as Error).message));
  }, [query]);
  useEffect(() => {
    setPage(null);
    reload();
  }, [reload]);
  useEffect(() => {
    if (columns.some((c) => c.type === "user")) api<Person[]>("/workspace/people").then(setPeople, () => setPeople([]));
  }, [columns]);

  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setLoadingMore(true);
    try {
      const more = await query(page.nextCursor);
      setPage({ rows: [...page.rows, ...more.rows], nextCursor: more.nextCursor, users: { ...page.users, ...more.users }, total: more.total });
    } catch (e) {
      toast.error(t("加载失败：{error}", { error: (e as Error).message }));
    } finally {
      setLoadingMore(false);
    }
  };

  const filtering = Object.keys(where).length > 0;
  const uniques = uniqueSummary(meta);
  const canEditRow = (r: GridRow) => meta.canEdit && (meta.scope !== "shared" || meta.rowPolicy !== "creator" || meta.canEditAll || r._createdBy === userId);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {meta.retired && (
        <Alert>
          <AlertDescription>{t("应用已不再使用这张表：数据都还在，可以查看、导出，不需要时可以删除。")}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <FilterPopover columns={columns} conds={conds} onChange={setConds} />
        {conds.map((c, i) => {
          const col = columns.find((x) => x.name === c.column);
          if (!col) return null;
          const value = c.op === "empty" ? "" : col.type === "boolean" ? (c.value === "true" ? t("是") : t("否")) : col.type === "single_select" ? col.options?.find((o) => o.value === c.value)?.label || c.value : c.value;
          return (
            <Badge key={i} variant="neutral" className="gap-1 pr-1">
              <span className="max-w-60 truncate">
                {col.title || col.name} {c.op === "empty" ? (c.value === "false" ? t("filter-op::不为空") : OP_LABEL.empty) : OP_LABEL[c.op]} {value}
              </span>
              <button type="button" className="rounded-xs p-0.5 text-ink-3 hover:bg-hover hover:text-ink" aria-label={t("去掉这个条件")} onClick={() => setConds(conds.filter((_, j) => j !== i))}>
                <X className="size-3" aria-hidden />
              </button>
            </Badge>
          );
        })}
        <span className="text-caption text-ink-3 tabular-nums" aria-live="polite">
          {page ? (filtering ? t("{n} 行符合条件", { n: page.total }) : t("共 {n} 行", { n: page.total })) : ""}
        </span>
        {uniques && (
          <span className="max-w-96 truncate text-caption text-ink-3" title={uniques} data-testid="table-unique">
            {uniques}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void download(exportPath(assetId, where, sort), `${assetName}.csv`).catch((e) => toast.error(t("导出失败：{error}", { error: (e as Error).message })))
            }
          >
            <Download aria-hidden />
            {t("导出 CSV")}
          </Button>
          {meta.canEdit && (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus aria-hidden />
              {t("新增一行")}
            </Button>
          )}
        </span>
      </div>

      {error ? (
        <p role="alert" className="m-0 text-ui text-err-fg">
          {t("数据加载失败：{error}", { error })}{" "}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={reload}>
            {t("重试")}
          </Button>
        </p>
      ) : !page ? (
        <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
      ) : !page.rows.length ? (
        filtering ? (
          <EmptyState compact className="flex-none" title={t("没有符合条件的行")} action={<Button variant="secondary" size="sm" onClick={() => setConds([])}>{t("清空筛选")}</Button>} />
        ) : (
          <EmptyState
            compact
            className="flex-none"
            title={t("还没有数据")}
            description={t("应用写入数据后会出现在这里。")}
            action={meta.canEdit ? <Button size="sm" onClick={() => setEditing("new")}>{t("新增一行")}</Button> : undefined}
          />
        )
      ) : (
        <div data-table-grid className="min-h-0 flex-1 overflow-auto rounded-lg border border-border-soft bg-surface">
          <table className="w-max min-w-full border-collapse text-ui" aria-label={meta.title}>
            <thead className="sticky top-0 z-10 bg-surface-2">
              <tr>
                {columns.map((c) => {
                  const Icon = TYPE_ICON[c.type];
                  const active = sort?.column === c.name ? sort.direction : null;
                  const head = (
                    <span className="flex items-center gap-1.5">
                      <Icon className="size-3.5 shrink-0 text-ink-4" aria-hidden />
                      <span className="truncate">{c.title || c.name}</span>
                      {active === "asc" && <ArrowUp className="size-3.5 shrink-0" aria-hidden />}
                      {active === "desc" && <ArrowDown className="size-3.5 shrink-0" aria-hidden />}
                    </span>
                  );
                  return (
                    <th
                      key={c.name}
                      scope="col"
                      aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined}
                      title={`${c.title || c.name} · ${TYPE_LABEL[c.type]}${c.description ? `\n${c.description}` : ""}`}
                      className={cn("h-9 max-w-72 border-b border-divider px-3 text-left align-middle text-caption font-medium whitespace-nowrap text-ink-3", alignRight(c.type) && "text-right")}
                    >
                      {sortable(c.type) ? (
                        <button type="button" className={cn("flex w-full items-center rounded-xs hover:text-ink focus-visible:outline-2", alignRight(c.type) && "justify-end")} onClick={() => setSort(nextSort(sort, c.name))}>
                          {head}
                        </button>
                      ) : (
                        head
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {page.rows.map((r) => (
                <tr
                  key={r._id}
                  tabIndex={0}
                  aria-label={t("打开这一行")}
                  className="cursor-pointer border-b border-divider last:border-0 hover:bg-hover/60 focus-visible:bg-hover/60 focus-visible:outline-none"
                  onClick={() => setEditing(r)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setEditing(r);
                    }
                  }}
                >
                  {columns.map((c) => (
                    <td key={c.name} className={cn("max-w-72 px-3 py-2 align-top", alignRight(c.type) && "text-right tabular-nums")}>
                      <Cell col={c} value={r[c.name]} users={page.users} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center gap-3 border-t border-divider px-3 py-2 text-caption text-ink-3">
            <span className="tabular-nums">{t("已显示 {n} / 共 {total} 行", { n: page.rows.length, total: page.total })}</span>
            {page.nextCursor && (
              <Button variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore && <Spinner aria-hidden className="size-3.5" />}
                {loadingMore ? t("加载中…") : t("加载更多")}
              </Button>
            )}
          </div>
        </div>
      )}
      {editing && (
        <RowDrawer
          assetId={assetId}
          meta={meta}
          row={editing === "new" ? null : editing}
          users={page?.users ?? {}}
          people={people}
          readOnly={editing !== "new" && !canEditRow(editing)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function Cell({ col, value, users }: { col: TableColumn; value: unknown; users: Record<string, string> }) {
  if (value === null || value === undefined || value === "") return <span className="text-ink-4">—</span>;
  const text = formatCell(col, value, users);
  if (col.type === "single_select")
    return (
      <Badge variant="neutral" className="max-w-full truncate">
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
      <a href={String(value)} target="_blank" rel="noopener noreferrer" className="block truncate text-accent-ink hover:underline" onClick={(e) => e.stopPropagation()}>
        {text}
      </a>
    );
  if (col.type === "datetime") return <span title={formatFullTime(new Date(String(value)).getTime())} className="whitespace-nowrap">{text}</span>;
  return <span className={cn("block truncate", col.type === "json" && "font-mono text-caption")}>{text}</span>;
}

// ---------------------------------------------------------------- 筛选

function FilterPopover({ columns, conds, onChange }: { columns: TableColumn[]; conds: Condition[]; onChange: (c: Condition[]) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Condition[]>(conds);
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
            const ops = filterOpsOf(col.type);
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Select value={col.name} onValueChange={(v) => set(i, { column: v, op: filterOpsOf(columns.find((c) => c.name === v)!.type)[0], value: "" })}>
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
                <Select value={ops.includes(d.op) ? (d.op === "empty" && d.value === "false" ? "not_empty" : d.op) : ops[0]} onValueChange={(v) => set(i, v === "not_empty" ? { op: "empty", value: "false" } : { op: v as FilterOp, value: v === "empty" ? "true" : d.op === "empty" ? "" : d.value })}>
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
const blank = (columns: TableColumn[]): Condition => ({ column: columns[0]?.name ?? "", op: filterOpsOf(columns[0]?.type ?? "text")[0], value: "" });

function ValueInput({ col, value, onChange }: { col: TableColumn; value: string; onChange: (v: string) => void }) {
  if (col.type === "boolean" || col.type === "single_select" || col.type === "multi_select") {
    const options = col.type === "boolean" ? [{ value: "true", label: t("是") }, { value: "false", label: t("否") }] : (col.options ?? []).map((o) => ({ value: o.value, label: o.label || o.value }));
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

// ---------------------------------------------------------------- 行的抽屉

function RowDrawer({
  assetId,
  meta,
  row,
  users,
  people,
  readOnly,
  onClose,
  onSaved,
}: {
  assetId: string;
  meta: TableMeta;
  row: GridRow | null;
  users: Record<string, string>;
  people: Person[];
  readOnly: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  // 主键不能改：编辑时不放进表单，写在说明里
  const columns = useMemo(() => (row && meta.primaryKey ? meta.columns.filter((c) => c.name !== meta.primaryKey) : meta.columns), [meta, row]);
  const pkColumn = row && meta.primaryKey ? meta.columns.find((c) => c.name === meta.primaryKey) : undefined;
  const schema = useMemo(() => formSchemaOf(columns, people, meta.primaryKey, row ? "edit" : "insert"), [columns, people, meta.primaryKey, row]);
  const initial = useMemo(() => formValuesOf(columns, row), [columns, row]);
  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const guard = useDiscardGuard({ active: dirty && !readOnly, onDiscard: onClose });
  const formId = `row-form-${assetId}`;

  const save = async () => {
    const local = validateFormValues(schema, values);
    const { row: body, errors: jsonErrors } = rowFromForm(columns, values, row);
    const all: Record<string, string> = { ...Object.fromEntries(Object.entries(local).map(([k, e]) => [k, t(e.message, e.params)])), ...jsonErrors };
    if (Object.keys(all).length) {
      setErrors(all);
      focusFirstError(document.getElementById(formId), schema, all);
      return;
    }
    setBusy("save");
    try {
      if (row) await patch(`/assets/${assetId}/table/rows/${encodeURIComponent(row._id)}`, { patch: body, expectedUpdatedAt: row._updatedAt });
      else await post(`/assets/${assetId}/table/rows`, { row: body });
      guard.release();
      toast.success(row ? t("已保存") : t("已添加"));
      onSaved();
    } catch (e) {
      const err = e as Error & { details?: { column?: string } };
      if (err.details?.column && schema.properties[err.details.column]) setErrors({ [err.details.column]: err.message });
      else toast.error(t("保存失败：{error}", { error: err.message }));
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    await del(`/assets/${assetId}/table/rows/${encodeURIComponent(row!._id)}`);
    guard.release();
    toast.success(t("已删除"));
    onSaved();
  };

  return (
    <>
      <Drawer
        open
        onClose={readOnly ? onClose : guard.requestClose}
        busy={!!busy}
        eyebrow={meta.title}
        title={row ? (readOnly ? t("查看这一行") : t("编辑这一行")) : t("新增一行")}
        description={
          row
            ? [
                pkColumn ? t("{column}：{value}", { column: pkColumn.title || pkColumn.name, value: formatCell(pkColumn, row[pkColumn.name], users) }) : "",
                t("{user} 添加于 {time}", { user: users[row._createdBy] || row._createdBy || t("应用"), time: formatFullTime(row._createdAt) }),
                // 只读的原因（设置清晰度走查 P-10）：表能改、这一行改不了，是因为这张表只让添加的人改自己的行
                readOnly && meta.canEdit && meta.rowPolicy === "creator" ? t("这张表只允许添加的人修改自己的行") : "",
              ]
                .filter(Boolean)
                .join(" · ")
            : t("按表的结构校验，必填的列要填。")
        }
        footerStart={
          row && !readOnly ? (
            <Button variant="ghost" className="text-err-fg" disabled={!!busy} onClick={() => setConfirmDelete(true)}>
              {t("删除这一行")}
            </Button>
          ) : undefined
        }
        footer={
          readOnly ? (
            <Button variant="secondary" onClick={onClose}>
              {t("关闭")}
            </Button>
          ) : (
            <>
              <Button variant="secondary" disabled={!!busy} onClick={guard.requestClose}>
                {t("取消")}
              </Button>
              <Button type="submit" form={formId} disabled={!!busy || (!!row && !dirty)}>
                {busy === "save" && <Spinner aria-hidden className="size-3.5" />}
                {busy === "save" ? t("保存中…") : row ? t("保存") : t("添加")}
              </Button>
            </>
          )
        }
      >
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (!readOnly && !busy && (!row || dirty)) void save();
          }}
        >
          <SchemaForm schema={schema} value={values} onChange={(v) => (setValues(v), setErrors({}))} errors={errors} readOnly={readOnly} autoFocus={!readOnly} idPrefix={formId} />
        </form>
      </Drawer>
      {guard.dialog}
      <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title={t("删除这一行？")} description={t("删除后不能恢复。")} confirmLabel={t("删除")} errorPrefix={t("删除失败：")} onConfirm={remove} />
    </>
  );
}
