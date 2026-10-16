/**
 * 来源记录 → 本体属性的取值（计划 §A.3、§0.1「map 增加 find」）：JSON Pointer、常量、少量变换。不执行任意代码。
 * 变换顺序：取值（path）→ find → regex（取第一个分组；取到的是对象或数组时在它的 JSON 里找）→ split → trim → lower → parseDate → scale → default。
 */
import { msg, type Params } from "../i18n/index.ts";
import { checkRegex, ExprError, type ExprIssue } from "./expr.ts";
import { checkTemplate, renderString } from "./template.ts";
import type { MapExpr } from "./types.ts";

// ---------------------------------------------------------------- JSON Pointer（RFC 6901）

const unescape = (s: string) => s.replace(/~1/g, "/").replace(/~0/g, "~");
const escape = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

export const isPointer = (p: unknown): p is string => typeof p === "string" && (p === "" || p.startsWith("/"));

/** 指针拆成段；"" = 整个文档 */
export function pointerParts(p: string): string[] {
  if (!isPointer(p)) throw new ExprError(msg("「{pointer}」不是 JSON Pointer（要以 / 开头）"), { pointer: String(p).slice(0, 60) });
  return p === "" ? [] : p.slice(1).split("/").map(unescape);
}

export const toPointer = (parts: string[]) => parts.map((x) => "/" + escape(x)).join("");

/** 按指针取值；路径不存在返回 undefined */
export function getPointer(doc: unknown, p: string): unknown {
  let cur = doc;
  for (const part of pointerParts(p)) {
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9][0-9]*)$/.test(part)) return undefined;
      cur = cur[Number(part)];
    } else if (cur && typeof cur === "object") {
      if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
      cur = (cur as Record<string, unknown>)[part];
    } else return undefined;
  }
  return cur;
}

/** 按指针写值（返回新对象，不改原对象）；中间缺的层级补成对象。翻页时把游标写进 input 用 */
export function setPointer<T>(doc: T, p: string, value: unknown): T {
  const parts = pointerParts(p);
  if (!parts.length) return value as T;
  const [head, ...rest] = parts;
  const base: Record<string, unknown> = Array.isArray(doc) ? ([...doc] as unknown as Record<string, unknown>) : doc && typeof doc === "object" ? { ...(doc as Record<string, unknown>) } : {};
  if (head === "__proto__" || head === "constructor" || head === "prototype") throw new ExprError(msg("「{pointer}」不是 JSON Pointer（要以 / 开头）"), { pointer: p.slice(0, 60) });
  base[head] = rest.length ? setPointer(base[head], toPointer(rest), value) : value;
  return base as T;
}

// ---------------------------------------------------------------- 取值

export type MapEnv = { setting?: Record<string, unknown> };
export type MapIssue = { property: string; message: string; params?: Params };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i;

function validDate(y: string, m: string, d: string): string | null {
  const dt = new Date(Date.UTC(+y, +m - 1, +d));
  return dt.getUTCFullYear() === +y && dt.getUTCMonth() === +m - 1 && dt.getUTCDate() === +d ? `${y}-${m}-${d}` : null;
}
const isoOfMs = (ms: number) => {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function parseDate(v: unknown, how: "iso" | "ymd" | "unix_s" | "unix_ms"): string | null {
  if (how === "unix_s" || how === "unix_ms") {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (!Number.isFinite(n)) return null;
    return isoOfMs(how === "unix_s" ? n * 1000 : n);
  }
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (how === "ymd") {
    const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s);
    return m ? validDate(m[1], m[2], m[3]) : null;
  }
  const d = DATE_RE.exec(s);
  if (d) return validDate(d[1], d[2], d[3]);
  if (!DATETIME_RE.test(s)) return null;
  return isoOfMs(new Date(s.replace(" ", "T")).getTime());
}

const toNumber = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
/** 乘以 scale；按 15 位有效数字收尾，避免 1230000 × 1e-6 = 1.2299999999999998 */
const scaled = (n: number, k: number) => Number((n * k).toPrecision(15));

/** 一个属性取值。抛 ExprError 表示这条记录这个属性转不过来 */
export function applyMapExpr(record: unknown, m: MapExpr, env: MapEnv = {}): unknown {
  if (typeof m === "string") return getPointer(record, m) ?? null;
  if ("const" in m) return m.const;
  let v: unknown = getPointer(record, m.path);
  if (m.find) {
    const where = Object.entries(m.find.where).map(([k, w]) => [k, String(renderString(w, { setting: env.setting }))] as const);
    const hit = Array.isArray(v) ? v.find((el) => where.every(([k, w]) => String(isPointer(k) ? getPointer(el, k) : (el as Record<string, unknown> | null)?.[k]) === w)) : undefined;
    v = hit === undefined ? undefined : getPointer(hit, m.find.path);
  }
  if (v !== undefined && v !== null) {
    if (m.regex !== undefined) {
      const bad = checkRegex(m.regex);
      if (bad) throw new ExprError(bad.message, bad.params);
      // 对象、数组按 JSON 找（例如 Meta 活动下几条广告的创意：落地页链接可能在 link_data、视频的行动号召或动态素材里）
      const text = typeof v === "object" ? JSON.stringify(v) : String(v);
      const r = new RegExp(m.regex, "u").exec(text.slice(0, 20_000));
      v = r ? (r[1] ?? r[0]) : null;
    }
    if (v !== null && m.split) {
      const parts = String(v).split(m.split.sep);
      const i = m.split.index < 0 ? parts.length + m.split.index : m.split.index;
      v = parts[i] ?? null;
    }
    if (typeof v === "string" && m.trim) v = v.trim();
    if (typeof v === "string" && m.lower) v = v.toLowerCase();
    if (v !== null && m.parseDate) {
      const d = parseDate(v, m.parseDate);
      if (d === null) throw new ExprError(msg("「{value}」不是能识别的日期"), { value: String(v).slice(0, 60) });
      v = d;
    }
    if (v !== null && m.scale !== undefined) {
      const n = toNumber(v);
      if (n === null) throw new ExprError(msg("「{value}」不是数字"), { value: String(v).slice(0, 60) });
      v = scaled(n, m.scale);
    }
    // 乘以同一条记录里的另一个数（比例 × 次数 → 次数）；另一个数缺了是 null，不报错
    if (v !== null && m.times !== undefined) {
      const n = toNumber(v);
      if (n === null) throw new ExprError(msg("「{value}」不是数字"), { value: String(v).slice(0, 60) });
      const k = toNumber(getPointer(record, m.times));
      v = k === null ? null : scaled(n, k);
    }
  }
  if ((v === undefined || v === null) && m.default !== undefined) return m.default;
  return v ?? null;
}

/** 一条记录按映射取出全部属性；转不过来的属性记一条问题、值为 null，其余照常 */
export function applyMap(record: unknown, map: Record<string, MapExpr>, env: MapEnv = {}): { value: Record<string, unknown>; errors: MapIssue[] } {
  const value: Record<string, unknown> = {};
  const errors: MapIssue[] = [];
  for (const [property, m] of Object.entries(map)) {
    try {
      value[property] = applyMapExpr(record, m, env);
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      value[property] = null;
      errors.push({ property, message: e.message, params: e.params });
    }
  }
  return { value, errors };
}

/** 定义校验：指针、正则、find、scale、split */
export function checkMapExpr(m: unknown): ExprIssue[] {
  const issues: ExprIssue[] = [];
  const ptr = (p: unknown) => {
    if (!isPointer(p)) issues.push({ message: msg("「{pointer}」不是 JSON Pointer（要以 / 开头）"), params: { pointer: String(p).slice(0, 60) } });
  };
  if (typeof m === "string") {
    ptr(m);
    return issues;
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) return [{ message: msg("取值要写成 JSON Pointer、{ const } 或 { path, … }") }];
  if ("const" in m) return issues;
  const x = m as Exclude<MapExpr, string | { const: unknown }>;
  ptr(x.path);
  if (x.regex !== undefined) {
    const bad = checkRegex(x.regex);
    if (bad) issues.push(bad);
  }
  if (x.times !== undefined) ptr(x.times);
  if (x.scale !== undefined && (typeof x.scale !== "number" || !Number.isFinite(x.scale) || x.scale === 0)) issues.push({ message: msg("scale 要是不为 0 的数字") });
  if (x.split !== undefined && (typeof x.split?.sep !== "string" || !x.split.sep || !Number.isInteger(x.split.index))) issues.push({ message: msg("split 要写成 { sep: 分隔符, index: 第几段 }") });
  if (x.find !== undefined) {
    if (!x.find || typeof x.find.where !== "object" || !Object.keys(x.find.where ?? {}).length) issues.push({ message: msg("find 要写 where 条件") });
    else {
      issues.push(...checkTemplate(x.find.where, (name) => name.startsWith("setting.")));
      ptr(x.find.path);
    }
  }
  return issues;
}
