/**
 * 资产库的数据表视图（docs/superpowers/specs/2026-10-09-app-tables-design.md §6）的纯函数：
 * 列 → 编辑表单的 schema、行 ↔ 表单值、筛选条件 → where、排序切换、单元格的显示文字。组件见 TableGrid.tsx。
 */
import type { FormField, FormSchema, FormValues } from "../../../shared/schema-form.ts";
import { NUMERIC_TYPES, opsFor, type ColumnType, type FilterOp, type TableColumn } from "../../../shared/tables.ts";
import { localeTag, t } from "@/lib/i18n";

export type TableMeta = {
  kind: "table";
  appRef: string;
  name: string;
  title: string;
  description: string;
  scope: "user" | "shared";
  primaryKey: string | null;
  rowPolicy: "anyone" | "creator";
  columns: TableColumn[];
  /** 组合唯一（单列唯一在列上：unique: true） */
  unique?: string[][];
  rows: number;
  maxRows: number;
  retired: boolean;
  canEdit: boolean;
  canEditAll: boolean;
};
/**
 * 这张表哪些值不能重复（表头工具栏里的一行说明）：主键、列上的 unique、组合唯一，
 * 每组写成「列」或「列 + 列」；没有约束时是 null。
 */
export function uniqueSummary(meta: Pick<TableMeta, "columns" | "primaryKey" | "unique">): string | null {
  const title = (n: string) => meta.columns.find((c) => c.name === n)?.title || n;
  const groups = [
    ...(meta.primaryKey ? [[meta.primaryKey]] : []),
    ...meta.columns.filter((c) => c.unique && c.name !== meta.primaryKey).map((c) => [c.name]),
    ...(meta.unique ?? []),
  ];
  if (!groups.length) return null;
  return t("不能重复：{rules}", { rules: groups.map((g) => g.map((n) => `「${title(n)}」`).join(" + ")).join("、") });
}

export type GridRow = Record<string, unknown> & { _id: string; _createdAt: number; _updatedAt: number; _createdBy: string; _updatedBy: string };
export type Person = { id: string; name: string; email: string };

/** 一条筛选条件（界面里的一行） */
export type Condition = { column: string; op: FilterOp; value: string };
export type SortState = { column: string; direction: "asc" | "desc" } | null;

export const OP_LABEL: Record<FilterOp, string> = {
  eq: t("filter-op::等于"),
  ne: t("filter-op::不等于"),
  gt: t("filter-op::大于"),
  gte: t("filter-op::大于等于"),
  lt: t("filter-op::小于"),
  lte: t("filter-op::小于等于"),
  contains: t("filter-op::包含"),
  in: t("filter-op::是其中之一"),
  empty: t("filter-op::为空"),
};

export const TYPE_LABEL: Record<ColumnType, string> = {
  text: t("column-type::文本"),
  long_text: t("column-type::长文本"),
  number: t("column-type::数字"),
  currency: t("column-type::金额"),
  percentage: t("column-type::百分比"),
  date: t("column-type::日期"),
  datetime: t("column-type::日期时间"),
  boolean: t("column-type::是 / 否"),
  single_select: t("column-type::单选"),
  multi_select: t("column-type::多选"),
  link: t("column-type::链接"),
  email: t("column-type::邮箱"),
  user: t("column-type::成员"),
  json: t("column-type::JSON"),
};

/** 筛选栏里能用的条件（界面上不给 in：多个值用「包含」或多加一行） */
export const filterOpsOf = (type: ColumnType): FilterOp[] => opsFor(type).filter((o) => o !== "in");
export const sortable = (type: ColumnType) => type !== "long_text" && type !== "multi_select" && type !== "json";

/** 筛选条件 → 接口的 where（同一列多个条件合并成一个对象）；值不完整的条件跳过 */
export function whereOf(conds: Condition[], columns: TableColumn[]): Record<string, unknown> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const c of conds) {
    const col = columns.find((x) => x.name === c.column);
    if (!col) continue;
    let v: unknown;
    if (c.op === "empty") v = c.value !== "false";
    else if (c.value.trim() === "") continue;
    else if (NUMERIC_TYPES.has(col.type)) {
      const n = Number(c.value.replace(/,/g, ""));
      if (!Number.isFinite(n)) continue;
      v = col.type === "percentage" ? n / 100 : n;
    } else if (col.type === "boolean") v = c.value === "true";
    else if (col.type === "datetime") {
      const d = new Date(c.value);
      if (Number.isNaN(d.getTime())) continue;
      v = d.toISOString();
    } else v = c.value.trim();
    (out[col.name] ??= {})[c.op] = v;
  }
  return out;
}

/** 点列头：升序 → 降序 → 不排序（回到默认的创建顺序） */
export function nextSort(cur: SortState, column: string): SortState {
  if (!cur || cur.column !== column) return { column, direction: "asc" };
  if (cur.direction === "asc") return { column, direction: "desc" };
  return null;
}
export const sortParam = (s: SortState): string | undefined => (s ? (s.direction === "desc" ? `-${s.column}` : s.column) : undefined);

// ---------------------------------------------------------------- 显示

const nf = () => new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 6 });
export function formatCell(col: TableColumn, v: unknown, users: Record<string, string> = {}): string {
  if (v === null || v === undefined || v === "") return "";
  const label = (x: unknown) => col.options?.find((o) => o.value === x)?.label || String(x);
  switch (col.type) {
    case "number":
      return typeof v === "number" ? nf().format(v) : String(v);
    case "currency":
      try {
        return typeof v === "number" ? new Intl.NumberFormat(localeTag(), { style: "currency", currency: col.currency || "CNY" }).format(v) : String(v);
      } catch {
        return String(v);
      }
    case "percentage":
      return typeof v === "number" ? new Intl.NumberFormat(localeTag(), { style: "percent", maximumFractionDigits: 4 }).format(v) : String(v);
    case "datetime": {
      const d = new Date(String(v));
      return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString(localeTag(), { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    }
    case "boolean":
      return v ? t("是") : t("否");
    case "single_select":
      return label(v);
    case "multi_select":
      return Array.isArray(v) ? v.map(label).join(", ") : String(v);
    case "user":
      return users[String(v)] || String(v);
    case "json":
      return JSON.stringify(v);
    default:
      return String(v);
  }
}
export const alignRight = (type: ColumnType) => NUMERIC_TYPES.has(type);

// ---------------------------------------------------------------- 编辑表单

/** ISO 时间 → datetime-local 输入框的本地时间（YYYY-MM-DDTHH:mm） */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 列 → 编辑表单的字段（与 SchemaForm 的子集对应；user 列的选项是空间成员） */
export function formSchemaOf(columns: TableColumn[], people: Person[], primaryKey: string | null, mode: "insert" | "edit"): FormSchema {
  const properties: Record<string, FormField> = {};
  const required: string[] = [];
  for (const c of columns) {
    const base = { title: c.title || c.name, ...(c.description ? { description: c.description } : {}) };
    let f: FormField;
    switch (c.type) {
      case "number":
        f = { type: "number", ...base };
        break;
      case "currency":
        f = { type: "number", ...base, "x-kumi-unit": `currency:${c.currency || "CNY"}` };
        break;
      case "percentage":
        f = { type: "number", ...base, "x-kumi-unit": "percent" };
        break;
      case "boolean":
        f = { type: "boolean", ...base };
        break;
      case "date":
        f = { type: "string", ...base, format: "date" };
        break;
      case "datetime":
        f = { type: "string", ...base, format: "date-time" };
        break;
      case "email":
        f = { type: "string", ...base, format: "email" };
        break;
      case "link":
        f = { type: "string", ...base, format: "uri" };
        break;
      case "single_select":
        f = { type: "string", ...base, oneOf: (c.options ?? []).map((o) => ({ const: o.value, ...(o.label ? { title: o.label } : {}) })) };
        break;
      case "multi_select":
        f = { type: "array", ...base, items: { type: "string", oneOf: (c.options ?? []).map((o) => ({ const: o.value, ...(o.label ? { title: o.label } : {}) })) }, uniqueItems: true };
        break;
      case "user":
        f = { type: "string", ...base, oneOf: people.map((p) => ({ const: p.id, title: p.name || p.email })) };
        break;
      case "long_text":
      case "json":
        f = { type: "string", ...base, "x-kumi-widget": "textarea", ...(c.type === "json" ? { description: c.description || t("JSON，例如 {\"a\": 1}") } : {}) };
        break;
      default:
        f = { type: "string", ...base, ...(c.maxLength ? { maxLength: c.maxLength } : {}) };
    }
    properties[c.name] = f;
    if (c.required && !(c.name === primaryKey && mode === "edit") && c.type !== "boolean") required.push(c.name);
  }
  return { type: "object", properties, required, "x-kumi-order": columns.map((c) => c.name) };
}

/** 一行 → 表单值（百分比按 % 显示，时间换成本地，JSON 写成文字） */
export function formValuesOf(columns: TableColumn[], row: Partial<GridRow> | null): FormValues {
  const out: FormValues = {};
  for (const c of columns) {
    const v = row ? row[c.name] : c.default;
    if (v === null || v === undefined || v === "$me" || v === "$now" || v === "$today") continue;
    if (c.type === "percentage" && typeof v === "number") out[c.name] = +(v * 100).toFixed(6);
    else if (c.type === "datetime") out[c.name] = toLocalInput(String(v));
    else if (c.type === "json") out[c.name] = JSON.stringify(v, null, 2);
    else if (c.type === "multi_select") out[c.name] = Array.isArray(v) ? (v as string[]) : [];
    else out[c.name] = v as FormValues[string];
  }
  return out;
}

/**
 * 表单值 → 接口的行（新增：全部非空的列）或 patch（编辑：只放改了的列，清空的写 null）。
 * JSON 解析失败时返回该列的错误。
 */
export function rowFromForm(columns: TableColumn[], values: FormValues, before: Partial<GridRow> | null): { row: Record<string, unknown>; errors: Record<string, string> } {
  const row: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const initial = formValuesOf(columns, before);
  for (const c of columns) {
    const v = values[c.name];
    if (before && JSON.stringify(v ?? null) === JSON.stringify(initial[c.name] ?? null)) continue;
    const empty = v === undefined || v === "" || (Array.isArray(v) && !v.length);
    if (empty) {
      if (before) row[c.name] = null;
      continue;
    }
    if (c.type === "percentage") row[c.name] = typeof v === "number" ? v / 100 : Number(String(v).replace(/,/g, "")) / 100;
    else if (NUMERIC_TYPES.has(c.type)) row[c.name] = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
    else if (c.type === "datetime") {
      const d = new Date(String(v));
      row[c.name] = Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
    } else if (c.type === "json") {
      try {
        row[c.name] = JSON.parse(String(v));
      } catch {
        errors[c.name] = t("不是合法的 JSON");
      }
    } else row[c.name] = v;
  }
  return { row, errors };
}

/** 导出 CSV 的地址（带当前筛选与排序） */
export function exportPath(assetId: string, where: Record<string, unknown>, sort: SortState): string {
  const q = JSON.stringify({ ...(Object.keys(where).length ? { where } : {}), ...(sort ? { sort: sortParam(sort) } : {}) });
  return `/assets/${assetId}/table/export.csv?q=${encodeURIComponent(q)}`;
}
