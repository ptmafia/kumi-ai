/**
 * 业务地图（计划 §F.1：关系图改成业务地图；node 测试直接加载）：节点 = 对象类型与指标，按数据来源分组（团队维护 / 来自广告平台 /
 * 来自店铺 / 来自分析工具 / 来自其他系统），每组一列、配色区分；孤立的类型也落在所属的组里。
 * - 关系是带箭头的实线，线上写短句（「包含多个」「属于一个」），完整的句子在提示与抽屉里；
 * - 指标是另一种节点（胶囊形、强调色）；只用到一个组的放在那个组的类型下面，用到多个组的（例如我方口径 ROAS 用店铺的订单和
 *   广告平台的花费）放进各组下面的「跨来源指标」区（M1-14）；指标到它用到的类型的虚线默认不画，指向 / 点选时才画（mapFocus）；
 * - 每个节点写数据状态（dataStatus.ts）。
 *
 * 布局（确定、不重叠、不引第三方库）：
 * 1. 组的顺序固定：团队维护、广告平台、店铺、分析工具、其他（营销活动 → 广告活动 → 每日花费读起来顺）；空组不画；
 * 2. 组内类型的顺序：先按左边各组里与它相连的类型的位置（重心），再按名字；同组里有关系的类型紧挨着；
 * 3. 组内指标排在类型下面，按它用到的第一个类型的位置、再按名字；
 * 4. 各组一样高；同一组的节点同宽（取组里最宽的）；
 * 5. 边：相邻两组之间从侧边连；隔了组的从顶上绕；同一组里的关系在右侧绕弧（短句标签从弧的中段往右排，英文长句不压节点）；指标的线在左侧绕弧；
 * 6. 跨来源指标区在各组下面、横跨整张图，标题在左边一栏，指标按它用到的第一个类型的位置排、一行放不下换行；
 *    线走直角：从胶囊顶上出发，经区上方的空隙横走到类型所在组框的左外侧，再竖着上去、横着进类型左侧。
 */
import { t } from "@/lib/i18n";
import { isMetricReuse, type Layer, type LinkDef, type MetricDef, type ObjectTypeDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { scopedName } from "../../../shared/ontology/names.ts";
import type { DataStatus } from "./dataStatus";
import { PERSPECTIVE_LABEL } from "./model";
import { DATA_GROUP_LABEL, DATA_GROUPS, dataGroupOf, linkEnds, linkSentence, linkShort, metricTypes, say, typePlatforms, type DataGroup } from "./readable";
import { edgeLabelBox, textWidth } from "./graphLayout";
import { endName } from "./objectsModel";

/** 地图上的分区：数据来源的组，加上「跨来源指标」区 */
export type MapGroup = DataGroup | "cross";

export type MapNode = {
  id: string;
  kind: "type" | "metric";
  label: string;
  /** 第二行：数据状态或口径 */
  sub?: string;
  group: MapGroup;
  /** 类型的来源平台（组标题里列出） */
  platforms?: string[];
  /** 场景页里引用的共享核心类型 */
  dashed?: boolean;
  status?: DataStatus | null;
};
export type MapEdge = {
  id: string;
  kind: "link" | "uses";
  from: string;
  to: string;
  /** 线上的短句（只有关系有） */
  label?: string;
  /** 完整的一句话（提示、读屏） */
  title?: string;
  dashed?: boolean;
};

export const metricNodeId = (name: string) => `metric:${name}`;

export type MapData = { nodes: MapNode[]; edges: MapEdge[]; links: Map<string, LinkDef> };

/**
 * 地图的节点与边。核心页：全部类型 + 全部指标；场景页：本场景的类型、引用的核心类型（虚线框）、本场景的指标（含复用的核心指标）；
 * 核心里两端都被引用的关系也画（虚线）。status / metricStatus 不给时节点只写「实时」「团队维护」。
 */
export function mapData(o: {
  layer: Layer;
  slug: string;
  def: OntologyDef;
  core: OntologyDef | null;
  typeTitle: (name: string) => string;
  status?: (type: string) => DataStatus | null;
  metricStatus?: (m: MetricDef) => DataStatus | null;
  metrics?: boolean;
}): MapData {
  const nodes = new Map<string, MapNode>();
  const all = { ...o.def, types: [...o.def.types, ...(o.core?.types ?? []).filter((x) => !o.def.types.some((y) => y.name === x.name))] };
  const typeOf = (name: string) => o.def.types.find((x) => x.name === name || scopedName("scenario", o.slug, x.name) === name) ?? o.core?.types.find((x) => x.name === name) ?? null;
  const addType = (id: string, dashed: boolean) => {
    if (nodes.has(id)) return;
    const ty = typeOf(id);
    const st = o.status?.(id) ?? null;
    const group: DataGroup = ty ? dataGroupOf(ty) : "other";
    nodes.set(id, {
      id,
      kind: "type",
      label: ty?.title || o.typeTitle(id),
      sub: st ? st.label : ty?.origin === "native" ? t("data-group::团队维护") : t("实时"),
      group,
      ...(ty?.origin === "source" ? { platforms: typePlatforms(ty) } : {}),
      ...(dashed ? { dashed: true } : {}),
      ...(st ? { status: st } : {}),
    });
  };
  for (const ty of o.def.types) if (!ty.retired) addType(endName(o.def, o.layer, o.slug, ty.name), false);
  if (o.layer === "scenario") for (const n of o.def.uses ?? []) addType(n, true);
  const edges: MapEdge[] = [];
  const links = new Map<string, LinkDef>();
  const pushLink = (l: LinkDef, id: string, from: string, to: string, dashed: boolean) => {
    addType(from, o.layer === "scenario" && !o.def.types.some((x) => endName(o.def, o.layer, o.slug, x.name) === from));
    addType(to, o.layer === "scenario" && !o.def.types.some((x) => endName(o.def, o.layer, o.slug, x.name) === to));
    const ends = linkEnds(l, all, o.core, o.typeTitle);
    edges.push({ id, kind: "link", from, to, label: say(linkShort(l)), title: say(linkSentence(l, ends.from, ends.to)), ...(dashed ? { dashed: true } : {}) });
    links.set(id, l);
  };
  for (const l of o.def.links) pushLink(l, o.layer === "core" ? l.name : scopedName("scenario", o.slug, l.name), endName(o.def, o.layer, o.slug, l.from), endName(o.def, o.layer, o.slug, l.to), false);
  if (o.layer === "scenario" && o.core) {
    const used = new Set(o.def.uses ?? []);
    for (const l of o.core.links) if (used.has(l.from) && used.has(l.to) && !links.has(l.name)) pushLink(l, l.name, l.from, l.to, true);
  }
  if (o.metrics !== false) {
    const own = o.def.metrics.map((m) => (isMetricReuse(m) ? (o.core?.metrics.find((x) => !isMetricReuse(x) && x.name === m.reuse) as MetricDef | undefined) : m)).filter((m): m is MetricDef => !!m);
    for (const m of own) {
      const types = metricTypes(m, o.def, o.core)
        .map((n) => endName(o.def, o.layer, o.slug, n))
        .filter((n) => nodes.has(n));
      if (!types.length) continue;
      const id = metricNodeId(m.name);
      const st = o.metricStatus?.(m) ?? null;
      const persp = PERSPECTIVE_LABEL[m.perspective] ?? "";
      nodes.set(id, {
        id,
        kind: "metric",
        label: m.title || m.name,
        sub: st && st.key !== "live" ? `${persp} · ${st.label}` : persp,
        group: new Set(types.map((ty) => nodes.get(ty)!.group)).size > 1 ? "cross" : nodes.get(types[0])!.group,
        ...(st ? { status: st } : {}),
      });
      for (const ty of types) edges.push({ id: `${id}>${ty}`, kind: "uses", from: id, to: ty, title: t("{metric} 用到 {type}", { metric: m.title || m.name, type: nodes.get(ty)!.label }) });
    }
  }
  return { nodes: [...nodes.values()], edges, links };
}

/**
 * 指向 / 点选一个节点时亮哪些（其余变淡）：它自己、和它直接相连的节点与边——指标亮它用到的类型和那几条虚线；
 * 类型亮相连的类型、关系、用到它的指标。没选时 null（全都正常显示、不画虚线）。
 */
export function mapFocus(edges: Pick<MapEdge, "id" | "from" | "to">[], id: string | null): { nodes: Set<string>; edges: Set<string> } | null {
  if (!id) return null;
  const nodes = new Set([id]);
  const out = new Set<string>();
  for (const e of edges)
    if (e.from === id || e.to === id) {
      out.add(e.id);
      nodes.add(e.from);
      nodes.add(e.to);
    }
  return { nodes, edges: out };
}

// ── 布局 ──

export type PlacedMapNode = MapNode & { x: number; y: number; w: number; h: number; col: number };
export type PlacedMapEdge = MapEdge & { path: string; labelX: number; labelY: number };
/** 组框；跨来源指标区的 col 是 -1 */
export type PlacedGroup = { group: MapGroup; x: number; y: number; w: number; h: number; col: number };
export type MapLayout = { width: number; height: number; groups: PlacedGroup[]; nodes: PlacedMapNode[]; edges: PlacedMapEdge[] };

export const TYPE_H = 52;
export const METRIC_H = 30;
const GAP_TYPE = 16;
const GAP_METRIC = 8;
const GAP_SECTION = 24;
export const GROUP_HEADER = 40;
const GROUP_PAD = 14;
const GUTTER = 132;
const PAD = 20;
const MIN_W = 140;
const MAX_W = 210;
/** 跨来源指标区：离上面各组的距离、胶囊之间的横向间距、胶囊最宽 */
const CROSS_GAP = 28;
const CROSS_GAP_X = 10;
/** 跨来源指标区的标题在左边一栏（两行：区名 + 说明），胶囊排在右边——这样连线从胶囊往上走不穿过标题 */
export const CROSS_HEAD_W = 168;
const CROSS_MAX_W = 300;

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const nodeW = (n: Pick<MapNode, "label" | "sub" | "kind">) => Math.max(MIN_W, Math.min(MAX_W, Math.max(textWidth(n.label), textWidth(n.sub ?? "") * 0.85) + (n.kind === "metric" ? 32 : 28)));
/** 跨来源区里的胶囊写上状态（「暂不可算」）：名字 + 小字状态 */
export const crossStatus = (n: Pick<MapNode, "status">) => (n.status && n.status.key !== "live" ? n.status.label : "");
const crossW = (n: Pick<MapNode, "label" | "status">) => Math.min(CROSS_MAX_W, textWidth(n.label) + (crossStatus(n) ? Math.ceil((textWidth(crossStatus(n)) * 11) / 13) + 26 : 0) + 32);

/** 组标题最宽多少（再长就截断，全文进提示） */
const GROUP_TITLE_MAX = 272;

/**
 * groupTitle：组框里的标题行（默认：组名、平台「Meta · Google Ads」）；组宽至少放得下它们（英文「Maintained by your team」不截断），
 * 但不超过 GROUP_TITLE_MAX。
 */
export function mapLayout(nodesIn: MapNode[], edgesIn: MapEdge[], opts: { groupTitle?: (g: DataGroup) => string[] } = {}): MapLayout {
  const nodes = [...nodesIn].sort((a, b) => byName(a.id, b.id));
  const ids = new Set(nodes.map((n) => n.id));
  const edges = [...edgesIn].filter((e) => ids.has(e.from) && ids.has(e.to)).sort((a, b) => byName(a.id, b.id));
  if (!nodes.length) return { width: 0, height: 0, groups: [], nodes: [], edges: [] };
  const groups = DATA_GROUPS.filter((g) => nodes.some((n) => n.group === g));
  const crossIds = nodes.filter((n) => n.group === "cross").map((n) => n.id);
  const colOf = new Map(groups.map((g, i) => [g, i]));
  const linkEdges = edges.filter((e) => e.kind === "link");
  const nb = (id: string) => linkEdges.flatMap((e) => (e.from === id ? [e.to] : e.to === id ? [e.from] : []));

  // 2–3. 每组的顺序
  const order = new Map<string, number>();
  const columns: string[][] = [];
  groups.forEach((g, ci) => {
    const types = nodes.filter((n) => n.group === g && n.kind === "type").map((n) => n.id);
    const bary = (id: string) => {
      const left = nb(id).filter((x) => order.has(x));
      return left.length ? left.reduce((s, x) => s + order.get(x)!, 0) / left.length : Infinity;
    };
    const sorted = [...types].sort((a, b) => bary(a) - bary(b) || byName(a, b));
    const inGroup = new Set(types);
    const out: string[] = [];
    const visit = (id: string) => {
      if (out.includes(id)) return;
      out.push(id);
      for (const x of nb(id).filter((y) => inGroup.has(y)).sort(byName)) visit(x);
    };
    for (const id of sorted) visit(id);
    const firstUse = (id: string) => Math.min(...edges.filter((e) => e.kind === "uses" && e.from === id).map((e) => (out.includes(e.to) ? out.indexOf(e.to) : 99)), 99);
    const metrics = nodes
      .filter((n) => n.group === g && n.kind === "metric")
      .map((n) => n.id)
      .sort((a, b) => firstUse(a) - firstUse(b) || byName(a, b));
    const col = [...out, ...metrics];
    col.forEach((id, i) => order.set(id, i));
    columns[ci] = col;
  });

  // 4. 坐标
  const nodeOf = new Map(nodes.map((n) => [n.id, n]));
  const defaultTitle = (g: DataGroup) => [DATA_GROUP_LABEL[g], [...new Set(nodes.filter((n) => n.group === g && n.kind === "type").flatMap((n) => n.platforms ?? []))].join(" · ")];
  const titleW = (g: DataGroup) => Math.min(GROUP_TITLE_MAX, Math.max(0, ...(opts.groupTitle ?? defaultTitle)(g).map(textWidth)) + 24) - GROUP_PAD * 2;
  const colW = columns.map((c, ci) => Math.max(MIN_W, titleW(groups[ci]), ...c.map((id) => nodeW(nodeOf.get(id)!))));
  const contentH = columns.map((c) => {
    const types = c.filter((id) => nodeOf.get(id)!.kind === "type").length;
    const metrics = c.length - types;
    return types * TYPE_H + Math.max(0, types - 1) * GAP_TYPE + (types && metrics ? GAP_SECTION : 0) + metrics * METRIC_H + Math.max(0, metrics - 1) * GAP_METRIC;
  });
  // 隔组的关系从顶上绕：每条一道，顶上留出位置
  const colIndex = (id: string) => colOf.get(nodeOf.get(id)!.group as DataGroup) ?? -1;
  const overTop = linkEdges.filter((e) => Math.abs(colIndex(e.from) - colIndex(e.to)) > 1);
  const top = PAD + (overTop.length ? 22 + overTop.length * 18 : 0);
  const groupH = Math.max(...contentH) + GROUP_HEADER + GROUP_PAD * 2;
  const placed = new Map<string, PlacedMapNode>();
  const placedGroups: PlacedGroup[] = [];
  let x = PAD + GROUP_PAD;
  columns.forEach((c, ci) => {
    placedGroups.push({ group: groups[ci], col: ci, x: x - GROUP_PAD, y: top, w: colW[ci] + GROUP_PAD * 2, h: groupH });
    let y = top + GROUP_PAD + GROUP_HEADER;
    let prev: MapNode["kind"] | null = null;
    for (const id of c) {
      const n = nodeOf.get(id)!;
      if (prev) y += prev !== n.kind ? GAP_SECTION : n.kind === "type" ? GAP_TYPE : GAP_METRIC;
      const h = n.kind === "type" ? TYPE_H : METRIC_H;
      placed.set(id, { ...n, col: ci, x, y, w: colW[ci], h });
      y += h;
      prev = n.kind;
    }
    x += colW[ci] + GROUP_PAD * 2 + GUTTER;
  });
  let width = x - GUTTER - GROUP_PAD + PAD;
  let height = top + groupH + PAD;
  let crossY = 0;

  // 6. 跨来源指标区：横跨各组，胶囊一行放不下就换行
  if (crossIds.length) {
    const left = PAD;
    const spanRight = placedGroups.length ? placedGroups.at(-1)!.x + placedGroups.at(-1)!.w : PAD + GROUP_PAD * 2 + MIN_W;
    const firstUse = (id: string) => {
      const ts = edges.filter((e) => e.kind === "uses" && e.from === id && placed.has(e.to)).map((e) => placed.get(e.to)!);
      return ts.length ? Math.min(...ts.map((p) => p.col * 100 + (order.get(p.id) ?? 0))) : 1e9;
    };
    const sorted = [...crossIds].sort((a, b) => firstUse(a) - firstUse(b) || byName(a, b));
    const start = left + CROSS_HEAD_W;
    const right = Math.max(spanRight, start + GROUP_PAD + Math.max(...sorted.map((id) => crossW(nodeOf.get(id)!))));
    const y0 = top + groupH + CROSS_GAP;
    crossY = y0;
    let cx = start;
    let cy = y0 + GROUP_PAD;
    for (const id of sorted) {
      const n = nodeOf.get(id)!;
      const w = crossW(n);
      if (cx > start && cx + w > right - GROUP_PAD) {
        cx = start;
        cy += METRIC_H + GAP_METRIC;
      }
      placed.set(id, { ...n, col: -1, x: cx, y: cy, w, h: METRIC_H });
      cx += w + CROSS_GAP_X;
    }
    const h = Math.max(cy + METRIC_H + GROUP_PAD - y0, 56);
    placedGroups.push({ group: "cross", col: -1, x: left, y: y0, w: right - left, h });
    width = Math.max(width, right + PAD);
    height = y0 + h + PAD;
  }

  // 5. 边
  const pair = new Map<string, number>();
  let lane = 0;
  const placedEdges: PlacedMapEdge[] = edges.map((e) => {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    const ya = a.y + a.h / 2;
    const yb = b.y + b.h / 2;
    const k = pair.get(`${a.col}:${e.kind}:${e.kind === "uses" ? a.id : ""}`) ?? 0;
    if (e.kind === "uses") {
      if (a.col === -1) {
        // 跨来源区：直角线，胶囊顶上 → 区上方空隙横走 → 类型所在组框左外侧竖着上去 → 横着进类型左侧
        const i = pair.get(`cross:${a.id}`) ?? 0;
        pair.set(`cross:${a.id}`, i + 1);
        const sx = Math.round(a.x + a.w / 2 + (i % 2 ? 8 : -8) * Math.ceil(i / 2));
        const yc = crossY - CROSS_GAP / 2 - (i % 3) * 4;
        const gx = b.x - GROUP_PAD - 10 - (i % 3) * 3;
        const r = Math.min(8, Math.abs(gx - sx) / 2);
        const d = gx < sx ? -1 : 1;
        const path = [`M ${sx} ${a.y}`, `L ${sx} ${yc + r}`, `Q ${sx} ${yc} ${sx + d * r} ${yc}`, `L ${gx - d * r} ${yc}`, `Q ${gx} ${yc} ${gx} ${yc - r}`, `L ${gx} ${yb + 8}`, `Q ${gx} ${yb} ${gx + 8} ${yb}`, `L ${b.x} ${yb}`].join(" ");
        return { ...e, path, labelX: gx, labelY: yb };
      }
      if (a.col === b.col) {
        // 指标在左侧绕弧连到类型
        const bulge = 18 + (order.get(a.id)! % 3) * 6;
        return { ...e, path: `M ${a.x} ${ya} C ${a.x - bulge} ${ya} ${b.x - bulge} ${yb} ${b.x} ${yb}`, labelX: a.x - bulge, labelY: (ya + yb) / 2 };
      }
      const [x1, x2] = a.col < b.col ? [a.x + a.w, b.x] : [a.x, b.x + b.w];
      const mx = (x1 + x2) / 2;
      return { ...e, path: `M ${x1} ${ya} C ${mx} ${ya} ${mx} ${yb} ${x2} ${yb}`, labelX: mx, labelY: (ya + yb) / 2 };
    }
    if (a.col === b.col) {
      pair.set(`${a.col}:link:`, k + 1);
      const bulge = 44 + k * 22;
      const xr = a.x + a.w;
      const mid = (ya + yb) / 2;
      return { ...e, path: `M ${xr} ${ya} C ${xr + bulge} ${ya} ${xr + bulge} ${yb} ${xr} ${yb}`, labelX: Math.round(xr + bulge * 0.5 + edgeLabelBox(e.label ?? "", 0, 0).w / 2), labelY: Math.round(mid) };
    }
    if (Math.abs(a.col - b.col) === 1) {
      const [x1, x2] = a.col < b.col ? [a.x + a.w, b.x] : [a.x, b.x + b.w];
      const mx = (x1 + x2) / 2;
      return { ...e, path: `M ${x1} ${ya} C ${mx} ${ya} ${mx} ${yb} ${x2} ${yb}`, labelX: Math.round(mx), labelY: Math.round((ya + yb) / 2) };
    }
    // 隔组：从侧边出到组间空白，沿顶上绕过中间的组，再从侧边进（圆角折线）
    const y0 = top - 14 - lane * 18;
    lane++;
    const right = a.col < b.col;
    const x1 = right ? a.x + a.w : a.x;
    const x2 = right ? b.x : b.x + b.w;
    const g1 = right ? x1 + GROUP_PAD + GUTTER / 2 : x1 - GROUP_PAD - GUTTER / 2;
    const g2 = right ? x2 - GROUP_PAD - GUTTER / 2 : x2 + GROUP_PAD + GUTTER / 2;
    const d = right ? 1 : -1;
    const r = 8;
    const path = [`M ${x1} ${ya}`, `L ${g1 - d * r} ${ya}`, `Q ${g1} ${ya} ${g1} ${ya - r}`, `L ${g1} ${y0 + r}`, `Q ${g1} ${y0} ${g1 + d * r} ${y0}`, `L ${g2 - d * r} ${y0}`, `Q ${g2} ${y0} ${g2} ${y0 + r}`, `L ${g2} ${yb - r}`, `Q ${g2} ${yb} ${g2 + d * r} ${yb}`, `L ${x2} ${yb}`].join(" ");
    return { ...e, path, labelX: Math.round((g1 + g2) / 2), labelY: Math.round(y0 + 6) };
  });
  width = Math.max(width, ...placedEdges.map((e) => e.labelX + 64));
  return { width: Math.round(width), height: Math.round(height), groups: placedGroups, nodes: nodes.map((n) => placed.get(n.id)!), edges: placedEdges };
}

// ── 数据视图：从一个具体对象出发 ──

/**
 * 对象自己的时间范围：类型里有「开始…」「结束…」两个日期属性（start_date / end_date 之类）且都有值时用它们（营销活动「双 11」→ 11-01 ~ 11-11），
 * 否则 null（用默认期间）。
 */
export function objectPeriod(ty: Pick<ObjectTypeDef, "properties">, row: Record<string, unknown>): { from: string; to: string } | null {
  const dates = ty.properties.filter((p) => !p.retired && (p.type === "date" || p.type === "datetime"));
  const start = dates.find((p) => /(^|_)(start|begin|from)(_|$)/i.test(p.name));
  const end = dates.find((p) => /(^|_)(end|until|to)(_|$)/i.test(p.name));
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  const from = start ? day(row[start.name]) : null;
  const to = end ? day(row[end.name]) : null;
  return from && to && from <= to ? { from, to } : null;
}

/**
 * 这个对象的关键指标：可以按这个类型分组（维度里有类型名）的、能算的指标，最多 4 个；
 * 金额类在前、比率在后（花费、转化价值、ROAS），同类按定义里的顺序。
 */
export function keyMetricsFor(def: OntologyDef, core: OntologyDef | null, type: string, available: (name: string) => boolean): MetricDef[] {
  const bare = type.includes(".") ? type.slice(type.lastIndexOf(".") + 1) : type;
  const list = [...def.metrics, ...(core?.metrics ?? [])]
    .map((m) => (isMetricReuse(m) ? ((core?.metrics.find((x) => !isMetricReuse(x) && x.name === m.reuse) as MetricDef | undefined) ?? null) : m))
    .filter((m): m is MetricDef => !!m)
    .filter((m, i, a) => a.findIndex((x) => x.name === m.name) === i)
    .filter((m) => (m.dimensions ?? []).some((d) => d === type || d === bare) && available(m.name));
  const rank = (m: MetricDef) => (m.format === "currency" ? 0 : m.format === "number" ? 1 : 2);
  return list
    .map((m, i) => ({ m, i }))
    .sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i)
    .slice(0, 4)
    .map((x) => x.m);
}
