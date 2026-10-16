// 卡片引用的字段语义（UX 北极星 ②「非本体路径的数字守住同一套标准」，feat/ux-number-consistency）：
// 走 MCP / 集成工具（不经过本体）时，结果是「columns + 行数组」或带字段名的对象，卡片按下标或字段名引用。
// 从字段名推断它是什么量（会话、用户、浏览、跳出、时长、转化…）、什么形态（比率、平均、计数、时长），用来：
// - 格式化：比率显示成百分比、毫秒换成「分秒」（推断不了的照原样）；
// - 表头和单元格对齐：列名 / 指标名说的量和引用的字段对不上（「独立用户」引用了人均会话数、「完成下单率」引用了人数）时当场退回。
// 宁可漏判，不要误判：字段名或列名认不出是什么量时不判。纯函数。
import { getPointer, isObject, isRef, splitRef } from "./values.ts";

export type FieldKind = "rate" | "avg" | "duration" | "count";
export type FieldSem = { name: string; kinds: Set<FieldKind>; concepts: Set<string>; ms?: boolean };

/** 量的种类：字段名（小写、驼峰拆成下划线后）与列名 / 指标名（中英日）各一套写法 */
const CONCEPTS: { id: string; field: RegExp; label: RegExp }[] = [
  { id: "new_user", field: /new_?users?|new_?visitors?/, label: /新用户|新访客|新客|新规|new (users?|visitors?)|新規/i },
  { id: "session", field: /sessions?|visits?(?!or)/, label: /会话|访问次数|访问数|访问量|sessions?|visits?(?!or)|セッション|訪問数/i },
  { id: "user", field: /users?|\buv\b|visitors?|(^|_)uv(_|$)|conversion_base|(^|_)base_users?/, label: /用户|访客|\bUV\b|users?|visitors?|ユーザー|訪問者/i },
  { id: "pageview", field: /page_?views?|pageviews?|(^|_)pv(_|$)|pageview/, label: /\bPV\b|浏览量|页面浏览|浏览数|page ?views?|ページビュー|閲覧数/i },
  { id: "bounce", field: /bounce/, label: /跳出|bounce|直帰/i },
  { id: "duration", field: /duration|time_?on|dwell|stay_?time/, label: /时长|停留时间|duration|time on|滞在時間/i },
  { id: "click", field: /clicks?/, label: /点击|clicks?|クリック/i },
  { id: "exit", field: /exit/, label: /退出率|离开率|exit|離脱/i },
  { id: "first_screen", field: /first_?screen|(^|_)fv_?/, label: /首屏|first ?screen|ファーストビュー/i },
  { id: "conversion", field: /conversion|convert|goal|purchase|order|checkout/, label: /转化|下单|结账|购买|成交|conversion|purchase|orders?|checkout|コンバージョン|購入|注文/i },
  { id: "impression", field: /impressions?/, label: /曝光|展示次数|impressions?|インプレッション/i },
  { id: "spend", field: /spend|cost/, label: /花费|消耗|成本|spend|cost|費用|広告費/i },
  { id: "revenue", field: /revenue|gmv|sales|amount|price|_value(_|$)/, label: /收入|销售额|营收|GMV|成交额|revenue|sales|売上/i },
];

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** 字段名 → 语义；认不出量也认不出形态时 null */
export function fieldSemantic(name: string): FieldSem | null {
  const n = snake(name.trim());
  if (!n || /^\d+$/.test(n)) return null;
  const concepts = new Set(CONCEPTS.filter((c) => c.field.test(n)).map((c) => c.id));
  // 「新用户」也带着「用户」：新用户率不算用户数，但列名写「新访客占比」时两样都对得上
  const kinds = new Set<FieldKind>();
  if (/(^|_)(rate|ratio|pct|percent|percentage|share|ctr|cvr)(_|$)/.test(n)) kinds.add("rate");
  if (/(^|_)(avg|average|mean)(_|$)|(^|_)per_/.test(n)) kinds.add("avg");
  if (concepts.has("duration")) kinds.add("duration");
  if (!kinds.has("rate") && !kinds.has("avg") && (/(^|_)(count|cnt|num|number|total)(_|$)/.test(n) || /^(sessions|visits|users|uv|pv|clicks|impressions|orders|pageviews|page_views|visitors)$/.test(n))) kinds.add("count");
  const ms = /(^|_)(ms|millis|milliseconds?)(_|$)/.test(n);
  if (!concepts.size && !kinds.size) return null;
  return { name, kinds, concepts, ...(ms ? { ms: true } : {}) };
}

/** 列名 / 指标名 → 语义（形态只认写明了的：率、平均、时长；只说了量、没说形态的「独立用户」「会话数」「PV」算计数） */
export function labelSemantic(label: string): FieldSem | null {
  const t = label.normalize("NFKC");
  const concepts = new Set(CONCEPTS.filter((c) => c.label.test(t)).map((c) => c.id));
  // 「新访客」同时命中「访客」：只留新用户（「新访客数」不是用户数）；「访问用户」这类同时说了会话与用户的，不判量
  if (concepts.has("new_user")) concepts.delete("user");
  const kinds = new Set<FieldKind>();
  if (/率|占比|比例|比率|rate|ratio|%|割合/i.test(t)) kinds.add("rate");
  if (/平均|人均|均值|avg|average|mean|\bper\b|あたり/i.test(t)) kinds.add("avg");
  if (concepts.has("duration")) kinds.add("duration");
  const countable = ["session", "user", "pageview", "click", "impression", "new_user"];
  if (!kinds.size && [...concepts].some((c) => countable.includes(c))) kinds.add("count");
  if (!concepts.size && !kinds.size) return null;
  return { name: label, kinds, concepts };
}

/** 列名说的量、形态和字段对不上：返回原因（给模型看）；对得上或认不出时 null */
export function fieldMismatch(label: FieldSem, field: FieldSem): string | null {
  // 形态：两边都认出来了、一个都不重合（「独立用户」是计数，字段是人均会话数；「完成下单率」是比率，字段是人数）
  if (label.kinds.size && field.kinds.size && ![...label.kinds].some((k) => field.kinds.has(k))) return `「${label.name}」是${kindText(label.kinds)}，引用的字段 ${field.name} 是${kindText(field.kinds)}`;
  // 量：列名说到的每一种量字段里都要有（「跳出率」引用了新用户率、「平均会话 PV」引用了平均会话时长）
  if (label.concepts.size && field.concepts.size) {
    const miss = [...label.concepts].filter((c) => !field.concepts.has(c) && !(c === "user" && field.concepts.has("new_user")));
    if (miss.length) return `「${label.name}」说的是${miss.map(conceptText).join("、")}，引用的字段 ${field.name} 不是`;
  }
  return null;
}

// i18n-ignore：给模型看的退回原因
const KIND_TEXT: Record<FieldKind, string> = { rate: "比率", avg: "平均值", duration: "时长", count: "人数 / 次数" };
const kindText = (ks: Set<FieldKind>) => [...ks].map((k) => KIND_TEXT[k]).join("、");
// i18n-ignore：同上
const CONCEPT_TEXT: Record<string, string> = { new_user: "新用户", session: "会话", user: "用户", pageview: "浏览量", bounce: "跳出", duration: "时长", click: "点击", exit: "退出", first_screen: "首屏", conversion: "转化", impression: "曝光", spend: "花费", revenue: "收入" };
const conceptText = (c: string) => CONCEPT_TEXT[c] ?? c;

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
        const name = typeof c === "string" ? c : isObject(c) ? (c.name ?? c.key ?? c.id) : undefined;
        if (typeof name !== "string") return null;
        const metas = [isObject(up.metadata) ? up.metadata.column_meta : undefined, up.column_meta, isObject(c) ? c : undefined];
        const meta = metas.map((m) => (isObject(m) && m === c ? m : isObject(m) && isObject(m[name]) ? (m[name] as Record<string, unknown>) : undefined)).find(Boolean);
        return { name, ...(meta ? { meta } : {}), holder: ptr, index: Number(last), parent: parentPtr };
      }
    }
    return null;
  }
  if (isObject(parent) && !/^\d+$/.test(last)) {
    // 本体指标结果的固定字段不算（它们有自己的口径与格式）
    if (/^(value|numerator|denominator|previous|change|incomplete)$/.test(last)) return null;
    return { name: last, parent: parentPtr };
  }
  return null;
}

/** 字段的语义：字段名推断，工具给了字段说明（比率 / 毫秒）时以说明为准补上 */
function semOf(f: FieldAt): FieldSem | null {
  const sem = fieldSemantic(f.name) ?? { name: f.name, kinds: new Set<FieldKind>(), concepts: new Set<string>() };
  const t = String(f.meta?.fieldType ?? f.meta?.type ?? "").toLowerCase();
  const u = String(f.meta?.unit ?? "").toLowerCase();
  if (/ratio|rate|percent/.test(t) || /^(ratio|percent|%)$/.test(u)) {
    sem.kinds.delete("count");
    sem.kinds.add("rate");
  }
  if (/^(ms|millis|milliseconds?)$/.test(u)) {
    sem.ms = true;
    sem.kinds.add("duration");
  }
  return sem.kinds.size || sem.concepts.size ? sem : null;
}

/** 卡片里一格（$ref）引用到的字段与语义 */
export function cellField(v: unknown, doc: (stepId: string) => unknown): (FieldSem & { at: FieldAt }) | null {
  if (!isRef(v)) return null;
  const { stepId, pointer } = splitRef(v.$ref);
  const d = doc(stepId);
  if (d === undefined) return null;
  const at = fieldAt(d, pointer);
  const sem = at ? semOf(at) : null;
  return sem && at ? { ...sem, at } : null;
}

/** 同一结果里能换上的字段：形态是列名要的、量包含列名说的（goal_…_count → 各个目标的 goal_…_rate），最多 5 个 */
function candidates(doc: unknown, at: FieldAt, label: FieldSem | null, want: Set<FieldKind>): { name: string; pointer: string }[] {
  if (!want.size || at.holder === undefined) return [];
  const holder = getPointer(doc, at.holder);
  if (!isObject(holder) || !Array.isArray(holder.columns)) return [];
  const out: { name: string; pointer: string }[] = [];
  holder.columns.forEach((c, j) => {
    const name = typeof c === "string" ? c : isObject(c) ? String(c.name ?? c.key ?? "") : "";
    if (!name || j === at.index) return;
    const sem = semOf({ ...at, name, index: j, meta: undefined, ...(isObject(holder.metadata) && isObject(holder.metadata.column_meta) && isObject(holder.metadata.column_meta[name]) ? { meta: holder.metadata.column_meta[name] as Record<string, unknown> } : {}) });
    if (!sem || ![...want].some((k) => sem.kinds.has(k))) return;
    if (label?.concepts.size && fieldMismatch({ ...label, kinds: new Set() }, sem)) return;
    out.push({ name, pointer: `${at.parent}/${j}` });
  });
  return out.slice(0, 5);
}

// ---------------------------------------------------------------- 表头 / 指标名和引用的字段对齐（show_card 当场退回）

type Lookup = (stepId: string) => { ok: boolean; value: unknown; text: string; metric?: unknown } | undefined;
export type FieldProblem = { where: string; label: string; ref: string; field: string; reason: string; candidates: string[] };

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

/**
 * 卡片里列名 / 指标名和引用的字段对不上的格子（KPI 的每一项、表格的每个数字列）。names：这次运行里取到的编号 → 名字
 * （转化目标 goal_id → checkout_completed），写进退回文字，让模型按名字挑
 */
export function fieldProblems(spec: { type: string; data: unknown }, lookup: Lookup, names: ReadonlyMap<string, string> = new Map()): FieldProblem[] {
  const doc = docOfLookup(lookup);
  const out: FieldProblem[] = [];
  const named = (field: string) => {
    for (const [id, n] of names) if (id.length >= 8 && field.includes(id)) return `${field}（${n}）`;
    return field;
  };
  const check = (where: string, label: string, ref: { $ref: string }, percent: boolean) => {
    const field = cellField(ref, doc);
    if (!field) return;
    const lab = labelSemantic(label);
    let reason = lab ? fieldMismatch(lab, field) : null;
    // 写成百分比的格子引用了人数 / 次数 / 时长字段
    if (!reason && percent && field.kinds.size && !field.kinds.has("rate")) reason = `「${label}」按百分比显示，引用的字段 ${field.name} 是${kindText(field.kinds)}`;
    if (!reason) return;
    const { stepId } = splitRef(ref.$ref);
    const want = lab?.kinds.size ? lab.kinds : percent ? new Set<FieldKind>(["rate"]) : new Set<FieldKind>();
    const cands = candidates(doc(stepId), field.at, lab, want).map((c) => `${stepId}#${c.pointer}（${named(c.name)}）`);
    out.push({ where, label, ref: ref.$ref, field: named(field.name), reason: reason.replace(field.name, named(field.name)), candidates: cands });
  };
  const d = isObject(spec.data) ? spec.data : {};
  if (spec.type === "kpi" && Array.isArray(d.items))
    d.items.forEach((it, i) => {
      if (isObject(it) && isRef(it.value)) check(`第 ${i + 1} 项`, String(it.label ?? ""), it.value, it.unit === "percent");
    });
  if (spec.type === "table" && Array.isArray(d.columns))
    for (const c of d.columns) {
      if (!isObject(c) || !NUMERIC.has(String(c.type))) continue;
      const refs = columnRefs(d.rows, String(c.key));
      if (refs[0]) check(`「${String(c.label ?? c.key)}」列`, String(c.label ?? c.key), refs[0], c.type === "percent");
    }
  return out;
}

/** 退回文字（给模型看） */
export function fieldRefusal(ps: FieldProblem[]): string {
  // i18n-ignore：给模型看的工具错误
  const lines = ps.slice(0, 8).map((p) => `${p.where}：${p.reason}（引用 ${p.ref}）` + (p.candidates.length ? `；这次结果里形态对得上的字段：${p.candidates.join("、")}` : ""));
  // i18n-ignore：同上
  return `卡片里有格子引用的字段和列名 / 指标名说的不是同一个量：\n${lines.join("\n")}\n改法：按结果里 columns 的顺序重新数下标（按日期等分组时第 0 列是分组），每个列名 / 指标名只引用说的那个字段（转化目标按名字挑）；比率引用 rate 字段、人数 / 次数引用 count 字段。再用同一个标题重新调用 show_card。`;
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

// ---------------------------------------------------------------- 按字段语义补显示方式（解析卡片时用）

/** KPI 一项 / 表格一列该怎么显示：比率字段 → 百分比；时长字段（名字或字段说明写了毫秒）→ 时长。单位已经写了的不改 */
export function displayHint(ref: unknown, lookup: Lookup, unit: string | undefined): { percent?: true; duration?: "ms" | "s" } | null {
  const field = cellField(ref, docOfLookup(lookup));
  if (!field || unit) return null;
  if (field.kinds.has("rate")) return { percent: true };
  if (field.kinds.has("duration") && field.ms) return { duration: "ms" };
  return null;
}
