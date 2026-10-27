// 取数时附带的「相关提醒」（P1 E3，设计 §12.3）：compute_metric / query_objects 的结果里多一个 notes。
// - 候选：挂在这次用到的指标上的说明；挂在这次用到的类型上的说明；挂在这些类型上、severity 为 warn 且有触发词的验证规则；
// - 有触发词的：规范化后（normalizeText）任一触发词出现在规范化后的 haystack 里才给；没有触发词的说明用到就给；
// - 全局说明（没有 on、没有 metric）不在这里给：系统提示词的 <ontology> 摘要里已经有；
// - 排序：挂在指标上 > 挂在类型上；同级按名字；最多 NOTES_MAX 条。确定性：同样的输入永远同样的输出。
import { nameIn } from "../../shared/ontology/name-labels.ts";
import { namesWith, triggerLabels } from "./name-labels.ts";
import type { PeriodSource } from "../../shared/declared/index.ts";
import { scopedName } from "../../shared/ontology/names.ts";
import { NOTES_MAX } from "../../shared/ontology/types.ts";
import type { OntologyRuntime, RuntimeMetric, RuntimeUnit } from "./runtime.ts";
import { baseMeasures, resolveDimension } from "./metrics.ts";
import { guidancePeriod } from "../../shared/ontology/guidance-sentence.ts";

export type OntologyNote = { name: string; text: string };

/** 单元里写的名字 → 运行时的全名：场景里先找「slug.名字」，找不到就是公共本体的名字 */
function fullName(u: RuntimeUnit, n: string, has: (full: string) => boolean): string {
  if (u.layer === "core") return n;
  const scoped = scopedName("scenario", u.slug, n);
  return has(scoped) ? scoped : n;
}

const units = (rt: OntologyRuntime): RuntimeUnit[] => [...(rt.core ? [rt.core] : []), ...rt.scenarios];

/**
 * 这次取数用到的单元、期间（审计 #58：「ROAS en el Día del Soltero」「광군제 ROAS」时「双 11 期间 ROAS<1 不加预算」不附带）——按结构挂提醒，不靠把用户的话翻成中文：
 * - 触发词按原文和本体保存后生成的多语言叫法认（server/ontology/name-labels.ts）；
 * - 写了时段（from / to）的说明：取数的期间和它重叠就给，不看触发词；
 * - 取数用的是某个场景的指标（声明了场景，或场景复用的公共指标）：这个场景的说明不看触发词就给。
 */
export type NoteScope = { metric?: string; types: string[]; haystack: string; period?: { from: string; to: string }; scenarioIds?: Set<string> };

export function notesFor(rt: OntologyRuntime, o: NoteScope): OntologyNote[] {
  const types = new Set(o.types);
  const hit = (u: RuntimeUnit, triggers: string[] | undefined) => (triggers ?? []).some((t) => namesWith([t], triggerLabels(u, t)).some((w) => nameIn(w, o.haystack)));
  const inPeriod = (g: { from?: string; to?: string }) => {
    const p = o.period ? guidancePeriod(g) : null;
    return !!p && p.from <= o.period!.to && p.to >= o.period!.from;
  };
  const hasType = (n: string) => rt.types.has(n);
  const hasMetric = (n: string) => rt.metrics.has(n);
  const found: (OntologyNote & { level: number })[] = [];
  for (const u of units(rt)) {
    const prefix = u.layer === "core" ? "" : `${u.slug}.`;
    for (const g of u.def.guidance ?? []) {
      if (!g.on && !g.metric) continue;
      const level = g.metric && o.metric && fullName(u, g.metric, hasMetric) === o.metric ? 0 : g.on && types.has(fullName(u, g.on, hasType)) ? 1 : -1;
      if (level < 0) continue;
      if (g.triggers?.length && !hit(u, g.triggers) && !inPeriod(g) && !o.scenarioIds?.has(u.id)) continue;
      found.push({ level, name: prefix + g.name, text: g.text.trim() });
    }
    for (const c of u.def.constraints ?? []) {
      if (c.severity !== "warn" || !c.triggers?.length || !types.has(fullName(u, c.on, hasType)) || !(hit(u, c.triggers) || o.scenarioIds?.has(u.id))) continue;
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

/**
 * compute_metric 的相关提醒：指标本身 + 度量所在的类型；haystack = 用户输入 + 指标标题 + 分组的标题 + 筛选值；
 * period = 这次算的期间（和说明的时段重叠就给）；指标属于某个场景（或是场景复用的公共指标）时，那个场景的说明不看触发词
 */
export function metricNotes(rt: OntologyRuntime, m: RuntimeMetric, p: { userText?: string; groupBy?: string[]; filters?: Record<string, unknown>; period?: { from: string; to: string } }): OntologyNote[] {
  const types = [...new Set(baseMeasures(rt, m).flatMap((x) => (x ? [x.onType] : [])))];
  const dims = (p.groupBy ?? []).flatMap((g) => {
    const d = types.length ? resolveDimension(rt, types[0], g) : null;
    if (!d || d.kind === "date") return [g];
    if (d.kind === "prop") return [g, d.prop.title];
    return [g, d.target.title, d.kind === "path" ? (d.prop?.title ?? "") : ""];
  });
  const scenarioIds = new Set(rt.scenarios.filter((u) => u.id === m.ontologyId || (m.reusedBy ?? []).includes(u.slug)).map((u) => u.id));
  return notesFor(rt, { metric: m.name, types, haystack: hayOf([p.userText, m.def.title, ...dims, ...valuesText(p.filters)]), ...(p.period ? { period: p.period } : {}), ...(scenarioIds.size ? { scenarioIds } : {}) });
}

/**
 * 必述前提（本体实测 2026-10-27 P0-3）：本体里挂在这个指标上、一直适用的说明（没有触发词、没写时段）——「已退款的金额没有扣掉」。
 * compute_metric 写进结果的 mustState（给模型）与 details.premises（「我替你做了这些选择」常显）。挂在类型上的说明不算（对同一类型上的别的指标不一定成立）
 */
export function metricPremises(rt: OntologyRuntime, m: RuntimeMetric): string[] {
  const out: string[] = [];
  for (const u of units(rt))
    for (const g of u.def.guidance ?? []) {
      if (!g.metric || g.triggers?.length || g.from || g.to) continue;
      if (fullName(u, g.metric, (n) => rt.metrics.has(n)) !== m.name) continue;
      const t = g.text.trim();
      if (t && !out.includes(t)) out.push(t);
    }
  return out.slice(0, 3);
}

/** query_objects 的相关提醒：查询的类型；haystack = 用户输入 + 类型标题 + 筛选值 */
export function queryNotes(rt: OntologyRuntime, type: string, p: { userText?: string; where?: Record<string, unknown> }): OntologyNote[] {
  return notesFor(rt, { types: [type], haystack: hayOf([p.userText, rt.types.get(type)?.title, ...valuesText(p.where)]) });
}

/**
 * 稳定性 S6：用户没说时间、模型自己挑的期间算出 0 / 没有数据——多半是时段不对，不是真的没数据（例如大促复盘的数据只在大促那几天）。
 * 给模型一句提醒，附上这个指标所在类型上写了日期的说明（不管触发词有没有命中）。有数、或期间是用户说的时返回 null。
 * 「用户没说时间」看声明（compute_metric 写了 defaultPeriod: true，source 为 default），不按原话认（审计 #113：「지난주 매출 0이야?」被当成没说时间，真实的 0 被掩盖）。
 */
export function periodMismatchNote(rt: OntologyRuntime, m: RuntimeMetric, r: { total: { value: number | null }; rows: { value: number | null }[]; period: { from: string; to: string } }, source: PeriodSource): string | null {
  const empty = !r.rows.some((x) => x.value !== null && x.value !== 0) && (r.total.value === null || r.total.value === 0);
  if (!empty || source === "user") return null;
  const types = new Set(baseMeasures(rt, m).flatMap((x) => (x ? [x.onType] : [])));
  const dated: string[] = [];
  for (const u of units(rt))
    for (const g of u.def.guidance ?? []) {
      const on = g.on ? fullName(u, g.on, (n) => rt.types.has(n)) : undefined;
      const mine = (on && types.has(on)) || (g.metric && fullName(u, g.metric, (n) => rt.metrics.has(n)) === m.name);
      // 写了时段（结构字段 from / to，审计 #101）的说明：附上时段，不从文字里认日期
      const p = mine ? guidancePeriod(g) : null;
      if (p) dated.push(`${g.text.trim()}（${p.from === p.to ? p.from : `${p.from} 至 ${p.to}`}）`);
    }
  // i18n-ignore：给模型看的说明
  return (
    `用户没说时间，这次按 ${r.period.from} 至 ${r.period.to} 算出来是 0 / 没有数据：多半是时段不对，不是没有数据——不要把 0 当结论报给用户。` +
    (dated.length ? `这份数据的说明：${dated.slice(0, 2).join(" ")}按说明里的时段重算。` : "先确认这份数据覆盖哪段时间（describe_ontology 看业务说明与 AI 指令，或按更早的时段试一次），再按那段时间算；确实没有就说清楚是哪段时间没有。")
  );
}
