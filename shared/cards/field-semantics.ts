// 卡片引用的字段（UX 北极星 ②「非本体路径的数字守住同一套标准」，feat/ux-number-consistency；语言无关设计 WP5 #27）：
// 走 MCP / 集成工具（不经过本体）时，结果是「columns + 行数组」或带字段名的对象，卡片按下标或字段名引用。
// - 表头和单元格对齐：列 / 指标项声明 `field`（这一列显示结果里的哪个字段，照抄结果里的字段名），服务端核对 $ref 指到的就是这个字段；
//   按下标引用「columns + 行」的结果时必须声明（下标数错一位是这类卡片最常见的错，真实走查 10b）。不再从列名（各种语言的「独立用户」
//   「跳出率」）猜它说的是什么量。
// - 格式化与形态：从字段名（接口给的标识，不是给人看的文字）认形态（比率、平均、计数、时长），比率显示成百分比、毫秒换成「分秒」；
//   写成百分比的格子引用了人数 / 次数 / 时长字段时退回。认不出形态的不判。纯函数。
import { getPointer, isObject, isRef, splitRef } from "./values.ts";
import { declaredError } from "../declared/index.ts";
import type { CardDeclaredProblem } from "./declared.ts";

export type FieldKind = "rate" | "avg" | "duration" | "count";
export type FieldSem = { name: string; kinds: Set<FieldKind>; ms?: boolean };

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** 字段名（接口标识，小写、驼峰拆成下划线后）→ 形态；认不出时 null */
export function fieldSemantic(name: string): FieldSem | null {
  const n = snake(name.trim());
  if (!n || /^\d+$/.test(n)) return null;
  const kinds = new Set<FieldKind>();
  // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
  if (/(^|_)(rate|ratio|pct|percent|percentage|share|ctr|cvr)(_|$)/.test(n)) kinds.add("rate");
  // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
  if (/(^|_)(avg|average|mean)(_|$)|(^|_)per_/.test(n)) kinds.add("avg");
  // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
  if (/duration|time_?on|dwell|stay_?time/.test(n)) kinds.add("duration");
  // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
  if (!kinds.has("rate") && !kinds.has("avg") && (/(^|_)(count|cnt|num|number|total)(_|$)/.test(n) || /^(sessions|visits|users|uv|pv|clicks|impressions|orders|pageviews|page_views|visitors)$/.test(n))) kinds.add("count");
  // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
  const ms = /(^|_)(ms|millis|milliseconds?)(_|$)/.test(n);
  if (!kinds.size) return null;
  return { name, kinds, ...(ms ? { ms: true } : {}) };
}

const KIND_TEXT: Record<FieldKind, string> = { rate: "a rate", avg: "an average", duration: "a duration", count: "a count" };
const kindText = (ks: Set<FieldKind>) => [...ks].map((k) => KIND_TEXT[k]).join(" / ");

/**
 * 一个 $ref 指到的字段：「columns + 行数组」的结果按下标取 columns[j]（rows/0/17 → goal_…_count），同时带上工具给的字段说明
 * （metadata.column_meta / column_meta：fieldType ratio、unit ms）；对象行按键名（rows/0/spend → spend）。
 * 本体指标结果（value / numerator…）、认不出的位置返回 null。holder 是带 columns 的那一层的指针（找同一结果里别的字段用）
 */
export type FieldAt = { name: string; meta?: Record<string, unknown>; holder?: string; index?: number; parent: string };
export function fieldAt(doc: unknown, pointer: string): FieldAt | null {
  const parts = pointer.split("/").slice(1);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1].replace(/~1/g, "/").replace(/~0/g, "~");
  const parentPtr = "/" + parts.slice(0, -1).join("/");
  const parent = getPointer(doc, parentPtr);
  if (Array.isArray(parent) && /^\d+$/.test(last)) {
    for (let k = parts.length - 2; k >= 0; k--) {
      const ptr = k ? "/" + parts.slice(0, k).join("/") : "";
      const up = getPointer(doc, ptr);
      if (isObject(up) && Array.isArray(up.columns)) {
        const c = up.columns[Number(last)];
        const name = columnName(c);
        if (!name) return null;
        const meta = columnMeta(up, c, name);
        return { name, ...(meta ? { meta } : {}), holder: ptr, index: Number(last), parent: parentPtr };
      }
    }
    return null;
  }
  if (isObject(parent) && !/^\d+$/.test(last)) {
    // 本体指标结果的固定字段不算（它们有自己的口径与格式）
    // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
    if (/^(value|numerator|denominator|previous|change|diff|direction|previousDate|incomplete)$/.test(last)) return null;
    return { name: last, parent: parentPtr };
  }
  return null;
}
const columnName = (c: unknown): string | null => {
  const name = typeof c === "string" ? c : isObject(c) ? (c.name ?? c.key ?? c.id) : undefined;
  return typeof name === "string" && name ? name : null;
};
function columnMeta(holder: Record<string, unknown>, c: unknown, name: string): Record<string, unknown> | undefined {
  const metas = [isObject(holder.metadata) ? holder.metadata.column_meta : undefined, holder.column_meta, isObject(c) ? c : undefined];
  return metas.map((m) => (isObject(m) && m === c ? m : isObject(m) && isObject(m[name]) ? (m[name] as Record<string, unknown>) : undefined)).find(Boolean);
}

/** 字段的形态：字段名推断，工具给了字段说明（比率 / 毫秒）时以说明为准补上 */
function semOf(f: { name: string; meta?: Record<string, unknown> }): FieldSem | null {
  const sem = fieldSemantic(f.name) ?? { name: f.name, kinds: new Set<FieldKind>() };
  const t = String(f.meta?.fieldType ?? f.meta?.type ?? "").toLowerCase();
  const u = String(f.meta?.unit ?? "").toLowerCase();
  // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
  if (/ratio|rate|percent/.test(t) || /^(ratio|percent|%)$/.test(u)) {
    sem.kinds.delete("count");
    sem.kinds.add("rate");
  }
  // i18n-ignore：接口字段名 / 字段说明的约定写法（结构：不是给人看的文字；没命中就认不出形态，不补显示方式、不按形态退回）
  if (/^(ms|millis|milliseconds?)$/.test(u)) {
    sem.ms = true;
    sem.kinds.add("duration");
  }
  return sem.kinds.size ? sem : null;
}

/** 卡片里一格（$ref）引用到的字段与形态 */
export function cellField(v: unknown, doc: (stepId: string) => unknown): (FieldSem & { at: FieldAt }) | null {
  if (!isRef(v)) return null;
  const { stepId, pointer } = splitRef(v.$ref);
  const d = doc(stepId);
  if (d === undefined) return null;
  const at = fieldAt(d, pointer);
  const sem = at ? semOf(at) : null;
  return sem && at ? { ...sem, at } : null;
}

// ---------------------------------------------------------------- 列 / 指标项和引用的字段对齐（show_card 当场退回）

type Lookup = (stepId: string) => { ok: boolean; value: unknown; text: string; metric?: unknown } | undefined;

const docOfLookup = (lookup: Lookup) => (stepId: string) => {
  const s = lookup(stepId);
  // 本体指标结果有自己的口径与格式，不按字段名推断
  if (!s || !s.ok || s.metric) return undefined;
  return s.value !== undefined ? s.value : s.text;
};

/** 一列（整行 $ref + map 时用第一行拼出引用；逐格写的取前几格）的 $ref */
function columnRefs(rows: unknown, key: string): { $ref: string }[] {
  if (isObject(rows) && typeof rows.$ref === "string") {
    const map = isObject(rows.map) ? (rows.map as Record<string, unknown>) : null;
    const inner = map ? map[key] : `/${key}`;
    return typeof inner === "string" ? [{ $ref: `${rows.$ref}/0${inner}` }] : [];
  }
  return (Array.isArray(rows) ? rows : []).slice(0, 5).map((r) => (isObject(r) ? r[key] : undefined)).filter(isRef) as { $ref: string }[];
}

const NUMERIC = new Set(["number", "currency", "percent"]);
const sameName = (a: string, b: string) => a === b || a.trim().toLowerCase() === b.trim().toLowerCase();

/** 同一结果里的字段：下标 → 名字（退回文字里列出来，让模型按名字挑） */
function holderColumns(doc: unknown, at: FieldAt): { index: number; name: string; meta?: Record<string, unknown> }[] {
  if (at.holder === undefined) return [];
  const holder = getPointer(doc, at.holder);
  if (!isObject(holder) || !Array.isArray(holder.columns)) return [];
  return holder.columns.flatMap((c, j) => {
    const name = columnName(c);
    if (!name) return [];
    const meta = columnMeta(holder, c, name);
    return [{ index: j, name, ...(meta ? { meta } : {}) }];
  });
}

/**
 * 卡片里列 / 指标项和引用的字段对不上的格子（KPI 的每一项、表格的每个数字列）：
 * - 声明了 field：$ref 指到的字段就是它（不是 → mismatch，写明这个字段在第几个下标）；
 * - 没声明 field 时不要求（服务端按引用补，见 inferFields）；
 * - 写成百分比的格子引用的字段是人数 / 次数 / 平均 / 时长 → mismatch（列出同一结果里的比率字段）。
 * names：这次运行里取到的编号 → 名字（转化目标 goal_id → checkout_completed），写进退回文字，让模型按名字挑
 */
export function fieldProblems(spec: { type: string; data: unknown }, lookup: Lookup, names: ReadonlyMap<string, string> = new Map()): CardDeclaredProblem[] {
  const doc = docOfLookup(lookup);
  const out: CardDeclaredProblem[] = [];
  const named = (field: string) => {
    for (const [id, n] of names) if (id.length >= 8 && field.includes(id)) return `${field} (${n})`;
    return field;
  };
  const check = (path: string, label: string, refs: { $ref: string }[], declared: string | undefined, percent: boolean) => {
    for (const ref of refs) {
      const { stepId, pointer } = splitRef(ref.$ref);
      const d = doc(stepId);
      if (d === undefined) continue;
      const at = fieldAt(d, pointer);
      if (!at) continue;
      const cols = holderColumns(d, at);
      const list = () => cols.slice(0, 40).map((c) => `${c.index} ${named(c.name)}`).join(", ");
      const at2 = (name: string) => {
        const j = cols.find((c) => sameName(c.name, name));
        return j ? `${stepId}#${at.parent}/${j.index}` : isObject(getPointer(d, at.parent)) && getPointer(d, `${at.parent}/${name}`) !== undefined ? `${stepId}#${at.parent}/${name}` : null;
      };
      if (declared && !sameName(at.name, declared)) {
        const fix = at2(declared);
        out.push({
          ...declaredError("mismatch", `${path}.field`, `"${label}" declares field ${named(declared)} but $ref ${ref.$ref} is ${named(at.name)}.` + (fix ? ` ${named(declared)} is ${fix}.` : cols.length ? ` Fields in this result (index name): ${list()}.` : ` ${named(declared)} is not in this result.`)),
          detail: { label, ref: ref.$ref, field: at.name, declared, ...(fix ? { fix } : {}) },
        });
        return;
      }
      const sem = semOf(at);
      if (percent && sem && !sem.kinds.has("rate")) {
        const rates = cols.filter((c) => semOf(c)?.kinds.has("rate")).slice(0, 6).map((c) => `${stepId}#${at.parent}/${c.index} (${named(c.name)})`);
        out.push({
          ...declaredError("mismatch", `${path}`, `"${label}" is shown as a percentage but $ref ${ref.$ref} is ${named(at.name)}, ${kindText(sem.kinds)}.` + (rates.length ? ` Rate fields in this result: ${rates.join(", ")}.` : " Reference a rate field, or show it as a number.")),
          detail: { label, ref: ref.$ref, field: at.name, candidates: rates },
        });
        return;
      }
    }
  };
  const dd = isObject(spec.data) ? spec.data : {};
  if (spec.type === "kpi" && Array.isArray(dd.items))
    dd.items.forEach((it, i) => {
      if (isObject(it) && isRef(it.value)) check(`data.items[${i}]`, String(it.label ?? ""), [it.value], typeof it.field === "string" ? it.field : undefined, it.unit === "percent");
    });
  if (spec.type === "table" && Array.isArray(dd.columns))
    dd.columns.forEach((c, i) => {
      if (!isObject(c) || !NUMERIC.has(String(c.type))) return;
      check(`data.columns[${i}]`, String(c.label ?? c.key), columnRefs(dd.rows, String(c.key)), typeof c.field === "string" ? c.field : undefined, c.type === "percent");
    });
  return out;
}

/** 这次运行的结果里出现过的「编号 → 名字」（转化目标 { goal_id, name }、{ id, name } 这类），退回文字里给字段名标上 */
export function idNamesOf(values: readonly unknown[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || out.size > 500) return;
    if (Array.isArray(v)) for (const x of v.slice(0, 500)) walk(x, depth + 1);
    else if (isObject(v)) {
      const id = v.goal_id ?? v.goalId;
      if (typeof id === "string" && typeof v.name === "string") out.set(id, v.name);
      for (const x of Object.values(v)) if (x && typeof x === "object") walk(x, depth + 1);
    }
  };
  for (const v of values) walk(v, 0);
  return out;
}

// ---------------------------------------------------------------- 按字段形态补显示方式（解析卡片时用）

/** KPI 一项 / 表格一列该怎么显示：比率字段 → 百分比；时长字段（名字或字段说明写了毫秒）→ 时长。单位已经写了的不改 */
export function displayHint(ref: unknown, lookup: Lookup, unit: string | undefined): { percent?: true; duration?: "ms" | "s" } | null {
  const field = cellField(ref, docOfLookup(lookup));
  if (!field || unit) return null;
  if (field.kinds.has("rate")) return { percent: true };
  if (field.kinds.has("duration") && field.ms) return { duration: "ms" };
  return null;
}

/**
 * 模型没写的 field 由服务端按引用补：这一列（指标项）引用的字段名都一样时补成它（WP6 / WP7 与界面按它用）。
 * 本体指标结果（value 等）不补，引用指到不同字段的不补。
 */
export function inferFields<T extends { type: string; data: Record<string, unknown> }>(spec: T, lookup: Lookup): T {
  const doc = docOfLookup(lookup);
  const d = structuredClone(spec.data) as Record<string, unknown>;
  const nameOf = (refs: { $ref: string }[]): string | null => {
    const names = new Set<string>();
    for (const ref of refs) {
      const { stepId, pointer } = splitRef(ref.$ref);
      const x = doc(stepId);
      const at = x === undefined ? null : fieldAt(x, pointer);
      if (!at) return null;
      names.add(at.name);
    }
    return names.size === 1 ? [...names][0] : null;
  };
  if (spec.type === "kpi" && Array.isArray(d.items))
    for (const it of d.items) if (isObject(it) && it.field === undefined && isRef(it.value)) { const n = nameOf([it.value]); if (n) it.field = n; }
  if (spec.type === "table" && Array.isArray(d.columns))
    for (const c of d.columns) if (isObject(c) && c.field === undefined && NUMERIC.has(String(c.type))) { const refs = columnRefs(d.rows, String(c.key)); const n = refs.length ? nameOf(refs) : null; if (n) c.field = n; }
  return { ...spec, data: d };
}
