/**
 * 场景里夹带的公共本体条目（走查 12 N4）：构建助手把公共本体已有的指标原样再存一遍（op: add），被拆成「修改公共本体」，
 * 整条替换又把模型没写的字段（unit: currency:CNY）删成空。这里在拆分之前先处理：
 *
 * - 按字段合并：没写的字段 = 不改（沿用公共本体草稿里的值）；写成 null 的才算清空。
 * - 合并后和公共本体草稿完全一样：不算变更，丢掉（dropped）。
 * - op: add 而公共本体里已经有、合并后还有不同：模型以为是新建，实际会改公共本体——退回（conflicts），
 *   让它去掉这一条（场景直接能用），或者用户明确要改公共本体时用 op: update 只写要改的字段。
 * - op: update：合并后的值替换原来的值（按字段改，不再整条替换）。
 *
 * 只处理按名字存的列表条目（指标、度量、关系、验证规则、AI 指令、动作、归组规则、分群）；类型、属性、负责人等照旧。纯函数。
 */
import { sameJson } from "./hash.ts";
import { parseName } from "./names.ts";
import { isMetricReuse, type ChangeKind, type ChangeOp, type OntologyDef } from "./types.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** 服务端维护的字段：不进比较，也不当成「模型写了」 */
const SERVER_FIELDS = new Set(["version", "availability"]);

const LISTS: Partial<Record<ChangeKind, (d: OntologyDef) => unknown[] | undefined>> = {
  metric: (d) => (d.metrics ?? []).filter((m) => !isMetricReuse(m)),
  measure: (d) => d.measures,
  link: (d) => d.links,
  constraint: (d) => d.constraints,
  guidance: (d) => d.guidance,
  action: (d) => d.actions,
  groupingRule: (d) => d.groupingRules,
  segment: (d) => d.segments,
};

/** 公共本体草稿里同名的条目（没有返回 null） */
export function coreEntryOf(core: OntologyDef | null | undefined, c: Pick<ChangeOp, "kind" | "name">): Obj | null {
  const list = core ? LISTS[c.kind]?.(core) : undefined;
  if (!list || parseName(c.name).scope !== null) return null;
  const hit = list.find((x) => isObj(x) && x.name === c.name);
  return isObj(hit) ? hit : null;
}

/** 按字段合并：写了的覆盖，没写的沿用，null = 清空 */
export function mergeFields(existing: Obj, value: Obj): Obj {
  const out: Obj = { ...existing };
  for (const [k, v] of Object.entries(value)) {
    if (SERVER_FIELDS.has(k)) continue;
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** 两条的不同字段（不含服务端维护的） */
export function differentFields(a: Obj, b: Obj): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => !SERVER_FIELDS.has(k) && !sameJson(a[k] ?? null, b[k] ?? null)).sort();
}

export type CoreMergeConflict = { index: number; kind: ChangeKind; name: string; title: string; fields: string[] };
export type CoreMergeResult = {
  /** 合并后的变更（下标和传入的一样；dropped 的那几条原样留着，由调用方去掉） */
  changes: ChangeOp[];
  /** 和公共本体一模一样、不算变更的下标 */
  dropped: number[];
  /** op: add、公共本体里已经有、内容又不一样的 */
  conflicts: CoreMergeConflict[];
};

/**
 * changes 里改到公共本体已有条目的（isCore 判断「这条会拆进公共本体」），按字段合并；一样的丢掉，add 撞上不一样的退回。
 * core 是公共本体的草稿（拆出去的变更写进它）。
 */
export function mergeCoreEntries(changes: ChangeOp[], core: OntologyDef | null | undefined, isCore: (c: ChangeOp) => boolean): CoreMergeResult {
  const out: CoreMergeResult = { changes: [...changes], dropped: [], conflicts: [] };
  changes.forEach((c, i) => {
    if (c.op === "remove" || !isObj(c.value) || "reuse" in c.value || !isCore(c)) return;
    const existing = coreEntryOf(core, c);
    if (!existing) return;
    const merged = mergeFields(existing, c.value);
    const fields = differentFields(existing, merged);
    if (!fields.length) {
      out.dropped.push(i);
      return;
    }
    if (c.op === "add") {
      out.conflicts.push({ index: i, kind: c.kind, name: c.name, title: typeof existing.title === "string" && existing.title ? existing.title : c.name, fields });
      return;
    }
    out.changes[i] = { ...c, value: merged };
  });
  return out;
}
