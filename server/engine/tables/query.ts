// 数据表的查询（docs/superpowers/specs/2026-10-09-app-tables-design.md §3.2、§3.3、§4.1）：where / sort / 游标 / count / 聚合 → 三种数据库的 SQL。
// 索引列走槽位（t / n / u），其余列用各数据库的 JSON 函数在本表范围内取值；文本按二进制排序，空值永远排最后，同值按 key 兜底。
// 列名都过了 NAME_RE（小写字母、数字、_），可以安全地拼进 JSON 路径；值一律走参数。
import { ApiError } from "../../store";
import { msg, type Params } from "../../../shared/i18n/index.ts";
import { getDataSource, repo } from "../../db/data-source.ts";
import { TableRows } from "../../db/entities.ts";
import { FILTER_OPS, NUMERIC_TYPES, UNINDEXABLE_TYPES, activeColumns, opsFor, type ColumnType, type FilterOp, type GroupBy, type Metric, type Sort, type StoredColumn, type StoredSchema } from "../../../shared/tables.ts";
import { isoDate, isoDatetime } from "./schema";

export type Dialect = "sqlite" | "postgres" | "mysql";
export const dialect = (): Dialect => {
  const t = getDataSource().options.type;
  return t === "postgres" ? "postgres" : t === "mysql" ? "mysql" : "sqlite";
};

export const MAX_CONDITIONS = 20;
export const MAX_IN = 100;
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;
export const GROUPS_MAX = 200;

export function badQuery(message: string, params?: Params, details?: Record<string, unknown>): never {
  throw new ApiError(400, message, { params, code: "invalid_query", ...(details ? { details } : {}) });
}

class Sql {
  params: unknown[] = [];
  constructor(readonly d: Dialect) {}
  p(v: unknown): string {
    this.params.push(v);
    return this.d === "postgres" ? `$${this.params.length}` : "?";
  }
  q(name: string): string {
    return this.d === "mysql" ? `\`${name}\`` : `"${name}"`;
  }
  /** r.<列> */
  r(name: string): string {
    return `r.${this.q(name)}`;
  }
}

type FieldKind = "text" | "number" | "boolean" | "multi" | "json";
type Field = { name: string; type: ColumnType | "system_text" | "system_number"; kind: FieldKind; col?: StoredColumn; system?: string; pk?: boolean };

const SYSTEM: Record<string, { column: string; type: "system_text" | "system_number" }> = {
  _id: { column: "key", type: "system_text" },
  _createdAt: { column: "createdAt", type: "system_number" },
  _updatedAt: { column: "updatedAt", type: "system_number" },
  _createdBy: { column: "createdBy", type: "system_text" },
  _updatedBy: { column: "updatedBy", type: "system_text" },
};

function kindOf(t: ColumnType): FieldKind {
  if (NUMERIC_TYPES.has(t)) return "number";
  if (t === "boolean") return "boolean";
  if (t === "multi_select") return "multi";
  if (t === "json") return "json";
  return "text";
}

export function field(schema: StoredSchema, name: unknown): Field {
  if (typeof name !== "string") badQuery(msg("列名要是字符串"));
  const s = SYSTEM[name as string];
  if (s) return { name: name as string, type: s.type, kind: s.type === "system_number" ? "number" : "text", system: s.column };
  const col = activeColumns(schema).find((c) => c.name === name);
  if (!col) throw new ApiError(400, msg("没有列「{column}」"), { params: { column: String(name).slice(0, 60) }, code: "unknown_column", details: { column: String(name).slice(0, 60) } });
  return { name: col.name, type: col.type, kind: kindOf(col.type), col, pk: col.name === schema.primaryKey };
}

// ---------------------------------------------------------------- 表达式

/** JSON 里取原始值（判断空不空） */
function rawExpr(s: Sql, f: Field): string {
  const v = s.r("value");
  if (s.d === "sqlite") return `json_type(${v}, '$."${f.name}"')`;
  if (s.d === "postgres") return `(${v}::jsonb -> '${f.name}')`;
  return `JSON_EXTRACT(${v}, '$."${f.name}"')`;
}

/** 文本表达式（二进制排序） */
function textExpr(s: Sql, f: Field): string {
  if (f.system) return s.r(f.system);
  if (f.pk) return s.r("key");
  if (f.col?.slot?.startsWith("t") || f.col?.slot?.startsWith("u")) return s.r(f.col.slot);
  const v = s.r("value");
  if (s.d === "sqlite") return `json_extract(${v}, '$."${f.name}"')`;
  if (s.d === "postgres") return `((${v}::jsonb ->> '${f.name}') COLLATE "C")`;
  return `(JSON_UNQUOTE(JSON_EXTRACT(${v}, '$."${f.name}"')) COLLATE utf8mb4_bin)`;
}

/** 数值表达式 */
function numExpr(s: Sql, f: Field): string {
  if (f.system) return s.r(f.system);
  if (f.col?.slot?.startsWith("n")) return s.r(f.col.slot);
  const v = s.r("value");
  if (s.d === "sqlite") return `json_extract(${v}, '$."${f.name}"')`;
  if (s.d === "postgres") return `((${v}::jsonb ->> '${f.name}')::double precision)`;
  return `CAST(JSON_EXTRACT(${v}, '$."${f.name}"') AS DOUBLE)`;
}

/** 布尔 → 1 / 0 / NULL */
function boolExpr(s: Sql, f: Field): string {
  if (f.col?.slot?.startsWith("n")) return s.r(f.col.slot);
  const v = s.r("value");
  if (s.d === "sqlite") return `json_extract(${v}, '$."${f.name}"')`;
  if (s.d === "postgres") return `(CASE (${v}::jsonb ->> '${f.name}') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END)`;
  return `(CASE JSON_UNQUOTE(JSON_EXTRACT(${v}, '$."${f.name}"')) WHEN 'true' THEN 1 WHEN 'false' THEN 0 END)`;
}

/** 排序 / 比较用的表达式 */
function valueExpr(s: Sql, f: Field): string {
  if (f.kind === "number") return numExpr(s, f);
  if (f.kind === "boolean") return boolExpr(s, f);
  return textExpr(s, f);
}

/** 多选里含某一项 */
function multiHas(s: Sql, f: Field, value: string): string {
  const v = s.r("value");
  if (s.d === "sqlite") return `EXISTS (SELECT 1 FROM json_each(${v}, '$."${f.name}"') j WHERE j.value = ${s.p(value)})`;
  if (s.d === "postgres") return `((${v}::jsonb -> '${f.name}') @> ${s.p(JSON.stringify([value]))}::jsonb)`;
  return `JSON_CONTAINS(JSON_EXTRACT(${v}, '$."${f.name}"'), JSON_QUOTE(${s.p(value)}))`;
}

const likePattern = (q: string) => `%${q.toLowerCase().replace(/[!%_]/g, (c) => "!" + c)}%`;

// ---------------------------------------------------------------- 条件

/** 过滤值按列规范化（日期补全、邮箱小写、数字解析）；不合法 → invalid_query */
function filterValue(f: Field, v: unknown, op: FilterOp): string | number {
  const bad = (): never => badQuery(msg("「{column}」的条件值不合法：{value}"), { column: f.col?.title || f.name, value: JSON.stringify(v)?.slice(0, 60) ?? "" }, { column: f.name, op });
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
  if (f.type === "date") return isoDate(String(v)) ?? bad();
  if (f.type === "datetime") return isoDatetime(v) ?? bad();
  if (typeof v !== "string" && typeof v !== "number") bad();
  if (f.type === "email") return String(v).trim().toLowerCase();
  return String(v).trim();
}

function condition(s: Sql, f: Field, op: FilterOp, v: unknown): string {
  const allowed = opsFor(f.type);
  if (!allowed.includes(op)) badQuery(msg("「{column}」不支持条件 {op}（可以用：{ops}）"), { column: f.col?.title || f.name, op, ops: allowed.join(", ") }, { column: f.name, op });
  if (op === "empty") {
    if (typeof v !== "boolean") badQuery(msg("empty 的值要是 true 或 false"));
    if (f.system) return v ? "1 = 0" : "1 = 1";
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

/** where → SQL（全部是「且」）。值是对象且只有一个已知操作符键时是条件，否则是等于 */
function whereSql(s: Sql, schema: StoredSchema, tableId: string, where: unknown): string {
  const parts = [`r.${s.q("tableId")} = ${s.p(tableId)}`];
  if (where === undefined || where === null) return parts.join(" AND ");
  if (typeof where !== "object" || Array.isArray(where)) badQuery(msg("where 要是对象，例如 { \"status\": \"open\", \"amount\": { \"gt\": 100 } }"));
  let n = 0;
  for (const [name, cond] of Object.entries(where as Record<string, unknown>)) {
    const f = field(schema, name);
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
export function parseSort(schema: StoredSchema, sort: Sort | undefined): SortSpec {
  if (sort === undefined || sort === null || sort === "") return { field: field(schema, "_createdAt"), dir: "asc" };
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
  const f = field(schema, name!);
  if (f.kind === "multi" || f.kind === "json" || f.type === "long_text") badQuery(msg("不能按「{column}」排序"), { column: f.col?.title || f.name });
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

function afterCursor(s: Sql, o: SortSpec, c: Cursor): string {
  const e = valueExpr(s, o.field);
  const key = s.r("key");
  if (c.v === null) return `(${e} IS NULL AND ${key} > ${s.p(c.k)})`;
  const v = s.p(c.v);
  const v2 = s.p(c.v);
  return `(${e} IS NULL OR ${e} ${o.dir === "asc" ? ">" : "<"} ${v} OR (${e} = ${v2} AND ${key} > ${s.p(c.k)}))`;
}

function orderSql(s: Sql, o: SortSpec): string {
  const e = valueExpr(s, o.field);
  return `(CASE WHEN ${e} IS NULL THEN 1 ELSE 0 END) ASC, ${e} ${o.dir.toUpperCase()}, ${s.r("key")} ASC`;
}

// ---------------------------------------------------------------- 执行

export type RawRow = { key: string; value: string; createdAt: number; updatedAt: number; createdBy: string; updatedBy: string };
const run = (sql: string, params: unknown[]) => repo(TableRows).query(sql, params) as Promise<Record<string, unknown>[]>;
const toNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function from(s: Sql): string {
  return `${s.q("table_rows")} r`;
}
function cols(s: Sql): string {
  return [`r.${s.q("key")} AS k`, `r.${s.q("value")} AS v`, `r.${s.q("createdAt")} AS ca`, `r.${s.q("updatedAt")} AS ua`, `r.${s.q("createdBy")} AS cb`, `r.${s.q("updatedBy")} AS ub`].join(", ");
}
const rawOf = (x: Record<string, unknown>): RawRow => ({ key: String(x.k), value: String(x.v), createdAt: Number(x.ca), updatedAt: Number(x.ua), createdBy: String(x.cb ?? ""), updatedBy: String(x.ub ?? "") });

export type QueryInput = { where?: unknown; sort?: Sort; limit?: number; cursor?: string | null };

export async function queryRaw(tableId: string, schema: StoredSchema, q: QueryInput): Promise<{ rows: RawRow[]; nextCursor: string | null }> {
  const s = new Sql(dialect());
  const limit = q.limit === undefined ? PAGE_DEFAULT : Math.floor(Number(q.limit));
  if (!Number.isFinite(limit) || limit < 1 || limit > PAGE_MAX) badQuery(msg("limit 在 1–{max} 之间"), { max: PAGE_MAX });
  const sort = parseSort(schema, q.sort);
  let where = whereSql(s, schema, tableId, q.where);
  if (q.cursor) where += ` AND ${afterCursor(s, sort, decodeCursor(q.cursor, sort))}`;
  const sql = `SELECT ${cols(s)}, ${valueExpr(s, sort.field)} AS sv FROM ${from(s)} WHERE ${where} ORDER BY ${orderSql(s, sort)} LIMIT ${limit + 1}`;
  const res = await run(sql, s.params);
  const more = res.length > limit;
  const page = res.slice(0, limit);
  const last = page.at(-1);
  const sv = last?.sv;
  const v = sv === null || sv === undefined ? null : sort.field.kind === "number" || sort.field.kind === "boolean" ? Number(sv) : String(sv);
  return { rows: page.map(rawOf), nextCursor: more && last ? encodeCursor({ s: sortSig(sort), v, k: String(last.k) }) : null };
}

/** 全部符合条件的行（导出 CSV、发布时检查用）：按排序分批取，最多 max 行 */
export async function* scanRaw(tableId: string, schema: StoredSchema, q: Omit<QueryInput, "limit" | "cursor"> = {}, max = Infinity): AsyncGenerator<RawRow> {
  let cursor: string | undefined;
  let n = 0;
  for (;;) {
    const page = await queryRaw(tableId, schema, { ...q, limit: PAGE_MAX, cursor });
    for (const r of page.rows) {
      if (n++ >= max) return;
      yield r;
    }
    if (!page.nextCursor) return;
    cursor = page.nextCursor;
  }
}

export async function countRaw(tableId: string, schema: StoredSchema, where?: unknown): Promise<number> {
  const s = new Sql(dialect());
  const res = await run(`SELECT COUNT(*) AS n FROM ${from(s)} WHERE ${whereSql(s, schema, tableId, where)}`, s.params);
  return Number(res[0]?.n ?? 0);
}

export type AggregateInput = { where?: unknown; groupBy?: GroupBy; metrics?: Metric[]; sort?: string; limit?: number };
export type Group = Record<string, unknown>;

/** 聚合：count / sum / avg / min / max，可按一列分组（日期、时间可按 day / month / year 分桶） */
export async function aggregateRaw(tableId: string, schema: StoredSchema, a: AggregateInput): Promise<{ groups: Group[]; truncated: boolean }> {
  const s = new Sql(dialect());
  const metrics = a.metrics?.length ? a.metrics : [{ op: "count" as const }];
  if (!Array.isArray(metrics) || metrics.length > 10) badQuery(msg("metrics 要是数组，最多 10 项"));
  const used = new Set<string>();
  const sel: { alias: string; sql: string; kind: "number" | "text" }[] = [];
  for (const m of metrics) {
    if (!m || typeof m !== "object" || !["count", "sum", "avg", "min", "max"].includes(m.op)) badQuery(msg("metrics 的 op 只能是 count / sum / avg / min / max"));
    let sql: string;
    let kind: "number" | "text" = "number";
    if (m.op === "count") {
      if (m.column === undefined) sql = "COUNT(*)";
      else {
        const f = field(schema, m.column);
        sql = f.system ? "COUNT(*)" : `COUNT(${rawExpr(s, f)})`;
      }
    } else {
      if (m.column === undefined) badQuery(msg("{op} 要指定 column"), { op: m.op });
      const f = field(schema, m.column);
      if (m.op === "sum" || m.op === "avg") {
        if (f.kind !== "number") badQuery(msg("「{column}」不是数字列，不能 {op}"), { column: f.col?.title || f.name, op: m.op });
        sql = `${m.op.toUpperCase()}(${numExpr(s, f)})`;
      } else {
        if (f.kind === "multi" || f.kind === "json" || f.type === "long_text") badQuery(msg("「{column}」不能 {op}"), { column: f.col?.title || f.name, op: m.op });
        if (f.kind === "text") kind = "text";
        sql = `${m.op.toUpperCase()}(${valueExpr(s, f)})`;
      }
    }
    const alias = m.as ?? (m.column ? `${m.op}_${m.column}` : m.op);
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(alias) || alias === "group") badQuery(msg("metrics 的 as 只能用字母、数字和 _，不能叫 group"));
    if (used.has(alias)) badQuery(msg("metrics 的名字「{name}」重复"), { name: alias });
    used.add(alias);
    sel.push({ alias, sql, kind });
  }
  let groupSql: string | null = null;
  let groupField: Field | null = null;
  if (a.groupBy !== undefined && a.groupBy !== null) {
    const g = typeof a.groupBy === "string" ? { column: a.groupBy } : a.groupBy;
    if (!g || typeof g.column !== "string") badQuery(msg("groupBy 要是列名或 { column, bucket }"));
    groupField = field(schema, g.column);
    if (groupField.kind === "multi" || groupField.kind === "json" || groupField.type === "long_text") badQuery(msg("不能按「{column}」分组"), { column: groupField.col?.title || groupField.name });
    if (g.bucket !== undefined) {
      if (groupField.type !== "date" && groupField.type !== "datetime") badQuery(msg("只有日期、时间列能按 day / month / year 分桶"));
      const len = g.bucket === "day" ? 10 : g.bucket === "month" ? 7 : g.bucket === "year" ? 4 : badQuery(msg("bucket 只能是 day / month / year"));
      groupSql = `SUBSTR(${textExpr(s, groupField)}, 1, ${len})`;
    } else groupSql = valueExpr(s, groupField);
  }
  const limit = a.limit === undefined ? GROUPS_MAX : Math.floor(Number(a.limit));
  if (!Number.isFinite(limit) || limit < 1 || limit > GROUPS_MAX) badQuery(msg("limit 在 1–{max} 之间"), { max: GROUPS_MAX });
  const where = whereSql(s, schema, tableId, a.where);
  const select = [...(groupSql ? [`${groupSql} AS g`] : []), ...sel.map((m, i) => `${m.sql} AS m${i}`)].join(", ");
  // 排序放在外层（mysql 的 only_full_group_by 不认 ORDER BY 里与 GROUP BY 不同写法的表达式）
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
  const inner = `SELECT ${select} FROM ${from(s)} WHERE ${where}${groupSql ? ` GROUP BY ${groupSql}` : ""}`;
  const sql = groupSql ? `SELECT * FROM (${inner}) x${order} LIMIT ${limit + 1}` : inner;
  const res = await run(sql, s.params);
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
