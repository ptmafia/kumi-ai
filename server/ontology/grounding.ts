// 回答里多口径数字的出处核对（门槛 B08 的服务端保障）：这次运行算过同一指标的两个以上口径时，回答里紧跟指标名的数字
// 必须是 compute_metric 算出来的那个口径的数（shared/ontology/metric-consistency.ts 的 textMetricConsistency，与评估同一套）。
// 对不上（数字没跟口径名、写了分子分母、差额这类拼出来的数）时由运行保护补一轮，让模型按口径名重写回答。
import { metricResultNumbers, textMetricConsistency, type MetricNumbers, type MetricVocab } from "../../shared/ontology/metric-consistency.ts";
import { countMismatch, type CountFact, type GroupValues } from "../../shared/ontology/count-claims.ts";
import { tableFacts, totalClaimMismatch, type TableFact } from "../../shared/table-claims.ts";
import { basisFamilies } from "./basis.ts";
import { measureOf, type OntologyRuntime } from "./runtime.ts";
import { runOf } from "../engine/run-context.ts";

type Msg = { role?: string; toolName?: string; content?: unknown };
const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("\n") : "");

/** 每次运行算过的指标数（compute_metric 成功后记；运行保护在回答结束时核对）。只留最近的 500 次运行 */
const byRun = new Map<string, MetricNumbers[]>();
export function noteComputed(runId: string, result: unknown): void {
  // 子 Agent / 临时子任务（run_subtasks）算出的数也记到各级父运行上：父运行的回答引用子任务交回的数时照样能核对（不会因为父运行自己没算过而漏核或误判）
  const seen = new Set<string>();
  for (let id: string | undefined = runId; id && !seen.has(id); id = runOf(id)?.parentRunId) {
    seen.add(id);
    noteComputedOn(id, result);
  }
}
/** 每次运行里排名 / 筛选只比较了有意义的样本的那几次（result.sample）：回答没说排除了什么时补一轮重写（懂你，feat/ux-sensible-defaults） */
export type RunSample = { zeroNumerator: number; belowThreshold: number; kept: number; numerator: string; denominator: string; dimension: string };
const samplesByRun = new Map<string, RunSample[]>();
export const samplesOfRun = (runId: string): RunSample[] => samplesByRun.get(runId) ?? [];

function noteComputedOn(runId: string, result: unknown): void {
  noteCurrenciesOn(runId, resultCurrencies(result));
  if (runId && isObj(result) && isObj(result.sample) && typeof result.sample.zeroNumerator === "number") {
    samplesByRun.set(runId, [...(samplesByRun.get(runId) ?? []), result.sample as unknown as RunSample]);
    if (samplesByRun.size > 500) samplesByRun.delete(samplesByRun.keys().next().value as string);
  }
  const n = metricResultNumbers(result);
  if (!runId || !n) return;
  byRun.set(runId, [...(byRun.get(runId) ?? []), n]);
  if (byRun.size > 500) byRun.delete(byRun.keys().next().value as string);
  const p = metricParts(result);
  if (p) partsByRun.set(runId, [...(partsByRun.get(runId) ?? []), p]);
  if (partsByRun.size > 500) partsByRun.delete(partsByRun.keys().next().value as string);
  const g = groupValues(result);
  if (g) groupsByRun.set(runId, [...(groupsByRun.get(runId) ?? []), g]);
  if (groupsByRun.size > 500) groupsByRun.delete(groupsByRun.keys().next().value as string);
}

/** 每次运行算过的分组结果（rows 里有值的 ≥ 2 行）：核对「N 个…在 X 以上」这类计数用（门槛 H01-2）；只留最近的 500 次运行 */
const groupsByRun = new Map<string, GroupValues[]>();
function groupValues(result: unknown): GroupValues | null {
  if (!isObj(result) || !isObj(result.metric) || !Array.isArray(result.rows)) return null;
  const values = result.rows.map((r) => (isObj(r) ? r.value : null)).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (values.length < 2) return null;
  const title = typeof result.metric.title === "string" && result.metric.title ? result.metric.title : String(result.metric.name ?? "");
  return { title, values };
}

/** 回答里的计数说法与这次运行的分组结果对不上：返回按结果数出的个数；对得上或没法核对返回 null */
export function countMismatchOfRun(reply: string, runId: string): CountFact[] | null {
  return countMismatch(reply, groupsByRun.get(runId) ?? [])?.facts ?? null;
}

/**
 * 每次运行读到的表格统计（read_attachment / read_reference 的 columnStats，以及 @ / 附件内联时算的统计）与 query_table 的统计结果里的数：
 * 核对回答里「合计 / 平均」的数用（稳定性审查 I2，shared/table-claims.ts）。与 noteComputed 一样记到各级父运行上；只留最近的 500 次运行。
 */
const tablesByRun = new Map<string, { facts: TableFact[]; pool: number[] }>();
export function noteTableRead(runId: string, result: unknown): void {
  const facts = tableFacts(result);
  const pool = queryNumbers(result);
  if (!runId || (!facts.length && !pool.length)) return;
  const seen = new Set<string>();
  for (let id: string | undefined = runId; id && !seen.has(id); id = runOf(id)?.parentRunId) {
    seen.add(id);
    const cur = tablesByRun.get(id) ?? { facts: [], pool: [] };
    tablesByRun.set(id, { facts: [...cur.facts, ...facts].slice(-200), pool: [...cur.pool, ...pool].slice(-2000) });
    if (tablesByRun.size > 500) tablesByRun.delete(tablesByRun.keys().next().value as string);
  }
}
/** query_table 的统计结果（{ groups: [{ sum_amount: … }] }）里的数 */
function queryNumbers(result: unknown): number[] {
  if (!isObj(result) || !Array.isArray(result.groups)) return [];
  return result.groups.flatMap((g) => (isObj(g) ? Object.values(g).filter((v): v is number => typeof v === "number" && Number.isFinite(v)) : []));
}

/** 回答里的合计 / 平均与这次读表的统计对不上：返回这次读到的统计（提醒里照着写）；对得上或没法核对返回 null */
export function totalMismatchOfRun(reply: string, runId: string): TableFact[] | null {
  const t = tablesByRun.get(runId);
  if (!t?.facts.length) return null;
  const bad = totalClaimMismatch(reply, t.facts, [...t.pool, ...computedPool(runId)]);
  if (!bad) return null;
  // 同一份表同一列读过几次只列一次
  const seen = new Set<string>();
  return t.facts.filter((f) => {
    const k = `${f.source}\0${f.column}`;
    return !seen.has(k) && !!seen.add(k);
  });
}

/** 每次运行算过的指标结果里的分子 / 分母 / 值（核对度量名后面的数用；只留最近的 500 次运行） */
type MetricParts = { metric: string; numerators: number[]; denominators: number[]; values: number[] };
const partsByRun = new Map<string, MetricParts[]>();
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function metricParts(result: unknown): MetricParts | null {
  if (!isObj(result) || !isObj(result.metric) || typeof result.metric.name !== "string") return null;
  const out: MetricParts = { metric: result.metric.name, numerators: [], denominators: [], values: [] };
  const num = (v: unknown, into: number[]) => typeof v === "number" && Number.isFinite(v) && into.push(v);
  const row = (r: unknown) => {
    if (!isObj(r)) return;
    num(r.numerator, out.numerators);
    num(r.denominator, out.denominators);
    num(r.value, out.values);
  };
  for (const r of Array.isArray(result.rows) ? result.rows : []) row(r);
  row(result.total);
  // 排名结果里前 N 行的合计（topTotal）：正文写「这 3 个合计」时核对用
  row(result.topTotal);
  for (const t of Array.isArray(result.totals) ? result.totals : []) row(t);
  if (isObj(result.previous)) {
    row(result.previous.total);
    for (const t of Array.isArray(result.previous.totals) ? result.previous.totals : []) row(t);
  }
  return out;
}

/**
 * 比较里的阈值（「连续低于 1.5」「花费超过 ¥150」「ROAS ≥ 2」）不是指标值：核对前换成同样长的空格（运行保护用；评估的指标口径一致不变）。
 * 门槛复跑 ds H01-3：规则建议里的「ROAS（平台口径）连续低于 1.5」被多口径核对判成数字没跟对口径，补一轮重写。
 */
export function maskThresholds(text: string): string {
  return text.replace(/(低于|高于|超过|不到|不足|大于|小于|少于|多于|below|above|under|over|[<>≤≥]=?)(\s*[¥￥$]?\s*)(-?\d[\d,]*(?:\.\d+)?)/giu, (_m, w: string, gap: string, n: string) => w + " ".repeat(gap.length + n.length));
}

/** 度量名和它的数之间只能隔着这些（「花费 ¥31,500」「转化价值：66.05 万」「花费为 22.68 万」「花费合计 ¥54,600」） */
const ADJACENT = /^[\s:：¥￥$€*为是约共计合总达到了]{0,6}$/u;

/** 「转化价值（平台口径）」→「转化价值」：回答里常省掉括注 */
const withoutNote = (t: string) => t.replace(/\s*[（(][^（）()]*[)）]\s*$/, "").trim();

/**
 * 度量数的核对（门槛 H01-2：「转化价值 66.05 万元」不是这次算出的数）：这次运行算过的度量（比率指标结果的分子 / 分母、简单指标的值），
 * 回答里紧跟度量名（标题、去掉括注的标题、名字）的那一个数（中间只隔着空格、冒号、币种符号、「为 / 共计」这类）必须是算出的某个数（万 / 亿按显示精度，与指标口径核对同一套）。
 * 指标名只用来切分（后面的数归指标核对，这里不管）；百分比（占比）不核对。对不上返回 { labeled, consistent }，否则 null。
 */
export function measureMismatch(rt: OntologyRuntime | null | undefined, reply: string, runId: string): { labeled: number; consistent: number } | null {
  const parts = partsByRun.get(runId);
  if (!rt || !reply || !parts?.length) return null;
  const pools = new Map<string, number[]>();
  const add = (name: string | undefined | null, xs: number[]) => {
    if (!name || !xs.length) return;
    pools.set(name, [...(pools.get(name) ?? []), ...xs]);
  };
  for (const p of parts) {
    const m = rt.metrics.get(p.metric);
    if (!m) continue;
    const def = m.def as { type?: string; measure?: string; numerator?: string; denominator?: string };
    if (def.type === "ratio") {
      add(def.numerator ? measureOf(rt, m, def.numerator)?.fullName : null, p.numerators);
      add(def.denominator ? measureOf(rt, m, def.denominator)?.fullName : null, p.denominators);
    } else if (def.type === "simple") add(def.measure ? measureOf(rt, m, def.measure)?.fullName : null, p.values);
  }
  if (!pools.size) return null;
  const vocab: MetricVocab[] = [];
  for (const name of pools.keys()) {
    const mx = rt.measures.get(name);
    const title = String((mx as { title?: string } | undefined)?.title ?? "") || name;
    const short = withoutNote(title);
    vocab.push({ name, title, ...(short && short !== title ? { synonyms: [short] } : {}), perspective: "platform" });
  }
  // 指标名当分隔：「转化价值 66.05 万元，ROAS 2.34」里 2.34 归 ROAS，不算转化价值的数
  const metricVocab = vocabOf(rt).filter((v) => !pools.has(v.name));
  const delimitOnly = new Set(metricVocab.map((v) => v.name));
  const text = maskThresholds(reply).replace(/-?\d+(?:\.\d+)?\s*[%％]/g, (x) => " ".repeat(x.length));
  const r = textMetricConsistency(text, [...vocab, ...metricVocab], [...pools].map(([name, numbers]) => ({ name, numbers })), { delimitOnly, adjacent: ADJACENT });
  return r.labeled > r.consistent ? r : null;
}
export const computedOfRun = (runId: string): MetricNumbers[] => byRun.get(runId) ?? [];
/** 这次运行 compute_metric 算出的全部数（值、分子、分母、合计）：正文里的合计核对用（shared/cards/card-text.ts totalMismatch） */
export const computedPool = (runId: string): number[] => (partsByRun.get(runId) ?? []).flatMap((p) => [...p.values, ...p.numerators, ...p.denominators]);

/** 一组消息里 compute_metric 的结果（工具结果正文「[step:…]」之后的 JSON） */
export function computedNumbers(messages: Msg[]): MetricNumbers[] {
  const out: MetricNumbers[] = [];
  for (const m of messages) {
    if (m.role !== "toolResult" || m.toolName !== "compute_metric") continue;
    const t = textOf(m.content);
    const i = t.indexOf("{");
    if (i < 0) continue;
    try {
      const n = metricResultNumbers(JSON.parse(t.slice(i)));
      if (n) out.push(n);
    } catch {
      /* 不是 JSON（出错的结果）跳过 */
    }
  }
  return out;
}

function vocabOf(rt: OntologyRuntime): MetricVocab[] {
  return [...rt.metrics.values()].map((m) => ({ name: m.name, title: m.def.title, ...(m.def.synonyms?.length ? { synonyms: m.def.synonyms } : {}), perspective: m.def.perspective }));
}

/**
 * 多口径回答的核对：算过同一族的两个以上口径、回答里标了指标名的数字有对不上的，返回 { labeled, consistent }；不用核对返回 null。
 * 词表把同一族的口径都并成一家（familyOf 靠 counterpart，这里按口径族补齐）。
 */
export function multiBasisMismatch(rt: OntologyRuntime | null | undefined, reply: string, computed: MetricNumbers[]): { labeled: number; consistent: number } | null {
  if (!rt || !reply) return null;
  const names = new Set(computed.map((c) => c.name));
  const fams = basisFamilies(rt).filter((f) => f.variants.filter((v) => names.has(v.name)).length >= 2);
  if (!fams.length) return null;
  const vocab = vocabOf(rt).map((v) => {
    const f = fams.find((x) => x.variants.some((y) => y.name === v.name));
    const other = f?.variants.find((y) => y.name !== v.name)?.name;
    return other ? { ...v, counterpart: other } : v;
  });
  const r = textMetricConsistency(maskThresholds(reply), vocab, computed);
  return r.labeled > r.consistent ? r : null;
}

// ---------------------------------------------------------------- 币种（演示主线缺陷 6：账户币种是 USD，回答写成了「¥8,614.03」）

/** 每次运行取到的数据币种（取数结果的 currency、取样里的币种列）；只留最近的 500 次运行 */
const currenciesByRun = new Map<string, Set<string>>();
const CODE = /^[A-Z]{3}$/;

/** 取数结果里的币种：currency、totals[].currency、rows[].currency */
export function resultCurrencies(result: unknown): string[] {
  if (!isObj(result)) return [];
  const out = new Set<string>();
  const add = (v: unknown) => typeof v === "string" && CODE.test(v.toUpperCase()) && out.add(v.toUpperCase());
  add(result.currency);
  for (const t of Array.isArray(result.totals) ? result.totals : []) if (isObj(t)) add(t.currency);
  for (const r of Array.isArray(result.rows) ? result.rows : []) if (isObj(r)) add(r.currency);
  return [...out];
}

/** 样本行里的币种列（currency、account_currency、currency_code、currencyCode 这类） */
export function rowCurrencies(rows: unknown[]): string[] {
  const out = new Set<string>();
  for (const r of rows.slice(0, 200))
    if (isObj(r)) for (const [k, v] of Object.entries(r)) if (/currency/i.test(k) && typeof v === "string" && CODE.test(v.trim().toUpperCase())) out.add(v.trim().toUpperCase());
  return [...out];
}

/** 记下这次运行（和各级父运行）取到的数据币种 */
export function noteCurrencies(runId: string, codes: string[]): void {
  const seen = new Set<string>();
  for (let id: string | undefined = runId; id && !seen.has(id); id = runOf(id)?.parentRunId) {
    seen.add(id);
    noteCurrenciesOn(id, codes);
  }
}
function noteCurrenciesOn(runId: string, codes: string[]): void {
  if (!runId || !codes.length) return;
  const set = currenciesByRun.get(runId) ?? new Set<string>();
  for (const c of codes) set.add(c);
  currenciesByRun.set(runId, set);
  if (currenciesByRun.size > 500) currenciesByRun.delete(currenciesByRun.keys().next().value as string);
}
export const currenciesOfRun = (runId: string): string[] => [...(currenciesByRun.get(runId) ?? [])];

// i18n-ignore：按回答文字认金额的写法（紧挨数字的符号、币种名、三个字母的代码）
const MARKS: { re: RegExp; codes: string[] }[] = [
  { re: /[¥￥]\s*\d|\d[\d,.]*\s*[万亿]?\s*(元|人民币)|人民币|\bRMB\b|\bCNY\b/i, codes: ["CNY", "JPY"] },
  { re: /\d[\d,.]*\s*[万億]?\s*円|日元|\bJPY\b/, codes: ["JPY"] },
  { re: /(?<![A-Z])\$\s*\d|美元|\bUSD\b|\bUS\$/, codes: ["USD", "CAD", "AUD", "HKD", "SGD", "TWD", "NZD", "MXN"] },
  { re: /€\s*\d|\d\s*€|欧元|\bEUR\b/, codes: ["EUR"] },
  { re: /£\s*\d|英镑|\bGBP\b/, codes: ["GBP"] },
  { re: /₩\s*\d|韩元|\bKRW\b/, codes: ["KRW"] },
];

/**
 * 回答里的金额写法和这次运行取到的数据币种对不上（数据只有 USD，回答写了 ¥ / 元）：返回数据的币种与回答里用错的写法；对得上或没法核对返回 null。
 * 运行保护按它补一轮重写（和 grounding 同一种提醒，复用 loop-guard 的「重写回答」）。
 */
export function currencyMismatch(reply: string, runId: string): { data: string[]; wrong: string[] } | null {
  const data = currenciesOfRun(runId);
  if (!data.length) return null;
  const wrong: string[] = [];
  for (const m of MARKS) {
    const hit = reply.match(m.re);
    if (hit && !m.codes.some((c) => data.includes(c))) wrong.push(hit[0].replace(/\d[\d,.]*/g, "").trim() || hit[0]);
  }
  return wrong.length ? { data, wrong } : null;
}
