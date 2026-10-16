/**
 * 个人信息打码（设计 §1.8、§4.3、§6.2；计划 M1-6）：live 结果里的 contact / personal 属性在离开服务端之前打码，
 * 原值不进模型上下文、卡片、会话记录与日志。
 * - contact：邮箱留首字母与域名（a***@example.com）；电话只留后 4 位（***8000）；其余留首字 + ***；
 * - personal：一律 ***（P0 不给原值：piiAccess / exposeToAgent 放到 P1）。
 */
import { msg } from "../i18n/index.ts";
import type { PropertyDef } from "./types.ts";

export const MASK = "***";

const isMasked = (p: Pick<PropertyDef, "pii">) => p.pii === "contact" || p.pii === "personal" || p.pii === "sensitive";

export function maskPii(p: Pick<PropertyDef, "pii" | "type">, v: unknown): unknown {
  if (!isMasked(p) || v === null || v === undefined || v === "") return v ?? null;
  if (p.pii !== "contact") return MASK;
  const s = String(v);
  const at = s.lastIndexOf("@");
  if (p.type === "email" || (at > 0 && at < s.length - 1)) return at > 0 ? `${[...s][0]}${MASK}${s.slice(at)}` : MASK;
  if (p.type === "phone" || /^\+?[\d\s\-().]{7,}$/.test(s)) {
    const digits = s.replace(/\D/g, "");
    return digits.length > 4 ? `${MASK}${digits.slice(-4)}` : MASK;
  }
  return `${[...s][0]}${MASK}`;
}

/** 一条记录里所有个人信息属性打码（系统字段与没定义的键原样） */
export function maskRecord<T extends Record<string, unknown>>(props: Pick<PropertyDef, "name" | "pii" | "type">[], rec: T): T {
  let out: Record<string, unknown> | null = null;
  for (const p of props) {
    if (!isMasked(p) || !(p.name in rec)) continue;
    out ??= { ...rec };
    out[p.name] = maskPii(p, rec[p.name]);
  }
  return (out ?? rec) as T;
}

/**
 * 直接从原始 value 取对象的显示名时（不经 target.ts recordOf 的地方：审计页、分组规则）：标题属性是个人信息就打码；
 * 标题为空退回主键时，主键含个人信息也打码（与 recordOf 的 _key 同一规则）。
 */
export function maskedTitle(t: { properties: Pick<PropertyDef, "name" | "pii" | "type">[]; titleProperty?: string; primaryKey?: string[] }, value: Record<string, unknown>, key: string): string {
  const v = t.titleProperty ? value[t.titleProperty] : undefined;
  const raw = typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : "";
  if (raw) {
    const p = t.properties.find((x) => x.name === t.titleProperty);
    return p && isMasked(p) ? String(maskPii(p, raw)) : raw;
  }
  return (t.primaryKey ?? []).some((k) => t.properties.some((x) => x.name === k && isMasked(x))) ? MASK : key;
}

/** 类型里有没有要打码的属性 */
export const hasPii = (props: Pick<PropertyDef, "pii">[]) => props.some(isMasked);
export const isPiiProperty = isMasked;

// ---------------------------------------------------------------- 查询限制（计划 M2-10 补充；与 M1-6 实时查询同一条规则）

/** 个人信息属性只能按完整值筛选：等于、在列表里、为空 / 不为空 */
export const PII_FILTER_OPS = ["eq", "in", "empty"] as const;

export type PiiQuery = { where?: unknown; sort?: unknown; groupBy?: unknown; metrics?: unknown };
export type PiiQueryProblem = { code: "pii_filter" | "pii_sort" | "pii_group" | "pii_metric"; message: string; params: { name: string } };

const sortColumn = (s: unknown): string | null => (typeof s === "string" ? s.replace(/^-/, "") : s && typeof s === "object" && typeof (s as { column?: unknown }).column === "string" ? (s as { column: string }).column : null);
const groupColumn = (g: unknown): string | null => (typeof g === "string" ? g : g && typeof g === "object" && typeof (g as { column?: unknown }).column === "string" ? (g as { column: string }).column : null);

/**
 * 已存对象的查询里有没有试探个人信息的写法（contains / 比较、按它排序、按它分组、对它求最大最小）：
 * 有就返回业务语言的原因（源文案 + 参数）；where 的格式问题不在这里管（交给查询引擎）。
 */
export function piiQueryProblem(props: Pick<PropertyDef, "name" | "title" | "pii">[], q: PiiQuery, conditions: (where: unknown) => { property: string; op: string }[]): PiiQueryProblem | null {
  const pii = new Map(props.filter(isMasked).map((p) => [p.name, p.title || p.name]));
  if (!pii.size) return null;
  let conds: { property: string; op: string }[] = [];
  try {
    conds = conditions(q.where);
  } catch {
    conds = [];
  }
  for (const c of conds)
    if (pii.has(c.property) && !(PII_FILTER_OPS as readonly string[]).includes(c.op)) return { code: "pii_filter", message: msg("「{name}」是个人信息，只能按完整值筛选"), params: { name: pii.get(c.property)! } };
  const s = sortColumn(q.sort);
  if (s && pii.has(s)) return { code: "pii_sort", message: msg("「{name}」是个人信息，不能按它排序"), params: { name: pii.get(s)! } };
  const g = groupColumn(q.groupBy);
  if (g && pii.has(g)) return { code: "pii_group", message: msg("「{name}」是个人信息，不能按它分组统计"), params: { name: pii.get(g)! } };
  for (const m of Array.isArray(q.metrics) ? q.metrics : [])
    if (m && typeof m === "object" && pii.has(String((m as { column?: unknown }).column ?? "")) && (m as { op?: unknown }).op !== "count")
      return { code: "pii_metric", message: msg("「{name}」是个人信息，只能计数，不能算最大、最小这类值"), params: { name: pii.get(String((m as { column: string }).column))! } };
  return null;
}
