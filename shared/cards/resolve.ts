// 数据来源核对（spec §3.5）：把 show_card 的参数算成渲染用的 ResolvedCard，并判定每个要核对的数字有没有出处。
// 纯函数：出处（本会话的工具结果）由调用方的 lookup 给出——服务端从会话里读（server/engine/cards/verify.ts）。
//
// 规则：
//   - 能当出处的步骤由 lookup 决定（ok=false：出错的结果、show_card 自己）；找不到 / 无效的 stepId 记进 invalidSources。
//   - $ref 取到数字（或数字字符串）就通过，并自动记为卡片的出处；取不到或不是数字 → 未核对（值为 null）。
//   - 直接写的数字要在出处（sources 写的 + $ref 引用到的步骤）的数字里找得到：容差是显示精度的半个单位，百分比互认。
//   - $calc 的参数逐个核对，全部通过才算通过；没通过时照样算出值（降级时按文字显示），算不出（除以 0）为 null。
//   - 要核对的字段：kpi 的 value / compare，table 的 number / currency / percent 列，chart 的系列值，diff 的数字 before / after，
//     email.recipients。文案类字段不核对。
import { channelWarnings } from "../channel-rules.ts";
import type {
  CardData,
  CardSourceMetric,
  CardSpec,
  CardVerification,
  ImageRef,
  ResolvedCard,
  ResolvedImage,
  TableColumn,
  TableRow,
} from "./types.ts";
import { MAX_CHART_POINTS, MAX_TABLE_ROWS } from "./schema.ts";
import { calc, collectNumbers, decimalsOf, getPointer, isCalc, isObject, isRef, matchesAny, parseNumberLike, splitRef } from "./values.ts";
import { displayHint } from "./field-semantics.ts";

/** 一个可以当出处的步骤：value 是结果文本按 JSON 解析后的值（解析不了为 undefined），text 是原文 */
/** card：这一步是 show_card（卡片本身不是数据；写进 sources 时由调用方忽略） */
/** metric：这一步是本体指标（compute_metric）的结果，带口径出处（server/engine/cards/sources.ts） */
/** tool：这一步是哪个工具（「平台口径」按出处判断，见 platformReportedSteps） */
export type StepSource = { stepId: string; label: string; ok: boolean; value: unknown; text: string; card?: boolean; metric?: CardSourceMetric; tool?: string };
export type SourceLookup = (stepId: string) => StepSource | undefined;

/** gap：引用到没取全的那一天（结果行 value 为 null、带 incomplete）——不是「没有出处」，界面写「只取到一部分 / 没取到」 */
type Resolved = { value: number | null; ok: boolean; gap?: "partial" | "missing" };

/** 「—」「-」「N/A」这类表示「没有数」的写法：不是数字，也不算一个要核对的数 */
const NO_NUMBER = /^\s*(?:[—–\-－~～]+|n\/?a|无|暂无|未出数)\s*$/i;
/** 指针指向结果的第 N 行（/rows/N/...） */
const ROW_PTR = /^\/rows\/(\d+)(?:\/|$)/;
/** 结果第 N 行的值（排名依据那一列引用的位置） */
const VALUE_PTR = /^\/rows\/\d+\/value$/;
/** 对比上一期的值（compare: previous_period 的结果里 previous 这一项） */
const PREVIOUS_PTR = /\/previous(?:\/|$)/;
/** 整期对比的差值 / 涨跌（previous.diff / change / direction） */
// i18n-ignore：JSON 指针里结果的对比字段名（结构：没命中就按「没有出处」标）
const PREVIOUS_CMP_PTR = /^\/previous\/(?:diff|change|direction)$/;
/** 一行里和上一期比的那几项 */
// i18n-ignore：同上（结构）。没命中的后果同上
const ROW_PREVIOUS_PTR = /^\/rows\/\d+\/(?:previous|diff|change|direction)$/;

const NUMERIC_COLUMNS = new Set(["number", "currency", "percent"]);

/**
 * 每一行都是空的列（null / 没写 / 空白字符串；0 不算空）。第三轮真实模型走查：模型声明了 CPA 列却一个值都没给，
 * 表格里整列都是「—」。工具结果据此告诉模型补上或去掉，界面把这些列藏起来。没有行时不算。
 */
export function emptyColumnKeys(columns: readonly Pick<TableColumn, "key">[], rows: readonly Partial<TableRow>[]): string[] {
  if (!rows.length) return [];
  const empty = (v: unknown) => v === null || v === undefined || (typeof v === "string" && !v.trim());
  return columns.filter((c) => rows.every((r) => empty(r[c.key]))).map((c) => c.key);
}

// ── 数字列的单位按指标结果补（真实模型走查 9：单客成本列没有 ¥、转化率列显示成小数） ──

type UnitHint = { currency?: string; percent?: true };

/** 一列的格子（逐格写的取前几格；整行引用按第一行和 map 拼出引用） */
function cellsOf(rows: unknown, key: string): unknown[] {
  if (isObject(rows) && typeof rows.$ref === "string") {
    const map = isObject(rows.map) ? (rows.map as Record<string, string>) : null;
    const inner = map ? map[key] : `/${key}`;
    return typeof inner === "string" ? [{ $ref: `${rows.$ref}/0${inner}` }] : [];
  }
  return (Array.isArray(rows) ? rows : []).slice(0, 5).map((r) => (isObject(r) ? r[key] : undefined));
}

/** 一个格子引用的是不是本体指标结果里的金额 / 百分比 */
function unitHint(v: unknown, step: (id: string) => StepSource | undefined, docOf: (s: StepSource) => unknown, depth = 0): UnitHint | null {
  if (depth > 6) return null;
  if (isRef(v)) {
    const { stepId, pointer } = splitRef(v.$ref);
    const s = step(stepId);
    const doc = s?.metric ? docOf(s) : undefined;
    const fmt = isObject(doc) && isObject(doc.metric) ? doc.metric.format : undefined;
    const parts = pointer.split("/");
    const key = parts.pop();
    const row = getPointer(doc, parts.join("/"));
    const cur = (isObject(row) && typeof row.currency === "string" && row.currency) || (isObject(doc) && isObject(doc.total) && typeof doc.total.currency === "string" ? doc.total.currency : "");
    // 金额比率（每千次阅读成本 = 内容成本 ÷ 阅读数）的分子是金额：分子列也带币种（走查 10：「内容成本」列没有 ¥）
    if (key === "numerator" && fmt === "currency") return cur ? { currency: cur } : null;
    if (!fmt || (key !== "value" && key !== "previous" && key !== "diff")) return null;
    if (fmt === "percent") return { percent: true };
    if (fmt !== "currency") return null;
    return cur ? { currency: cur } : null;
  }
  if (isCalc(v)) {
    const args = Array.isArray(v.$calc.args) ? v.$calc.args : [];
    const op = v.$calc.op;
    if (op === "pct_change" || op === "share") return { percent: true };
    const first = unitHint(args[0], step, docOf, depth + 1);
    if (op === "ratio") return first?.currency && !unitHint(args[1], step, docOf, depth + 1)?.currency ? { currency: first.currency } : null;
    return first?.currency ? { currency: first.currency } : null;
  }
  return null;
}

/** 列没写单位：引用的是金额指标结果 → 金额列（带币种）；是百分比指标结果、列写成数字 → 百分比列 */
function withMetricUnit(c: TableColumn, cells: unknown[], step: (id: string) => StepSource | undefined, docOf: (s: StepSource) => unknown): TableColumn {
  const hint = cells.map((x) => unitHint(x, step, docOf)).find(Boolean);
  if (hint?.currency && (c.type === "number" || c.type === "currency")) return { ...c, type: "currency", unit: `currency:${hint.currency}` };
  if (hint?.percent && c.type === "number") return { ...c, type: "percent" };
  return c;
}

/** 列没写单位、引用的不是本体指标：按引用的字段名补显示方式（MCP / 集成结果里的 bounce_rate → 百分比，duration_ms → 时长） */
function withFieldUnit(c: TableColumn, cells: unknown[], lookup: SourceLookup): TableColumn {
  if (c.type !== "number" || c.unit) return c;
  const hint = cells.map((x) => displayHint(x, lookup, c.unit)).find(Boolean);
  if (hint?.percent) return { ...c, type: "percent" };
  if (hint?.duration) return { ...c, unit: `duration:${hint.duration}` };
  return c;
}

/** 每个步骤被卡片引用到的行号（rows/N）；引用了别的位置（合计、整个 rows）时是 "all" */
function refRowsOf(v: unknown, out: Map<string, Set<number> | "all">, depth = 0): Map<string, Set<number> | "all"> {
  if (depth > 40) return out;
  if (isRef(v)) {
    const { stepId, pointer } = splitRef(v.$ref);
    const m = /^\/rows\/(\d+)(?:\/|$)/.exec(pointer);
    const cur = out.get(stepId);
    if (!m) out.set(stepId, "all");
    else if (cur !== "all") out.set(stepId, (cur ?? new Set<number>()).add(Number(m[1])));
  } else if (Array.isArray(v)) for (const x of v) refRowsOf(x, out, depth + 1);
  else if (isObject(v)) for (const x of Object.values(v)) refRowsOf(x, out, depth + 1);
  return out;
}

/** 值里（含嵌套的 $calc 参数）有没有 $ref */
function hasRef(v: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (isRef(v)) return true;
  if (isCalc(v)) return hasRef(v.$calc.args, depth + 1);
  if (Array.isArray(v)) return v.some((x) => hasRef(x, depth + 1));
  return false;
}

/** 卡片里所有 $ref 引用到的 stepId */
function refStepIds(v: unknown, out: Set<string>, depth = 0): Set<string> {
  if (depth > 40) return out;
  if (isRef(v)) out.add(splitRef(v.$ref).stepId);
  else if (Array.isArray(v)) for (const x of v) refStepIds(x, out, depth + 1);
  else if (isObject(v)) for (const x of Object.values(v)) refStepIds(x, out, depth + 1);
  return out;
}

export function resolveCard(spec: CardSpec, lookup: SourceLookup, opts: { knownUrls?: ReadonlySet<string> } = {}): { card: ResolvedCard; verification: CardVerification } {
  const invalid: string[] = [];
  const used = new Map<string, StepSource>();
  const source = (stepId: string): StepSource | undefined => {
    if (used.has(stepId)) return used.get(stepId);
    const s = lookup(stepId);
    if (!s || !s.ok) {
      if (!invalid.includes(stepId)) invalid.push(stepId);
      return undefined;
    }
    used.set(stepId, s);
    return s;
  };
  // 出处的顺序：sources 里写的在前，$ref 引用到的随后。sources 的 stepId 写成了引用（「call_…#/rows」）时按那一步认（真实复测 r4 q2）
  const sourceId = (id: string) => (id.includes("#") ? splitRef(id).stepId : id);
  for (const s of spec.sources ?? []) source(sourceId(s.stepId));
  for (const id of refStepIds(spec.data, new Set())) source(id);
  const docOf = (s: StepSource) => (s.value !== undefined ? s.value : s.text);
  let poolCache: number[] | null = null;
  const pool = () => (poolCache ??= [...used.values()].flatMap((s) => collectNumbers(docOf(s))));

  const unverified: string[] = [];
  const gaps: Record<string, "partial" | "missing"> = {};
  /** 直接写的数字（不是 $ref）有几个：一个都没有时，出处只留 $ref 真正引用到的步骤 */
  let direct = 0;
  let numbers = 0;
  const mark = (path: string, r: Resolved) => {
    numbers++;
    if (r.gap) gaps[path] = r.gap;
    else if (!r.ok) unverified.push(path);
    return r.value;
  };
  /** 结果第 N 行没取全（incomplete）：返回是哪种 */
  const gapAt = (stepId: string, pointer: string): "partial" | "missing" | undefined => {
    // 和上一期比、任一期没取全（真实复测 r15 tw1）：整期的差值 / 涨跌不给，引用到它是「没取全」，不是「没有出处」
    if (PREVIOUS_CMP_PTR.test(pointer)) {
      const doc = used.has(stepId) ? docOf(used.get(stepId)!) : undefined;
      return isObject(doc) && isObject(doc.previous) && doc.previous.incomplete === true ? "partial" : undefined;
    }
    const m = ROW_PTR.exec(pointer);
    const s = m ? used.get(stepId) : undefined;
    const row = s ? getPointer(docOf(s), `/rows/${m![1]}`) : undefined;
    // 上一期对位的那天没取全：这一行的上一期值、差值、涨跌
    const inc = isObject(row) ? (ROW_PREVIOUS_PTR.test(pointer) && row.previousIncomplete ? row.previousIncomplete : row.incomplete) : undefined;
    return inc === "partial" || inc === "missing" ? inc : undefined;
  };

  /**
   * 引用的计算有没有没取全（真实复测 r14 P1-8：订单数注明「没取全」，卡上照样是 -6.7% 的红色下降箭头）：
   * 引用结果第 N 行的看那一行（没取全的日子），以及整次取数有没有被截断；引用合计、对比值的看整次计算取全了没有
   */
  const partialRef = (v: unknown, depth = 0): boolean => {
    if (depth > 20) return false;
    if (isRef(v)) {
      const { stepId, pointer } = splitRef(v.$ref);
      const s = used.get(stepId);
      const m = s?.metric;
      if (!m) return false;
      // 对比的上一期（compare: previous_period 的 previous）有自己的「取全了没有」
      if (PREVIOUS_PTR.test(pointer)) {
        const doc = docOf(s);
        if (isObject(doc) && isObject(doc.previous) && doc.previous.truncated === true) return true;
      }
      return ROW_PTR.test(pointer) ? !!gapAt(stepId, pointer) || !!m.truncated : !!m.truncated || m.explain?.complete === false;
    }
    if (isCalc(v)) return partialRef(v.$calc.args, depth + 1);
    if (Array.isArray(v)) return v.some((x) => partialRef(x, depth + 1));
    return false;
  };

  /**
   * 表格要回答的数字列（真实复测 r14 P1-3：390 宽下「ROAS 最差」看不到 ROAS、两周对比只剩「上上周花费」一列）：
   * - 排名依据：整列引用排过名的指标结果（结果里有 ranking）的 rows/N/value；
   * - 没有排名时，两期对比：同一指标、两段时间的列（列声明的 period，没有时按引用的那次计算 / 对比值区分），按列顺序取第一对。
   * 都没有时是空的（照模型给的 priority 挑）。
   */
  const focusKeys = (columns: TableColumn[], rawRows: unknown): Set<string> => {
    const refsOf = (key: string) => cellsOf(rawRows, key).filter(isRef).map((c) => splitRef(c.$ref));
    const numeric = columns.filter((c) => NUMERIC_COLUMNS.has(c.type));
    const basis = numeric.find((c) => {
      const refs = refsOf(c.key);
      return (
        refs.length > 0 &&
        refs.every(({ stepId, pointer }) => {
          const s = used.get(stepId);
          const doc = s?.metric ? docOf(s) : undefined;
          return VALUE_PTR.test(pointer) && isObject(doc) && isObject(doc.ranking);
        })
      );
    });
    if (basis) return new Set([basis.key]);
    const byMetric = new Map<string, Map<string, string>>();
    for (const c of numeric) {
      const refs = refsOf(c.key);
      const names = new Set(refs.map(({ stepId }) => used.get(stepId)?.metric?.name));
      const name = names.size === 1 ? [...names][0] : undefined;
      if (!refs.length || !name) continue;
      const steps = new Set(refs.map(({ stepId, pointer }) => (PREVIOUS_PTR.test(pointer) ? `${stepId}#previous` : stepId)));
      const when = c.period ? `${c.period.from}~${c.period.to}` : steps.size === 1 ? [...steps][0] : null;
      if (!when) continue;
      const periods = byMetric.get(name) ?? new Map<string, string>();
      if (!periods.has(when)) periods.set(when, c.key);
      byMetric.set(name, periods);
      if (periods.size === 2) return new Set(periods.values());
    }
    return new Set();
  };

  /** 一个参数可能引用数组（sum / avg 展开）：返回数值列表 */
  const resolveArg = (v: unknown): { values: number[]; ok: boolean } | null => {
    if (isRef(v)) {
      const { stepId, pointer } = splitRef(v.$ref);
      const s = source(stepId);
      if (!s) return null;
      const x = getPointer(docOf(s), pointer);
      if (Array.isArray(x)) {
        const nums = x.map(parseNumberLike);
        return nums.every((n) => n) ? { values: nums.map((n) => n!.value), ok: true } : null;
      }
      const n = parseNumberLike(x);
      return n ? { values: [n.value], ok: true } : null;
    }
    const r = resolveValue(v);
    return r.value === null ? null : { values: [r.value], ok: r.ok };
  };

  /** 全是常数的 $calc：每个常数都不是 0、都能在出处里找到 */
  const constantsOk = (args: unknown, depth = 0): boolean => {
    if (depth > 20) return false;
    const list = Array.isArray(args) ? args : [args];
    return list.length > 0 && list.every((a) => {
      if (isCalc(a)) return constantsOk(a.$calc.args, depth + 1);
      const n = parseNumberLike(a);
      return !!n && n.value !== 0 && matchesAny(n.value, n.decimals, pool());
    });
  };

  const resolveValue = (v: unknown): Resolved => {
    if (isCalc(v)) {
      const args = (v.$calc.args ?? []).map(resolveArg);
      if (args.some((a) => a === null)) return { value: null, ok: false };
      const value = calc(v.$calc.op, args.map((a) => a!.values));
      // 参数里一个 $ref 都没有、全是常数：按直接写的数核对——每个常数都要能在出处里找到（纯文本、上传的表格里出现过的数，按显示精度），
      // 0 太常见、对不出是哪来的，不算（真实复测 r7 q4b：缺货款数写成 sum(0)）。带 $ref 的照旧（×100 这类常数不用有出处）
      if (!hasRef(v.$calc.args)) {
        direct++;
        return { value, ok: value !== null && constantsOk(v.$calc.args) };
      }
      return { value, ok: value !== null && args.every((a) => a!.ok) };
    }
    if (isRef(v)) {
      const a = resolveArg(v);
      if (a && a.values.length === 1) return { value: a.values[0], ok: true };
      const { stepId, pointer } = splitRef(v.$ref);
      const gap = gapAt(stepId, pointer);
      return gap ? { value: null, ok: true, gap } : { value: null, ok: false };
    }
    const n = parseNumberLike(v);
    if (!n) return { value: null, ok: false };
    direct++;
    if (matchesAny(n.value, n.decimals, pool())) return { value: n.value, ok: true };
    // 各地写法的另一种读法（「1.234」= 1234）对得上出处：按对上的那种读法显示
    const alt = n.alts?.find((a) => matchesAny(a, decimalsOf(a), pool()));
    return alt !== undefined ? { value: alt, ok: true } : { value: n.value, ok: false };
  };

  const image = (v: unknown): ResolvedImage | undefined => {
    if (!isObject(v)) return undefined;
    if (typeof v.assetId === "string") return { assetId: v.assetId };
    if (typeof v.url === "string") return { url: v.url, trusted: !!opts.knownUrls?.has(v.url) };
    return undefined;
  };

  /**
   * 文字格子：直接写的原样；对象（分组值 { id, title }、关系那头的对象）取 title / name（走查 12 N9：会员列空着）。
   * $ref 指到文字（分组键带点：group/member_points_12.member/title）时取原文，不按数字解析。
   */
  const plainCell = (cell: unknown): string | number | null => {
    if (typeof cell === "number" || typeof cell === "string" || cell === null) return cell;
    if (cell === undefined) return null;
    if (isObject(cell)) {
      const t = cell.title ?? cell.name ?? cell.label;
      return typeof t === "string" || typeof t === "number" ? t : null;
    }
    return String(cell);
  };
  const textCell = (cell: { $ref: string }): string | number | null => {
    const { stepId, pointer } = splitRef(cell.$ref);
    const s = source(stepId);
    if (!s) return null;
    const x = getPointer(docOf(s), pointer);
    return Array.isArray(x) ? null : plainCell(x);
  };

  /** 行：数组原样（逐格解析），或整行 $ref + map */
  const resolveRows = (raw: unknown, numericKeys: Set<string>, max: number, path: string): TableRow[] => {
    let rows: Record<string, unknown>[];
    let fromRef = false;
    if (isObject(raw) && typeof raw.$ref === "string") {
      const { stepId, pointer } = splitRef(raw.$ref);
      const s = source(stepId);
      const x = s ? getPointer(docOf(s), pointer) : undefined;
      if (!Array.isArray(x) || x.length > max) {
        mark(path, { value: null, ok: false });
        return [];
      }
      const map = isObject(raw.map) ? (raw.map as Record<string, string>) : null;
      rows = x.map((row) => (map ? Object.fromEntries(Object.entries(map).map(([k, p]) => [k, getPointer(row, p)])) : isObject(row) ? row : { value: row }));
      fromRef = true;
    } else rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
    // 逐格写的表：一列的数字都引用同一个结果的「同号行」（第 i 行引用 rows/i）时，这一列空着 /「—」的格子按那个结果的第 i 行认：没取全就是「只取到一部分 / 没取到」
    const columnStep = new Map<string, string>();
    if (!fromRef)
      for (const k of numericKeys) {
        const steps = new Set<string>();
        let aligned = true;
        rows.forEach((row, i) => {
          const c = isObject(row) ? row[k] : undefined;
          if (!isRef(c)) return;
          const { stepId, pointer } = splitRef(c.$ref);
          const m = ROW_PTR.exec(pointer);
          // 合计行引用 total 之类的不算；引用了别的行号才算对不齐
          if (!m) return;
          if (Number(m[1]) !== i) aligned = false;
          steps.add(stepId);
        });
        if (aligned && steps.size === 1) columnStep.set(k, [...steps][0]);
      }
    const fullRows = fromRef && isObject(raw) ? (() => {
      const { stepId, pointer } = splitRef(String(raw.$ref));
      const s = used.get(stepId);
      const x = s ? getPointer(docOf(s), pointer) : undefined;
      return Array.isArray(x) ? x : [];
    })() : [];
    return rows.map((row, i) => {
      const out: TableRow = {};
      for (const [k, cell] of Object.entries(row)) {
        if (numericKeys.has(k)) {
          if (fromRef) {
            // 整行引用：数字来自出处，算通过；不是数字的格子留空（那一行没取全时记下是哪种）
            const n = parseNumberLike(cell);
            numbers++;
            out[k] = n ? n.value : null;
            const inc = isObject(fullRows[i]) ? (fullRows[i] as Record<string, unknown>).incomplete : undefined;
            if (!n && (inc === "partial" || inc === "missing")) gaps[`${path}/${i}/${k}`] = inc;
          } else if (cell === null || cell === undefined || cell === "" || (typeof cell === "string" && (NO_NUMBER.test(cell) || !/\d/.test(cell)))) {
            // 「—」「不完整」「未取到」这类说明（不带数字）：不是一个要核对的数，照原样显示说明（「—」留空）；这一列引用的那一行没取全时记下
            out[k] = typeof cell === "string" && cell.trim() && !NO_NUMBER.test(cell) ? cell.trim() : null;
            const step = columnStep.get(k);
            const gap = step ? gapAt(step, `/rows/${i}/value`) : undefined;
            if (gap) gaps[`${path}/${i}/${k}`] = gap;
          } else out[k] = mark(`${path}/${i}/${k}`, resolveValue(cell));
        } else if (isRef(cell)) out[k] = textCell(cell);
        else if (isCalc(cell)) out[k] = resolveValue(cell).value;
        else out[k] = plainCell(cell);
      }
      return out;
    });
  };

  const d = spec.data as Record<string, any>;
  let data: CardData[keyof CardData];
  switch (spec.type) {
    case "kpi":
      data = {
        items: (d.items as any[]).map((it, i) => {
          // 没写单位、引用的是 MCP / 集成结果里的比率 / 时长字段：按字段语义补（完成下单率 0.0098 → 0.98%）
          const hint = it.unit ? null : displayHint(it.value, lookup, undefined);
          const unit = it.unit ?? (hint?.percent ? "percent" : hint?.duration ? `duration:${hint.duration}` : undefined);
          return {
          label: it.label,
          value: mark(`data/items/${i}/value`, resolveValue(it.value)),
          ...(unit ? { unit } : {}),
          ...(it.compare ? { compare: { value: mark(`data/items/${i}/compare/value`, resolveValue(it.compare.value)), label: it.compare.label, ...(it.compare.period ? { period: it.compare.period } : {}) } } : {}),
          ...(it.goodWhen ? { goodWhen: it.goodWhen } : {}),
          ...(partialRef(it.value) || (it.compare && partialRef(it.compare.value)) ? { incomplete: true as const } : {}),
          ...(it.period ? { period: it.period } : {}),
          ...(it.field ? { field: it.field } : {}),
          };
        }),
      };
      break;
    case "table": {
      const numeric = new Set<string>((d.columns as any[]).filter((c) => NUMERIC_COLUMNS.has(c.type)).map((c) => c.key));
      const columns = (d.columns as TableColumn[]).map((c) => (NUMERIC_COLUMNS.has(c.type) && !c.unit ? withFieldUnit(withMetricUnit(c, cellsOf(d.rows, c.key), (id) => used.get(id), docOf), cellsOf(d.rows, c.key), lookup) : c));
      const focus = focusKeys(columns, d.rows);
      data = { columns: focus.size ? columns.map((c) => (focus.has(c.key) ? { ...c, focus: true as const } : c)) : columns, rows: resolveRows(d.rows, numeric, MAX_TABLE_ROWS, "data/rows"), ...(d.select ? { select: d.select } : {}) };
      break;
    }
    case "chart": {
      const numeric = new Set<string>((d.series as any[]).map((s) => s.key));
      data = { kind: d.kind, x: d.x, series: d.series, rows: resolveRows(d.rows, numeric, MAX_CHART_POINTS, "data/rows"), ...(d.unit ? { unit: d.unit } : {}) };
      break;
    }
    case "diff":
      data = {
        rows: (d.rows as any[]).map((r, i) => {
          const side = (v: unknown, key: "before" | "after") =>
            typeof v === "string" && parseNumberLike(v) === null ? v : mark(`data/rows/${i}/${key}`, resolveValue(v));
          return { label: r.label, before: side(r.before, "before"), after: side(r.after, "after"), ...(r.unit ? { unit: r.unit } : {}) };
        }),
      };
      break;
    case "email":
      data = { ...d, ...(d.recipients !== undefined ? { recipients: mark("data/recipients", resolveValue(d.recipients)) } : {}) } as CardData["email"];
      break;
    case "compare":
      data = { ...d, items: (d.items as any[]).map((it) => ({ ...it, ...(it.image ? { image: image(it.image) } : {}) })) } as CardData["compare"];
      break;
    case "meta_ad":
      data = { ...d, media: (d.media as ImageRef[]).map(image).filter(Boolean), ...(d.pageAvatar ? { pageAvatar: image(d.pageAvatar) } : {}) } as CardData["meta_ad"];
      break;
    case "channel_post":
      data = { ...d, ...(d.media ? { media: (d.media as ImageRef[]).map(image).filter(Boolean) } : {}), ...(d.avatar ? { avatar: image(d.avatar) } : {}) } as CardData["channel_post"];
      break;
    default:
      data = d as CardData[keyof CardData];
  }

  const labels = new Map((spec.sources ?? []).map((s) => [sourceId(s.stepId), s.label]));
  // 数字全是 $ref（没有直接写的数）：出处只留真正引用到的步骤（真实复测 r2 q5：写进 sources 却没用到的那次计算也挂在「来源」里）
  const referenced = refStepIds(spec.data, new Set());
  const rowRefs = refRowsOf(spec.data, new Map());
  const shownSources = direct === 0 && referenced.size ? [...used.values()].filter((s) => referenced.has(s.stepId)) : [...used.values()];
  const card: ResolvedCard = {
    type: spec.type,
    title: spec.title,
    ...(spec.subtitle ? { subtitle: spec.subtitle } : {}),
    // 结构声明（WP5）：对比期间（界面写「对比 …」）、Top N、强调的说法（WP7 核对）
    ...(spec.compare ? { compare: { from: spec.compare.from, to: spec.compare.to } } : {}),
    ...(spec.limit !== undefined ? { limit: spec.limit } : {}),
    ...(spec.highlights?.length ? { highlights: spec.highlights } : {}),
    data,
    sources: shownSources.map((s) => {
      const rows = rowRefs.get(s.stepId);
      return { stepId: s.stepId, label: labels.get(s.stepId) || s.label, ...(s.metric ? { metric: s.metric } : {}), ...(rows instanceof Set && rows.size ? { refRows: [...rows].sort((a, b) => a - b) } : {}) };
    }),
    actions: spec.actions ?? [],
    ...(spec.note ? { note: spec.note } : {}),
    warnings: channelWarnings(spec.type, data as Record<string, unknown>),
    ...(Object.keys(gaps).length ? { gaps } : {}),
  };
  const status: CardVerification["status"] = numbers === 0 ? "no_numbers" : unverified.length ? "degraded" : "verified";
  return { card, verification: { status, checked: numbers, unverified, invalidSources: invalid } };
}
