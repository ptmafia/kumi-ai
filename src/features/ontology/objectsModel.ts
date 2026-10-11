/**
 * 对象页签、对象抽屉、关系页签的纯逻辑（计划 M1-10；node 测试直接加载）：能浏览的类型、属性 → 表格列（复用数据表的列模型）、
 * 实时数据的范围说明、版本历史的文字、写入失败落到哪个字段、关系图的节点与边。
 */
import { joinList, localeTag, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { PLATFORM_LABELS } from "../../../shared/ontology/labels.ts";
import { scopedName } from "../../../shared/ontology/names.ts";
import { templateVars } from "../../../shared/ontology/template.ts";
import type { Layer, LinkDef, ObjectTypeDef, OntologyDef, Platform, PropertyDef, SegmentDef } from "../../../shared/ontology/types.ts";
import type { FilterOp, TableColumn } from "../../../shared/tables.ts";
import { filterOpsOf, type SortState } from "@/features/assets/tableModel";
import { countOf } from "./model";

/** 实时查询一次最多取这么多条（与服务端 LIVE_MAX_ROWS 一致） */
export const LIVE_MAX = 1000;
/** 一次最多关联这么多个 */
export const LINK_PICK_MAX = 50;

export const COUNT_OBJ = {
  /** 「包含 14 个广告活动」 */
  linked: (n: number, verb: string, peer: string) => (n === 1 ? t("{verb} 1 个{peer}", { verb, peer }) : t("{verb} {n} 个{peer}", { verb, n, peer })),
  selected: (n: number) => countOf(n, msg("已选 1 个"), msg("已选 {n} 个")),
};

// ── 类型 ──

/** 类型在对象接口里的名字：场景自己的类型带「slug.」前缀，公共类型原样 */
export const fullTypeName = (layer: Layer, slug: string, name: string) => (layer === "core" ? name : scopedName("scenario", slug, name));

export type BrowseType = {
  /** 对象接口用的全名 */
  name: string;
  title: string;
  type: ObjectTypeDef;
  /** 引用的公共类型（场景页） */
  core: boolean;
  /** 场景给它加的扩展属性（已发布的） */
  extension: PropertyDef[];
  /** 已经发布了（对象按已发布定义读写；只在草稿里的类型还看不了对象） */
  published: boolean;
};

/**
 * 对象页签左侧的类型列表：公共本体页是公共本体的类型；场景页是本场景的类型 + 引用的公共类型。
 * 定义取已发布的（对象按它读写），只在草稿里的类型也列出来、标「发布后可用」。团队维护的排前面（可以新建）。
 */
export function browseTypes(o: { layer: Layer; slug: string; draft: OntologyDef; published: OntologyDef | null; core: OntologyDef | null }): BrowseType[] {
  const out: BrowseType[] = [];
  const pubTypes = new Map((o.published?.types ?? []).map((x) => [x.name, x]));
  for (const ty of o.draft.types) {
    if (ty.retired) continue;
    const pub = pubTypes.get(ty.name);
    out.push({
      name: fullTypeName(o.layer, o.slug, ty.name),
      title: (pub ?? ty).title || ty.name,
      type: pub ?? ty,
      core: false,
      extension: [],
      published: !!pub && !pub.retired,
    });
  }
  if (o.layer === "scenario")
    for (const name of o.published?.uses ?? o.draft.uses ?? []) {
      const ty = o.core?.types.find((x) => x.name === name && !x.retired);
      if (!ty) continue;
      out.push({
        name,
        title: ty.title || name,
        type: ty,
        core: true,
        extension: (o.published?.extends?.[name]?.properties ?? []).filter((p) => !p.retired),
        published: !!o.published,
      });
    }
  const rank = (b: BrowseType) => (b.type.origin === "native" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || (a.core === b.core ? 0 : a.core ? 1 : -1));
}

/** 属性 → 数据表的列（电话、外部 ID 当文本；停用的不显示） */
export function columnsOf(ty: Pick<ObjectTypeDef, "properties">, extension: PropertyDef[] = []): TableColumn[] {
  return [...ty.properties, ...extension]
    .filter((p) => !p.retired)
    .map((p) => ({
      name: p.name,
      title: p.title || p.name,
      type: p.type === "phone" || p.type === "identifier" ? "text" : p.type,
      ...(p.description ? { description: p.description } : {}),
      ...(p.required ? { required: true } : {}),
      ...(p.options ? { options: p.options } : {}),
      ...(p.maxLength ? { maxLength: p.maxLength } : {}),
      ...(p.currency ? { currency: p.currency } : {}),
      ...(p.unique ? { unique: true } : {}),
    }));
}

/** 编辑表单里的列：主键在编辑时不能改；自动主键（_auto）不出现 */
export function editableColumns(ty: Pick<ObjectTypeDef, "properties" | "primaryKey">, extension: PropertyDef[], mode: "insert" | "edit"): TableColumn[] {
  const cols = columnsOf(ty, extension);
  return mode === "edit" ? cols.filter((c) => !ty.primaryKey.includes(c.name)) : cols.map((c) => (ty.primaryKey.includes(c.name) ? { ...c, required: true } : c));
}

/** 来源的平台名：数据包里写了平台的用平台名，否则用集成标识 */
export const sourceLabelOf = (s: { integration: string; pack?: { platform: Platform } }) => (s.pack?.platform && PLATFORM_LABELS[s.pack.platform]) || s.integration;

/** 实时类型的范围说明：「实时 · 来自 Meta、Google Ads · 最多 1,000 条」 */
export function liveScopeLabel(ty: Pick<ObjectTypeDef, "sources">): string {
  const names = [...new Set((ty.sources ?? []).map(sourceLabelOf))];
  const max = new Intl.NumberFormat(localeTag()).format(LIVE_MAX);
  return names.length
    ? t("实时 · 来自 {sources} · 最多 {max} 条", {
        sources: joinList(names),
        max,
      })
    : t("实时 · 还没有来源");
}

/** 来源调用要日期范围（用了 {{range.from}}）：对象页签给日期范围选择 */
export const typeNeedsRange = (ty: Pick<ObjectTypeDef, "sources">) => (ty.sources ?? []).some((s) => templateVars(s.input ?? {}).some((v) => v.startsWith("range.")));

/** 一个对象的标题：标题属性，没有时用键 */
export function objectTitle(ty: Pick<ObjectTypeDef, "titleProperty">, row: Record<string, unknown>): string {
  const v = row[ty.titleProperty];
  return v === null || v === undefined || v === "" ? String(row._key ?? row._oid ?? "") : String(v);
}

/** 实时数据在本地排序（最多 1,000 条）：空值总在最后 */
export function sortLocal<T extends Record<string, unknown>>(rows: T[], sort: SortState): T[] {
  if (!sort) return rows;
  const dir = sort.direction === "desc" ? -1 : 1;
  const empty = (v: unknown) => v === null || v === undefined || v === "";
  return [...rows].sort((a, b) => {
    const x = a[sort.column];
    const y = b[sort.column];
    if (empty(x) || empty(y)) return empty(x) && empty(y) ? 0 : empty(x) ? 1 : -1;
    if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
    return String(x).localeCompare(String(y), localeTag(), { numeric: true }) * dir;
  });
}

// ── 版本历史 ──

export type VersionLine = {
  version: number;
  at: number;
  by: string;
  op: "insert" | "update" | "delete";
  changes: { name: string; title: string; before: unknown; after: unknown }[];
  reason?: string;
};

/** 对象的一条版本记录 → 界面上的一行：新建 / 修改了哪些属性（前 → 后） / 删除 */
export function versionLine(v: { version: number; diff: unknown; by: string; at: number }, columns: Pick<TableColumn, "name" | "title">[]): VersionLine {
  const d = (v.diff && typeof v.diff === "object" ? v.diff : {}) as Record<string, unknown>;
  const title = (n: string) => columns.find((c) => c.name === n)?.title || n;
  const op = d.op === "insert" || d.op === "delete" ? d.op : "update";
  const changes: VersionLine["changes"] = [];
  if (op === "update")
    for (const src of [d.changes, d.extension])
      for (const [name, pair] of Object.entries((src && typeof src === "object" ? src : {}) as Record<string, unknown>))
        if (Array.isArray(pair))
          changes.push({
            name,
            title: title(name),
            before: pair[0],
            after: pair[1],
          });
  return {
    version: v.version,
    at: v.at,
    by: v.by,
    op,
    changes,
    ...(op === "delete" && typeof d.reason === "string" ? { reason: d.reason } : {}),
  };
}

export const VERSION_OP_LABEL: Record<VersionLine["op"], string> = {
  insert: t("object-op::新建"),
  update: t("object-op::修改"),
  delete: t("object-op::删除"),
};

// ── 写入失败 ──

/**
 * 写入失败落到哪个字段（显示在表单的那一格下面）：字段不合法、未知属性 → details.property；唯一重复 → details.properties[0]；
 * 违反验证规则、状态流转 → 写在表单上方（整条记录的问题），带验证规则名。
 */
export function writeErrorOf(e: { message?: string; code?: string; details?: Record<string, unknown> } | null | undefined): { field?: string; message: string; form: boolean } {
  const message = e?.message || t("保存失败");
  const d = e?.details ?? {};
  if ((e?.code === "invalid_value" || e?.code === "unknown_property" || e?.code === "missing_key") && typeof d.property === "string") return { field: d.property, message, form: false };
  if (e?.code === "unique_violation" && Array.isArray(d.properties) && typeof d.properties[0] === "string") return { field: d.properties[0], message, form: false };
  if (e?.code === "constraint_violation" && typeof d.property === "string") return { field: d.property, message, form: true };
  return { message, form: true };
}

/** 关系两端在本体里的全名（场景自己的类型带前缀；引用的公共类型原样） */
export function endName(def: OntologyDef, layer: Layer, slug: string, name: string): string {
  if (layer === "core") return name;
  const own = def.types.find((x) => x.name === name || x.name === scopedName("scenario", slug, name));
  return own ? scopedName("scenario", slug, own.name) : name;
}

// ── 对象抽屉：能人工关联的关系 ──

export type ManualLink = {
  /** 关系的全名（POST /ontology/links 用） */
  link: string;
  /** 从这个类型看过去的名字：出方向用 title，入方向用 inverseTitle */
  title: string;
  /** 这个类型在 from 一侧 = out */
  dir: "out" | "in";
  peerType: string;
  peerTitle: string;
  cardinality: LinkDef["cardinality"];
};

/**
 * 一个类型能在界面上建的关系（只有手动关联能建）：本体自己的关系 + 场景页上公共本体里两端都被引用的关系。
 * 两个方向都算（广告活动的抽屉里也能把它加进营销活动）。
 */
export function manualLinksFor(o: { layer: Layer; slug: string; def: OntologyDef; core: OntologyDef | null; type: string; typeTitle: (name: string) => string }): ManualLink[] {
  const out: ManualLink[] = [];
  const push = (l: LinkDef, id: string, from: string, to: string) => {
    if (l.basis !== "manual") return;
    if (from === o.type)
      out.push({
        link: id,
        title: l.title,
        dir: "out",
        peerType: to,
        peerTitle: o.typeTitle(to),
        cardinality: l.cardinality,
      });
    if (to === o.type)
      out.push({
        link: id,
        title: l.inverseTitle || l.title,
        dir: "in",
        peerType: from,
        peerTitle: o.typeTitle(from),
        cardinality: l.cardinality,
      });
  };
  for (const l of o.def.links) push(l, o.layer === "core" ? l.name : scopedName("scenario", o.slug, l.name), endName(o.def, o.layer, o.slug, l.from), endName(o.def, o.layer, o.slug, l.to));
  if (o.layer === "scenario" && o.core) {
    const used = new Set(o.def.uses ?? []);
    for (const l of o.core.links) if (used.has(l.from) && used.has(l.to)) push(l, l.name, l.from, l.to);
  }
  return out;
}

/** 这一侧最多只能关联一个（多对一的 from 一侧、一对多的 to 一侧、一对一的两侧） */
export const singlePeer = (l: Pick<ManualLink, "cardinality" | "dir">) =>
  l.cardinality === "one_to_one" || (l.cardinality === "many_to_one" && l.dir === "out") || (l.cardinality === "one_to_many" && l.dir === "in");

// ── 实时数据的日期范围 ──

export type RangePreset = "last_7_days" | "last_30_days" | "last_90_days" | "custom";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 预设 → 日期（本地时间；不含今天，今天的数据平台常常还没出完） */
export function rangeOf(preset: Exclude<RangePreset, "custom">, now = new Date()): { from: string; to: string } {
  const days = preset === "last_7_days" ? 7 : preset === "last_30_days" ? 30 : 90;
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
  return { from: ymd(from), to: ymd(to) };
}

/** 个人信息属性在界面筛选里能用的条件：等于、为空（服务端还认 in；与实时查询同一条规则） */
export const piiFilterOps = (c: Pick<TableColumn, "type">): FilterOp[] => filterOpsOf(c.type).filter((o) => o === "eq" || o === "empty");

/**
 * 对象页签「分群」下拉（P1 N1）：定义这个类型的本体里、已发布的、圈这个类型的分群（场景页里引用的公共类型用公共本体的分群）。
 * 没有分群时返回空，下拉不出现。
 */
export function typeSegments(bt: Pick<BrowseType, "type" | "core">, published: OntologyDef | null, core: OntologyDef | null): SegmentDef[] {
  const def = bt.core ? core : published;
  const local = bt.type.name.includes(".") ? bt.type.name.slice(bt.type.name.lastIndexOf(".") + 1) : bt.type.name;
  return (def?.segments ?? []).filter((s) => s.on === bt.type.name || s.on === local);
}
