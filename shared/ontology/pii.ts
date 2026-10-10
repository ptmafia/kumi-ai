/**
 * 个人信息打码（设计 §1.8、§4.3、§6.2；计划 M1-6）：live 结果里的 contact / personal 属性在离开服务端之前打码，
 * 原值不进模型上下文、卡片、会话记录与日志。
 * - contact：邮箱留首字母与域名（a***@example.com）；电话只留后 4 位（***8000）；其余留首字 + ***；
 * - personal：一律 ***（P0 不给原值：piiAccess / exposeToAgent 放到 P1）。
 */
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

/** 类型里有没有要打码的属性 */
export const hasPii = (props: Pick<PropertyDef, "pii">[]) => props.some(isMasked);
export const isPiiProperty = isMasked;
