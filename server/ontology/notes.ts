// 取数时附带的「相关提醒」（P1 E3，设计 §12.3）：compute_metric / query_objects 的结果里多一个 notes。
// - 候选：挂在这次用到的指标上的说明；挂在这次用到的类型上的说明；挂在这些类型上、severity 为 warn 且有触发词的验证规则；
// - 有触发词的：规范化后（normalizeText）任一触发词出现在规范化后的 haystack 里才给；没有触发词的说明用到就给；
// - 全局说明（没有 on、没有 metric）不在这里给：系统提示词的 <ontology> 摘要里已经有；
// - 排序：挂在指标上 > 挂在类型上；同级按名字；最多 NOTES_MAX 条。确定性：同样的输入永远同样的输出。
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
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

export function notesFor(rt: OntologyRuntime, o: { metric?: string; types: string[]; haystack: string }): OntologyNote[] {
  const hay = normalizeText(o.haystack);
  const types = new Set(o.types);
  const hit = (triggers: string[] | undefined) => (triggers ?? []).some((t) => {
    const w = normalizeText(t);
    return !!w && hay.includes(w);
  });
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
