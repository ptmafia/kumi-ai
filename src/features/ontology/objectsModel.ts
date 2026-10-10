/**
 * 实例页签、实例抽屉、关系页签的纯逻辑（计划 M1-10；node 测试直接加载）：能浏览的类型、属性 → 表格列（复用数据表的列模型）、
 * 实时数据的范围说明、版本历史的文字、写入失败落到哪个字段、关系图的节点与边。
 */
import { joinList, localeTag, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { PLATFORM_LABELS } from "../../../shared/ontology/labels.ts";
import { scopedName } from "../../../shared/ontology/names.ts";
import { templateVars } from "../../../shared/ontology/template.ts";
import type { Layer, LinkDef, ObjectTypeDef, OntologyDef, Platform, PropertyDef } from "../../../shared/ontology/types.ts";
import type { TableColumn } from "../../../shared/tables.ts";
import type { SortState } from "@/features/assets/tableModel";
import type { GraphEdge, GraphNode } from "./graphLayout";
import { CARDINALITY_LABEL, countOf } from "./model";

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

/** 类型在实例接口里的名字：场景自己的类型带「slug.」前缀，核心类型原样 */
export const fullTypeName = (layer: Layer, slug: string, name: string) => (layer === "core" ? name : scopedName("scenario", slug, name));

export type BrowseType = {
  /** 实例接口用的全名 */
  name: string;
  title: string;
  type: ObjectTypeDef;
  /** 引用的核心类型（场景页） */
  core: boolean;
  /** 场景给它加的扩展属性（已发布的） */
  extension: PropertyDef[];
  /** 已经发布了（实例按已发布定义读写；只在草稿里的类型还看不了实例） */
  published: boolean;
};

/**
 * 实例页签左侧的类型列表：核心页是核心的类型；场景页是本场景的类型 + 引用的核心类型。
 * 定义取已发布的（实例按它读写），只在草稿里的类型也列出来、标「发布后可用」。人工维护的排前面（可以新建）。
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

/** 来源的平台名：映射包里写了平台的用平台名，否则用集成标识 */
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

/** 来源调用要日期范围（用了 {{range.from}}）：实例页签给日期范围选择 */
export const typeNeedsRange = (ty: Pick<ObjectTypeDef, "sources">) => (ty.sources ?? []).some((s) => templateVars(s.input ?? {}).some((v) => v.startsWith("range.")));

/** 一个实例的标题：标题属性，没有时用键 */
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

/** 实例的一条版本记录 → 界面上的一行：新建 / 修改了哪些属性（前 → 后） / 删除 */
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
 * 违反约束、状态流转 → 写在表单上方（整条记录的问题），带约束名。
 */
export function writeErrorOf(e: { message?: string; code?: string; details?: Record<string, unknown> } | null | undefined): { field?: string; message: string; form: boolean } {
  const message = e?.message || t("保存失败");
  const d = e?.details ?? {};
  if ((e?.code === "invalid_value" || e?.code === "unknown_property" || e?.code === "missing_key") && typeof d.property === "string") return { field: d.property, message, form: false };
  if (e?.code === "unique_violation" && Array.isArray(d.properties) && typeof d.properties[0] === "string") return { field: d.properties[0], message, form: false };
  if (e?.code === "constraint_violation" && typeof d.property === "string") return { field: d.property, message, form: true };
  return { message, form: true };
}

// ── 关系图 ──

/** 关系两端在本体里的全名（场景自己的类型带前缀；引用的核心类型原样） */
function endName(def: OntologyDef, layer: Layer, slug: string, name: string): string {
  if (layer === "core") return name;
  const own = def.types.find((x) => x.name === name || x.name === scopedName("scenario", slug, name));
  return own ? scopedName("scenario", slug, own.name) : name;
}

export type GraphData = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  links: Map<string, LinkDef>;
};

/**
 * 关系图的节点与边：节点是对象类型（场景页里引用的核心类型画虚线框，场景加的边是实线）；边写关系名与基数。
 * 场景页把核心里两端都被引用的关系也画出来（虚线框之间），场景自己的关系在核心类型与场景类型之间。
 */
export function graphData(o: { layer: Layer; slug: string; def: OntologyDef; core: OntologyDef | null; typeTitle: (name: string) => string }): GraphData {
  const nodes = new Map<string, GraphNode>();
  const add = (id: string, label: string, dashed: boolean, sub?: string) => {
    if (!nodes.has(id))
      nodes.set(id, {
        id,
        label,
        ...(sub ? { sub } : {}),
        ...(dashed ? { dashed: true } : {}),
      });
  };
  for (const ty of o.def.types) if (!ty.retired) add(endName(o.def, o.layer, o.slug, ty.name), ty.title || ty.name, false, ty.origin === "native" ? t("人工维护") : t("实时"));
  const coreTitle = (n: string) => o.core?.types.find((x) => x.name === n)?.title || o.typeTitle(n);
  if (o.layer === "scenario") for (const n of o.def.uses ?? []) add(n, coreTitle(n), true, t("核心"));
  const edges: GraphEdge[] = [];
  const links = new Map<string, LinkDef>();
  for (const l of o.def.links) {
    const from = endName(o.def, o.layer, o.slug, l.from);
    const to = endName(o.def, o.layer, o.slug, l.to);
    if (!nodes.has(from)) add(from, coreTitle(from), o.layer === "scenario", o.layer === "scenario" ? t("核心") : undefined);
    if (!nodes.has(to)) add(to, coreTitle(to), o.layer === "scenario", o.layer === "scenario" ? t("核心") : undefined);
    const id = o.layer === "core" ? l.name : scopedName("scenario", o.slug, l.name);
    edges.push({
      id,
      from,
      to,
      label: l.title,
      note: CARDINALITY_LABEL[l.cardinality] ?? l.cardinality,
    });
    links.set(id, l);
  }
  if (o.layer === "scenario" && o.core) {
    const used = new Set(o.def.uses ?? []);
    for (const l of o.core.links)
      if (used.has(l.from) && used.has(l.to) && !links.has(l.name)) {
        edges.push({
          id: l.name,
          from: l.from,
          to: l.to,
          label: l.title,
          note: CARDINALITY_LABEL[l.cardinality] ?? l.cardinality,
          dashed: true,
        });
        links.set(l.name, l);
      }
  }
  return { nodes: [...nodes.values()], edges, links };
}

// ── 实例抽屉：能人工关联的关系 ──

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
 * 一个类型能在界面上建的关系（只有人工关系能建）：本体自己的关系 + 场景页上共享核心里两端都被引用的关系。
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
