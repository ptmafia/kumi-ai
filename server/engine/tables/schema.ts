// 数据表的结构（docs/superpowers/specs/2026-10-09-app-tables-design.md §2、§3.2、§5）：
//   - manifest 里 tables 的校验（tableSpecsSchema / checkTableSpecs）；
//   - 一个值、一行的校验与规范化（normalizeValue / buildRow），主键（keyOf）与索引槽位（slotValues）；
//   - 表结构变更：算计划（planSchema）、逐行转换（transformRow）、发布时的数据检查用的问题清单。
// 纯函数，不碰数据库；用户列的「是不是本空间成员」由调用方批量查（userIdsIn）。
import { createHash } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../../store";
import { msg, type Params } from "../../../shared/i18n/index.ts";
import {
  COLUMN_TYPES,
  NUMERIC_TYPES,
  UNINDEXABLE_TYPES,
  activeColumns,
  type ColumnType,
  type CompositeUnique,
  type SelectOption,
  type Slot,
  type StoredColumn,
  type StoredSchema,
  type TableColumn,
  type TableSpec,
} from "../../../shared/tables.ts";

export const NAME_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const RESERVED_TABLE_NAMES = new Set(["list", "table", "then"]);
export const MAX_TABLES = 20;
export const MAX_COLUMNS = 50;
export const MAX_INDEXES = 4;
export const MAX_UNIQUES = 2;
export const COMPOSITE_MAX_COLUMNS = 4;
export const MAX_OPTIONS = 100;
export const TEXT_DEFAULT_MAX = 1000;
export const TEXT_MAX = 10_000;
export const LONG_TEXT_MAX = 50_000;
export const SLOT_TEXT_MAX = 255;
export const JSON_MAX_BYTES = 32 * 1024;
export const ROW_MAX_BYTES = 64 * 1024;
export const KEY_MAX = 200;

const TEXTUAL: ReadonlySet<ColumnType> = new Set(["text", "long_text", "single_select", "link", "email", "user", "date", "datetime"]);
export const slotKind = (t: ColumnType): "t" | "n" => (NUMERIC_TYPES.has(t) || t === "boolean" ? "n" : "t");

// ---------------------------------------------------------------- manifest

const optionSchema = z.union([
  z.string().trim().min(1).max(100),
  z.object({ value: z.string().trim().min(1).max(100), label: z.string().max(100).optional(), color: z.string().max(20).optional() }).strict(),
]);

const columnSchema = z
  .object({
    name: z.string().regex(NAME_RE, "列名只能用小写字母开头的小写字母、数字和 _，最长 40"),
    title: z.string().trim().max(60).optional(),
    description: z.string().max(300).optional(),
    type: z.enum(COLUMN_TYPES, { errorMap: () => ({ message: `type 只能是 ${COLUMN_TYPES.join(" / ")}` }) }),
    required: z.boolean().optional(),
    default: z.unknown().optional(),
    options: z.array(optionSchema).max(MAX_OPTIONS, `options 最多 ${MAX_OPTIONS} 项`).optional(),
    index: z.boolean().optional(),
    unique: z.boolean().optional(),
    maxLength: z.number().int().min(1).max(TEXT_MAX).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/, "currency 是 3 位大写货币代码，例如 CNY、USD、JPY").optional(),
    renamedFrom: z.string().regex(NAME_RE).optional(),
  })
  .strict();

export const tableSpecSchema = z
  .object({
    name: z.string().regex(NAME_RE, "表名只能用小写字母开头的小写字母、数字和 _，最长 40"),
    title: z.string().trim().max(60).optional(),
    description: z.string().max(300).default(""),
    scope: z.enum(["user", "shared"], { errorMap: () => ({ message: "scope 只能是 user（每人一张）或 shared（全空间一张）" }) }),
    primaryKey: z.string().regex(NAME_RE).optional(),
    rowPolicy: z.enum(["anyone", "creator"], { errorMap: () => ({ message: "rowPolicy 只能是 anyone 或 creator" }) }).default("anyone"),
    columns: z.array(columnSchema).min(1, "表至少要有 1 列").max(MAX_COLUMNS, `一张表最多 ${MAX_COLUMNS} 列`),
    // 组合唯一：[["email", "session"]]；具体检查（列存在、类型、个数）在 checkTableSpecs 里给出能照着改的提示
    unique: z.array(z.unknown()).max(10).optional(),
  })
  .strict();
export const tableSpecsSchema = z.array(tableSpecSchema).max(MAX_TABLES, `一个应用最多 ${MAX_TABLES} 张表`).default([]);

const manifestError = (message: string, params?: Params): never => {
  throw new ApiError(400, message, { params });
};

/** manifest 里 tables 的语义检查（zod 之后）：重名、主键、索引与唯一、选项、默认值、权限对应；返回规范化后的表 */
export function checkTableSpecs(raw: z.infer<typeof tableSpecsSchema>, permissions: string[]): TableSpec[] {
  const seen = new Set<string>();
  const out: TableSpec[] = [];
  for (const t of raw) {
    const where = `tables.${t.name}`;
    if (RESERVED_TABLE_NAMES.has(t.name)) manifestError(msg("kumi-app.json 不合法：表名「{name}」是保留字，换一个名字"), { name: t.name });
    if (seen.has(t.name)) manifestError(msg("kumi-app.json 不合法：表名「{name}」重复"), { name: t.name });
    seen.add(t.name);
    const perm = t.scope === "user" ? "data.user" : "data.shared";
    if (!permissions.includes(perm)) manifestError(msg("kumi-app.json 不合法：{where} 是 {scope} 表，permissions 里要有 {perm}"), { where, scope: t.scope, perm });
    const names = new Set<string>();
    let indexes = { t: 0, n: 0 };
    let uniques = 0;
    const columns: TableSpec["columns"] = [];
    for (const c of t.columns) {
      const at = `${where}.${c.name}`;
      if (names.has(c.name)) manifestError(msg("kumi-app.json 不合法：{where} 里列名「{name}」重复"), { where, name: c.name });
      names.add(c.name);
      const options: SelectOption[] | undefined = c.options?.map((o) => (typeof o === "string" ? { value: o } : { value: o.value, ...(o.label ? { label: o.label } : {}), ...(o.color ? { color: o.color } : {}) }));
      if (c.type === "single_select" || c.type === "multi_select") {
        if (!options?.length) manifestError(msg("kumi-app.json 不合法：{where} 是选择类型，要写 options"), { where: at });
        if (new Set(options!.map((o) => o.value)).size !== options!.length) manifestError(msg("kumi-app.json 不合法：{where} 的 options 有重复的值"), { where: at });
      } else if (options) manifestError(msg("kumi-app.json 不合法：{where} 不是选择类型，不能写 options"), { where: at });
      if (c.maxLength !== undefined && c.type !== "text") manifestError(msg("kumi-app.json 不合法：{where} 只有 text 列能写 maxLength"), { where: at });
      if (c.currency !== undefined && c.type !== "currency") manifestError(msg("kumi-app.json 不合法：{where} 只有 currency 列能写 currency"), { where: at });
      if ((c.index || c.unique) && UNINDEXABLE_TYPES.has(c.type)) manifestError(msg("kumi-app.json 不合法：{where} 是 {type}，不能建索引或设为唯一"), { where: at, type: c.type });
      if ((c.index || c.unique) && c.type === "text" && (c.maxLength ?? TEXT_DEFAULT_MAX) > SLOT_TEXT_MAX)
        manifestError(msg("kumi-app.json 不合法：{where} 要建索引或设为唯一，maxLength 不能超过 255"), { where: at });
      if (c.unique && c.name !== t.primaryKey) uniques++;
      else if (c.index && c.name !== t.primaryKey) indexes[slotKind(c.type)]++;
      if (c.renamedFrom === c.name) manifestError(msg("kumi-app.json 不合法：{where} 的 renamedFrom 不能和列名一样"), { where: at });
      const col: TableSpec["columns"][number] = {
        name: c.name,
        title: c.title || c.name,
        type: c.type,
        ...(c.description ? { description: c.description } : {}),
        ...(c.required ? { required: true } : {}),
        ...(options ? { options } : {}),
        ...(c.index ? { index: true } : {}),
        ...(c.unique ? { unique: true } : {}),
        ...(c.maxLength !== undefined ? { maxLength: c.maxLength } : {}),
        ...(c.type === "currency" ? { currency: c.currency ?? "CNY" } : {}),
        ...(c.renamedFrom ? { renamedFrom: c.renamedFrom } : {}),
      };
      if (c.default !== undefined && c.default !== null) {
        const d = checkDefault(col, c.default);
        if (d !== undefined) col.default = d;
        else manifestError(msg("kumi-app.json 不合法：{where} 的 default 不是这一列能存的值"), { where: at });
      }
      columns.push(col);
    }
    if (indexes.t > MAX_INDEXES || indexes.n > MAX_INDEXES) manifestError(msg("kumi-app.json 不合法：{where} 的索引列太多（文本类、数值类各最多 4 个）"), { where });
    const composites = checkComposites(t.unique, columns, t.primaryKey, where);
    if (uniques + composites.length > MAX_UNIQUES) manifestError(msg("kumi-app.json 不合法：{where} 最多 2 个唯一约束（列上的 unique 与表上的组合唯一合计，主键另算）"), { where });
    if (t.primaryKey) {
      const pk = columns.find((c) => c.name === t.primaryKey);
      if (!pk) manifestError(msg("kumi-app.json 不合法：{where} 的 primaryKey「{name}」不是这张表的列"), { where, name: t.primaryKey });
      if (UNINDEXABLE_TYPES.has(pk!.type) || pk!.type === "boolean") manifestError(msg("kumi-app.json 不合法：{where} 的主键不能是 {type} 列"), { where, type: pk!.type });
      if (pk!.type === "text" && (pk!.maxLength ?? TEXT_DEFAULT_MAX) > KEY_MAX) pk!.maxLength = KEY_MAX;
      pk!.required = true;
      delete pk!.default;
    }
    out.push({ name: t.name, title: t.title || t.name, description: t.description, scope: t.scope, ...(t.primaryKey ? { primaryKey: t.primaryKey } : {}), rowPolicy: t.rowPolicy, columns, ...(composites.length ? { unique: composites } : {}) });
  }
  return out;
}

/** 组合唯一的识别：列名排序后拼起来（列的顺序不影响含义） */
export const compositeId = (cols: string[]) => [...cols].sort().join("+");

/** 表上的 unique：[["email", "session"]]——每组 2–4 个不重复的、可比较的列，不含主键，组之间不重复 */
function checkComposites(raw: unknown[] | undefined, columns: TableColumn[], primaryKey: string | undefined, where: string): string[][] {
  if (!raw?.length) return [];
  const out: string[][] = [];
  const seen = new Set<string>();
  for (const g of raw) {
    if (!Array.isArray(g) || g.some((x) => typeof x !== "string"))
      manifestError(msg("kumi-app.json 不合法：{where} 的 unique 要写成数组的数组，例如 \"unique\": [[\"email\", \"session\"]]"), { where });
    const names = g as string[];
    if (names.length < 2) manifestError(msg("kumi-app.json 不合法：{where} 的组合唯一至少 2 列；只要一列不重复，在那一列上写 \"unique\": true"), { where });
    if (names.length > COMPOSITE_MAX_COLUMNS) manifestError(msg("kumi-app.json 不合法：{where} 的组合唯一最多 {n} 列"), { where, n: COMPOSITE_MAX_COLUMNS });
    if (new Set(names).size !== names.length) manifestError(msg("kumi-app.json 不合法：{where} 的组合唯一里列名重复"), { where });
    for (const n of names) {
      const col = columns.find((c) => c.name === n);
      if (!col) manifestError(msg("kumi-app.json 不合法：{where} 的组合唯一里没有列「{name}」"), { where, name: String(n).slice(0, 60) });
      if (UNINDEXABLE_TYPES.has(col!.type)) manifestError(msg("kumi-app.json 不合法：{where} 的组合唯一不能包含 {type} 列「{name}」"), { where, type: col!.type, name: n });
      if (n === primaryKey) manifestError(msg("kumi-app.json 不合法：{where} 的组合唯一包含主键「{name}」——主键本来就不会重复，去掉这组"), { where, name: n });
    }
    const id = compositeId(names);
    if (seen.has(id)) manifestError(msg("kumi-app.json 不合法：{where} 的组合唯一重复了"), { where });
    seen.add(id);
    out.push([...names]);
  }
  return out;
}

/** 默认值：$me（user）、$now（datetime）、$today（date）原样保留，其余按列校验 */
function checkDefault(col: TableColumn, v: unknown): unknown {
  if (col.type === "user" && v === "$me") return v;
  if (col.type === "datetime" && v === "$now") return v;
  if (col.type === "date" && v === "$today") return v;
  const r = normalizeValue(col, v);
  return "error" in r || r.value === undefined ? undefined : r.value;
}

// ---------------------------------------------------------------- 值

export type ValueEnv = { now?: number; userId?: string };
type Normalized = { value: unknown } | { error: string; params?: Params };

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isoDate(s: string): string | null {
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? s : null;
}
export function isoDatetime(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (isoDate(s)) return `${s}T00:00:00.000Z`;
  // 只认 ISO 8601（带日期与时间）：不让 Date 去猜「10/9」这种
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i.test(s)) return null;
  const d = new Date(s.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  return y >= 1 && y <= 9999 ? d.toISOString() : null;
}

/** 一个值按列规范化；空值返回 { value: undefined } */
export function normalizeValue(col: TableColumn, raw: unknown, env: ValueEnv = {}): Normalized {
  if (isEmpty(raw)) return { value: undefined };
  const v = typeof raw === "string" && col.type !== "long_text" && col.type !== "json" ? raw.trim() : raw;
  const slotted = !!(col.index || col.unique);
  switch (col.type) {
    case "text": {
      if (typeof v !== "string" && typeof v !== "number") return { error: msg("「{column}」要是文字") };
      const s = String(v);
      const max = col.maxLength ?? TEXT_DEFAULT_MAX;
      if (Array.from(s).length > max) return { error: msg("「{column}」不能超过 {n} 个字"), params: { n: max } };
      if (slotted && Buffer.byteLength(s) > 1020) return { error: msg("「{column}」不能超过 {n} 个字"), params: { n: SLOT_TEXT_MAX } };
      return { value: s };
    }
    case "long_text": {
      if (typeof v !== "string") return { error: msg("「{column}」要是文字") };
      if (Array.from(v).length > LONG_TEXT_MAX) return { error: msg("「{column}」不能超过 {n} 个字"), params: { n: LONG_TEXT_MAX } };
      return { value: v };
    }
    case "number":
    case "currency":
    case "percentage": {
      const n = typeof v === "number" ? v : typeof v === "string" && /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v) ? Number(v) : NaN;
      if (!Number.isFinite(n)) return { error: msg("「{column}」要是数字") };
      return { value: n === 0 ? 0 : n };
    }
    case "boolean": {
      if (typeof v === "boolean") return { value: v };
      return { error: msg("「{column}」要是 true 或 false") };
    }
    case "date": {
      if (v === "$today") return { value: new Date(env.now ?? Date.now()).toISOString().slice(0, 10) };
      const s = typeof v === "string" ? isoDate(v) : null;
      return s ? { value: s } : { error: msg("「{column}」要是日期，格式 YYYY-MM-DD") };
    }
    case "datetime": {
      if (v === "$now") return { value: new Date(env.now ?? Date.now()).toISOString() };
      const s = isoDatetime(v);
      return s ? { value: s } : { error: msg("「{column}」要是 ISO 8601 时间，例如 2026-10-09T09:30:00+08:00") };
    }
    case "single_select": {
      if (typeof v !== "string") return { error: msg("「{column}」要是选项之一") };
      return col.options?.some((o) => o.value === v) ? { value: v } : { error: msg("「{column}」：「{value}」不是可选的值"), params: { value: v.slice(0, 50) } };
    }
    case "multi_select": {
      const arr = Array.isArray(v) ? v : typeof v === "string" ? [v] : null;
      if (!arr || arr.some((x) => typeof x !== "string")) return { error: msg("「{column}」要是选项的数组") };
      const uniq = [...new Set(arr as string[])];
      const bad = uniq.find((x) => !col.options?.some((o) => o.value === x));
      if (bad !== undefined) return { error: msg("「{column}」：「{value}」不是可选的值"), params: { value: bad.slice(0, 50) } };
      // 按选项顺序存：同样的选择存成同样的值
      return { value: col.options!.map((o) => o.value).filter((x) => uniq.includes(x)) };
    }
    case "link": {
      if (typeof v !== "string") return { error: msg("「{column}」要是 http(s) 链接") };
      let ok = false;
      try {
        const u = new URL(v);
        ok = u.protocol === "https:" || u.protocol === "http:";
      } catch {
        ok = false;
      }
      if (!ok) return { error: msg("「{column}」要是 http(s) 链接") };
      const max = slotted ? SLOT_TEXT_MAX : 2000;
      return v.length > max ? { error: msg("「{column}」不能超过 {n} 个字"), params: { n: max } } : { value: v };
    }
    case "email": {
      if (typeof v !== "string" || v.length > 254 || !EMAIL_RE.test(v)) return { error: msg("「{column}」不是合法的邮箱地址") };
      return { value: v.toLowerCase() };
    }
    case "user": {
      if (v === "$me") return env.userId ? { value: env.userId } : { value: undefined };
      if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) return { error: msg("「{column}」要是工作空间成员的用户 id") };
      return { value: v };
    }
    case "json": {
      let text: string;
      try {
        text = JSON.stringify(v);
      } catch {
        return { error: msg("「{column}」要是可以序列化的 JSON") };
      }
      if (text === undefined) return { error: msg("「{column}」要是可以序列化的 JSON") };
      if (Buffer.byteLength(text) > JSON_MAX_BYTES) return { error: msg("「{column}」JSON 不能超过 32 KB") };
      return { value: JSON.parse(text) };
    }
  }
}

/** 列的校验错误 → 400 invalid_row：message 里是列的显示名，details 给程序（列名与原因的源文案） */
export function rowError(col: Pick<TableColumn, "name" | "title">, error: string, params?: Params, extra: Record<string, unknown> = {}): never {
  throw new ApiError(400, error, { params: { ...params, column: col.title || col.name }, code: "invalid_row", details: { column: col.name, ...extra } });
}

/** 系统字段以外、manifest 里没有的键 → unknown_column */
function unknownColumn(name: string): never {
  throw new ApiError(400, msg("没有列「{column}」"), { params: { column: name.slice(0, 60) }, code: "unknown_column", details: { column: name.slice(0, 60) } });
}

/**
 * 一行的输入 → 存储的 JSON（只含非空的生效列）。
 *   insert：缺的列用 default（$me / $now / $today 按 env），必填列不能为空；
 *   patch：只改给了的列（null / 空 = 清空），与 existing 合并后再检查必填。
 * 以 _ 开头的键（系统字段，例如把读出来的行整个传回来）忽略。user 列的成员检查由调用方做（usersOf 收集）。
 */
export function buildRow(schema: StoredSchema, input: unknown, o: { mode: "insert" | "patch"; existing?: Record<string, unknown>; env?: ValueEnv }): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ApiError(400, msg("行要是一个对象，例如 { \"name\": \"…\" }"), { code: "invalid_row" });
  const cols = activeColumns(schema);
  const byName = new Map(cols.map((c) => [c.name, c]));
  const given = input as Record<string, unknown>;
  for (const k of Object.keys(given)) if (!k.startsWith("_") && !byName.has(k)) unknownColumn(k);
  const out: Record<string, unknown> = o.mode === "patch" ? { ...(o.existing ?? {}) } : {};
  // 停用列的数据原样留着（patch 时 existing 里有；insert 时没有）
  for (const c of cols) {
    const has = Object.prototype.hasOwnProperty.call(given, c.name);
    if (o.mode === "patch" && !has) continue;
    let raw = has ? given[c.name] : undefined;
    if (o.mode === "insert" && isEmpty(raw) && c.default !== undefined) raw = c.default;
    const r = normalizeValue(c, raw, o.env);
    if ("error" in r) rowError(c, r.error, r.params);
    if (r.value === undefined) delete out[c.name];
    else out[c.name] = r.value;
  }
  for (const c of cols) if (c.required && isEmpty(out[c.name])) rowError(c, msg("「{column}」不能为空"));
  return out;
}

/** 这一行里出现的 user 列的值（调用方批量检查是不是本空间成员） */
export function usersOf(schema: StoredSchema, value: Record<string, unknown>): string[] {
  return activeColumns(schema)
    .filter((c) => c.type === "user" && typeof value[c.name] === "string")
    .map((c) => value[c.name] as string);
}

/** 主键：声明了 primaryKey 就是那一列的规范字符串，否则 null（调用方生成） */
export function keyOf(schema: StoredSchema, value: Record<string, unknown>): string | null {
  if (!schema.primaryKey) return null;
  const v = value[schema.primaryKey];
  if (v === undefined) return null;
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** get / update / delete 收到的 id → 存储的 key（数字主键接受数字或数字字符串） */
export function keyFromId(schema: StoredSchema, id: unknown): string | null {
  if (typeof id === "number" && Number.isFinite(id)) return schema.primaryKey ? JSON.stringify(id) : null;
  if (typeof id !== "string" || !id || id.length > KEY_MAX) return null;
  if (!schema.primaryKey) return id;
  const pk = schema.columns.find((c) => c.name === schema.primaryKey)!;
  if (NUMERIC_TYPES.has(pk.type)) {
    const r = normalizeValue(pk, id);
    return "value" in r && r.value !== undefined ? JSON.stringify(r.value) : null;
  }
  const r = normalizeValue(pk, id);
  return "value" in r && typeof r.value === "string" ? r.value : null;
}

/** 系统生成的主键：r + 时间 + 进程内序号 + 随机。同一毫秒里（insertMany）按生成顺序递增，「按创建时间」排序时同值也保持插入顺序 */
let keySeq = 0;
export function newRowKey(): string {
  keySeq = (keySeq + 1) % 36 ** 4;
  return "r" + Date.now().toString(36) + keySeq.toString(36).padStart(4, "0") + createHash("sha256").update(String(Math.random()) + process.hrtime.bigint()).digest("hex").slice(0, 8);
}

/** 槽位的值：文本类 → 字符串，数值类与布尔 → 数字，唯一 → 规范字符串，组合唯一 → 组合键的哈希；没值的槽位是 null */
export type SlotValues = { t1: string | null; t2: string | null; t3: string | null; t4: string | null; n1: number | null; n2: number | null; n3: number | null; n4: number | null; u1: string | null; u2: string | null };
export function slotValues(schema: StoredSchema, value: Record<string, unknown>): SlotValues {
  const out: Record<Slot, string | number | null> = { t1: null, t2: null, t3: null, t4: null, n1: null, n2: null, n3: null, n4: null, u1: null, u2: null };
  for (const c of activeColumns(schema)) {
    if (!c.slot) continue;
    const v = value[c.name];
    if (v === undefined || v === null) continue;
    if (c.slot.startsWith("u")) out[c.slot] = typeof v === "string" ? v : JSON.stringify(v);
    else if (c.slot.startsWith("n")) out[c.slot] = typeof v === "boolean" ? (v ? 1 : 0) : Number(v);
    else out[c.slot] = String(v);
  }
  for (const u of schema.uniques ?? []) if (u.slot) out[u.slot] = compositeKey(u.columns, value);
  return out as SlotValues;
}

/**
 * 组合唯一的键：各列规范化之后的值（buildRow 已经做过：文本去首尾空白、邮箱转小写、数字统一、时间转 UTC、日期补零）
 * 按列名排序拼成 JSON 再取 sha256。任一列为空 → null（不参与唯一，与单列 unique 和 SQL 的 NULL 一致）。
 */
export function compositeKey(columns: string[], value: Record<string, unknown>): string | null {
  const names = [...columns].sort();
  const parts: unknown[] = [];
  for (const n of names) {
    const v = value[n];
    if (v === undefined || v === null || (typeof v === "string" && v === "")) return null;
    parts.push([n, v]);
  }
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/**
 * 给生效的索引 / 唯一列、组合唯一分配槽位：沿用之前的槽位（同一种），其余按顺序找空的。
 * 唯一槽位 u1、u2 由列上的 unique 与组合唯一共用（manifest 检查保证合计不超过 2 个）。
 */
export function assignSlots(
  columns: StoredColumn[],
  primaryKey: string | undefined,
  previous: Map<string, Slot | undefined> = new Map(),
  composites: string[][] = [],
  previousComposites: Map<string, Slot | undefined> = new Map(),
): { columns: StoredColumn[]; uniques?: CompositeUnique[] } {
  const used = new Set<Slot>();
  const want = (c: StoredColumn): "t" | "n" | "u" | null => (c.archived || c.name === primaryKey ? null : c.unique ? "u" : c.index ? slotKind(c.type) : null);
  const out = columns.map((c) => ({ ...c, slot: undefined as Slot | undefined }));
  const uniques: CompositeUnique[] = composites.map((cols) => ({ columns: [...cols] }));
  for (const c of out) {
    const w = want(c);
    const prev = previous.get(c.name);
    if (w && prev && prev.startsWith(w) && !used.has(prev)) {
      c.slot = prev;
      used.add(prev);
    }
  }
  for (const u of uniques) {
    const prev = previousComposites.get(compositeId(u.columns));
    if (prev && prev.startsWith("u") && !used.has(prev)) {
      u.slot = prev;
      used.add(prev);
    }
  }
  const pools: Record<"t" | "n" | "u", Slot[]> = { u: ["u1", "u2"], t: ["t1", "t2", "t3", "t4"], n: ["n1", "n2", "n3", "n4"] };
  for (const c of out) {
    const w = want(c);
    if (!w || c.slot) continue;
    const free = pools[w].find((s) => !used.has(s));
    if (free) {
      c.slot = free;
      used.add(free);
    }
  }
  for (const u of uniques) {
    if (u.slot) continue;
    const free = pools.u.find((s) => !used.has(s));
    if (free) {
      u.slot = free;
      used.add(free);
    }
  }
  const cols = out.map((c) => {
    if (!c.slot) {
      const { slot: _s, ...rest } = c;
      return rest;
    }
    return c;
  });
  return uniques.length ? { columns: cols, uniques } : { columns: cols };
}

// ---------------------------------------------------------------- 表结构变更

export type ColumnPlan = { name: string; from?: StoredColumn; source?: string; to: StoredColumn; typeChanged: boolean };
export type SchemaPlan = {
  next: StoredSchema;
  /** 需要逐行改写（列的数据、类型、默认、约束、槽位任何一项变了） */
  rewrite: boolean;
  /** 结构上就不允许的变更（改 scope、改主键）：发布时拒绝 */
  refused: { message: string; params: Params }[];
  columns: ColumnPlan[];
  /** 人能读的变更摘要（审计） */
  changes: string[];
};

/** 数据相关的部分（决定要不要改写行）；标题、说明、选项的显示名不算 */
function dataShape(s: StoredSchema) {
  return JSON.stringify({
    pk: s.primaryKey ?? null,
    cols: s.columns.map((c) => [c.name, c.type, !!c.archived, c.slot ?? null, !!c.required, c.default ?? null, c.maxLength ?? null, (c.options ?? []).map((o) => o.value)]),
    uniques: (s.uniques ?? []).map((u) => [compositeId(u.columns), u.slot ?? null]),
  });
}
export const schemaHash = (s: StoredSchema) => createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 32);

/** 第一次建表：manifest 的表 → 存储的结构 */
export function initialSchema(spec: TableSpec): StoredSchema {
  const { columns, uniques } = assignSlots(
    spec.columns.map(({ renamedFrom: _r, ...c }) => c),
    spec.primaryKey,
    new Map(),
    spec.unique ?? [],
  );
  return { v: 1, name: spec.name, title: spec.title, description: spec.description, scope: spec.scope, ...(spec.primaryKey ? { primaryKey: spec.primaryKey } : {}), rowPolicy: spec.rowPolicy, columns, ...(uniques ? { uniques } : {}) };
}

/**
 * 从存储的结构（当前）到 manifest 的表（目标）的变更计划（§5）：
 *   按名字对上列（停用的也算），对不上的看 renamedFrom；目标里没有的旧列停用（数据保留）。
 *   改 scope / 主键 → refused。类型、约束变化由 transformRow 逐行检查。
 */
export function planSchema(stored: StoredSchema, spec: TableSpec): SchemaPlan {
  const refused: SchemaPlan["refused"] = [];
  const changes: string[] = [];
  if (stored.scope !== spec.scope) refused.push({ message: msg("表「{table}」不能把 scope 从 {from} 改成 {to}：请用一个新的表名"), params: { table: spec.name, from: stored.scope, to: spec.scope } });
  if ((stored.primaryKey ?? "") !== (spec.primaryKey ?? "")) refused.push({ message: msg("表「{table}」不能改主键：请用一个新的表名"), params: { table: spec.name } });
  const old = new Map(stored.columns.map((c) => [c.name, c]));
  const declared = new Set(spec.columns.map((c) => c.name));
  const claimed = new Set<string>();
  const plans: ColumnPlan[] = [];
  for (const c of spec.columns) {
    const { renamedFrom, ...to } = c;
    let from = old.get(c.name);
    let source: string | undefined = from ? c.name : undefined;
    if (!from && renamedFrom && old.has(renamedFrom) && !declared.has(renamedFrom) && !claimed.has(renamedFrom)) {
      from = old.get(renamedFrom);
      source = renamedFrom;
      changes.push(`rename ${renamedFrom} -> ${c.name}`);
    }
    if (source) claimed.add(source);
    if (!from) changes.push(`add ${c.name}`);
    else if (from.archived) changes.push(`restore ${c.name}`);
    const typeChanged = !!from && from.type !== to.type;
    if (typeChanged) changes.push(`type ${c.name} ${from!.type} -> ${to.type}`);
    if (spec.primaryKey === c.name && typeChanged) refused.push({ message: msg("表「{table}」的主键列「{column}」不能改类型"), params: { table: spec.name, column: c.name } });
    plans.push({ name: c.name, from, source, to, typeChanged });
  }
  const archived: StoredColumn[] = [];
  for (const c of stored.columns) {
    if (claimed.has(c.name)) continue;
    if (!c.archived) changes.push(`archive ${c.name}`);
    const { slot: _s, ...rest } = c;
    archived.push({ ...rest, archived: true });
  }
  const previous = new Map(stored.columns.map((c) => [c.name, c.slot]));
  for (const p of plans) if (p.source && p.source !== p.name) previous.set(p.name, p.from?.slot);
  const previousComposites = new Map((stored.uniques ?? []).map((u) => [compositeId(u.columns), u.slot]));
  const { columns, uniques } = assignSlots([...plans.map((p) => p.to as StoredColumn), ...archived], spec.primaryKey, previous, spec.unique ?? [], previousComposites);
  const next: StoredSchema = { v: 1, name: spec.name, title: spec.title, description: spec.description, scope: spec.scope, ...(spec.primaryKey ? { primaryKey: spec.primaryKey } : {}), rowPolicy: spec.rowPolicy, columns, ...(uniques ? { uniques } : {}) };
  const uqBefore = new Set((stored.uniques ?? []).map((u) => compositeId(u.columns)));
  const uqAfter = new Set((spec.unique ?? []).map(compositeId));
  for (const id of uqAfter) if (!uqBefore.has(id)) changes.push(`unique add ${id}`);
  for (const id of uqBefore) if (!uqAfter.has(id)) changes.push(`unique drop ${id}`);
  for (const c of columns) {
    const before = stored.columns.find((x) => x.name === c.name);
    if (before && !before.archived && !c.archived && JSON.stringify({ ...before, slot: null }) !== JSON.stringify({ ...c, slot: null }) && !changes.some((x) => x.endsWith(` ${c.name}`) || x.includes(` ${c.name} `)))
      changes.push(`update ${c.name}`);
  }
  const rewrite = dataShape(stored) !== dataShape(next) || plans.some((p) => p.source && p.source !== p.name);
  return { next, rewrite, refused, columns: plans, changes };
}

/** 类型转换（§5）：转不了返回 error */
export function convertValue(v: unknown, from: ColumnType, to: TableColumn): Normalized {
  if (v === undefined || v === null) return { value: undefined };
  if (from === to.type) return { value: v };
  if (to.type === "text" || to.type === "long_text") {
    const s = from === "json" ? JSON.stringify(v) : Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "true" : "false") : String(v);
    return { value: s };
  }
  if (NUMERIC_TYPES.has(to.type) && NUMERIC_TYPES.has(from)) return { value: v };
  if (to.type === "multi_select" && from === "single_select") return { value: [v] };
  if (to.type === "single_select" && from === "multi_select") {
    const arr = Array.isArray(v) ? v : [];
    if (arr.length > 1) return { error: msg("「{column}」有多个选项，改成单选会丢数据") };
    return { value: arr[0] };
  }
  if (to.type === "datetime" && from === "date") return { value: `${v}T00:00:00.000Z` };
  if (to.type === "date" && from === "datetime") {
    const s = String(v);
    if (!s.endsWith("T00:00:00.000Z")) return { error: msg("「{column}」带有时间，改成日期会丢数据") };
    return { value: s.slice(0, 10) };
  }
  if (TEXTUAL.has(from) && from !== "user") {
    if (to.type === "boolean") {
      const s = String(v).trim().toLowerCase();
      if (["true", "1", "yes", "是", "はい"].includes(s)) return { value: true };
      if (["false", "0", "no", "否", "いいえ"].includes(s)) return { value: false };
      return { error: msg("「{column}」要是 true 或 false") };
    }
    return { value: v };
  }
  return { error: msg("「{column}」不能从 {from} 转换成 {to}"), params: { from, to: to.type } };
}

export type RowProblem = { column: string; reason: string; params?: Params };

/**
 * 按计划改写一行：改名、类型转换、按新约束重新校验、给空值补 default（$me → 这行的创建人，$now → 这行的创建时间）。
 * 停用列的数据原样保留。转不了的值记进 problems（发布时检查用它拒绝；首访迁移时把这个值清空）。
 */
export function transformRow(plan: SchemaPlan, value: Record<string, unknown>, meta: { createdBy: string; createdAt: number }): { value: Record<string, unknown>; problems: RowProblem[] } {
  const out: Record<string, unknown> = {};
  const problems: RowProblem[] = [];
  const claimed = new Set(plan.columns.map((p) => p.source).filter(Boolean) as string[]);
  // 停用列（以及停用之前就停用的）：数据留着
  for (const [k, v] of Object.entries(value)) if (!claimed.has(k) && plan.next.columns.some((c) => c.name === k && c.archived)) out[k] = v;
  const env = { userId: meta.createdBy, now: meta.createdAt };
  for (const p of plan.columns) {
    let v = p.source ? value[p.source] : undefined;
    if (p.typeChanged && p.from) {
      const c = convertValue(v, p.from.type, p.to);
      if ("error" in c) {
        problems.push({ column: p.name, reason: c.error, params: c.params });
        v = undefined;
      } else v = c.value;
    }
    let r = normalizeValue(p.to, v, env);
    if ("error" in r) {
      problems.push({ column: p.name, reason: r.error, params: r.params });
      r = { value: undefined };
    }
    let final = (r as { value: unknown }).value;
    if (final === undefined && p.to.default !== undefined && (!p.from || p.from.archived || p.to.required)) {
      const d = normalizeValue(p.to, p.to.default, env);
      if ("value" in d) final = d.value;
    }
    if (final === undefined && p.to.required) problems.push({ column: p.name, reason: msg("「{column}」不能为空") });
    if (final !== undefined) out[p.name] = final;
  }
  return { value: out, problems };
}
