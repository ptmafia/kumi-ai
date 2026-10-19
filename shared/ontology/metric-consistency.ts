/**
 * 指标口径一致（评估指标 metric_consistency；设计 §4.5、§4.6，计划 M1-8）：回答和卡片里标了本体指标名的数字，
 * 是否就是同一次运行里 compute_metric 算出来的那个数。纯函数，服务端（show_card、评估）与前端共用。
 *
 * - 「标了指标名」：卡片上数字的标签（kpi 的 label、表格数字列的列名、图表系列名、变更前后的行名），或回答里指标名后面紧跟的数字，
 *   对上本体指标的标题、同义词或名字（不分大小写、去掉空白与标点比；多个都对上时取最长的那个，所以「ROAS（平台口径）」不会算成「ROAS」）。
 * - 「一致」：卡片——数字用 $ref 引用了这个指标（或它的对照口径、变体）的 compute_metric 结果里的 value / previous（$calc 的每个参数都是这样的引用也算）；
 *   直接写的数字、引用平台自报字段的都不算。回答——数字在显示精度内等于这个指标的 compute_metric 结果里的某个数（百分比互认）。
 * - 「平台口径」按出处判断，不按标签（M2-9 验收）：platformReportedSteps——数字来自集成动作的原始结果、或本体查询出来的、
 *   被平台口径指标用到的属性（例如每日广告花费的转化价值），那一步标 platformReported（卡片底部加「平台口径」）；
 *   来自 compute_metric 的出处自己写口径；「累计订单数」这类名字里碰巧带指标名的属性不标。
 */
import type { CardSpec } from "../cards/types.ts";
import type { SourceLookup, StepSource } from "../cards/resolve.ts";
import { getPointer, isCalc, isObject, isRef, matchesAny, splitRef } from "../cards/values.ts";
import { translateTerms } from "./term-dictionary.ts";
import { TEXT_NUMBER_SOURCE, writtenReadings } from "../locale-numbers.ts";

/** 本体指标的叫法：全名、标题、同义词；口径与对照（counterpart / variantOf 用全名） */
export type MetricVocab = {
  name: string;
  title: string;
  synonyms?: string[];
  perspective: "ours" | "platform";
  counterpart?: string;
  variantOf?: string;
  /** 用到的度量（全名）：简单指标的 measure、比率指标的 numerator / denominator（核对比率结果里的分子分母用） */
  measure?: string;
  numerator?: string;
  denominator?: string;
  /** 分子 / 分母度量的显示名：卡片标签写的是度量本身（「转化价值（平台口径）」引用 ROAS 结果的 numerator）时认它 */
  numeratorTitle?: string;
  denominatorTitle?: string;
};
export type ConsistencyCount = { labeled: number; consistent: number };

/** 比较用：小写、去掉空白与标点（全角转半角） */
export const metricNorm = (s: string) =>
  String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");

/**
 * 一个指标的叫法：标题、同义词、名字，加上标题的英文 / 日文译名（同一部术语词典，compute_metric 结果的 display 就是它；
 * 门槛最终跑表 sonnet K05-3：日文卡片列名「広告費」原来对不上场景的「花费」）
 */
const formsOf = (m: MetricVocab) => [m.title, translateTerms(m.title, "en"), translateTerms(m.title, "ja"), ...(m.synonyms ?? []), m.name].map(metricNorm).filter((f) => f.length >= 2);

/** 标签对上的指标（取最长的叫法；同样长的都算） */
export function matchMetrics(label: string, vocab: MetricVocab[]): MetricVocab[] {
  const l = metricNorm(label);
  if (!l) return [];
  let best = 0;
  let hit: MetricVocab[] = [];
  for (const m of vocab) {
    const len = Math.max(0, ...formsOf(m).filter((f) => l.includes(f)).map((f) => f.length));
    if (!len) continue;
    if (len > best) {
      best = len;
      hit = [m];
    } else if (len === best) hit.push(m);
  }
  return hit;
}

/** 一组指标连同它们的对照口径、变体（全名） */
export function familyOf(ms: MetricVocab[], vocab: MetricVocab[]): Set<string> {
  const out = new Set(ms.map((m) => m.name));
  for (const m of ms) {
    if (m.counterpart) out.add(m.counterpart);
    if (m.variantOf) out.add(m.variantOf);
  }
  for (const v of vocab) if ((v.counterpart && out.has(v.counterpart)) || (v.variantOf && out.has(v.variantOf))) out.add(v.name);
  return out;
}

// diff：compare 结果里的「本期 − 上期」（r14），也是这个指标算出来的数
const VALUE_KEYS = new Set(["value", "previous", "diff"]);
const lastToken = (pointer: string) => pointer.split("/").pop() ?? "";

/**
 * 引用的是结果里的哪个数，对不对得上标签的指标族：value / previous 要是族里的指标；
 * numerator / denominator（比率指标结果里的分子分母）是那个度量算出来的数——标签是同一度量的简单指标（度量和指标同名，走查 9）也算对得上。
 */
function sameNumber(stepMetric: string, key: string, family: Set<string>, vocab: MetricVocab[], label?: string): boolean {
  if (VALUE_KEYS.has(key)) {
    if (family.has(stepMetric)) return true;
    // 标签里直接写了引用的那个指标的叫法（「Meta 花费」引用场景指标「花费」按 Meta 筛的结果），只是另有一个更长的叫法也对上了标签：
    // 不算标错（乔布斯评审修正后卡片出得更多，这个误判让卡片反复重发、慢了约 4 秒：稳定性对照 jobs-answer Q4-group）
    // 只认完整的标题（不认同义词：「ROAS（平台口径）」不能因为归因口径的同义词里有「ROAS」就算对上）
    const sm = vocab.find((v) => v.name === stepMetric);
    const t = sm ? metricNorm(sm.title) : "";
    return !!label && t.length >= 2 && metricNorm(label).includes(t);
  }
  if (key !== "numerator" && key !== "denominator") return false;
  const sm = vocab.find((v) => v.name === stepMetric);
  const measure = sm?.[key];
  if (!!measure && vocab.some((v) => family.has(v.name) && v.measure === measure)) return true;
  // 标签写的就是这个度量（公共本体另有同名指标时 family 是那个指标，度量对不上；门槛复跑 H01）
  const title = key === "numerator" ? sm?.numeratorTitle : sm?.denominatorTitle;
  if (!!title && !!label && metricNorm(label) === metricNorm(title)) return true;
  // 标签只是碰巧对上了别的指标标题的译名（英文卡片列名「Members」= 场景指标「会员人数」的译名，引用的却是「成员数」这个分母）：
  // 度量本身没有译名可比，不算标错（2026-10-14 走查：英文回答同一张卡片因此重发 3 次）
  return !!label && !directlyNamed(label, vocab.filter((v) => family.has(v.name)));
}

/** 标签直接写了这些指标的标题、同义词或名字（不算译名） */
function directlyNamed(label: string, ms: MetricVocab[]): boolean {
  const l = metricNorm(label);
  return ms.some((m) => [m.title, ...(m.synonyms ?? []), m.name].map(metricNorm).some((f) => f.length >= 2 && l.includes(f)));
}

// ---------------------------------------------------------------- 卡片

type Labeled = { label: string; value: unknown };

/** 卡片里带标签的数字（行整体引用的表格 / 图表另算） */
function labeledValues(spec: CardSpec): { cells: Labeled[]; rowRefs: { label: string; key: string; ref: { $ref: string; map?: Record<string, string> } }[] } {
  const d = spec.data as Record<string, any>;
  const cells: Labeled[] = [];
  const rowRefs: { label: string; key: string; ref: { $ref: string; map?: Record<string, string> } }[] = [];
  const rows = (raw: unknown, cols: { key: string; label: string }[]) => {
    if (isObject(raw) && typeof raw.$ref === "string") {
      for (const c of cols) rowRefs.push({ label: c.label, key: c.key, ref: raw as { $ref: string; map?: Record<string, string> } });
      return;
    }
    for (const r of Array.isArray(raw) ? raw : []) if (isObject(r)) for (const c of cols) if (r[c.key] !== undefined && r[c.key] !== null && r[c.key] !== "") cells.push({ label: c.label, value: r[c.key] });
  };
  switch (spec.type) {
    case "kpi":
      for (const it of Array.isArray(d.items) ? d.items : []) {
        if (!isObject(it) || typeof it.label !== "string") continue;
        cells.push({ label: it.label, value: it.value });
        if (isObject(it.compare) && it.compare.value !== undefined) cells.push({ label: it.label, value: it.compare.value });
      }
      break;
    case "table":
      rows(
        d.rows,
        (Array.isArray(d.columns) ? d.columns : []).filter((c: any) => isObject(c) && ["number", "currency", "percent"].includes(String(c.type))).map((c: any) => ({ key: String(c.key), label: String(c.label ?? c.key) })),
      );
      break;
    case "chart":
      rows(
        d.rows,
        (Array.isArray(d.series) ? d.series : []).filter(isObject).map((c: any) => ({ key: String(c.key), label: String(c.label ?? c.key) })),
      );
      break;
    case "diff":
      for (const r of Array.isArray(d.rows) ? d.rows : []) {
        if (!isObject(r) || typeof r.label !== "string") continue;
        for (const k of ["before", "after"]) if (typeof r[k] === "number" || isRef(r[k]) || isCalc(r[k])) cells.push({ label: r.label, value: r[k] });
      }
      break;
  }
  return { cells, rowRefs };
}

/**
 * 卡片的指标口径一致：标了指标名的数字几个、引用了同一指标 compute_metric 结果的几个；
 * platformSteps：标了自有口径指标名、引用的却是别的步骤（平台自报字段）的那些步骤。
 */
/**
 * 数据表的结果（read_reference 读到的表格资产、query_table、read_attachment）：用户自己的数据文件，不是本体里的数。
 * 卡片引用它、列名正好叫「花费」也不是在说本体的「花费」指标，不按指标口径核对（门槛最终跑表 ds I02-1：原来要求改用 compute_metric 重发，表格数据不在本体里，模型只能原样重发）。
 */
const TABLE_DATA_TOOLS = new Set(["query_table", "read_attachment"]);
function isTableDataStep(s: StepSource | undefined): boolean {
  if (!s?.ok || s.metric || !s.tool) return false;
  if (TABLE_DATA_TOOLS.has(s.tool)) return true;
  return s.tool === "read_reference" && (s.value as { kind?: unknown } | null)?.kind === "table";
}
/** 值全部来自数据表（$ref 指向数据表结果，或 $calc 的参数全是这样的引用）；手写数字、混着别的出处的都不算 */
function fromTableData(v: unknown, lookup: SourceLookup, depth = 0): boolean {
  if (depth > 8) return false;
  if (isRef(v)) return isTableDataStep(lookup(splitRef(v.$ref).stepId));
  if (isCalc(v)) {
    const args = Array.isArray(v.$calc.args) ? v.$calc.args : [];
    return args.length > 0 && args.every((a) => fromTableData(a, lookup, depth + 1));
  }
  return false;
}

export function cardMetricConsistency(spec: CardSpec, lookup: SourceLookup, vocab: MetricVocab[]): ConsistencyCount {
  let labeled = 0;
  let consistent = 0;
  if (!vocab.length) return { labeled, consistent };
  /** 一个值是不是指标族里 compute_metric 结果的 value / previous；同时记下引用的非指标步骤 */
  const check = (v: unknown, family: Set<string>, refs: string[], depth = 0, label?: string): boolean => {
    if (depth > 8) return false;
    if (isRef(v)) {
      const { stepId, pointer } = splitRef(v.$ref);
      const s = lookup(stepId);
      if (!s?.ok) return false;
      if (!s.metric) {
        refs.push(stepId);
        return false;
      }
      return sameNumber(s.metric.name, lastToken(pointer), family, vocab, label);
    }
    if (isCalc(v)) {
      const args = Array.isArray(v.$calc.args) ? v.$calc.args : [];
      return args.length > 0 && args.map((a) => check(a, family, refs, depth + 1)).every(Boolean);
    }
    return false;
  };
  const { cells, rowRefs } = labeledValues(spec);
  for (const c of cells) {
    const ms = matchMetrics(c.label, vocab);
    if (!ms.length || fromTableData(c.value, lookup)) continue;
    // 「—」「不完整」「未取到」这类不带数字的说明不是一个数（没取全的日子，真实复测 r2 稳定性对照 T-slow）
    if (typeof c.value === "string" && !/\d/.test(c.value)) continue;
    labeled++;
    const refs: string[] = [];
    if (check(c.value, familyOf(ms, vocab), refs, 0, c.label)) consistent++;
  }
  for (const r of rowRefs) {
    const ms = matchMetrics(r.label, vocab);
    if (!ms.length) continue;
    const { stepId, pointer } = splitRef(r.ref.$ref);
    const s = lookup(stepId);
    if (isTableDataStep(s)) continue;
    const list = s?.ok ? getPointer(s.value, pointer) : undefined;
    const n = Array.isArray(list) ? list.length : 1;
    labeled += n;
    const inner = r.ref.map ? r.ref.map[r.key] : `/${r.key}`;
    if (s?.ok && s.metric && typeof inner === "string" && sameNumber(s.metric.name, lastToken(inner), familyOf(ms, vocab), vocab, r.label)) consistent += n;
  }
  return { labeled, consistent };
}

// ---------------------------------------------------------------- 平台口径的出处

/** 某个对象类型的某个属性是不是平台自报的数（被平台口径指标用到） */
export type PlatformField = (type: string, property: string) => boolean;
type MeasureLike = { name: string; on?: string; onType?: string; property?: string };
type MetricLike = { name: string; perspective?: string; measure?: string; numerator?: string; denominator?: string };

/** 平台口径指标（perspective platform）用到的度量落在哪些「类型 · 属性」上：比率指标的分子分母可以是度量，也可以是别的指标 */
export function platformFieldsOf(metrics: MetricLike[], measures: MeasureLike[]): PlatformField {
  const measureOf = new Map(measures.map((m) => [m.name, m]));
  const metricOf = new Map(metrics.map((m) => [m.name, m]));
  const fields = new Set<string>();
  const key = (type: string, prop: string) => `${type}\u0000${prop}`;
  const local = (type: string) => type.slice(type.lastIndexOf(".") + 1);
  const visit = (name: string, seen: Set<string>) => {
    const me = measureOf.get(name);
    if (me) {
      if (me.property) fields.add(key(local(me.onType ?? me.on ?? ""), me.property));
      return;
    }
    const mt = metricOf.get(name);
    if (!mt || seen.has(name)) return;
    seen.add(name);
    for (const n of [mt.measure, mt.numerator, mt.denominator]) if (n) visit(n, seen);
  };
  for (const m of metrics) if (m.perspective === "platform") for (const n of [m.measure, m.numerator, m.denominator]) if (n) visit(n, new Set([m.name]));
  return (type, prop) => fields.has(key(local(type), prop));
}

/** 卡片里每个 $ref 引用的步骤与属性（整行引用按 map 的每一列算） */
function refsIn(v: unknown, out: { stepId: string; prop: string }[], depth = 0): void {
  if (depth > 12) return;
  if (isRef(v)) {
    const { stepId, pointer } = splitRef(v.$ref);
    const map = (v as { map?: unknown }).map;
    if (isObject(map)) for (const inner of Object.values(map)) typeof inner === "string" && out.push({ stepId, prop: lastToken(inner) });
    else out.push({ stepId, prop: lastToken(pointer) });
    return;
  }
  if (isCalc(v)) {
    for (const a of Array.isArray(v.$calc.args) ? v.$calc.args : []) refsIn(a, out, depth + 1);
    return;
  }
  if (Array.isArray(v)) for (const x of v) refsIn(x, out, depth + 1);
  else if (isObject(v)) for (const x of Object.values(v)) refsIn(x, out, depth + 1);
}

/**
 * 要标「平台口径」的步骤（按出处，不按标签）：集成动作的原始结果；本体查询（query_objects）结果里被平台口径指标用到的属性。
 * compute_metric 的出处自己写口径（平台口径 / 自有口径），不另标；别的步骤（读报表、查找对象）不知道口径，不标。
 */
export function platformReportedSteps(spec: CardSpec, lookup: SourceLookup, isPlatformField: PlatformField): string[] {
  const refs: { stepId: string; prop: string }[] = [];
  refsIn(spec.data, refs);
  const out = new Set<string>();
  for (const r of refs) {
    const s = lookup(r.stepId);
    if (!s?.ok || s.metric || s.card) continue;
    if (s.tool?.startsWith("int_")) out.add(r.stepId);
    else if (s.tool === "query_objects" && isObject(s.value) && typeof s.value.type === "string" && isPlatformField(s.value.type, r.prop)) out.add(r.stepId);
  }
  return [...out];
}

// ---------------------------------------------------------------- 回答

/** 指标名后面紧跟的数字：到句末、下一个指标名或 60 个字为止；版本号（v1）、日期与计数（11 月、14 个）不算 */
// 名字里的数（「双 11 投放」「618 大促」的 11、618）不是指标值：不算（门槛 B08 的误报）。
// 带千分位的数后面跟着计数单位（「5,400 分」）时整个不算，不再退回去只认开头的「5」（门槛复跑扫描的误报）。
// 日期（2025-11-01、11/11）在匹配前抹掉（DATE_SHAPE）；只抹日期的形状，「1.5-2.0」这样的小数区间照样核对（门槛复核 10-14：不放宽到所有带 - / 的数）。
const NUMBER = new RegExp(String.raw`(?<![\w.,])(?<!双\s?)(-?${TEXT_NUMBER_SOURCE})(\s*(?:%|％|万|亿|倍|x(?![a-z])))?(?!\s*[月日号年天周个条次期版点时分秒岁位家款])(?!\s*(?:投放|大促|口径|促销))(?![\w.])`, "g");
const DATE_SHAPE = /\d{4}[-/]\d{1,2}[-/]\d{1,2}|(?<![\d.])\d{1,2}[-/]\d{1,2}(?![\d.])/g;
const SENTENCE_END = /[。；;！？!?\n]/;

/** 一次运行里某个指标的 compute_metric 结果算出来的数 */
export type MetricNumbers = { name: string; numbers: number[] };

/** compute_metric 结果里的数：rows / total / totals / previous / counterpart 的 value 与 previous */
export function metricResultNumbers(result: unknown): MetricNumbers | null {
  if (!isObject(result) || !isObject(result.metric) || typeof result.metric.name !== "string") return null;
  const out: number[] = [];
  const take = (v: unknown) => {
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
  };
  const row = (r: unknown) => {
    if (!isObject(r)) return;
    take(r.value);
    take(r.previous);
    take(r.diff);
  };
  for (const r of Array.isArray(result.rows) ? result.rows : []) row(r);
  row(result.total);
  for (const t of Array.isArray(result.totals) ? result.totals : []) row(t);
  if (isObject(result.previous)) {
    row(result.previous.total);
    take(result.previous.diff);
    for (const t of Array.isArray(result.previous.totals) ? result.previous.totals : []) row(t);
  }
  return { name: result.metric.name, numbers: out };
}

/**
 * 回答的指标口径一致：指标名后面的数字几个、能在同一指标（或对照口径）的 compute_metric 结果里找到的几个。
 * opts.delimitOnly：这些名字只用来切分（它们后面的数不核对、不计数），例如核对度量时把指标名当分隔（server/ontology/grounding.ts）；
 * opts.adjacent：只核对紧跟在名字后面的第一个数，且名字和数之间只隔着符合它的字（空格、冒号、币种符号、「为 / 是 / 共」这类），
 *   后面别的数不算（「（花费 ¥31,500），618 Meta 01 次之（3.00）」「花费在本体里是 618 活动里较小的几笔」）。
 */
export function textMetricConsistency(text: string, vocab: MetricVocab[], computed: MetricNumbers[], opts: { delimitOnly?: ReadonlySet<string>; adjacent?: RegExp } = {}): ConsistencyCount {
  let labeled = 0;
  let consistent = 0;
  if (!text || !vocab.length) return { labeled, consistent };
  const lower = text.normalize("NFKC").toLowerCase();
  // 指标名在原文里的位置（长的先占，短的不重叠）
  const forms = vocab.flatMap((m) => [m.title, ...(m.synonyms ?? []), m.name].map((f) => ({ f: f.normalize("NFKC").toLowerCase(), m }))).filter((x) => [...metricNorm(x.f)].length >= 2);
  forms.sort((a, b) => b.f.length - a.f.length);
  const taken: { start: number; end: number; ms: MetricVocab[] }[] = [];
  for (const { f, m } of forms) {
    let i = lower.indexOf(f);
    while (i >= 0) {
      const end = i + f.length;
      const same = taken.find((t) => t.start === i && t.end === end);
      if (same) {
        if (!same.ms.includes(m)) same.ms.push(m);
      } else if (!taken.some((t) => i < t.end && end > t.start)) {
        // 英文名要是完整的词（roas 不算 roastery 里的）
        const ascii = /^[a-z0-9_ ]+$/.test(f);
        const ok = !ascii || (!/[a-z0-9_]/.test(lower[i - 1] ?? "") && !/[a-z0-9_]/.test(lower[end] ?? ""));
        if (ok) taken.push({ start: i, end, ms: [m] });
      }
      i = lower.indexOf(f, i + 1);
    }
  }
  taken.sort((a, b) => a.start - b.start);
  for (const [k, t] of taken.entries()) {
    const limit = Math.min(taken[k + 1]?.start ?? lower.length, t.end + 60);
    let window = lower.slice(t.end, limit);
    const stop = SENTENCE_END.exec(window);
    if (stop) window = window.slice(0, stop.index);
    window = window.replace(DATE_SHAPE, (d) => " ".repeat(d.length));
    if (opts.delimitOnly && t.ms.every((m) => opts.delimitOnly!.has(m.name))) continue;
    const family = familyOf(t.ms, vocab);
    const pool = computed.filter((c) => family.has(c.name)).flatMap((c) => c.numbers);
    let seen = 0;
    for (const m of window.matchAll(NUMBER)) {
      // 前面紧挨着 v（版本号）的不算
      const before = window[(m.index ?? 0) - 1] ?? "";
      if (/v/i.test(before)) continue;
      if (opts.adjacent && (seen++ > 0 || !opts.adjacent.test(window.slice(0, m.index ?? 0)))) break;
      const unit = (m[2] ?? "").trim().replace(/^(倍|x)$/, "");
      // 数的写法按各地习惯认（「1.234,56」「12,5」；「1.234」= 1.234 或 1234）：任何一种读法对上都算一致
      const rs = writtenReadings(m[1]);
      if (!rs.length) continue;
      labeled++;
      const ok = rs.some(({ value: v0, decimals }) => {
        let value = v0;
        let dec = decimals;
        if (unit === "万") {
          value *= 1e4;
          dec = Math.max(0, decimals - 4);
        } else if (unit === "亿") {
          value *= 1e8;
          dec = Math.max(0, decimals - 8);
        }
        // 万 / 亿：显示精度按「万」的那一位算（1.2 万 ≈ 12,000 ± 500）
        return unit === "万" || unit === "亿" ? pool.some((p) => Math.abs(p - value) <= 0.5 * 10 ** -decimals * (unit === "万" ? 1e4 : 1e8) + 1e-9) : matchesAny(value, dec, pool);
      });
      if (ok) consistent++;
    }
  }
  return { labeled, consistent };
}
