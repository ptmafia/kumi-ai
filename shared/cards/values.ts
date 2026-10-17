// 卡片「数据字段」的三种写法（spec §3.4.2）：直接写的数字、$ref 引用、$calc 计算。这里只放纯函数：
// 识别、JSON Pointer 取值、数字字符串解析、核对容差、$calc 运算。核对流程在 resolve.ts。
import type { CalcOp, CalcValue, RefValue } from "./types.ts";
import { TEXT_NUMBER_SOURCE, writtenReadings } from "../locale-numbers.ts";

export const MAX_CALC_DEPTH = 3;
/** $ref 的写法：<toolCallId>#<JSON Pointer>（Pointer 为空表示整个结果） */
export const REF_PATTERN = /^[^#\s]{1,200}#(?:\/.*)?$/;

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const isRef = (v: unknown): v is RefValue => isObject(v) && typeof v.$ref === "string";
export const isCalc = (v: unknown): v is CalcValue => isObject(v) && isObject(v.$calc);

export function splitRef(ref: string): { stepId: string; pointer: string } {
  const i = ref.indexOf("#");
  return i < 0 ? { stepId: ref, pointer: "" } : { stepId: ref.slice(0, i), pointer: ref.slice(i + 1) };
}

/** RFC 6901 JSON Pointer；取不到返回 undefined */
export function getPointer(doc: unknown, pointer: string): unknown {
  if (pointer === "") return doc;
  if (!pointer.startsWith("/")) return undefined;
  let cur: unknown = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(key)) return undefined;
      cur = cur[Number(key)];
    } else if (isObject(cur)) {
      if (!Object.hasOwn(cur, key)) return undefined;
      cur = cur[key];
    } else return undefined;
  }
  return cur;
}

/** 写入 JSON Pointer 指向的位置（中间缺的对象补上）；修改后执行时把改过的字段写回参数用 */
export function setPointer(doc: Record<string, unknown>, pointer: string, value: unknown): void {
  const keys = pointer.slice(1).split("/").map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: any = doc;
  for (const k of keys.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k];
  }
  cur[keys.at(-1)!] = value;
}

export const isPointer = (p: unknown): p is string => typeof p === "string" && (p === "" || /^\/(?:[^~]|~[01])*$/.test(p));

const NUMBER_LIKE = new RegExp(String.raw`^\s*([+-])?\s*(?:[$¥￥€£₩]|R\$)?\s*(${TEXT_NUMBER_SOURCE}|[.,]\d+)\s*(%|％)?\s*$`);

/**
 * 数字或数字字符串（"1,234.5"、"12.3%"、"¥38.6"、"1.234,56"、"12,5 %"）→ 数值；percent 表示原文带 %（值不换算）。
 * 各地写法都认（shared/locale-numbers.ts）；「1.234」「1,234」这种两种读法都通的按主读法（「1,234」= 1234，「1.234」= 1.234），alts 是另一种读法。
 */
export function parseNumberLike(v: unknown): { value: number; percent: boolean; decimals: number; alts?: number[] } | null {
  if (typeof v === "number") return Number.isFinite(v) ? { value: v, percent: false, decimals: decimalsOf(v) } : null;
  if (typeof v !== "string") return null;
  // 一个数写出来不会这么长：长串（命令输出、大段文字）不整段去试——NUMBER_LIKE 里几个相邻的 \s* 在长空白串上会回溯到卡死
  if (v.length > 64) return null;
  const m = NUMBER_LIKE.exec(v);
  if (!m) return null;
  const rs = writtenReadings(/^[.,]/.test(m[2]) ? `0${m[2]}` : m[2]);
  if (!rs.length) return null;
  const neg = m[1] === "-";
  return { value: neg ? -rs[0].value : rs[0].value, percent: !!m[3], decimals: rs[0].decimals, ...(rs.length > 1 ? { alts: rs.slice(1).map((r) => (neg ? -r.value : r.value)) } : {}) };
}

export function decimalsOf(n: number): number {
  const s = String(n);
  if (/e/i.test(s)) return 0;
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}

/**
 * 直接写的数字能不能对上出处里的某个数：容差 = 写法显示精度的半个单位（写 12.3 能对上 12.34）；
 * 百分比互认（写 12.3 能对上 0.123，写 0.123 能对上 "12.3%"）。
 */
export function matchesAny(written: number, decimals: number, pool: Iterable<number>): boolean {
  const tol = 0.5 * 10 ** -decimals + 1e-9;
  const tolPct = 0.5 * 10 ** -(decimals + 2) + 1e-12;
  for (const c of pool) {
    if (Math.abs(written - c) <= tol) return true;
    if (Math.abs(written - c * 100) <= tol) return true;
    if (Math.abs(written - c / 100) <= tolPct) return true;
  }
  return false;
}

const TEXT_NUMBER_IN_TEXT = new RegExp(String.raw`(?<![\d.,])[+-]?[$¥￥€£₩]?(?:${TEXT_NUMBER_SOURCE})%?`, "g");

/** 从任意值里收集数字叶子（含数字字符串）；文本按词提取 */
export function collectNumbers(v: unknown, out: number[] = [], depth = 0): number[] {
  if (depth > 32) return out;
  if (typeof v === "number") {
    if (Number.isFinite(v)) out.push(v);
  } else if (typeof v === "string") {
    // 文字里的数按各地写法的全部读法收（「1.234」收 1.234 和 1234）：出处池宽一点，不因写法误判没有出处
    const whole = parseNumberLike(v);
    if (whole) out.push(whole.value, ...(whole.alts ?? []));
    else {
      for (const m of v.matchAll(TEXT_NUMBER_IN_TEXT)) {
        const p = parseNumberLike(m[0]);
        if (p) out.push(p.value, ...(p.alts ?? []));
      }
      // 「.」作小数、「,」作分隔的写法另收一遍：逗号分隔的原文（CSV「Meta,52000,61000」）里每个数都要收得到
      for (const m of v.matchAll(/[+-]?[$¥￥€£₩]?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|[+-]?[$¥￥€£₩]?\d+(?:\.\d+)?%?/g)) {
        const p = parseNumberLike(m[0]);
        if (p) out.push(p.value);
      }
    }
  } else if (Array.isArray(v)) for (const x of v) collectNumbers(x, out, depth + 1);
  else if (isObject(v)) for (const x of Object.values(v)) collectNumbers(x, out, depth + 1);
  return out;
}

/** $calc 运算。args 已经是数值（数组参数已展开成多个数）；算不出（参数个数不对、除以 0）返回 null */
export function calc(op: CalcOp, args: number[][]): number | null {
  const flat = args.flat();
  const first = args[0]?.[0];
  const second = args[1]?.[0];
  switch (op) {
    case "sum":
      return flat.length ? flat.reduce((a, b) => a + b, 0) : null;
    case "avg":
      return flat.length ? flat.reduce((a, b) => a + b, 0) / flat.length : null;
    case "min":
      return flat.length ? Math.min(...flat) : null;
    case "max":
      return flat.length ? Math.max(...flat) : null;
    case "ratio":
      return first === undefined || !second ? null : first / second;
    case "diff":
      return first === undefined || second === undefined ? null : first - second;
    case "pct_change":
      return first === undefined || !second ? null : (first - second) / second;
    case "share": {
      // a / 总和：第一个参数是 a，其余参数（可以是数组）加起来是总和
      const total = args.slice(1).flat().reduce((a, b) => a + b, 0);
      return first === undefined || !total ? null : first / total;
    }
  }
}

/** 每种运算要几个参数（数组参数算一个） */
export const CALC_ARITY: Record<CalcOp, { min: number; max?: number }> = {
  sum: { min: 1 },
  avg: { min: 1 },
  min: { min: 1 },
  max: { min: 1 },
  ratio: { min: 2, max: 2 },
  diff: { min: 2, max: 2 },
  pct_change: { min: 2, max: 2 },
  share: { min: 2 },
};

export function calcDepth(v: unknown): number {
  if (!isCalc(v)) return 0;
  const args = Array.isArray(v.$calc.args) ? v.$calc.args : [];
  return 1 + Math.max(0, ...args.map(calcDepth));
}
