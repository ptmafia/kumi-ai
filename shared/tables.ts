/**
 * 应用的结构化数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md）：前后端共用的类型与常量。
 * 校验、规范化、变更计划在服务端（server/engine/tables/schema.ts）；这里只有纯数据与显示用的小工具。
 */

export const COLUMN_TYPES = [
  "text",
  "long_text",
  "number",
  "currency",
  "percentage",
  "date",
  "datetime",
  "boolean",
  "single_select",
  "multi_select",
  "link",
  "email",
  "user",
  "json",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

/** 数值类（槽位 n、可求和 / 平均） */
export const NUMERIC_TYPES: ReadonlySet<ColumnType> = new Set(["number", "currency", "percentage"]);
/** 不能建索引 / 唯一 / 排序 / 分组的类型 */
export const UNINDEXABLE_TYPES: ReadonlySet<ColumnType> = new Set(["long_text", "multi_select", "json"]);
/** 系统字段：每行都有、只读，可用来过滤与排序 */
export const SYSTEM_FIELDS = ["_id", "_createdAt", "_updatedAt", "_createdBy", "_updatedBy"] as const;
export type SystemField = (typeof SYSTEM_FIELDS)[number];

export type SelectOption = { value: string; label?: string; color?: string };

export type TableColumn = {
  name: string;
  title: string;
  type: ColumnType;
  description?: string;
  required?: boolean;
  default?: unknown;
  options?: SelectOption[];
  index?: boolean;
  unique?: boolean;
  maxLength?: number;
  currency?: string;
};

/** 存在 asset_tables.schema 里的列：多了停用标记与槽位 */
export type StoredColumn = TableColumn & { archived?: boolean; slot?: Slot };
export type Slot = "t1" | "t2" | "t3" | "t4" | "n1" | "n2" | "n3" | "n4" | "u1" | "u2";

export type TableScope = "user" | "shared";
export type RowPolicy = "anyone" | "creator";

/** manifest 里声明的表 */
export type TableSpec = {
  name: string;
  title: string;
  description: string;
  scope: TableScope;
  primaryKey?: string;
  rowPolicy: RowPolicy;
  columns: (TableColumn & { renamedFrom?: string })[];
  /** 组合唯一：每一项是 2–4 个列名，这几列的值合起来不能重复（单列唯一写在列上：unique: true） */
  unique?: string[][];
};

/** 存下来的表结构（当前生效的） */
export type StoredSchema = {
  v: 1;
  name: string;
  title: string;
  description: string;
  scope: TableScope;
  primaryKey?: string;
  rowPolicy: RowPolicy;
  columns: StoredColumn[];
  /** 组合唯一与它占的唯一槽位（u1 / u2，与列上的 unique 共用；存组合键的哈希） */
  uniques?: CompositeUnique[];
};

export type CompositeUnique = { columns: string[]; slot?: Slot };

/** 一张表全部的唯一约束（不含主键）：列上的 unique 是一列的，组合唯一是多列的；界面、错误提示、发布检查共用 */
export function uniqueConstraints(s: Pick<StoredSchema, "columns" | "uniques" | "primaryKey">): { columns: string[]; slot?: Slot }[] {
  const single = activeColumns(s)
    .filter((c) => c.unique && c.name !== s.primaryKey)
    .map((c) => ({ columns: [c.name], ...(c.slot ? { slot: c.slot } : {}) }));
  return [...single, ...(s.uniques ?? [])];
}

/** 返回给调用方的一行：列的值（空 = null）+ 系统字段 */
export type TableRow = Record<string, unknown> & { _id: string; _createdAt: number; _updatedAt: number; _createdBy: string; _updatedBy: string };

export type FilterOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "contains" | "in" | "empty";
export const FILTER_OPS: readonly FilterOp[] = ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "in", "empty"];
export type Where = Record<string, unknown>;
export type Sort = string | { column: string; direction?: "asc" | "desc" };
export type MetricOp = "count" | "sum" | "avg" | "min" | "max";
export type Metric = { op: MetricOp; column?: string; as?: string };
export type GroupBy = string | { column: string; bucket?: "day" | "month" | "year" };

/** 某种类型能用哪些过滤条件（界面的筛选栏、服务端校验共用） */
export function opsFor(type: ColumnType | "system_text" | "system_number"): FilterOp[] {
  switch (type) {
    case "long_text":
      return ["contains", "empty"];
    case "json":
      return ["empty"];
    case "boolean":
      return ["eq", "ne", "empty"];
    case "multi_select":
      return ["contains", "in", "empty"];
    case "single_select":
    case "user":
      return ["eq", "ne", "in", "empty"];
    case "link":
      return ["eq", "ne", "contains", "empty"];
    case "email":
      return ["eq", "ne", "contains", "in", "empty"];
    case "number":
    case "currency":
    case "percentage":
    case "date":
    case "datetime":
    case "system_number":
      return ["eq", "ne", "gt", "gte", "lt", "lte", "in", "empty"];
    default:
      return ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "in", "empty"];
  }
}

export const activeColumns = (s: Pick<StoredSchema, "columns">) => s.columns.filter((c) => !c.archived);

/** 一个值的显示文字（资产库、CSV、引用块共用；users 是 { id: 名字 }） */
export function displayValue(col: Pick<TableColumn, "type" | "options" | "currency">, v: unknown, users: Record<string, string> = {}): string {
  if (v === null || v === undefined || v === "") return "";
  const label = (x: unknown) => col.options?.find((o) => o.value === x)?.label || String(x);
  switch (col.type) {
    case "boolean":
      return v ? "✓" : "✗";
    case "percentage":
      return typeof v === "number" ? `${+(v * 100).toFixed(4)}%` : String(v);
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
