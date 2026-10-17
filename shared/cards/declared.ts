// 卡片的结构声明核对（语言无关设计 3.1，WP5；审计 #2 #3 #31 #35 #92 #105）：模型在 show_card 里声明
//   列 / 系列 / 指标项的 `period`（这一列是哪段时间）、行的 `_date`（这一行是哪一天）与 `_role: "total"`（合计行）、
//   卡片的 `compare`（对比的是哪段时间）与 `limit`（Top N，可带用户原话 `limitQuote`），
// 服务端只拿声明和引用的计算结果做确定性比对，不再从列名 / 行名 / 副标题 / 用户的话里按中英日词表猜（原 card-text 的 labelTime、
// rowWhen / WEEKDAYS、TOTAL_LABEL、topNMismatch，comparison-claim 的 claimsComparison / hasComparisonData）。
// 「没声明」不当成「对」：卡片引用了几段不同时间的计算时，每个数字列都要声明 period；几次计算的按天结果放进同一张表时，每行都要声明 _date。
// 问题一律写成 DeclaredError（原因码 + 英文修正说明，shared/declared），show_card 一次退回全部。纯函数。
import { checkQuote, declaredError, declaredRefusalText, type DeclaredError, type IsoRange } from "../declared/index.ts";
import { getPointer, isCalc, isObject, isRef, splitRef } from "./values.ts";
import { ROW_DATE_KEY, ROW_ROLE_KEY } from "./types.ts";

type Lookup = (stepId: string) => { ok: boolean; value: unknown } | undefined;
type Spec = { type: string; data: unknown; sources?: { stepId: string }[]; compare?: unknown; limit?: unknown; limitQuote?: unknown };
/** 一处问题：DeclaredError 加上测试 / 记录用的结构化细节 */
export type CardDeclaredProblem = DeclaredError & { detail?: Record<string, unknown> };

const DAY = 86_400_000;
const dayNum = (ymd: string) => Math.round(Date.parse(`${ymd}T00:00:00Z`) / DAY);
const ymdOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isIso = (v: unknown): v is string => typeof v === "string" && ISO.test(v) && Number.isFinite(dayNum(v));
const rangeOf = (v: unknown): IsoRange | null => (isObject(v) && isIso(v.from) && isIso(v.to) && v.from <= v.to ? { from: v.from, to: v.to } : null);
const key = (r: IsoRange) => `${r.from}..${r.to}`;
const same = (a: IsoRange, b: IsoRange) => a.from === b.from && a.to === b.to;
const within = (d: string, r: IsoRange) => d >= r.from && d <= r.to;
const daysOf = (r: IsoRange): string[] => {
  const out: string[] = [];
  for (let d = dayNum(r.from); d <= dayNum(r.to) && out.length < 400; d++) out.push(ymdOf(d));
  return out;
};
const dowOf = (ymd: string) => new Date(dayNum(ymd) * DAY).getUTCDay();

/** 一次计算结果的期间（compute_metric 的 period { from, to }）；没有或不是数据时 null */
export function stepPeriod(lookup: Lookup, stepId: string): IsoRange | null {
  const s = lookup(stepId);
  return s?.ok && isObject(s.value) ? rangeOf(s.value.period) : null;
}

/** row：这个引用在表格 / 图表的第几行（退回文字写明是哪一格） */
type Ref = { stepId: string; pointer: string; inCalc: boolean; row?: number };
/** 一个值（含 $calc 参数）里的全部 $ref */
function refsIn(v: unknown, out: Ref[] = [], inCalc = false, depth = 0): Ref[] {
  if (depth > 8) return out;
  if (isRef(v)) out.push({ ...splitRef(v.$ref), inCalc });
  else if (isCalc(v)) for (const a of Array.isArray(v.$calc.args) ? v.$calc.args : []) refsIn(a, out, true, depth + 1);
  return out;
}

// ---- compute_metric 带 compare 时的对比期（结果的 previous: { period, total }，按天时每行的 previous）：当成另一次「计算」，
// 编号写成 <stepId>#/previous，期间是 previous.period，按天的行日期按在期间里的位置对过去
const PREV_SUFFIX = "#/previous";
// i18n-ignore：JSON 指针里结果的对比期字段名（结构：没命中就按本期认）
const PREV_TOP = /^\/previous(\/|$)/;
// i18n-ignore：同上（结构）。没命中的后果同上
const PREV_ROW = /^(\/rows\/\d+)\/previous$/;
function normRef(r: Ref): Ref {
  if (PREV_TOP.test(r.pointer)) return { ...r, stepId: r.stepId + PREV_SUFFIX };
  const m = PREV_ROW.exec(r.pointer);
  return m ? { ...r, stepId: r.stepId + PREV_SUFFIX, pointer: m[1] } : r;
}
function withPrevious(lookup: Lookup): Lookup {
  return (id) => {
    if (!id.endsWith(PREV_SUFFIX)) return lookup(id);
    const s = lookup(id.slice(0, -PREV_SUFFIX.length));
    const v = s?.ok && isObject(s.value) ? s.value : null;
    const cur = v ? rangeOf(v.period) : null;
    const prev = v && isObject(v.previous) ? rangeOf(v.previous.period) : null;
    if (!v || !prev) return undefined;
    const shift = (d: unknown) => (cur && isIso(d) ? ymdOf(dayNum(prev.from) + (dayNum(d) - dayNum(cur.from))) : undefined);
    const rows = Array.isArray(v.rows) ? v.rows.map((r) => (isObject(r) && isObject(r.group) ? { ...r, group: { ...r.group, date: shift(r.group.date) } } : r)) : undefined;
    return { ok: true, value: { period: prev, grain: v.grain, groupBy: v.groupBy, ...(rows ? { rows } : {}) } };
  };
}
const normGroups = (gs: CardGroup[]): CardGroup[] => gs.map((g) => ({ ...g, refs: g.refs.map(normRef) }));

const NUMERIC = new Set(["number", "currency", "percent"]);

/** 卡片里的「列」：表格的数字列、图表的系列、指标卡的一项与它的对比值。kind=compare 是指标项的 compare.value（对比期，不算主期间） */
export type CardGroup = { path: string; key?: string; label: string; period?: IsoRange; field?: string; kind: "column" | "series" | "item" | "compare"; refs: Ref[] };

export function cardGroups(spec: { type: string; data: unknown }): CardGroup[] {
  const d = isObject(spec.data) ? spec.data : {};
  const out: CardGroup[] = [];
  const rows = d.rows;
  const cellsOf = (k: string): Ref[] => {
    if (isObject(rows) && typeof rows.$ref === "string") {
      const map = isObject(rows.map) ? (rows.map as Record<string, unknown>) : null;
      const inner = map ? map[k] : `/${k}`;
      return typeof inner === "string" ? [{ ...splitRef(`${rows.$ref}/0${inner}`), inCalc: false }] : [];
    }
    return (Array.isArray(rows) ? rows : []).flatMap((r, row) => (isObject(r) ? refsIn(r[k]).map((x) => ({ ...x, row })) : []));
  };
  const decl = (c: Record<string, unknown>) => ({ ...(rangeOf(c.period) ? { period: rangeOf(c.period)! } : {}), ...(typeof c.field === "string" && c.field ? { field: c.field } : {}) });
  if (spec.type === "table" && Array.isArray(d.columns))
    d.columns.forEach((c, i) => {
      if (!isObject(c) || typeof c.key !== "string" || !NUMERIC.has(String(c.type))) return;
      out.push({ path: `data.columns[${i}]`, key: c.key, label: String(c.label ?? c.key), kind: "column", ...decl(c), refs: cellsOf(c.key) });
    });
  if (spec.type === "chart" && Array.isArray(d.series))
    d.series.forEach((c, i) => {
      if (!isObject(c) || typeof c.key !== "string") return;
      out.push({ path: `data.series[${i}]`, key: c.key, label: String(c.label ?? c.key), kind: "series", ...decl(c), refs: cellsOf(c.key) });
    });
  if (spec.type === "kpi" && Array.isArray(d.items))
    d.items.forEach((it, i) => {
      if (!isObject(it)) return;
      out.push({ path: `data.items[${i}]`, label: String(it.label ?? ""), kind: "item", ...decl(it), refs: refsIn(it.value) });
      if (isObject(it.compare)) out.push({ path: `data.items[${i}].compare`, label: String(it.compare.label ?? ""), kind: "compare", ...decl(it.compare), refs: refsIn(it.compare.value) });
    });
  return out;
}

/** 卡片里（数字列 / 系列 / 指标项）引用到的每段时间与是哪次计算 */
function periodsOfCard(groups: CardGroup[], lookup: Lookup, kinds: CardGroup["kind"][]): Map<string, { period: IsoRange; steps: Set<string> }> {
  const out = new Map<string, { period: IsoRange; steps: Set<string> }>();
  for (const g of groups) {
    if (!kinds.includes(g.kind)) continue;
    for (const r of g.refs) {
      const p = stepPeriod(lookup, r.stepId);
      if (!p) continue;
      const e = out.get(key(p)) ?? { period: p, steps: new Set<string>() };
      e.steps.add(r.stepId);
      out.set(key(p), e);
    }
  }
  return out;
}
const periodList = (m: Map<string, { period: IsoRange; steps: Set<string> }>) => [...m.values()].map((e) => `${key(e.period)} (${[...e.steps].join(", ")})`).join("; ");

/** 结果第 N 行的日期（按天分组的 group.date）；不是按天的结果、没有日期时 null */
function rowDateAt(lookup: Lookup, stepId: string, pointer: string): { row: number; date: string; list: unknown[] } | null {
  const m = /^\/rows\/(\d+)(?:\/|$)/.exec(pointer);
  if (!m) return null;
  const s = lookup(stepId);
  const v = s?.ok ? s.value : undefined;
  if (!isObject(v) || !Array.isArray(v.rows)) return null;
  if (typeof v.grain === "string" && v.grain !== "day") return null;
  const row = v.rows[Number(m[1])];
  const date = isObject(row) && isObject(row.group) ? row.group.date : undefined;
  return isIso(date) ? { row: Number(m[1]), date, list: v.rows } : null;
}

// ---------------------------------------------------------------- 服务端从引用推声明（不让模型写能推出的东西）

/**
 * 模型没写、服务端能从引用确定性推出的声明补上（核对之后、解析卡片之前；结果进 ResolvedCard，WP6 / WP7 按它用）：
 * - 列 / 系列 / 指标项的 period：引用全来自一次计算（含 `#/previous` 对比期）时取那次计算的期间；那次计算被别的列也引用着、
 *   这一列只取其中几天（一次算两周再按列拆）时取这一列实际引用的那几天；几次计算混在一列、没有引用的不补。
 * - 行的 `_date`：这一行直接引用的按天结果行都是同一天时补成那一天；各列是不同的日子（两周对比）时不补。
 * 推不出的照旧不补，也不要求声明——「没补」不当成任何一个取值。
 */
export function inferDeclarations<T extends { type: string; data: Record<string, unknown> } & Spec>(spec: T, rawLookup: Lookup): T {
  const lookup = withPrevious(rawLookup);
  const groups = normGroups(cardGroups(spec));
  const d = structuredClone(spec.data) as Record<string, unknown>;
  const datesOf = (g: CardGroup) => g.refs.filter((r) => !r.inCalc).map((r) => rowDateAt(lookup, r.stepId, r.pointer)?.date).filter((x): x is string => !!x).sort();
  const periodFor = (g: CardGroup): IsoRange | null => {
    const steps = [...new Set(g.refs.map((r) => r.stepId))];
    if (steps.length !== 1 || g.refs.some((r) => r.inCalc)) return null;
    const q = stepPeriod(lookup, steps[0]);
    if (!q) return null;
    const mine = datesOf(g);
    const shared = groups.some((o) => o !== g && o.refs.some((r) => r.stepId === steps[0] && !r.inCalc && (() => { const x = rowDateAt(lookup, r.stepId, r.pointer)?.date; return !!x && mine.length > 0 && (x < mine[0] || x > mine[mine.length - 1]); })()));
    return shared && mine.length ? { from: mine[0], to: mine[mine.length - 1] } : q;
  };
  const target = (g: CardGroup): Record<string, unknown> | null => {
    // i18n-ignore：cardGroups 自己生成的字段路径（结构：没命中就不补这一列）
    const m = /^data\.(columns|series|items)\[(\d+)\](\.compare)?$/.exec(g.path);
    if (!m) return null;
    const list = d[m[1]];
    const x = Array.isArray(list) ? list[Number(m[2])] : null;
    const t = m[3] && isObject(x) ? x.compare : x;
    return isObject(t) ? (t as Record<string, unknown>) : null;
  };
  for (const g of groups) {
    if (g.period) continue;
    const p = periodFor(g);
    const t = p ? target(g) : null;
    if (p && t) t.period = p;
  }
  if ((spec.type === "table" || spec.type === "chart") && Array.isArray(d.rows))
    d.rows.forEach((r) => {
      if (!isObject(r) || r[ROW_DATE_KEY] !== undefined || r[ROW_ROLE_KEY] === "total") return;
      const ds = new Set(groups.filter((g) => g.key).flatMap((g) => refsIn(r[g.key!]).filter((x) => !x.inCalc).map(normRef).map((x) => rowDateAt(lookup, x.stepId, x.pointer)?.date).filter((x): x is string => !!x)));
      if (ds.size === 1) (r as Record<string, unknown>)[ROW_DATE_KEY] = [...ds][0];
    });
  return { ...spec, data: d };
}

// ---------------------------------------------------------------- 列的期间（#2）

/**
 * 每个数字列 / 系列 / 指标项声明的 period 和它引用的计算对得上：
 * - 没声明的不要求（服务端按引用补，见 inferDeclarations）；
 * - 引用的计算期间不是声明的这段、卡片里另一次计算正好是：两列挂反了（mismatch，指出该用哪次）；
 * - 引用的几次计算合起来没覆盖声明的整段：写明缺哪几天（补算漏了开头 / 结尾）；
 * - 引用的计算比声明的长：引用合计不行（那是整段的合计），引用按天的行时这一天要在声明的期间里；
 * - 指标项的对比值（compare.value）比主值的时间还晚：两个挂反了。
 * otherSteps：这一轮别的取数结果的编号（找「正好是这段时间」的那次计算用）
 */
export function periodProblems(spec: Spec, rawLookup: Lookup, otherSteps: readonly string[] = []): CardDeclaredProblem[] {
  const lookup = withPrevious(rawLookup);
  const groups = normGroups(cardGroups(spec));
  const all = new Set<string>([...(spec.sources ?? []).map((s) => s.stepId), ...groups.flatMap((g) => g.refs.map((r) => r.stepId)), ...otherSteps]);
  const out: CardDeclaredProblem[] = [];
  for (const g of groups) {
    const ids = [...new Set(g.refs.map((r) => r.stepId))].filter((id) => stepPeriod(lookup, id));
    if (!ids.length) continue;
    const own = new Set(ids.map((id) => key(stepPeriod(lookup, id)!)));
    // 没声明：服务端从引用推（inferDeclarations），这里不要求、不退回
    if (!g.period) continue;
    const P = g.period;
    if (ids.every((id) => same(stepPeriod(lookup, id)!, P))) continue;
    // 差值 / 环比列（$calc 里取两段时间）：期间不是单独一段，不按声明核对（行的日期另核）
    if (own.size > 1 && g.refs.every((r) => r.inCalc)) continue;
    // 每个引用对不对：期间就是声明的这段；或引用的是按天结果里落在这段里的那一天；差值 / 环比里跨期间取数交给行的日期核对
    const bad = g.refs.filter((r) => {
      const q = stepPeriod(lookup, r.stepId);
      if (!q || same(q, P)) return false;
      const dated = rowDateAt(lookup, r.stepId, r.pointer);
      return !(dated && (within(dated.date, P) || r.inCalc));
    });
    if (bad.length) {
      const r = bad[0];
      const q = stepPeriod(lookup, r.stepId)!;
      const dated = rowDateAt(lookup, r.stepId, r.pointer);
      const suggest = [...all].find((x) => x !== r.stepId && (() => { const p = stepPeriod(lookup, x); return !!p && same(p, P); })());
      // 表格 / 图表的格子：字段路径写到那一格（data.rows[8].cur），模型知道改哪里
      const where = r.row !== undefined && g.key ? `data.rows[${r.row}].${g.key}` : g.path;
      out.push({
        ...declaredError(
          "mismatch",
          where,
          `"${g.label}" declares period ${key(P)} but ${r.row !== undefined ? `row ${r.row}'s` : "its"} $ref ${r.stepId}#${r.pointer} is ${dated ? dated.date : `a value for ${key(q)}`}.` + (suggest ? ` ${suggest} is ${key(P)} — reference that computation.` : ` Reference a computation of ${key(P)} (compute it first if there is none), or fix the declared period.`),
        ),
        detail: { label: g.label, stepId: r.stepId, ...(suggest ? { suggest } : {}) },
      });
      continue;
    }
    // 引用都在这段里：几次计算合起来要覆盖整段（补算漏了开头 / 结尾）
    const covered = new Set<string>();
    for (const id of ids) for (const d of daysOf(stepPeriod(lookup, id)!)) covered.add(d);
    const missing = daysOf(P).filter((d) => !covered.has(d));
    if (missing.length)
      out.push({
        ...declaredError("mismatch", `${g.path}`, `"${g.label}" declares period ${key(P)} but the computations it references don't cover ${missing.join(", ")}. Compute the missing days (or the whole ${key(P)}) and reference that result.`),
        detail: { label: g.label, stepId: ids.find((id) => !same(stepPeriod(lookup, id)!, P)) ?? ids[0], missing },
      });
  }
  // 指标项：对比值的时间比主值还晚（两个挂反了）
  for (const g of groups.filter((x) => x.kind === "compare")) {
    const item = groups.find((x) => x.kind === "item" && g.path.startsWith(x.path + "."));
    const pv = item ? onlyPeriod(item, lookup) : null;
    const pc = onlyPeriod(g, lookup);
    if (pv && pc && pc.from > pv.to)
      out.push({ ...declaredError("mismatch", `${g.path}`, `${g.path}.value is the comparison (earlier) value, but it references ${key(pc)}, later than the item's value (${key(pv)}). Swap value and compare.value.`), detail: { label: g.label } });
  }
  return out;
}
const onlyPeriod = (g: CardGroup, lookup: Lookup): IsoRange | null => {
  const ps = [...new Map(g.refs.map((r) => stepPeriod(lookup, r.stepId)).filter((p): p is IsoRange => !!p).map((p) => [key(p), p])).values()];
  return ps.length === 1 ? ps[0] : null;
};

// ---------------------------------------------------------------- 行的日期（#3）

/**
 * 表格 / 图表的行声明了 `_date`（或日期列写的是 YYYY-MM-DD）时，这一行每个格子引用的按天结果行要是这一天：
 * - 格子所在的列声明了期间、这一天在里面：就是这一天；不在里面（「10/10」这一行的「上上周」列）：按在期间里的位置对位
 *   （声明的期间里有一段包含这一天时），否则按星期几对位；
 * - $calc 里的引用（差值、环比）可以是这一天，或按上面的办法对位的那一天。
 * 没声明 `_date` 的行照样按结构核对同一行里各格子是不是同一天（不需要知道这一行「应该」是哪天）：
 * - 两列都声明了期间、引用不同的计算：两个格子在各自期间里的位置要相同（r5 q8 补算错开一天、ML-card@de 把 11/1 配给 10/29）；
 * - $calc 里引用的计算如果这一行也直接引用了：取的要是同一天（r10 q8 差值引用成了周日）。
 * 对不上就退回，写明各格子是哪天、让模型声明 `_date`。各格子一起错开、互相对得上的（行名写错）只有声明了 `_date` 才能查出来。
 */
export function rowDateProblems(spec: Spec, rawLookup: Lookup): CardDeclaredProblem[] {
  if ((spec.type !== "table" && spec.type !== "chart") || !isObject(spec.data)) return [];
  const lookup = withPrevious(rawLookup);
  const d = spec.data;
  const rows = Array.isArray(d.rows) ? d.rows : [];
  const groups = cardGroups(spec).filter((g) => g.key);
  const declared = groups.map((g) => g.period).filter((p): p is IsoRange => !!p);
  const dateCols = spec.type === "table" && Array.isArray(d.columns) ? d.columns.filter((c) => isObject(c) && c.type === "date" && typeof c.key === "string").map((c) => String((c as { key: string }).key)) : [];
  // 列没声明期间时，这一列实际引用的那几天（最早到最晚）就是它的范围：一次算两周、按列拆开时，「上上周」那一列只覆盖前一周，
  // 不能拿整次计算的两周去要求每一格都是这一行的那天（稳定性对照 T-daypair）
  const spanOfCol = new Map<CardGroup, IsoRange>();
  for (const g of groups) {
    if (g.period) continue;
    const ds = rows.flatMap((r) => (isObject(r) && r[ROW_ROLE_KEY] !== "total" ? refsIn(r[g.key!]).filter((x) => !x.inCalc).map(normRef).map((x) => rowDateAt(lookup, x.stepId, x.pointer)?.date).filter((x): x is string => !!x) : [])).sort();
    if (ds.length) spanOfCol.set(g, { from: ds[0], to: ds[ds.length - 1] });
  }
  const out: CardDeclaredProblem[] = [];
  rows.forEach((r, i) => {
    if (!isObject(r)) return;
    if (r[ROW_ROLE_KEY] === "total") return;
    const D = isIso(r[ROW_DATE_KEY]) ? (r[ROW_DATE_KEY] as string) : (dateCols.map((k) => r[k]).find(isIso) as string | undefined);
    const cells = groups.flatMap((g) => refsIn(r[g.key!]).map(normRef).map((ref) => ({ g, ref, at: rowDateAt(lookup, ref.stepId, ref.pointer) }))).filter((x) => x.at);
    if (!cells.length) return;
    if (!D) {
      out.push(...rowConsistencyProblems(i, cells, lookup));
      return;
    }
    for (const { g, ref, at } of cells) {
      const q = stepPeriod(lookup, ref.stepId);
      const span = !ref.inCalc ? (g.period ?? spanOfCol.get(g) ?? q) : q;
      if (!span || !at) continue;
      const p0 = declared.find((p) => within(D, p)) ?? null;
      const shifted = p0 ? ymdOf(dayNum(span.from) + (dayNum(D) - dayNum(p0.from))) : null;
      const aligned = shifted && within(shifted, span) ? shifted : null;
      const sameDow = (x: string) => dowOf(x) === dowOf(D);
      // $calc 里的引用（差值、环比）取的可以是这一天，或这一天在卡片任何一列声明的期间里对位的那天（一次算两周、按列拆开时两项来自同一次计算）
      const calcOk = () => {
        if (at.date === D) return true;
        if (!p0) return sameDow(at.date);
        return declared.some((p) => at.date === ymdOf(dayNum(p.from) + (dayNum(D) - dayNum(p0.from))));
      };
      const fits = ref.inCalc ? calcOk() : within(D, span) ? at.date === D : aligned ? at.date === aligned : sameDow(at.date);
      if (fits) continue;
      const expected = !ref.inCalc && within(D, span) ? D : aligned ?? daysOf(span).find(sameDow);
      const suggest = expected ? at.list.findIndex((x) => isObject(x) && isObject(x.group) && x.group.date === expected) : -1;
      out.push({
        ...declaredError(
          "mismatch",
          `data.rows[${i}].${g.key}`,
          `Row ${i} is ${D}, but in "${g.label}"${ref.inCalc ? " (inside $calc)" : ""} its $ref points to ${ref.stepId}#/rows/${at.row} (${at.date}).` +
            (expected ? (suggest >= 0 ? ` Use rows/${suggest} (${expected}).` : ` It should be ${expected}, which ${ref.stepId} doesn't have — compute that day first.`) : ""),
        ),
        detail: { row: i, date: D, column: g.label, stepId: ref.stepId, refRow: at.row, refDate: at.date, ...(expected ? { expected } : {}), ...(suggest >= 0 ? { suggest } : {}), ...(ref.inCalc ? { inCalc: true } : {}) },
      });
    }
  });
  return out;
}

type DatedCell = { g: CardGroup; ref: Ref; at: { row: number; date: string; list: unknown[] } | null };
const offsetIn = (date: string, p: IsoRange) => dayNum(date) - dayNum(p.from);

/** 没声明 `_date` 的一行：各格子是不是同一天（见 rowDateProblems 的说明） */
function rowConsistencyProblems(i: number, cells: DatedCell[], lookup: Lookup): CardDeclaredProblem[] {
  const direct = cells.filter((c) => !c.ref.inCalc && c.at);
  const out: CardDeclaredProblem[] = [];
  const say = (c: DatedCell, other: DatedCell, why: string, expected?: string) => {
    const suggest = expected ? c.at!.list.findIndex((x) => isObject(x) && isObject(x.group) && x.group.date === expected) : -1;
    out.push({
      ...declaredError(
        "mismatch",
        `data.rows[${i}].${c.g.key}`,
        `Row ${i}: in "${other.g.label}" it is ${other.at!.date}, but in "${c.g.label}"${c.ref.inCalc ? " (inside $calc)" : ""} its $ref points to ${c.ref.stepId}#/rows/${c.at!.row} (${c.at!.date}) — ${why}.` +
          (expected ? (suggest >= 0 ? ` If the row is ${other.at!.date}, use rows/${suggest} (${expected}).` : ` If the row is ${other.at!.date}, it should be ${expected}, which ${c.ref.stepId} doesn't have.`) : "") +
          ` Declare data.rows[${i}].${ROW_DATE_KEY} (YYYY-MM-DD) for the day this row is about and reference that day in every column.`,
      ),
      detail: { row: i, column: c.g.label, stepId: c.ref.stepId, refRow: c.at!.row, refDate: c.at!.date, against: other.at!.date, ...(expected ? { expected } : {}), ...(suggest >= 0 ? { suggest } : {}), ...(c.ref.inCalc ? { inCalc: true } : {}) },
    });
  };
  // 两列都声明了期间、引用不同的计算：在各自期间里的位置要相同
  const anchor = direct.find((c) => c.g.period);
  if (anchor)
    for (const c of direct) {
      if (c === anchor || !c.g.period || c.ref.stepId === anchor.ref.stepId) continue;
      const want = ymdOf(dayNum(c.g.period.from) + offsetIn(anchor.at!.date, anchor.g.period!));
      if (c.at!.date !== want) say(c, anchor, `not the same position in their declared periods`, within(want, c.g.period) ? want : undefined);
    }
  // $calc 里的引用：这一行直接引用了同一次计算时，取的要是同一天
  for (const c of cells.filter((x) => x.ref.inCalc && x.at)) {
    const same = direct.filter((x) => x.ref.stepId === c.ref.stepId);
    if (same.length && !same.some((x) => x.at!.date === c.at!.date)) say(c, same[0], `the $calc uses a different day than the row's own cell`, same[0].at!.date);
  }
  return out;
}

// ---------------------------------------------------------------- 合计行（#31）

// i18n-ignore：JSON 指针里结果的合计字段名（结构：没命中就不当合计引用）
const TOTAL_PTR = /^\/(total|topTotal|totals|completeTotal)(\/|$)/;
/** 只按日期（时间桶）分组的结果：汇总行引用它的合计是正常的 */
const byTimeOnly = (v: unknown): boolean => isObject(v) && Array.isArray(v.groupBy) && v.groupBy.length > 0 && v.groupBy.every((g) => g === "date");

/**
 * 对象那一行引用了分组结果的合计（真实复测 r7 q4b：「灰绿 · 草稿」的可售库存引用了 #/total/value，显示成全店合计）：只有声明了
 * `_role: "total"` 的行能引用合计。一行的数全都引用合计、引用的结果都只按日期分组时也是汇总行（结构，不用声明）。引用的结果只有一行时不算。
 */
export function totalRowProblems(spec: Spec, lookup: Lookup): CardDeclaredProblem[] {
  if (spec.type !== "table" || !isObject(spec.data)) return [];
  const cols = Array.isArray(spec.data.columns) ? spec.data.columns.filter(isObject) : [];
  const rows = Array.isArray(spec.data.rows) ? spec.data.rows : [];
  const out: CardDeclaredProblem[] = [];
  rows.forEach((r, i) => {
    if (!isObject(r) || r[ROW_ROLE_KEY] === "total") return;
    const refs = cols.flatMap((c) => (typeof c.key === "string" ? refsIn(r[c.key]) : []));
    if (refs.length && refs.every((x) => TOTAL_PTR.test(x.pointer)) && refs.every((x) => byTimeOnly(lookup(x.stepId)?.value))) return;
    for (const c of cols) {
      if (typeof c.key !== "string") continue;
      const cell = r[c.key];
      if (!isRef(cell)) continue;
      const { stepId, pointer } = splitRef(cell.$ref);
      // i18n-ignore：JSON 指针里结果的合计字段名（结构：没命中就不当合计引用）
      if (!/^\/(total|topTotal|totals)(\/|$)/.test(pointer)) continue;
      const s = lookup(stepId);
      const list = s?.ok && isObject(s.value) && Array.isArray(s.value.rows) ? s.value.rows : null;
      if (!list || list.length < 2) continue;
      out.push({
        ...declaredError(
          "mismatch",
          `data.rows[${i}].${c.key}`,
          `Row ${i} references ${stepId}#${pointer} (the total of all rows) but is not declared as a total row. If it is the total / summary row, add "${ROW_ROLE_KEY}": "total" to it; otherwise reference this row's own result row (rows/N) — or write "—" if it has none.`,
        ),
        detail: { row: i, column: String(c.label ?? c.key), stepId, pointer },
      });
    }
  });
  return out;
}

// ---------------------------------------------------------------- Top N（#35）

/** 卡片列出的个数：表格 / 图表的行（不含合计行；整行引用按引用的数组）、指标卡的项；别的卡片 null */
function shownCount(spec: Spec, lookup: Lookup): { count: number; refRows?: number } | null {
  const d = isObject(spec.data) ? spec.data : {};
  if (spec.type === "kpi") return Array.isArray(d.items) ? { count: d.items.length } : null;
  if (spec.type !== "table" && spec.type !== "chart") return null;
  if (isObject(d.rows) && typeof d.rows.$ref === "string") {
    const { stepId, pointer } = splitRef(d.rows.$ref);
    const s = lookup(stepId);
    const x = s?.ok ? getPointer(s.value, pointer) : undefined;
    return Array.isArray(x) ? { count: x.length, refRows: x.length } : null;
  }
  const rows = (Array.isArray(d.rows) ? d.rows : []).filter((r) => !(isObject(r) && r[ROW_ROLE_KEY] === "total"));
  // 引用的排名结果本来就不到 N 行（只有 2 个活动有花费）：按结果的行数认
  const steps = new Set(rows.flatMap((r) => (isObject(r) ? Object.values(r).flatMap((v) => refsIn(v)) : [])).filter((x) => /^\/rows\//.test(x.pointer)).map((x) => x.stepId));
  let refRows: number | undefined;
  if (steps.size === 1) {
    const s = lookup([...steps][0]);
    if (s?.ok && isObject(s.value) && Array.isArray(s.value.rows)) refRows = s.value.rows.length;
  }
  return { count: rows.length, ...(refRows !== undefined ? { refRows } : {}) };
}

/**
 * 声明了 limit：卡片列出的个数要等于它（引用的排名结果不到 N 行时等于结果的行数）。limitQuote 的核对见 limitQuoteProblem（不退回）。
 */
export function limitProblems(spec: Spec, lookup: Lookup): CardDeclaredProblem[] {
  const out: CardDeclaredProblem[] = [];
  const limit = typeof spec.limit === "number" ? spec.limit : null;
  // 没声明 limit（只写了 limitQuote 也一样）：不核对行数，也不当成任何一个数
  if (limit === null) return out;
  const shown = shownCount(spec, lookup);
  if (shown && shown.count !== limit && !(shown.refRows !== undefined && shown.refRows < limit && shown.count === shown.refRows))
    out.push({ ...declaredError("mismatch", "limit", `The card declares limit ${limit} but shows ${shown.count}. Show exactly ${limit} (compute with limit ${limit} if needed), or fix limit if the user asked for a different number.`), detail: { limit, shown: shown.count } });
  return out;
}

/**
 * limitQuote（用户说 N 的原话）对不对得上：要在本会话用户的话里（verifyQuote），写了阿拉伯数字时其中要有 limit。
 * 只给记录 / 后续包用，不退回卡片——稳定性对照里模型常写成译文或改写（「4 个广告活动」「the 3 campaigns with worst ROAS」），
 * 退回只多一轮、行数照样按 limit 核对。返回第一处问题，对得上或没写时 null。
 */
export function limitQuoteProblem(spec: Spec, userTexts: readonly string[]): CardDeclaredProblem | null {
  if (typeof spec.limitQuote !== "string") return null;
  const q = checkQuote("limitQuote", spec.limitQuote, [...userTexts]);
  if (q) return q;
  const limit = typeof spec.limit === "number" ? spec.limit : null;
  const nums = (spec.limitQuote.normalize("NFKC").match(/\d+/g) ?? []).map(Number);
  return limit !== null && nums.length && !nums.includes(limit) ? declaredError("mismatch", "limitQuote", `limitQuote "${spec.limitQuote}" says ${nums.join(" / ")}, but limit is ${limit}.`) : null;
}

// ---------------------------------------------------------------- 对比（#92 #105）

/**
 * 声明了 compare（对比的是哪段时间）：卡片里要真有这段时间的数——引用了期间正好是它的计算。副标题的「对比 …」由界面按声明写，
 * 不再从副标题文字里认「对比 / vs」、从列名里认「上周 / change」。
 */
export function compareProblems(spec: Spec, rawLookup: Lookup): CardDeclaredProblem[] {
  const c = rangeOf(spec.compare);
  if (!c) return [];
  const lookup = withPrevious(rawLookup);
  const groups = normGroups(cardGroups(spec));
  // 卡片引用的计算与 sources 写的出处（直接写数时）：有一次的期间和对比期间有重叠就算有这段时间的数（一次算两周、再按列拆的也算）
  const ids = new Set<string>([...groups.flatMap((g) => g.refs.map((r) => r.stepId)), ...(spec.sources ?? []).flatMap((x) => [x.stepId, x.stepId + PREV_SUFFIX])]);
  const periods = [...ids].map((id) => stepPeriod(lookup, id)).filter((p): p is IsoRange => !!p);
  if (periods.some((p) => p.from <= c.to && p.to >= c.from)) return [];
  const seen = periodsOfCard(groups, lookup, ["column", "series", "item", "compare"]);
  return [declaredError("mismatch", "compare", `compare declares ${key(c)} but no number on this card comes from a computation of that period${seen.size ? ` (the card references ${periodList(seen)})` : ""}. Compute ${key(c)} and reference it, or drop compare.`)];
}

/** 一次退回全部（给模型看，英文）：「Declared fields need fixing: …」+ 怎么重发 */
export function cardDeclaredRefusal(ps: readonly CardDeclaredProblem[]): string {
  return `${declaredRefusalText(ps.slice(0, 12).map(({ code, field, hint }) => ({ code, field, hint })))}\nFix these and call show_card again with the same title (only re-send the card; numbers in your reply follow the corrected references).`;
}

