// 表格卡片里引用到的单选属性原值（「paused」）换成本体里的选项名、按界面语言（真实复测 r15 pause1 / 3 / 4：
// 状态列 $ref 指到 query_objects 结果行的 status，卡上显示英文原值 paused）。
// 只认结构：格子的 $ref 指到某次结果（带 type 的对象查询结果）的 rows/N/<属性>，那个属性是单选、原值在选项里——就换成选项名。
// 换的只是给人看的格子（卡片核对、事实都已按原值做完）；对不上的原样不动。
import { getPointer, isRef, splitRef } from "../../../shared/cards/values.ts";
import type { SourceLookup } from "../../../shared/cards/resolve.ts";
import type { ResolvedCard } from "../../../shared/cards/types.ts";
import { labelIn, optionLabels } from "../../../shared/ontology/name-labels.ts";
import type { OntologyRuntime } from "../../ontology/runtime.ts";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ROW_PROP = /^\/rows\/(\d+)\/([^/]+)$/;

/** 卡片 spec 的表格行（逐格写的数组，或整行 $ref + map）→ 每一格引用的 (结果, 属性)；整行引用时只认 #/rows 加一层属性的 map */
function cellRefs(rows: unknown): ((key: string, i: number) => { stepId: string; pointer: string; prop: string } | null) | null {
  if (Array.isArray(rows))
    return (key, i) => {
      const c = isObj(rows[i]) ? (rows[i] as Record<string, unknown>)[key] : undefined;
      if (!isRef(c)) return null;
      const { stepId, pointer } = splitRef(c.$ref);
      const m = ROW_PROP.exec(pointer);
      return m ? { stepId, pointer, prop: m[2].replace(/~1/g, "/").replace(/~0/g, "~") } : null;
    };
  if (isObj(rows) && typeof rows.$ref === "string" && isObj(rows.map)) {
    const { stepId, pointer } = splitRef(rows.$ref);
    if (pointer !== "/rows") return null;
    const map = rows.map as Record<string, unknown>;
    return (key, i) => {
      const p = map[key];
      return typeof p === "string" && /^\/[^/]+$/.test(p) ? { stepId, pointer: `/rows/${i}${p}`, prop: p.slice(1).replace(/~1/g, "/").replace(/~0/g, "~") } : null;
    };
  }
  return null;
}

/** 表格卡片里引用到的单选属性原值换成选项名（就地改 card，返回同一张） */
export function selectValueLabels(spec: { type: string; data: unknown }, card: ResolvedCard, lookup: SourceLookup, rt: Pick<OntologyRuntime, "types" | "core" | "scenarios">, lang: string): ResolvedCard {
  if (spec.type !== "table" || card.type !== "table" || !isObj(spec.data)) return card;
  const refOf = cellRefs(spec.data.rows);
  if (!refOf) return card;
  const table = card.data as { columns: { key: string }[]; rows: Record<string, unknown>[] };
  table.rows.forEach((row, i) => {
    for (const col of table.columns) {
      const raw = row[col.key];
      if (typeof raw !== "string" || !raw) continue;
      const ref = refOf(col.key, i);
      if (!ref) continue;
      const value = lookup(ref.stepId)?.value;
      const typeName = isObj(value) && typeof value.type === "string" ? value.type : "";
      const t = typeName ? rt.types.get(typeName) : undefined;
      const p = t?.properties.find((x) => x.name === ref.prop && x.type === "single_select" && !x.retired);
      const opt = p?.options?.find((o) => o.value === raw);
      // 这一格就是引用到的那个原值（不是模型另写的）
      if (!t || !opt || getPointer(value, ref.pointer) !== raw) continue;
      const label = labelIn(optionLabels(rt as never, t.name, ref.prop, raw), lang) ?? opt.label;
      if (label) row[col.key] = label;
    }
  });
  return card;
}
