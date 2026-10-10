/**
 * 槽位分配（设计 §1.7.2）：每个对象类型最多 6 个文本（t）、4 个数值（n）、2 个时间（d）、2 个唯一（u）槽位。
 * - 已发布的槽位不动：属性还在（停用的也算，数据还在列里）、种类没变 → 沿用；唯一槽位只在仍然唯一时沿用。
 * - event 的 timeProperty 固定占 d1。
 * - 新分配的顺序：唯一（属性上的 unique，再组合唯一）→ index → 主键分量 → titleProperty；用完为止，多的走 JSON 过滤。
 * 超出上限的 index / unique 由 validateDef 报错，这里只保证不越界。
 */
import { NUMERIC_TYPES, UNINDEXABLE_TYPES, type ColumnType } from "../tables.ts";
import { DATE_SLOTS, NUMBER_SLOTS, TEXT_SLOTS, UNIQUE_SLOTS, type ObjectTypeDef, type PropertyDef, type PropertyType, type Slot, type UniqueSlot } from "./types.ts";

export type SlotKind = "t" | "n" | "d";
export const SLOT_LIMITS = { t: TEXT_SLOTS.length, n: NUMBER_SLOTS.length, d: DATE_SLOTS.length, u: UNIQUE_SLOTS.length } as const;
const POOLS: Record<SlotKind | "u", readonly Slot[]> = { t: TEXT_SLOTS, n: NUMBER_SLOTS, d: DATE_SLOTS, u: UNIQUE_SLOTS };

/** 属性类型 → 槽位种类；不能进槽位的返回 null */
export function slotKindOf(type: PropertyType): SlotKind | null {
  if (type === "phone" || type === "identifier") return "t";
  if (UNINDEXABLE_TYPES.has(type as ColumnType)) return null;
  if (NUMERIC_TYPES.has(type as ColumnType) || type === "boolean") return "n";
  if (type === "date" || type === "datetime") return "d";
  return "t";
}

const kindOfSlot = (s: Slot): SlotKind | "u" => s[0] as SlotKind | "u";

export function assignSlots(prev: ObjectTypeDef | undefined, next: ObjectTypeDef): ObjectTypeDef {
  const used = new Set<Slot>();
  const props: PropertyDef[] = next.properties.map((p) => {
    const { slot: _s, ...rest } = p;
    return rest;
  });
  const slotOf = new Map<string, Slot>();
  const uniqueSlots: (UniqueSlot | null)[] = (next.uniques ?? []).map(() => null);
  const byName = new Map(props.map((p) => [p.name, p]));
  const take = (s: Slot) => used.add(s);
  const free = (k: SlotKind | "u") => POOLS[k].find((s) => !used.has(s));

  // 1. event 的时间属性固定 d1
  const timeProp = next.kind === "event" && next.timeProperty ? byName.get(next.timeProperty) : undefined;
  if (timeProp && slotKindOf(timeProp.type) === "d") {
    slotOf.set(timeProp.name, "d1");
    take("d1");
  }

  // 2. 沿用已发布的槽位
  const prevProps = new Map((prev?.properties ?? []).map((p) => [p.name, p]));
  for (const p of props) {
    if (slotOf.has(p.name)) continue;
    const before = prevProps.get(p.name) ?? (p.renamedFrom ? prevProps.get(p.renamedFrom) : undefined);
    const s = before?.slot;
    if (!s || used.has(s)) continue;
    const k = kindOfSlot(s);
    const keep = k === "u" ? !!p.unique && !p.retired && slotKindOf(p.type) !== null : slotKindOf(p.type) === k;
    if (keep) {
      slotOf.set(p.name, s);
      take(s);
    }
  }
  const prevComposite = new Map<string, UniqueSlot>();
  (prev?.uniques ?? []).forEach((cols, i) => {
    const s = prev?.uniqueSlots?.[i];
    if (s) prevComposite.set([...cols].sort().join(","), s);
  });
  (next.uniques ?? []).forEach((cols, i) => {
    const s = prevComposite.get([...cols].sort().join(","));
    if (s && !used.has(s)) {
      uniqueSlots[i] = s;
      take(s);
    }
  });

  // 3. 新分配
  const assign = (p: PropertyDef | undefined, k: SlotKind | "u" | null) => {
    if (!p || p.retired || !k || slotOf.has(p.name)) return;
    const s = free(k);
    if (s) {
      slotOf.set(p.name, s);
      take(s);
    }
  };
  for (const p of props) if (p.unique) assign(p, slotKindOf(p.type) ? "u" : null);
  uniqueSlots.forEach((s, i) => {
    if (s) return;
    const f = free("u") as UniqueSlot | undefined;
    if (f) {
      uniqueSlots[i] = f;
      take(f);
    }
  });
  for (const p of props) if (p.index) assign(p, slotKindOf(p.type));
  for (const n of next.primaryKey) assign(byName.get(n), byName.get(n) ? slotKindOf(byName.get(n)!.type) : null);
  assign(byName.get(next.titleProperty), byName.get(next.titleProperty) ? slotKindOf(byName.get(next.titleProperty)!.type) : null);

  const out: ObjectTypeDef = { ...next, properties: props.map((p) => (slotOf.has(p.name) ? { ...p, slot: slotOf.get(p.name) } : p)) };
  if (uniqueSlots.length) out.uniqueSlots = uniqueSlots;
  else delete out.uniqueSlots;
  return out;
}

/** 校验用：这个类型需要多少个各种槽位（必须进槽位的：unique、index、event 时间） */
export function slotDemand(t: ObjectTypeDef): Record<SlotKind | "u", number> {
  const d = { t: 0, n: 0, d: 0, u: (t.uniques ?? []).length };
  for (const p of t.properties) {
    if (p.retired) continue;
    const k = slotKindOf(p.type);
    if (!k) continue;
    if (p.unique) d.u++;
    else if (p.index || (t.kind === "event" && t.timeProperty === p.name)) d[k]++;
  }
  return d;
}
