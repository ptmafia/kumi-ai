// 数据表的查询（docs/superpowers/specs/2026-10-09-app-tables-design.md §3.2、§3.3、§4.1）：where / sort / 游标 / count / 聚合 → 两种数据库的 SQL。
// 索引列走槽位（t / n / u；本体对象还有存毫秒的 d），其余列用各数据库的 JSON 函数在本表范围内取值；文本按二进制排序，空值永远排最后，同值按 key 兜底。
// 列名都过了 NAME_RE（小写字母、数字、_），可以安全地拼进 JSON 路径；值一律走参数。
// 查哪张表、按哪些列限定范围、系统字段与槽位对应哪一列由 QueryTarget 给出（数据表：tableTarget；本体对象：server/ontology/target.ts）。
import { ApiError } from "../../store";
import { msg, type Params } from "../../../shared/i18n/index.ts";
import { getDataSource, repo } from "../../db/data-source.ts";
import { TableRows } from "../../db/entities.ts";
import { FILTER_OPS, NUMERIC_TYPES, UNINDEXABLE_TYPES, activeColumns, opsFor, type ColumnType, type FilterOp, type GroupBy, type Metric, type Sort, type StoredSchema } from "../../../shared/tables.ts";
import { isoDate, isoDatetime } from "./schema";

export type Dialect = "sqlite" | "postgres";
export const dialect = (): Dialect => {
  const t = getDataSource().options.type;
  return t === "postgres" ? "postgres" : "sqlite";
};

export const MAX_CONDITIONS = 20;
export const MAX_IN = 100;
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;
export const GROUPS_MAX = 200;

export function badQuery(message: string, params?: Params, details?: Record<string, unknown>): never {
  throw new ApiError(400, message, { params, code: "invalid_query", ...(details ? { details } : {}) });
}

/** SQL 拼装：p() 登记参数并返回占位符（按调用顺序，所以要按 SQL 里出现的顺序调用），q() 给列名加引号。与 server/ontology/expr-sql.ts 的 SqlBuilder 同形 */
export class Sql {
  params: unknown[] = [];
  constructor(readonly d: Dialect) {}
  p(v: unknown): string {
    this.params.push(v);
    return this.d === "postgres" ? `$${this.params.length}` : "?";
  }
  q(name: string): string {
    return `"${name}"`;
  }
  /** r.<列> */
  r(name: string): string {
    return `r.${this.q(name)}`;
  }
}

// ---------------------------------------------------------------- 查询目标

export type SystemField = { column: string; type: "system_text" | "system_number" };

/** 一个可查询的属性 */
export type QueryColumn = {
  name: string;
  title?: string;
  type: ColumnType;
  /** 槽位列名：t* / u* 文本、n* 数字或布尔、d* 毫秒（日期按 UTC 零点） */
  slot?: string;
  /** 值存在 keyColumn 里（数据表的主键列） */
  pk?: boolean;
  /** 所在表的别名，默认 r（主表）；本体的场景扩展在左连的表上 */
  alias?: string;
  /** JSON 列，默认 target.valueColumn */
  valueColumn?: string;
  /** JSON 里的键，默认 name */
  json?: string;
};

export type QueryTarget<R = Record<string, unknown>> = {
  /** 主表（别名 r） */
  table: string;
  /** 左连等附加表：在 WHERE 之前拼装，可以登记参数 */
  joins?: (s: Sql) => string;
  /** 范围：每一项都是 r.<column> = value */
  scope: { column: string; value: string | number }[];
  /** 软删列：限定 IS NULL */
  alive?: string;
  /** 系统字段（_id、_createdAt……）→ 主表的列 */
  system: Record<string, SystemField>;
  /** 可查询的属性 */
  columns: QueryColumn[];
  valueColumn: string;
  /** 同值时的兜底排序与游标（在范围内唯一） */
  keyColumn: string;
  /** 返回哪些列：as ← 别名.列（别名默认 r） */
  select: { as: string; column: string; alias?: string }[];
  /** 一行 → 调用方要的形状 */
  rowOf: (x: Record<string, unknown>) => R;
};
type AnyTarget = QueryTarget<unknown>;

type FieldKind = "text" | "number" | "boolean" | "multi" | "json";
type Field = {
  name: string;
  title?: string;
  type: ColumnType | "system_text" | "system_number";
  kind: FieldKind;
  /** 系统字段：主表的列 */
  system?: string;
  /** 值在这一列（主表）：数据表的主键 */
  keyCol?: string;
  slot?: string;
  alias: string;
  valueColumn: string;
  json: string;
};

function kindOf(t: ColumnType): FieldKind {
  if (NUMERIC_TYPES.has(t)) return "number";
  if (t === "boolean") return "boolean";
  if (t === "multi_select") return "multi";
  if (t === "json") return "json";
  return "text";
}

/** 数据表（table_rows）一行 */
export type RawRow = { key: string; value: string; createdAt: number; updatedAt: number; createdBy: string; updatedBy: string };
const TABLE_SYSTEM: Record<string, SystemField> = {
  _id: { column: "key", type: "system_text" },
  _createdAt: { column: "createdAt", type: "system_number" },
  _updatedAt: { column: "updatedAt", type: "system_number" },
  _createdBy: { column: "createdBy", type: "system_text" },
  _updatedBy: { column: "updatedBy", type: "system_text" },
};
const rawOf = (x: Record<string, unknown>): RawRow => ({ key: String(x.key), value: String(x.value), createdAt: Number(x.createdAt), updatedAt: Number(x.updatedAt), createdBy: String(x.createdBy ?? ""), updatedBy: String(x.updatedBy ?? "") });

/** 数据表的查询目标：table_rows 里 tableId = 这张表的行 */
export function tableTarget(tableId: string, schema: StoredSchema): QueryTarget<RawRow> {
  return {
    table: "table_rows",
    scope: [{ column: "tableId", value: tableId }],
    system: TABLE_SYSTEM,
    columns: activeColumns(schema).map((c) => ({ name: c.name, title: c.title, type: c.type, slot: c.slot, pk: c.name === schema.primaryKey })),
    valueColumn: "value",
    keyColumn: "key",
    select: ["key", "value", "createdAt", "updatedAt", "createdBy", "updatedBy"].map((c) => ({ as: c, column: c })),
    rowOf: rawOf,
  };
}

export function field(t: Pick<AnyTarget, "system" | "columns" | "valueColumn" | "keyColumn">, name: unknown): Field {
  if (typeof name !== "string") badQuery(msg("列名要是字符串"));
  const s = Object.hasOwn(t.system, name as string) ? t.system[name as string] : undefined;
  if (s) return { name: name as string, type: s.type, kind: s.type === "system_number" ? "number" : "text", system: s.column, alias: "r", valueColumn: t.valueColumn, json: name as string };
  const col = t.columns.find((c) => c.name === name);
  if (!col) throw new ApiError(400, msg("没有列「{column}」"), { params: { column: String(name).slice(0, 60) }, code: "unknown_column", details: { column: String(name).slice(0, 60) } });
  return { name: col.name, title: col.title, type: col.type, kind: kindOf(col.type), keyCol: col.pk ? t.keyColumn : undefined, slot: col.slot, alias: col.alias ?? "r", valueColumn: col.valueColumn ?? t.valueColumn, json: col.json ?? col.name };
}

// ---------------------------------------------------------------- 表达式

const col = (s: Sql, f: Field, c: string) => `${f.alias}.${s.q(c)}`;
const slotKind = (f: Field) => (f.slot ? f.slot[0] : null);
/** 时间槽（毫秒） */
const isDateSlot = (f: Field) => slotKind(f) === "d" && (f.type === "date" || f.type === "datetime");

/** JSON 里取原始值（判断空不空） */
function rawExpr(s: Sql, f: Field): string {
  const v = col(s, f, f.valueColumn);
  if (s.d === "sqlite") return `json_type(${v}, '$."${f.json}"')`;
  return `(${v}::jsonb -> '${f.json}')`;
}

/** 文本表达式（二进制排序） */
function textExpr(s: Sql, f: Field): string {
  if (f.system) return s.r(f.system);
  if (f.keyCol) return s.r(f.keyCol);
  const k = slotKind(f);
  if (k === "t" || k === "u") return col(s, f, f.slot!);
  const v = col(s, f, f.valueColumn);
  if (s.d === "sqlite") return `json_extract(${v}, '$."${f.json}"')`;
  return `((${v}::jsonb ->> '${f.json}') COLLATE "C")`;
}

/** 数值表达式 */
function numExpr(s: Sql, f: Field): string {
  if (f.system) return s.r(f.system);
  if (slotKind(f) === "n") return col(s, f, f.slot!);
  const v = col(s, f, f.valueColumn);
  if (s.d === "sqlite") return `json_extract(${v}, '$."${f.json}"')`;
  return `((${v}::jsonb ->> '${f.json}')::double precision)`;
}

/** 布尔 → 1 / 0 / NULL */
function boolExpr(s: Sql, f: Field): string {
  if (slotKind(f) === "n") return col(s, f, f.slot!);
  const v = col(s, f, f.valueColumn);
  if (s.d === "sqlite") return `json_extract(${v}, '$."${f.json}"')`;
  return `(CASE (${v}::jsonb ->> '${f.json}') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END)`;
}

/** 比较 / 排序用的表达式；ordered = 时间槽走毫秒列（比较值也换成毫秒，见 filterValue）。聚合与分组取 ISO 文本（ordered = false） */
function valueExpr(s: Sql, f: Field, ordered = true): string {
  if (ordered && isDateSlot(f)) return col(s, f, f.slot!);
  if (f.kind === "number") return numExpr(s, f);
  if (f.kind === "boolean") return boolExpr(s, f);
  return textExpr(s, f);
}
const orderedNumeric = (f: Field) => f.kind === "number" || f.kind === "boolean" || isDateSlot(f);

/** 多选里含某一项 */
function multiHas(s: Sql, f: Field, value: string): string {
  const v = col(s, f, f.valueColumn);
  if (s.d === "sqlite") return `EXISTS (SELECT 1 FROM json_each(${v}, '$."${f.json}"') j WHERE j.value = ${s.p(value)})`;
  return `((${v}::jsonb -> '${f.json}') @> ${s.p(JSON.stringify([value]))}::jsonb)`;
}

const likePattern = (q: string) => `%${q.toLowerCase().replace(/[!%_]/g, (c) => "!" + c)}%`;

// ---------------------------------------------------------------- 条件

/** 过滤值按列规范化（日期补全、邮箱小写、数字解析；时间槽换成毫秒）；不合法 → invalid_query */
function filterValue(f: Field, v: unknown, op: FilterOp): string | number {
  const bad = (): never => badQuery(msg("「{column}」的条件值不合法：{value}"), { column: f.title || f.name, value: JSON.stringify(v)?.slice(0, 60) ?? "" }, { column: f.name, op });
  if (op === "contains") {
    if (typeof v !== "string" && typeof v !== "number") bad();
    return String(v);
  }
  if (f.kind === "number") {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (!Number.isFinite(n)) bad();
    return n;
  }
  if (f.kind === "boolean") {
    if (typeof v !== "boolean") bad();
    return v ? 1 : 0;
  }
  if (f.type === "date") {
    const d = isoDate(String(v)) ?? bad();
    return isDateSlot(f) ? Date.parse(`${d}T00:00:00.000Z`) : d;
  }
  if (f.type === "datetime") {
    const d = isoDatetime(v) ?? bad();
    return isDateSlot(f) ? Date.parse(d) : d;
  }
  if (typeof v !== "string" && typeof v !== "number") bad();
  if (f.type === "email") return String(v).trim().toLowerCase();
  return String(v).trim();
}

function condition(s: Sql, f: Field, op: FilterOp, v: unknown): string {
  const allowed = opsFor(f.type);
  if (!allowed.includes(op)) badQuery(msg("「{column}」不支持条件 {op}（可以用：{ops}）"), { column: f.title || f.name, op, ops: allowed.join(", ") }, { column: f.name, op });
  if (op === "empty") {
    if (typeof v !== "boolean") badQuery(msg("empty 的值要是 true 或 false"));
    if (f.system) return `${s.r(f.system)} IS ${v ? "" : "NOT "}NULL`;
    return `${rawExpr(s, f)} IS ${v ? "" : "NOT "}NULL`;
  }
  if (f.kind === "multi") {
    const list = op === "in" ? (Array.isArray(v) ? v : badQuery(msg("in 的值要是数组"))) : [v];
    if (list.length > MAX_IN) badQuery(msg("in 最多 {n} 个值"), { n: MAX_IN });
    if (!list.length) return "1 = 0";
    return `(${list.map((x) => multiHas(s, f, String(filterValue(f, x, "contains")))).join(" OR ")})`;
  }
  if (op === "contains") return `LOWER(${textExpr(s, f)}) LIKE ${s.p(likePattern(String(filterValue(f, v, op))))} ESCAPE '!'`;
  const e = valueExpr(s, f);
  if (op === "in") {
    if (!Array.isArray(v)) badQuery(msg("in 的值要是数组"));
    const list = v as unknown[];
    if (list.length > MAX_IN) badQuery(msg("in 最多 {n} 个值"), { n: MAX_IN });
    if (!list.length) return "1 = 0";
    return `${e} IN (${list.map((x) => s.p(filterValue(f, x, op))).join(", ")})`;
  }
  const p = s.p(filterValue(f, v, op));
  switch (op) {
    case "eq":
      return `${e} = ${p}`;
    case "ne":
      return `(${e} IS NULL OR ${e} <> ${p})`;
    case "gt":
      return `${e} > ${p}`;
    case "gte":
      return `${e} >= ${p}`;
    case "lt":
      return `${e} < ${p}`;
    default:
      return `${e} <= ${p}`;
  }
}

/** where → SQL（全部是「且」，前面是范围与软删）。值是对象且只有一个已知操作符键时是条件，否则是等于 */
function whereSql(s: Sql, t: AnyTarget, where: unknown): string {
  const parts = t.scope.map((c) => `${s.r(c.column)} = ${s.p(c.value)}`);
  if (t.alive) parts.push(`${s.r(t.alive)} IS NULL`);
  if (where === undefined || where === null) return parts.join(" AND ");
  if (typeof where !== "object" || Array.isArray(where)) badQuery(msg("where 要是对象，例如 { \"status\": \"open\", \"amount\": { \"gt\": 100 } }"));
  let n = 0;
  for (const [name, cond] of Object.entries(where as Record<string, unknown>)) {
    const f = field(t, name);
    const isOps = cond !== null && typeof cond === "object" && !Array.isArray(cond);
    const entries: [FilterOp, unknown][] = isOps ? (Object.entries(cond as object) as [FilterOp, unknown][]) : [["eq", cond]];
    if (isOps && !entries.length) badQuery(msg("「{column}」的条件是空的"), { column: name });
    for (const [op, v] of entries) {
      if (!FILTER_OPS.includes(op)) badQuery(msg("不认识的条件 {op}（可以用：{ops}）"), { op: String(op).slice(0, 20), ops: FILTER_OPS.join(", ") });
      if (++n > MAX_CONDITIONS) badQuery(msg("条件最多 {n} 个"), { n: MAX_CONDITIONS });
      if (op === "eq" && v === null) parts.push(condition(s, f, "empty", true));
      else parts.push(condition(s, f, op, v));
    }
  }
  return parts.join(" AND ");
}

// ---------------------------------------------------------------- 排序与游标

export type SortSpec = { field: Field; dir: "asc" | "desc" };
export function parseSort(t: Pick<AnyTarget, "system" | "columns" | "valueColumn" | "keyColumn">, sort: Sort | undefined): SortSpec {
  if (sort === undefined || sort === null || sort === "") return { field: field(t, "_createdAt"), dir: "asc" };
  let name: string;
  let dir: "asc" | "desc" = "asc";
  if (typeof sort === "string") {
    name = sort.startsWith("-") ? sort.slice(1) : sort;
    if (sort.startsWith("-")) dir = "desc";
  } else if (typeof sort === "object" && typeof (sort as { column?: unknown }).column === "string") {
    name = (sort as { column: string }).column;
    const d = (sort as { direction?: unknown }).direction;
    if (d !== undefined && d !== "asc" && d !== "desc") badQuery(msg("sort.direction 只能是 asc 或 desc"));
    dir = d === "desc" ? "desc" : "asc";
  } else badQuery(msg("sort 要是列名（降序在前面加 -）或 { column, direction }"));
  const f = field(t, name!);
  if (f.kind === "multi" || f.kind === "json" || f.type === "long_text") badQuery(msg("不能按「{column}」排序"), { column: f.title || f.name });
  return { field: f, dir };
}

type Cursor = { s: string; v: string | number | null; k: string };
const sortSig = (o: SortSpec) => `${o.field.name}:${o.dir}`;
export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(raw: unknown, o: SortSpec): Cursor {
  try {
    const c = JSON.parse(Buffer.from(String(raw), "base64url").toString("utf8")) as Cursor;
    if (c && c.s === sortSig(o) && typeof c.k === "string") return c;
  } catch {
    /* 落到下面 */
  }
  return badQuery(msg("cursor 不对：要用同一个查询（同样的 sort）上一页返回的 nextCursor"));
}

function afterCursor(s: Sql, o: SortSpec, c: Cursor, keyColumn: string): string {
  const e = valueExpr(s, o.field);
  const key = s.r(keyColumn);
  if (c.v === null) return `(${e} IS NULL AND ${key} > ${s.p(c.k)})`;
  const v = s.p(c.v);
  const v2 = s.p(c.v);
  return `(${e} IS NULL OR ${e} ${o.dir === "asc" ? ">" : "<"} ${v} OR (${e} = ${v2} AND ${key} > ${s.p(c.k)}))`;
}

function orderSql(s: Sql, o: SortSpec, keyColumn: string): string {
  const e = valueExpr(s, o.field);
  return `(CASE WHEN ${e} IS NULL THEN 1 ELSE 0 END) ASC, ${e} ${o.dir.toUpperCase()}, ${s.r(keyColumn)} ASC`;
}

// ---------------------------------------------------------------- 执行

const run = (sql: string, params: unknown[]) => repo(TableRows).query(sql, params) as Promise<Record<string, unknown>[]>;
/** 在哪儿执行：默认是工作空间的数据库；会话里的表格附件装进内存 SQLite 后用同一套 SQL（server/engine/attachment-query.ts） */
export type QueryExec = { dialect: Dialect; run: (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]> };
const DB_EXEC: QueryExec = { get dialect() { return dialect(); }, run };
const toNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** FROM 子句（含附加的 join）：要在 WHERE 之前拼，参数顺序才对 */
function from(s: Sql, t: AnyTarget): string {
  return `${s.q(t.table)} r${t.joins ? " " + t.joins(s) : ""}`;
}
function cols(s: Sql, t: AnyTarget): string {
  return t.select.map((c, i) => `${c.alias ?? "r"}.${s.q(c.column)} AS c${i}`).join(", ");
}
const pick = (t: AnyTarget, x: Record<string, unknown>) => Object.fromEntries(t.select.map((c, i) => [c.as, x[`c${i}`]]));

export type QueryInput = { where?: unknown; sort?: Sort; limit?: number; cursor?: string | null };

export async function queryRaw<R>(t: QueryTarget<R>, q: QueryInput, exec: QueryExec = DB_EXEC): Promise<{ rows: R[]; nextCursor: string | null }> {
  const s = new Sql(exec.dialect);
  const limit = q.limit === undefined ? PAGE_DEFAULT : Math.floor(Number(q.limit));
  if (!Number.isFinite(limit) || limit < 1 || limit > PAGE_MAX) badQuery(msg("limit 在 1–{max} 之间"), { max: PAGE_MAX });
  const sort = parseSort(t, q.sort);
  const select = `${cols(s, t)}, ${valueExpr(s, sort.field)} AS sv, ${s.r(t.keyColumn)} AS sk`;
  const fromSql = from(s, t);
  let where = whereSql(s, t, q.where);
  if (q.cursor) where += ` AND ${afterCursor(s, sort, decodeCursor(q.cursor, sort), t.keyColumn)}`;
  const sql = `SELECT ${select} FROM ${fromSql} WHERE ${where} ORDER BY ${orderSql(s, sort, t.keyColumn)} LIMIT ${limit + 1}`;
  const res = await exec.run(sql, s.params);
  const more = res.length > limit;
  const page = res.slice(0, limit);
  const last = page.at(-1);
  const sv = last?.sv;
  const v = sv === null || sv === undefined ? null : orderedNumeric(sort.field) ? Number(sv) : String(sv);
  return { rows: page.map((x) => t.rowOf(pick(t, x))), nextCursor: more && last ? encodeCursor({ s: sortSig(sort), v, k: String(last.sk) }) : null };
}

/** 全部符合条件的行（导出 CSV、发布时检查用）：按排序分批取，最多 max 行 */
export async function* scanRaw<R>(t: QueryTarget<R>, q: Omit<QueryInput, "limit" | "cursor"> = {}, max = Infinity): AsyncGenerator<R> {
  let cursor: string | undefined;
  let n = 0;
  for (;;) {
    const page = await queryRaw(t, { ...q, limit: PAGE_MAX, cursor });
    for (const r of page.rows) {
      if (n++ >= max) return;
      yield r;
    }
    if (!page.nextCursor) return;
    cursor = page.nextCursor;
  }
}

export async function countRaw(t: AnyTarget, where?: unknown, exec: QueryExec = DB_EXEC): Promise<number> {
  const s = new Sql(exec.dialect);
  const fromSql = from(s, t);
  const res = await exec.run(`SELECT COUNT(*) AS n FROM ${fromSql} WHERE ${whereSql(s, t, where)}`, s.params);
  return Number(res[0]?.n ?? 0);
}

export type AggregateInput = { where?: unknown; groupBy?: GroupBy; metrics?: Metric[]; sort?: string; limit?: number };
export type Group = Record<string, unknown>;

/** 聚合：count / sum / avg / min / max，可按一列分组（日期、时间可按 day / month / year 分桶） */
export async function aggregateRaw(t: AnyTarget, a: AggregateInput, exec: QueryExec = DB_EXEC): Promise<{ groups: Group[]; truncated: boolean }> {
  const s = new Sql(exec.dialect);
  const metrics = a.metrics?.length ? a.metrics : [{ op: "count" as const }];
  if (!Array.isArray(metrics) || metrics.length > 10) badQuery(msg("metrics 要是数组，最多 10 项"));
  const used = new Set<string>();
  const sel: { alias: string; sql: string; kind: "number" | "text" }[] = [];
  for (const m of metrics) {
    if (!m || typeof m !== "object" || !["count", "sum", "avg", "min", "max"].includes(m.op)) badQuery(msg("metrics 的 op 只能是 count / sum / avg / min / max"));
    // 不认识的键直接退回，不悄悄忽略（实测：模型在某一项里写 where 想只数赢单、或把 as 写成 as1_，忽略掉就成了全表计数、名字重复）
    const unknown = Object.keys(m).find((k) => k !== "op" && k !== "column" && k !== "as");
    if (unknown) badQuery(msg("metrics 的每一项只认 op、column、as，不认识「{key}」。只统计一部分行时用最外层的 where 另查一次"), { key: unknown.slice(0, 40) });
    let sql: string;
    let kind: "number" | "text" = "number";
    if (m.op === "count") {
      if (m.column === undefined) sql = "COUNT(*)";
      else {
        const f = field(t, m.column);
        sql = f.system ? "COUNT(*)" : `COUNT(${rawExpr(s, f)})`;
      }
    } else {
      if (m.column === undefined) badQuery(msg("{op} 要指定 column"), { op: m.op });
      const f = field(t, m.column);
      if (m.op === "sum" || m.op === "avg") {
        if (f.kind !== "number") badQuery(msg("「{column}」不是数字列，不能 {op}"), { column: f.title || f.name, op: m.op });
        sql = `${m.op.toUpperCase()}(${numExpr(s, f)})`;
      } else {
        if (f.kind === "multi" || f.kind === "json" || f.type === "long_text") badQuery(msg("「{column}」不能 {op}"), { column: f.title || f.name, op: m.op });
        if (f.kind === "text") kind = "text";
        sql = `${m.op.toUpperCase()}(${valueExpr(s, f, false)})`;
      }
    }
    const alias = m.as ?? (m.column ? `${m.op}_${m.column}` : m.op);
    // 结果里的键名（不进 SQL）：中文列名、中文 as 都可以（实测：模型给中文表头的附件写「赢单数」）；不含 / ~ 与控制字符，卡片 $ref 照写不用转义
    if (typeof alias !== "string" || !alias.trim() || !/^[^/~\u0000-\u001f]{1,60}$/u.test(alias) || alias === "group") badQuery(msg("metrics 的 as 要是 1–60 个字符，不含 / 和 ~，不能叫 group"));
    if (used.has(alias)) badQuery(msg("metrics 的名字「{name}」重复"), { name: alias });
    used.add(alias);
    sel.push({ alias, sql, kind });
  }
  let groupSql: string | null = null;
  let groupField: Field | null = null;
  if (a.groupBy !== undefined && a.groupBy !== null) {
    // 只有一列的数组（["渠道"]，和 compute_metric 的 groupBy 写法一样）按这一列分组；实测模型常这样写
    if (Array.isArray(a.groupBy) && a.groupBy.length > 1) badQuery(msg("groupBy 只能按一列分组：要看两列的组合时，用 where 固定其中一列再分组"));
    const one = Array.isArray(a.groupBy) && a.groupBy.length === 1 ? (a.groupBy[0] as GroupBy) : a.groupBy;
    const g = typeof one === "string" ? { column: one } : one;
    if (!g || typeof g.column !== "string") badQuery(msg("groupBy 要是列名或 { column, bucket }"));
    groupField = field(t, g.column);
    if (groupField.kind === "multi" || groupField.kind === "json" || groupField.type === "long_text") badQuery(msg("不能按「{column}」分组"), { column: groupField.title || groupField.name });
    if (g.bucket !== undefined) {
      if (groupField.type !== "date" && groupField.type !== "datetime") badQuery(msg("只有日期、时间列能按 day / month / year 分桶"));
      const len = g.bucket === "day" ? 10 : g.bucket === "month" ? 7 : g.bucket === "year" ? 4 : badQuery(msg("bucket 只能是 day / month / year"));
      groupSql = `SUBSTR(${textExpr(s, groupField)}, 1, ${len})`;
    } else groupSql = valueExpr(s, groupField, false);
  }
  const limit = a.limit === undefined ? GROUPS_MAX : Math.floor(Number(a.limit));
  if (!Number.isFinite(limit) || limit < 1 || limit > GROUPS_MAX) badQuery(msg("limit 在 1–{max} 之间"), { max: GROUPS_MAX });
  const fromSql = from(s, t);
  const where = whereSql(s, t, a.where);
  const select = [...(groupSql ? [`${groupSql} AS g`] : []), ...sel.map((m, i) => `${m.sql} AS m${i}`)].join(", ");
  // 排序放在外层
  let order = "";
  if (groupSql) {
    const bySortMetric = a.sort ? sel.findIndex((m) => m.alias === a.sort!.replace(/^-/, "")) : -1;
    if (a.sort && bySortMetric < 0 && a.sort.replace(/^-/, "") !== "group") badQuery(msg("aggregate 的 sort 只能是 group 或某个 metric 的名字（降序在前面加 -）"));
    const dir = a.sort?.startsWith("-") ? "DESC" : "ASC";
    const nullsLast = (e: string) => `(CASE WHEN ${e} IS NULL THEN 1 ELSE 0 END) ASC`;
    order =
      bySortMetric >= 0
        ? ` ORDER BY ${nullsLast(`x.m${bySortMetric}`)}, x.m${bySortMetric} ${dir}, ${nullsLast("x.g")}, x.g ASC`
        : ` ORDER BY ${nullsLast("x.g")}, x.g ${dir}`;
  }
  const inner = `SELECT ${select} FROM ${fromSql} WHERE ${where}${groupSql ? ` GROUP BY ${groupSql}` : ""}`;
  const sql = groupSql ? `SELECT * FROM (${inner}) x${order} LIMIT ${limit + 1}` : inner;
  const res = await exec.run(sql, s.params);
  const truncated = res.length > limit;
  const groups = res.slice(0, limit).map((x) => {
    const out: Group = {};
    if (groupSql) {
      const g = x.g;
      out.group = g === null || g === undefined ? null : groupField!.kind === "boolean" ? Number(g) === 1 : groupField!.kind === "number" ? Number(g) : String(g);
    }
    sel.forEach((m, i) => {
      const v = x[`m${i}`];
      out[m.alias] = v === null || v === undefined ? (m.sql.startsWith("COUNT") ? 0 : null) : m.kind === "text" ? String(v) : Number(v);
    });
    return out;
  });
  return { groups, truncated };
}

export { toNum, UNINDEXABLE_TYPES };
