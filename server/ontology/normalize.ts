// 本体对象的值（设计 §1.2.1、§1.4 字段级验证规则、§1.7.2 槽位；计划 M1-5）：
// - 每个属性的值复用数据表的 normalizeValue（server/engine/tables/schema.ts），另加 phone（E.164）与 identifier（原样文本，保留前导零）；
// - 字段级验证规则：required、maxLength、min / max、pattern、options、类型；未知属性、停用属性拒绝，系统字段（_ 开头）忽略；
// - 槽位值：按发布时分配的槽位（slots.ts）产出 t / n / d / u 列，时间槽存毫秒（日期按 UTC 零点）。
import { ApiError } from "../store";
import { msg, type Params } from "../../shared/i18n/index.ts";
import { canonicalJson, sha256Hex } from "../../shared/ontology/hash.ts";
import { DATE_SLOTS, NUMBER_SLOTS, TEXT_SLOTS, UNIQUE_SLOTS, type ObjectTypeDef, type PropertyDef, type Slot } from "../../shared/ontology/types.ts";
import { compositeKey, normalizeValue, SLOT_TEXT_MAX } from "../engine/tables/schema.ts";
import { phoneValue } from "../../shared/ontology/import.ts";
import type { ColumnType } from "../../shared/tables.ts";

export const ALL_SLOTS: readonly Slot[] = [...TEXT_SLOTS, ...NUMBER_SLOTS, ...DATE_SLOTS, ...UNIQUE_SLOTS];
type TextSlot = (typeof TEXT_SLOTS)[number] | (typeof UNIQUE_SLOTS)[number];
type NumSlot = (typeof NUMBER_SLOTS)[number] | (typeof DATE_SLOTS)[number];
export type SlotRow = Record<TextSlot, string | null> & Record<NumSlot, number | null>;

const IDENTIFIER_MAX = 255;
const E164 = /^\+[1-9]\d{6,14}$/;

export function valueError(p: Pick<PropertyDef, "name" | "title">, message: string, params?: Params): never {
  throw new ApiError(400, message, { params: { ...params, column: p.title || p.name }, code: "invalid_value", details: { property: p.name } });
}

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

/** 一个属性的值：规范化 + 字段级验证规则；空值返回 undefined */
export function normalizeProp(p: PropertyDef, raw: unknown, env: { now?: number; userId?: string } = {}): unknown {
  if (isEmpty(raw)) return undefined;
  let v: unknown;
  if (p.type === "phone") {
    if (typeof raw !== "string" && typeof raw !== "number") valueError(p, msg("「{column}」要是国际格式的电话号码，例如 +8613800138000"));
    // 中国大陆手机号没写国家码：补 +86（导入、动作、API 写入同一套）
    const s = String(phoneValue(raw)).replace(/[\s\-().]/g, "");
    if (!E164.test(s)) valueError(p, msg("「{column}」要是国际格式的电话号码，例如 +8613800138000"));
    v = s;
  } else if (p.type === "identifier") {
    if (typeof raw !== "string" && typeof raw !== "number") valueError(p, msg("「{column}」要是文字"));
    const s = String(raw).trim();
    if (s.length > IDENTIFIER_MAX) valueError(p, msg("「{column}」不能超过 {n} 个字"), { n: IDENTIFIER_MAX });
    v = s;
  } else {
    const slotted = !!(p.index || p.unique || p.slot);
    const r = normalizeValue({ name: p.name, title: p.title, type: p.type as ColumnType, options: p.options, maxLength: p.maxLength, index: slotted }, raw, env);
    if ("error" in r) valueError(p, r.error, r.params);
    v = r.value;
    if (v === undefined) return undefined;
  }
  if (typeof v === "string" && p.slot && /^[tu]/.test(p.slot) && v.length > SLOT_TEXT_MAX) valueError(p, msg("「{column}」不能超过 {n} 个字"), { n: SLOT_TEXT_MAX });
  if (typeof v === "string" && p.maxLength !== undefined && Array.from(v).length > p.maxLength) valueError(p, msg("「{column}」不能超过 {n} 个字"), { n: p.maxLength });
  if (typeof v === "number") {
    if (p.min !== undefined && v < p.min) valueError(p, msg("「{column}」不能小于 {n}"), { n: p.min });
    if (p.max !== undefined && v > p.max) valueError(p, msg("「{column}」不能大于 {n}"), { n: p.max });
  }
  if (p.pattern && typeof v === "string") {
    let ok = false;
    try {
      ok = new RegExp(p.pattern).test(v);
    } catch {
      ok = false;
    }
    if (!ok) valueError(p, msg("「{column}」的格式不对"));
  }
  return v;
}

/** 生效的属性（不含停用的） */
export const activeProps = (props: PropertyDef[]) => props.filter((p) => !p.retired);

/**
 * 一个对象的值：insert 从空开始，patch 在 existing 上改（值为 null / 空串 = 清空）。
 * 返回只含有值的属性（键按属性定义顺序）。
 */
export function normalizeObject(
  t: Pick<ObjectTypeDef, "properties">,
  input: unknown,
  o: { mode: "insert" | "patch"; existing?: Record<string, unknown>; now?: number; userId?: string },
): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new ApiError(400, msg("value 要是对象"), { code: "invalid_value" });
  const props = activeProps(t.properties);
  const byName = new Map(props.map((p) => [p.name, p]));
  const next: Record<string, unknown> = o.mode === "patch" ? { ...(o.existing ?? {}) } : {};
  for (const [k, raw] of Object.entries(input as Record<string, unknown>)) {
    if (k.startsWith("_")) continue;
    const p = byName.get(k);
    if (!p) throw new ApiError(400, msg("没有属性「{name}」"), { params: { name: k.slice(0, 60) }, code: "unknown_property", details: { property: k.slice(0, 60) } });
    const v = normalizeProp(p, raw, o);
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  const out: Record<string, unknown> = {};
  for (const p of props) {
    if (next[p.name] !== undefined) out[p.name] = next[p.name];
    else if (p.required) valueError(p, msg("「{column}」是必填的"));
  }
  return out;
}

const dateMs = (type: string, v: unknown): number | null => {
  if (typeof v !== "string") return null;
  const ms = Date.parse(type === "date" ? `${v}T00:00:00.000Z` : v);
  return Number.isFinite(ms) ? ms : null;
};

/** 槽位列的值（全部 14 列，没值是 null）：文本 → 字符串，数值 / 布尔 → 数字，时间 → 毫秒，唯一 → 规范串，组合唯一 → 组合键哈希 */
export function objectSlots(t: Pick<ObjectTypeDef, "properties" | "uniques" | "uniqueSlots">, value: Record<string, unknown>): SlotRow {
  const out = Object.fromEntries(ALL_SLOTS.map((s) => [s, null])) as Record<Slot, string | number | null>;
  for (const p of t.properties) {
    if (!p.slot || p.retired) continue;
    const v = value[p.name];
    if (v === undefined || v === null) continue;
    const k = p.slot[0];
    if (k === "u" || k === "t") out[p.slot] = typeof v === "string" ? v : JSON.stringify(v);
    else if (k === "n") out[p.slot] = typeof v === "boolean" ? (v ? 1 : 0) : Number(v);
    else out[p.slot] = dateMs(p.type, v);
  }
  (t.uniques ?? []).forEach((cols, i) => {
    const s = t.uniqueSlots?.[i];
    if (s) out[s] = compositeKey(cols, value);
  });
  return out as SlotRow;
}

/** 值的哈希：规范化 JSON（键排序）的 sha256 */
export const valueHash = (value: unknown) => sha256Hex(canonicalJson(value));
