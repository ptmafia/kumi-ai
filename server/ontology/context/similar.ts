// 背景信息的「可能重复」（fix/ctx-demo-1016，演示走查：同一时间段里「本月主推」中日两版并存，回答里被重复引用）。
// 同一类、生效期间一样（开始 / 结束都相同，都没写也算），再满足下面任意一条，就算可能重复：
//   - 标题就是关联的对象（本月主推的商品、对照表的活动），且对上同一个；
//   - 标题一样；
//   - 数字、单选这类字段（目标值、方向、毛利率……）都一样，且至少有一个数字有值（只有单选一样不算），两条都写了的短文字（渠道、活动）也一样；
//   - 一条有日文假名、另一条没有（多半是同一条的中文版和日文版），且期间写了或单选一样。
// 纯函数：find_context 用它提示「这几条可能重复」，record_context 录入前用它问「已有类似条目，要替换吗」。
import { CONTEXT_SOURCE_PROP, type ContextSpec } from "../../../shared/ontology/context.ts";
import type { ObjectTypeDef } from "../../../shared/ontology/types.ts";
import { splitNames } from "./stock.ts";

type Row = Record<string, unknown>;
type CtxType = Pick<ObjectTypeDef, "properties" | "titleProperty"> & { context?: ContextSpec };

export type SimilarReason = "relates" | "title" | "values" | "language";

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const ymd = (v: unknown): string => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : "");
const KANA = /[\u3040-\u30ff]/;
const VALUE_TYPES = new Set(["number", "currency", "percentage", "boolean", "single_select"]);

function span(t: CtxType, r: Row): string {
  const time = t.context?.time;
  if (!time) return "|";
  return `${ymd(r[time.from])}|${time.to ? ymd(r[time.to]) : ""}`;
}

/** 两条是不是可能重复：是的话返回理由，不是返回 null */
export function similarReason(t: CtxType, a: Row, b: Row): SimilarReason | null {
  if (span(t, a) !== span(t, b)) return null;
  const relates = t.context?.relates ?? [];
  // 关联对上只在「标题就是关联的对象」时算（本月主推的商品、对照表的活动）：竞品动态里同一天、同一件商品上的两件事不算重复
  if (relates.some((x) => x.property === t.titleProperty)) {
    const rel = (r: Row) => new Set(relates.flatMap((x) => splitNames(r[x.property]).map(norm)).filter(Boolean));
    const rb = rel(b);
    if ([...rel(a)].some((x) => rb.has(x))) return "relates";
  }
  const ta = norm(a[t.titleProperty]);
  if (ta && ta === norm(b[t.titleProperty])) return "title";
  const props = t.properties.filter((p) => !p.retired && p.name !== CONTEXT_SOURCE_PROP);
  const vals = props.filter((p) => VALUE_TYPES.has(p.type));
  // 只有单选（例如策略的「方面」）一样不算：同一方面可以有好几条原则；要有数字（目标值、毛利率……）。
  // 两条都写了的短文字（渠道、活动、指标）也要一样：Meta 和 Google 各一个 ROAS ≥ 3 的目标不算重复
  const filled = vals.filter((p) => p.type !== "single_select" && p.type !== "boolean" && a[p.name] !== undefined && a[p.name] !== null && a[p.name] !== "");
  const shortSame = props.filter((p) => p.type === "text" && p.name !== t.titleProperty).every((p) => !norm(a[p.name]) || !norm(b[p.name]) || norm(a[p.name]) === norm(b[p.name]));
  if (filled.length > 0 && shortSame && vals.every((p) => JSON.stringify(a[p.name] ?? null) === JSON.stringify(b[p.name] ?? null))) return "values";
  const text = (r: Row) => props.filter((p) => p.type === "text" || p.type === "long_text").map((p) => String(r[p.name] ?? "")).join(" ");
  const ka = KANA.test(text(a));
  const kb = KANA.test(text(b));
  const dated = span(t, a) !== "|";
  const selectsSame = vals.some((p) => p.type === "single_select" && a[p.name] && a[p.name] === b[p.name]);
  if (ka !== kb && (dated || selectsSame)) return "language";
  return null;
}

export const SIMILAR_TEXT: Record<SimilarReason, string> = {
  relates: "同一时间段、关联到同一个对象",
  title: "同一时间段、标题一样",
  values: "同一时间段、数值都一样",
  language: "同一时间段，多半是同一条的中文版和日文版",
};

/** 已有条目里和这一条可能重复的（最多 5 条） */
export function similarTo(t: CtxType, rows: Row[], entry: Row, skip?: string): { row: Row; reason: SimilarReason }[] {
  const out: { row: Row; reason: SimilarReason }[] = [];
  for (const r of rows) {
    if (skip && String(r._oid) === skip) continue;
    const reason = similarReason(t, entry, r);
    if (reason) out.push({ row: r, reason });
    if (out.length >= 5) break;
  }
  return out;
}

/** 一类里可能重复的几组（每组至少两条；最多 5 组） */
export function duplicateGroups(t: CtxType, rows: Row[]): { rows: Row[]; reason: SimilarReason }[] {
  const used = new Set<string>();
  const groups: { rows: Row[]; reason: SimilarReason }[] = [];
  for (let i = 0; i < rows.length && groups.length < 5; i++) {
    const a = rows[i];
    if (used.has(String(a._oid))) continue;
    let reason: SimilarReason | null = null;
    const group = [a];
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if (used.has(String(b._oid))) continue;
      const r = similarReason(t, a, b);
      if (!r) continue;
      reason ??= r;
      group.push(b);
    }
    if (group.length > 1) {
      group.forEach((r) => used.add(String(r._oid)));
      groups.push({ rows: group, reason: reason! });
    }
  }
  return groups;
}
