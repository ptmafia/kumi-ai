// 取数时附带的「相关提醒」（P1 E3，设计 §12.3）：compute_metric / query_objects 的结果里多一个 notes。
// - 候选：挂在这次用到的指标上的说明；挂在这次用到的类型上的说明；挂在这些类型上、severity 为 warn 且有触发词的验证规则；
// - 有触发词的：规范化后（normalizeText）任一触发词出现在规范化后的 haystack 里才给；没有触发词的说明用到就给；
// - 全局说明（没有 on、没有 metric）不在这里给：系统提示词的 <ontology> 摘要里已经有；
// - 排序：挂在指标上 > 挂在类型上；同级按名字；最多 NOTES_MAX 条。确定性：同样的输入永远同样的输出。
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { displayName } from "../../shared/ontology/term-dictionary.ts";
import { nowIntent } from "./scene-ask.ts";
import { scopedName } from "../../shared/ontology/names.ts";
import { NOTES_MAX } from "../../shared/ontology/types.ts";
import type { OntologyRuntime, RuntimeMetric, RuntimeUnit } from "./runtime.ts";
import { baseMeasures, resolveDimension } from "./metrics.ts";

export type OntologyNote = { name: string; text: string };

/** 单元里写的名字 → 运行时的全名：场景里先找「slug.名字」，找不到就是公共本体的名字 */
function fullName(u: RuntimeUnit, n: string, has: (full: string) => boolean): string {
  if (u.layer === "core") return n;
  const scoped = scopedName("scenario", u.slug, n);
  return has(scoped) ? scoped : n;
}

const units = (rt: OntologyRuntime): RuntimeUnit[] => [...(rt.core ? [rt.core] : []), ...rt.scenarios];

/**
 * 大促 / 时段的常见多语写法 → 本体里常写的中文触发词（稳定性 S6：英文问「Double 11」时「双 11」的时段说明不触发，按近 90 天算出 0）。
 * 只用来匹配相关提醒的触发词，不影响场景的选择（场景选择用 term-dictionary 的 withZhTerms，中文「光棍节」那边有意不认，门槛 C04）。
 */
// i18n-ignore：按用户的话认说法（三语）
const NOTE_ALIASES: [RegExp, string[]][] = [
  [/double[\s-]*(11|eleven)|singles'?\s*day|\b11[./-]11\b|独身の日|ダブルイレブン|光棍节|双十一|双11/i, ["双 11", "双11", "大促"]],
  [/\b618\b|\b6[./-]18\b|mid-?year (sale|shopping festival)|年中セール|年中の(大型)?セール/i, ["618", "年中大促", "大促"]],
  [/black\s*friday|ブラックフライデー|黑五|黑色星期五/i, ["黑五", "黑色星期五", "大促"]],
  [/\b(big|mega|major) sales?\b|\bpromotions?\b|大型セール|セール期間/i, ["大促"]],
];
/** 用户的话里认得的多语说法补上中文叫法（追加在后面）；中文原样 */
export function withNoteAliases(text: string): string {
  const extra = NOTE_ALIASES.filter(([re]) => re.test(text)).flatMap(([, zh]) => zh);
  return extra.length ? `${text}\n${[...new Set(extra)].join(" ")}` : text;
}

export function notesFor(rt: OntologyRuntime, o: { metric?: string; types: string[]; haystack: string }): OntologyNote[] {
  const hay = normalizeText(withNoteAliases(o.haystack));
  const types = new Set(o.types);
  // 触发词本身也按词典的英日译名认（本体里写的是中文叫法，用户用英日问）
  const hit = (triggers: string[] | undefined) => (triggers ?? []).some((t) =>
    [t, displayName(t, "en"), displayName(t, "ja")].some((x) => {
      const w = normalizeText(x);
      return !!w && hay.includes(w);
    }),
  );
  const hasType = (n: string) => rt.types.has(n);
  const hasMetric = (n: string) => rt.metrics.has(n);
  const found: (OntologyNote & { level: number })[] = [];
  for (const u of units(rt)) {
    const prefix = u.layer === "core" ? "" : `${u.slug}.`;
    for (const g of u.def.guidance ?? []) {
      if (!g.on && !g.metric) continue;
      const level = g.metric && o.metric && fullName(u, g.metric, hasMetric) === o.metric ? 0 : g.on && types.has(fullName(u, g.on, hasType)) ? 1 : -1;
      if (level < 0) continue;
      if (g.triggers?.length && !hit(g.triggers)) continue;
      found.push({ level, name: prefix + g.name, text: g.text.trim() });
    }
    for (const c of u.def.constraints ?? []) {
      if (c.severity !== "warn" || !c.triggers?.length || !types.has(fullName(u, c.on, hasType)) || !hit(c.triggers)) continue;
      const desc = c.description?.trim();
      found.push({ level: 1, name: prefix + c.name, text: c.message.trim() + (desc ? `（${desc}）` : "") });
    }
  }
  return found
    .sort((a, b) => a.level - b.level || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, NOTES_MAX)
    .map(({ name, text }) => ({ name, text }));
}

/** 工具参数里能匹配触发词的文字：筛选值（字符串化，嵌套的条件也展开） */
export function valuesText(v: unknown, depth = 0): string[] {
  if (v === null || v === undefined || depth > 4) return [];
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return [String(v)];
  if (Array.isArray(v)) return v.flatMap((x) => valuesText(x, depth + 1));
  if (typeof v === "object") return Object.values(v as Record<string, unknown>).flatMap((x) => valuesText(x, depth + 1));
  return [];
}

/** 这次运行的用户输入最多取多少字（ToolContext.userText） */
export const USER_TEXT_MAX = 2000;

const hayOf = (parts: (string | undefined)[]) => parts.filter(Boolean).join("\n");

/** compute_metric 的相关提醒：指标本身 + 度量所在的类型；haystack = 用户输入 + 指标标题 + 分组的标题 + 筛选值 */
export function metricNotes(rt: OntologyRuntime, m: RuntimeMetric, p: { userText?: string; groupBy?: string[]; filters?: Record<string, unknown> }): OntologyNote[] {
  const types = [...new Set(baseMeasures(rt, m).flatMap((x) => (x ? [x.onType] : [])))];
  const dims = (p.groupBy ?? []).flatMap((g) => {
    const d = types.length ? resolveDimension(rt, types[0], g) : null;
    if (!d || d.kind === "date") return [g];
    if (d.kind === "prop") return [g, d.prop.title];
    return [g, d.target.title, d.kind === "path" ? (d.prop?.title ?? "") : ""];
  });
  return notesFor(rt, { metric: m.name, types, haystack: hayOf([p.userText, m.def.title, ...dims, ...valuesText(p.filters)]) });
}

/** query_objects 的相关提醒：查询的类型；haystack = 用户输入 + 类型标题 + 筛选值 */
export function queryNotes(rt: OntologyRuntime, type: string, p: { userText?: string; where?: Record<string, unknown> }): OntologyNote[] {
  return notesFor(rt, { types: [type], haystack: hayOf([p.userText, rt.types.get(type)?.title, ...valuesText(p.where)]) });
}

/** 用户的话里有没有说时间（今天 / 上周 / 近 7 天 / 具体日期 / 月份）：没说时 compute_metric 的期间是模型自己挑的 */
// i18n-ignore：按用户的话认意图（三语）
const SAID_TIME = /\d{4}[-/年.]\d{1,2}|\d{1,2}\s*月\s*\d{0,2}|\d{1,2}[/-]\d{1,2}|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|去年|今年|前年|\b(last|this) (year|quarter)\b|季度|昨年|今年|四半期/i;
export const saidTime = (text: string | undefined): boolean => nowIntent(text) || SAID_TIME.test(text ?? "");

/**
 * 稳定性 S6：用户没说时间、模型自己挑的期间算出 0 / 没有数据——多半是时段不对，不是真的没数据（例如大促复盘的数据只在大促那几天）。
 * 给模型一句提醒，附上这个指标所在类型上写了日期的说明（不管触发词有没有命中）。有数、或用户说了时间时返回 null。
 */
export function periodMismatchNote(rt: OntologyRuntime, m: RuntimeMetric, r: { total: { value: number | null }; rows: { value: number | null }[]; period: { from: string; to: string } }, userText: string | undefined): string | null {
  const empty = !r.rows.some((x) => x.value !== null && x.value !== 0) && (r.total.value === null || r.total.value === 0);
  if (!empty || saidTime(userText)) return null;
  const types = new Set(baseMeasures(rt, m).flatMap((x) => (x ? [x.onType] : [])));
  const dated: string[] = [];
  for (const u of units(rt))
    for (const g of u.def.guidance ?? []) {
      const on = g.on ? fullName(u, g.on, (n) => rt.types.has(n)) : undefined;
      const mine = (on && types.has(on)) || (g.metric && fullName(u, g.metric, (n) => rt.metrics.has(n)) === m.name);
      if (mine && /\d{4}-\d{2}-\d{2}|\d{1,2}\s*月\s*\d{1,2}|\d{1,2}-\d{1,2}/.test(g.text)) dated.push(g.text.trim());
    }
  // i18n-ignore：给模型看的说明
  return (
    `用户没说时间，这次按 ${r.period.from} 至 ${r.period.to} 算出来是 0 / 没有数据：多半是时段不对，不是没有数据——不要把 0 当结论报给用户。` +
    (dated.length ? `这份数据的说明：${dated.slice(0, 2).join(" ")}按说明里的时段重算。` : "先确认这份数据覆盖哪段时间（describe_ontology 看业务说明与 AI 指令，或按更早的时段试一次），再按那段时间算；确实没有就说清楚是哪段时间没有。")
  );
}
