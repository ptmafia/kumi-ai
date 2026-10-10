/**
 * 内存里的筛选（计划 M1-6）：live 查询拿到来源记录后，在 Kumi 里补齐没下推到平台的条件。
 * 写法与数据表 / stored 查询相同（server/engine/tables/query.ts）：{ 属性: 值 } 或 { 属性: { 运算符: 值 } }；
 * 语义尽量与 SQL 一致：null 不满足比较；contains 不分大小写；{ 属性: null } = 为空。
 */
import { msg } from "../i18n/index.ts";
import { ExprError } from "./expr.ts";
import { FILTER_OPS, type FilterOp } from "../tables.ts";

/** in 最多这么多个值 */
export const WHERE_MAX_IN = 500;
export const WHERE_MAX_CONDITIONS = 20;

export type Condition = { property: string; op: FilterOp; value: unknown };

/** 拆成一条条条件（校验运算符与数量；不合法抛 ExprError） */
export function whereConditions(where: unknown): Condition[] {
  if (where === undefined || where === null) return [];
  if (typeof where !== "object" || Array.isArray(where)) throw new ExprError(msg("where 要是对象，例如 { \"status\": \"open\", \"amount\": { \"gt\": 100 } }"));
  const out: Condition[] = [];
  for (const [property, cond] of Object.entries(where as Record<string, unknown>)) {
    const isOps = cond !== null && typeof cond === "object" && !Array.isArray(cond);
    const entries = isOps ? Object.entries(cond as Record<string, unknown>) : [["eq", cond] as [string, unknown]];
    if (isOps && !entries.length) throw new ExprError(msg("「{column}」的条件是空的"), { column: property });
    for (const [op, value] of entries) {
      if (!(FILTER_OPS as readonly string[]).includes(op)) throw new ExprError(msg("不认识的条件 {op}（可以用：{ops}）"), { op: String(op).slice(0, 20), ops: FILTER_OPS.join(", ") });
      if (op === "in" && (!Array.isArray(value) || value.length > WHERE_MAX_IN)) throw new ExprError(msg("in 要是数组，最多 {n} 个值"), { n: WHERE_MAX_IN });
      out.push({ property, op: op as FilterOp, value });
    }
  }
  if (out.length > WHERE_MAX_CONDITIONS) throw new ExprError(msg("条件最多 {n} 个"), { n: WHERE_MAX_CONDITIONS });
  return out;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

function cmp(a: unknown, b: unknown): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number" && typeof b === "string" && b.trim() !== "" && Number.isFinite(Number(b))) return a - Number(b);
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

const same = (a: unknown, b: unknown) => {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b);
  if (typeof a === "number" || typeof b === "number") return cmp(a, b) === 0;
  return String(a) === String(b);
};

export function matchCondition(rec: Record<string, unknown>, c: Condition): boolean {
  const v = rec[c.property];
  switch (c.op) {
    case "eq":
      return same(v, c.value);
    case "ne":
      return !same(v, c.value);
    case "in":
      return Array.isArray(c.value) && c.value.some((x) => same(v, x));
    case "contains":
      if (isEmpty(v)) return false;
      if (Array.isArray(v)) return v.some((x) => String(x).toLowerCase() === String(c.value).toLowerCase());
      return String(v).toLowerCase().includes(String(c.value ?? "").toLowerCase());
    case "empty":
      return isEmpty(v) === (c.value !== false);
    default: {
      const r = cmp(v, c.value);
      if (r === null) return false;
      return c.op === "gt" ? r > 0 : c.op === "gte" ? r >= 0 : c.op === "lt" ? r < 0 : r <= 0;
    }
  }
}

export function matchWhere(rec: Record<string, unknown>, where: unknown): boolean {
  return whereConditions(where).every((c) => matchCondition(rec, c));
}
