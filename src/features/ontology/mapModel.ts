/**
 * 关系图（计划 §F.1；改版见 docs/research/2026-10-11-ontology-map-viz.md；node 测试直接加载）。
 *
 * 数据（mapData）：
 * - 节点是对象类型（ERD 式小卡片：名字、数据状态、来源平台、「指标 N · 前两个名字」）；只用到一个类型的指标**收进那张卡片**，
 *   用到两个及以上类型的（例如自有口径 ROAS = 店铺订单 ÷ 广告花费）才是胶囊节点，连到它用到的类型（细虚线）；
 * - 关系线**从「一」指向「多」**：多对一的关系反过来画，线上的短句用反向的说法（「有多个」），顺着箭头读得通；
 *   完整的句子仍按定义的方向写，放进提示与抽屉；多对多没有方向，两头都画箭头。
 *
 * 布局（mapBlocks + packBlocks；确定、不重叠、不引第三方库）：
 * 1. 按关系拆连通块（跨类型指标的胶囊也把它连的类型接进一块）；没有任何关系的类型合成最后一块「还没有关系」，按网格排，
 *    末尾可以留一张「+ 让助手补关系」的占位卡；
 * 2. 块内分层：「一」端在上、「多」端在下（最长路径分层；遇到环按名字断开一条，那条的箭头画在起点那头；只连到下层的源头贴着它的下一层）；
 *    跨层的线在中间层留空位（虚拟节点），不穿过中间的卡片；
 * 3. 块内排序：上下交替做重心扫描，同一个重心按名字排，留交叉最少的那一轮；横坐标按上下相邻的位置取平均、再左右两遍消重叠；
 * 4. 块按「类型数从多到少 → 名字」排，按画布宽度一行行打包（shelf），放不下就换行；容器宽度变了只重新打包，块内布局不变。
 */
import { t } from "@/lib/i18n";
import { isMetricReuse, type Layer, type LinkDef, type MetricDef, type ObjectTypeDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { scopedName } from "../../../shared/ontology/names.ts";
import type { DataStatus } from "./dataStatus";
import { PERSPECTIVE_LABEL } from "./model";
import { dataGroupOf, linkEnds, linkSentence, linkShort, metricFormula, metricTypes, say, typePlatforms, typeSentence, type DataGroup } from "./readable";
import { clipText, overlaps, textWidth } from "./graphLayout";
import { endName } from "./objectsModel";
import { coreMetricsInScope } from "../../../shared/ontology/scope.ts";

/** 类型数到这么多就是「大图」：打开时先看连通块概览，选中类型时只画它两跳以内的 */
export const BIG_MAP_TYPES = 40;
/** 跨类型指标超过这么多就收成一个「跨类型指标 N」芯片，点开再画 */
export const CROSS_FOLD = 6;

/** 一个指标（侧栏、搜索用） */
export type MapMetric = {
  /** 地图上的 id（metric:名字） */
  id: string;
  name: string;
  label: string;
  /** 一句话公式：「单次互动成本 = 合作费用 ÷ 互动数」 */
  formula: string;
  /** 口径（平台口径 / 自有口径） */
  perspective: string;
  status: DataStatus | null;
  /** 用到的类型（地图上的 id） */
  types: string[];
};

export type MapNode = {
  id: string;
  kind: "type" | "metric";
  label: string;
  /** 第二行：数据状态（类型）或口径（指标） */
  sub?: string;
  /** 数据从哪来（卡片顶上的色条、图例） */
  group: DataGroup;
  /** 类型的来源平台（状态行后面「· Meta · Google」） */
  platforms?: string[];
  /** 场景页里引用的公共本体类型 */
  dashed?: boolean;
  status?: DataStatus | null;
  /** 类型：只用到它的指标（收进卡片） */
  metrics?: MapMetric[];
  /** 类型：用到它、也用到别的类型的指标（侧栏「和别的类型一起算」） */
  cross?: string[];
  /** 类型：以它为第一个类型的跨类型指标有几个（块里的指标数按这个算，不重复） */
  crossFirst?: number;
  /** 类型：一句话说明（侧栏） */
  sentence?: string;
  /** 跨类型指标：一句话公式 */
  formula?: string;
};

export type MapEdge = {
  id: string;
  kind: "link" | "uses";
  /** 关系：「一」端（画在上面）；指标的线：类型 */
  from: string;
  /** 关系：「多」端（画在下面）；指标的线：指标胶囊 */
  to: string;
  /** 线上的短句（顺着箭头读） */
  label?: string;
  /** 完整的一句话（提示、读屏） */
  title?: string;
  dashed?: boolean;
  /** 多对多：没有方向，两头都画箭头 */
  twoWay?: boolean;
};

export const metricNodeId = (name: string) => `metric:${name}`;

export type MapData = { nodes: MapNode[]; edges: MapEdge[]; links: Map<string, LinkDef>; metrics: MapMetric[] };

/**
 * 地图的节点与边。公共本体页：全部类型 + 跨类型指标；场景页：本场景的类型、引用的公共类型（虚线框）、本场景的指标（含复用的公共指标）；
 * 公共本体里两端都被引用的关系也画（虚线）。status / metricStatus 不给时节点只写「实时」「团队维护」。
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
    const ty: ObjectTypeDef | null = typeOf(id);
    const st = o.status?.(id) ?? null;
    nodes.set(id, {
      id,
      kind: "type",
      label: ty?.title || o.typeTitle(id),
      sub: st ? st.label : ty?.origin === "native" ? t("data-group::团队维护") : t("实时"),
      group: ty ? dataGroupOf(ty) : "other",
      ...(ty?.origin === "source" ? { platforms: typePlatforms(ty) } : {}),
      ...(dashed ? { dashed: true } : {}),
      ...(st ? { status: st } : {}),
      metrics: [],
      ...(ty ? { sentence: say(typeSentence(ty)) } : {}),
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
    const title = say(linkSentence(l, ends.from, ends.to));
    // 从「一」指向「多」：多对一反过来画，短句用反向的说法
    const flip = l.cardinality === "many_to_one";
    const label = flip ? say(linkShort({ title: l.inverseTitle, cardinality: "one_to_many" })) : say(linkShort(l));
    edges.push({ id, kind: "link", from: flip ? to : from, to: flip ? from : to, label, title, ...(dashed ? { dashed: true } : {}), ...(l.cardinality === "many_to_many" ? { twoWay: true } : {}) });
    links.set(id, l);
  };
  for (const l of o.def.links) pushLink(l, o.layer === "core" ? l.name : scopedName("scenario", o.slug, l.name), endName(o.def, o.layer, o.slug, l.from), endName(o.def, o.layer, o.slug, l.to), false);
  if (o.layer === "scenario" && o.core) {
    const used = new Set(o.def.uses ?? []);
    for (const l of o.core.links) if (used.has(l.from) && used.has(l.to) && !links.has(l.name)) pushLink(l, l.name, l.from, l.to, true);
  }
  const metrics: MapMetric[] = [];
  if (o.metrics !== false) {
    const own = o.def.metrics.map((m) => (isMetricReuse(m) ? (o.core?.metrics.find((x) => !isMetricReuse(x) && x.name === m.reuse) as MetricDef | undefined) : m)).filter((m): m is MetricDef => !!m);
    // 场景引用的公共本体类型上的指标（不用复用也能用，和运行时同一套范围）：引用的类型上不再写「还没有指标」（走查 11 X3）
    if (o.layer === "scenario" && o.core)
      for (const n of coreMetricsInScope(o.def, o.core)) {
        const m = o.core.metrics.find((x) => !isMetricReuse(x) && x.name === n) as MetricDef | undefined;
        if (m && !own.some((x) => x.name === n)) own.push(m);
      }
    const formulaDef = o.layer === "scenario" && o.core ? { ...o.def, measures: [...o.def.measures, ...o.core.measures] } : o.def;
    for (const m of own) {
      const types = [
        ...new Set(
          metricTypes(m, o.def, o.core)
            .map((n) => endName(o.def, o.layer, o.slug, n))
            .filter((n) => nodes.has(n)),
        ),
      ];
      if (!types.length) continue;
      const id = metricNodeId(m.name);
      const st = o.metricStatus?.(m) ?? null;
      const persp = PERSPECTIVE_LABEL[m.perspective] ?? "";
      const mm: MapMetric = { id, name: m.name, label: m.title || m.name, formula: say(metricFormula(m, formulaDef, o.core)), perspective: persp, status: st, types };
      metrics.push(mm);
      if (types.length === 1) {
        nodes.get(types[0])!.metrics!.push(mm);
        continue;
      }
      nodes.set(id, {
        id,
        kind: "metric",
        label: mm.label,
        sub: st && st.key !== "live" ? `${persp} · ${st.label}` : persp,
        group: nodes.get(types[0])!.group,
        formula: mm.formula,
        ...(st ? { status: st } : {}),
      });
      types.forEach((ty, i) => {
        const tn = nodes.get(ty)!;
        tn.cross = [...(tn.cross ?? []), id];
        if (i === 0) tn.crossFirst = (tn.crossFirst ?? 0) + 1;
        edges.push({ id: `${id}>${ty}`, kind: "uses", from: ty, to: id, title: t("{metric} 用到 {type}", { metric: mm.label, type: tn.label }) });
      });
    }
  }
  return { nodes: [...nodes.values()], edges, links, metrics };
}

/** 跨类型指标超过 CROSS_FOLD 个且没展开时：不画胶囊和它们的线（工具栏里是一个「跨类型指标 N」芯片） */
export function visibleMap<T extends Pick<MapData, "nodes" | "edges">>(d: T, o: { cross: boolean }): { nodes: MapNode[]; edges: MapEdge[] } {
  const n = d.nodes.filter((x) => x.kind === "metric").length;
  if (o.cross || n <= CROSS_FOLD) return { nodes: d.nodes, edges: d.edges };
  return { nodes: d.nodes.filter((x) => x.kind !== "metric"), edges: d.edges.filter((e) => e.kind !== "uses") };
}

export const isBigMap = (nodes: Pick<MapNode, "kind">[]) => nodes.filter((n) => n.kind === "type").length >= BIG_MAP_TYPES;

/**
 * 指向 / 点选一个节点时亮哪些（其余变淡）：它自己、和它直接相连的节点与边——跨类型指标亮它用到的类型和那几条虚线；
 * 类型亮相连的类型、关系、用到它的跨类型指标。没选时 null。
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

/** 两跳（hops）以内的节点：大图里选中一个类型时只画这些 */
export function neighborhood(edges: Pick<MapEdge, "from" | "to">[], id: string, hops = 2): Set<string> {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
    adj.set(e.to, [...(adj.get(e.to) ?? []), e.from]);
  }
  const seen = new Set([id]);
  let frontier = [id];
  for (let h = 0; h < hops; h++) {
    const next: string[] = [];
    for (const x of frontier) for (const y of adj.get(x) ?? []) if (!seen.has(y)) (seen.add(y), next.push(y));
    frontier = next;
  }
  return seen;
}

export type MapHit = { kind: "type" | "metric"; node: string; label: string; metric?: string; sub?: string };

/**
 * 搜索类型或指标（不分大小写）：完全一致 → 开头一致 → 包含；同一档类型在前、再按名字长短与名字。最多 limit 条。
 * 命中只用到一个类型的指标时 node 是那个类型（选中它、侧栏滚到这个指标）；跨类型指标的 node 是胶囊。
 */
export function searchMap(d: Pick<MapData, "nodes" | "metrics">, q: string, limit = 8): MapHit[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const score = (label: string) => {
    const l = label.toLowerCase();
    return l === s ? 0 : l.startsWith(s) ? 1 : l.includes(s) ? 2 : -1;
  };
  const label = new Map(d.nodes.map((n) => [n.id, n.label]));
  const hits: (MapHit & { score: number })[] = [];
  for (const n of d.nodes) if (n.kind === "type" && score(n.label) >= 0) hits.push({ kind: "type", node: n.id, label: n.label, score: score(n.label) });
  for (const m of d.metrics)
    if (score(m.label) >= 0) {
      const node = m.types.length === 1 ? m.types[0] : m.id;
      hits.push({ kind: "metric", node, label: m.label, metric: m.name, sub: m.types.map((x) => label.get(x) ?? x).join(" · "), score: score(m.label) });
    }
  const rank = (h: MapHit & { score: number }) => [h.score, h.kind === "type" ? 0 : 1, h.label.length] as const;
  hits.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || byName(a.label, b.label) || byName(a.node, b.node);
  });
  return hits.slice(0, limit).map(({ score: _s, ...h }) => h);
}

// ── 布局 ──

type Box = { x: number; y: number; w: number; h: number };
export type PlacedMapNode = MapNode & Box & { block: string; layer: number };
export type PlacedMapEdge = MapEdge & {
  path: string;
  labelX: number;
  labelY: number;
  /** 截断后的短句与它的底框（没有短句时没有） */
  shown?: string;
  labelBox?: Box;
  /** 箭头画在哪头：关系「end」；环里被断开的那条「start」；多对多「both」；指标的线「none」 */
  arrow: "end" | "start" | "both" | "none";
};
export type MapBlock = Box & {
  id: string;
  kind: "graph" | "orphans";
  /** 块名：最关键的类型（关系最多） */
  title: string;
  core: string;
  typeCount: number;
  metricCount: number;
  /** 「还没有关系」区里的「+ 让助手补关系」占位卡 */
  ask?: Box;
  nodes: PlacedMapNode[];
  edges: PlacedMapEdge[];
};
export type PlacedBlock = Omit<MapBlock, "nodes" | "edges">;
export type MapLayout = { width: number; height: number; blocks: PlacedBlock[]; nodes: PlacedMapNode[]; edges: PlacedMapEdge[] };

export const TYPE_H = 92;
export const METRIC_H = 32;
export const CARD_MIN_W = 184;
export const CARD_MAX_W = 240;
const H_GAP = 40;
const DUMMY_GAP = 14;
const V_GAP = 68;
const BLOCK_GAP_X = 56;
const BLOCK_GAP_Y = 40;
const PAD = 20;
/** 「还没有关系」区的标题行高 */
export const ORPHAN_HEAD = 30;
const ORPHAN_GAP = 16;
/** 关系短句：字号 12，最宽 128 */
export const EDGE_LABEL_SIZE = 12;
const EDGE_LABEL_MAX = 128;
const EDGE_LABEL_H = 18;
const ARC_H = 44;
/**
 * 一层最多排几个，多了折行。先按 ROW_MAX 排；一块还比 WRAP_W 宽（1280 宽的页面缩到 0.75 时画布约 960，即图上 1280）
 * 就按每行 5、4、3 个再排，取第一个不超宽的（都超就用最后一个）——小图不受影响。
 */
export const ROW_MAX = 6;
export const WRAP_W = 1280;
const ROW_TRIES = [ROW_MAX, 5, 4, 3];

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const r1 = (n: number) => Math.round(n * 2) / 2;

/** 卡片宽：按最长的名字（15px 半粗）和状态行（12px，「缺集成 · Meta · Google Ads」）统一取值，184–240 */
export const cardWidth = (labels: string[], lines: string[] = []) =>
  Math.max(CARD_MIN_W, Math.min(CARD_MAX_W, Math.ceil(Math.max(0, ...labels.map((l) => (textWidth(l) * 15) / 13 + 32), ...lines.map((l) => (textWidth(l) * 12) / 13 + 46)))));
/** 卡片的状态行：数据状态 · 平台 */
export const statusLine = (n: Pick<MapNode, "status" | "sub" | "platforms">) => [n.status?.label ?? n.sub, ...(n.platforms ?? [])].filter(Boolean).join(" · ");
/** 跨类型指标胶囊里写上状态（「暂不可算」） */
export const capsuleStatus = (n: Pick<MapNode, "status">) => (n.status && n.status.key !== "live" ? n.status.label : "");
const capsuleW = (n: Pick<MapNode, "label" | "status">) => Math.min(CARD_MAX_W, Math.ceil(textWidth(n.label) + (capsuleStatus(n) ? (textWidth(capsuleStatus(n)) * 12) / 13 + 10 : 0) + 32));
const labelBoxW = (s: string) => Math.ceil((textWidth(s) * EDGE_LABEL_SIZE) / 13) + 12;

type LNode = { id: string; w: number; h: number; dummy: boolean; layer: number; x: number; y: number };
type Chain = { edge: MapEdge; pts: string[]; reversed: boolean; same: boolean };

/** 一个连通块的分层布局（相对坐标，左上角 0,0） */
function layoutComponent(ids: string[], edges: MapEdge[], size: (id: string) => { w: number; h: number }, rowMax = ROW_MAX): { nodes: Map<string, LNode>; chains: Chain[] } {
  // 1. 有方向的边（多对多不参与分层）；按名字 DFS，指回栈里的边断开（反过来算）
  const directed = edges.filter((e) => !e.twoWay);
  const out = new Map<string, MapEdge[]>(ids.map((id) => [id, []]));
  for (const e of directed) out.get(e.from)!.push(e);
  for (const list of out.values()) list.sort((a, b) => byName(a.to, b.to) || byName(a.id, b.id));
  const state = new Map<string, 1 | 2>();
  const reversed = new Set<string>();
  const dfs = (id: string) => {
    state.set(id, 1);
    for (const e of out.get(id)!) {
      const s = state.get(e.to);
      if (s === 1) reversed.add(e.id);
      else if (!s) dfs(e.to);
    }
    state.set(id, 2);
  };
  for (const id of ids) if (!state.has(id)) dfs(id);
  const dag = directed.map((e) => (reversed.has(e.id) ? { from: e.to, to: e.from } : { from: e.from, to: e.to }));
  // 2. 最长路径分层
  const ins = new Map<string, string[]>(ids.map((id) => [id, []]));
  const outs = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of dag) {
    ins.get(e.to)!.push(e.from);
    outs.get(e.from)!.push(e.to);
  }
  const indeg = new Map(ids.map((id) => [id, ins.get(id)!.length]));
  const queue = ids.filter((id) => !indeg.get(id));
  const topo: string[] = [];
  while (queue.length) {
    queue.sort(byName);
    const id = queue.shift()!;
    topo.push(id);
    for (const v of outs.get(id)!) {
      indeg.set(v, indeg.get(v)! - 1);
      if (!indeg.get(v)) queue.push(v);
    }
  }
  const rank = new Map<string, number>();
  for (const id of topo) rank.set(id, Math.max(0, ...ins.get(id)!.map((u) => rank.get(u)! + 1)));
  // 只连到下层的源头：贴着它最近的下一层
  for (const id of [...topo].reverse()) if (!ins.get(id)!.length && outs.get(id)!.length) rank.set(id, Math.min(...outs.get(id)!.map((v) => rank.get(v)!)) - 1);
  const min = Math.min(...ids.map((id) => rank.get(id)!));
  for (const id of ids) rank.set(id, rank.get(id)! - min);
  // 2b. 太宽的层折成几行（大图里一层十几个类型时，一行排开要横着拖很远）：每行最多 rowMax 个（见 ROW_TRIES），
  // 有往下连的放在最后一行（离它连到的那层近），其余按名字；后面的层整体往下挪
  const byRank = new Map<number, string[]>();
  for (const id of ids) byRank.set(rank.get(id)!, [...(byRank.get(rank.get(id)!) ?? []), id]);
  let shift = 0;
  for (const r of [...byRank.keys()].sort((a, b) => a - b)) {
    const list = byRank.get(r)!;
    const rows = Math.ceil(list.length / rowMax);
    if (rows <= 1) {
      for (const id of list) rank.set(id, r + shift);
      continue;
    }
    const per = Math.ceil(list.length / rows);
    const deeper = (id: string) => (outs.get(id)!.length ? 1 : 0);
    [...list].sort((a, b) => deeper(a) - deeper(b) || byName(a, b)).forEach((id, i) => rank.set(id, r + shift + Math.floor(i / per)));
    shift += rows - 1;
  }
  // 3. 虚拟节点：跨层的线在中间每层占一个位置
  const nodes = new Map<string, LNode>();
  for (const id of ids) nodes.set(id, { id, ...size(id), dummy: false, layer: rank.get(id)!, x: 0, y: 0 });
  const chains: Chain[] = [];
  for (const e of [...edges].sort((a, b) => byName(a.id, b.id))) {
    const rev = reversed.has(e.id);
    let [u, v] = rev ? [e.to, e.from] : [e.from, e.to];
    if (e.twoWay && rank.get(u)! > rank.get(v)!) [u, v] = [v, u];
    const ru = rank.get(u)!;
    const rv = rank.get(v)!;
    if (ru === rv) {
      chains.push({ edge: e, pts: [u, v], reversed: rev, same: true });
      continue;
    }
    const pts = [u];
    for (let r = ru + 1; r < rv; r++) {
      const id = `${e.id}#${r}`;
      nodes.set(id, { id, w: 0, h: 0, dummy: true, layer: r, x: 0, y: 0 });
      pts.push(id);
    }
    pts.push(v);
    chains.push({ edge: e, pts, reversed: rev, same: false });
  }
  const layerCount = Math.max(...[...nodes.values()].map((n) => n.layer)) + 1;
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  for (const c of chains)
    if (!c.same)
      for (let i = 0; i + 1 < c.pts.length; i++) {
        down.set(c.pts[i], [...(down.get(c.pts[i]) ?? []), c.pts[i + 1]]);
        up.set(c.pts[i + 1], [...(up.get(c.pts[i + 1]) ?? []), c.pts[i]]);
      }
  // 4. 初始顺序：按层、名字出发做 DFS，先到的在左
  const seen = new Map<string, number>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.set(id, seen.size);
    for (const v of [...(down.get(id) ?? [])].sort(byName)) visit(v);
  };
  for (const n of [...nodes.values()].sort((a, b) => a.layer - b.layer || byName(a.id, b.id))) visit(n.id);
  let layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const n of nodes.values()) layers[n.layer].push(n.id);
  for (const l of layers) l.sort((a, b) => seen.get(a)! - seen.get(b)!);
  const crossings = (ls: string[][]) => {
    let c = 0;
    for (let r = 0; r + 1 < ls.length; r++) {
      const pos = new Map(ls[r + 1].map((id, i) => [id, i]));
      const segs: [number, number][] = [];
      ls[r].forEach((id, i) => {
        for (const v of down.get(id) ?? []) segs.push([i, pos.get(v)!]);
      });
      for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) c++;
    }
    return c;
  };
  let best = layers.map((l) => [...l]);
  let bestC = crossings(best);
  for (let iter = 0; iter < 8 && bestC > 0; iter++) {
    const downward = iter % 2 === 0;
    const order = downward ? [...Array(layerCount).keys()].slice(1) : [...Array(layerCount).keys()].reverse().slice(1);
    for (const r of order) {
      const ref = layers[downward ? r - 1 : r + 1];
      const pos = new Map(ref.map((id, i) => [id, i]));
      const cur = new Map(layers[r].map((id, i) => [id, i]));
      const bary = (id: string) => {
        const ns = ((downward ? up : down).get(id) ?? []).filter((x) => pos.has(x));
        return ns.length ? ns.reduce((s, x) => s + pos.get(x)!, 0) / ns.length : cur.get(id)!;
      };
      const b = new Map(layers[r].map((id) => [id, bary(id)]));
      layers[r] = [...layers[r]].sort((x, y) => b.get(x)! - b.get(y)! || byName(x, y));
    }
    const c = crossings(layers);
    if (c < bestC) {
      bestC = c;
      best = layers.map((l) => [...l]);
    }
  }
  layers = best;
  // 5. 横坐标：先靠左排，再上下交替按相邻的位置取平均；每次左右两遍消重叠后取平均（两者都不重叠，平均也不重叠）
  const gap = (a: LNode, b: LNode) => (a.dummy || b.dummy ? DUMMY_GAP : H_GAP);
  for (const l of layers) {
    let x = 0;
    l.forEach((id, i) => {
      const n = nodes.get(id)!;
      if (i) x += gap(nodes.get(l[i - 1])!, n);
      n.x = x;
      x += n.w;
    });
  }
  const cx = (id: string) => nodes.get(id)!.x + nodes.get(id)!.w / 2;
  const place = (l: string[], want: number[]) => {
    const ns = l.map((id) => nodes.get(id)!);
    const left = ns.map((n) => n.x);
    const right = [...left];
    ns.forEach((n, i) => (left[i] = i ? Math.max(want[i] - n.w / 2, left[i - 1] + ns[i - 1].w + gap(ns[i - 1], n)) : want[i] - n.w / 2));
    for (let i = ns.length - 1; i >= 0; i--) right[i] = i < ns.length - 1 ? Math.min(want[i] - ns[i].w / 2, right[i + 1] - gap(ns[i], ns[i + 1]) - ns[i].w) : want[i] - ns[i].w / 2;
    ns.forEach((n, i) => (n.x = (left[i] + right[i]) / 2));
  };
  for (let iter = 0; iter < 8; iter++) {
    const downward = iter % 2 === 0;
    const order = downward ? [...Array(layerCount).keys()].slice(1) : [...Array(layerCount).keys()].reverse().slice(1);
    for (const r of order) {
      const want = layers[r].map((id) => {
        const ns = (downward ? up : down).get(id) ?? [];
        return ns.length ? ns.reduce((s, x) => s + cx(x), 0) / ns.length : cx(id);
      });
      place(layers[r], want);
    }
  }
  // 6. 纵坐标：每层按最高的节点，层间留出写短句的空隙；顶层有同层的弧线时上面留出弧的位置
  const top0 = chains.some((c) => c.same && nodes.get(c.pts[0])!.layer === 0) ? ARC_H : 0;
  let y = top0;
  for (const l of layers) {
    const h = Math.max(METRIC_H, ...l.map((id) => nodes.get(id)!.h));
    for (const id of l) {
      const n = nodes.get(id)!;
      n.y = n.dummy ? y : y + (h - n.h) / 2;
      if (n.dummy) n.h = h;
    }
    y += h + V_GAP;
  }
  for (const n of nodes.values()) n.x = r1(n.x);
  return { nodes, chains };
}

/** 线：起点（上面节点底边）→ 中间层的空位（竖直穿过）→ 终点（下面节点顶边），层间用竖直切线的三次曲线；同层的从顶上绕一道弧 */
function routeChains(nodes: Map<string, LNode>, chains: Chain[]): (PlacedMapEdge & { gap: number })[] {
  // 出口 / 入口沿底边 / 顶边按另一头的位置摊开
  const port = new Map<string, number>();
  const spread = (id: string, list: { key: string; other: number }[]) => {
    const n = nodes.get(id)!;
    if (n.dummy) return list.forEach((x) => port.set(x.key, n.x));
    const k = list.length;
    const step = k > 1 ? Math.min(22, (n.w - 40) / (k - 1)) : 0;
    [...list].sort((a, b) => a.other - b.other || byName(a.key, b.key)).forEach((x, i) => port.set(x.key, r1(n.x + n.w / 2 + (i - (k - 1) / 2) * step)));
  };
  const outs = new Map<string, { key: string; other: number }[]>();
  const ins = new Map<string, { key: string; other: number }[]>();
  for (const c of chains) {
    if (c.same) continue;
    const [a, b] = [c.pts[0], c.pts.at(-1)!];
    const nb = nodes.get(c.pts[1])!;
    const na = nodes.get(c.pts.at(-2)!)!;
    outs.set(a, [...(outs.get(a) ?? []), { key: `${c.edge.id}:out`, other: nb.x + nb.w / 2 }]);
    ins.set(b, [...(ins.get(b) ?? []), { key: `${c.edge.id}:in`, other: na.x + na.w / 2 }]);
  }
  for (const [id, l] of outs) spread(id, l);
  for (const [id, l] of ins) spread(id, l);
  return chains.map((c) => {
    const e = c.edge;
    const arrow: PlacedMapEdge["arrow"] = e.kind === "uses" ? "none" : e.twoWay ? "both" : c.reversed ? "start" : "end";
    const shown = e.label ? clipText(e.label, EDGE_LABEL_MAX - 12, EDGE_LABEL_SIZE) : undefined;
    if (c.same) {
      const [a, b] = [nodes.get(c.pts[0])!, nodes.get(c.pts[1])!];
      const [l, r] = a.x <= b.x ? [a, b] : [b, a];
      const x1 = r1(l.x + l.w / 2 + 12);
      const x2 = r1(r.x + r.w / 2 - 12);
      const y1 = l.y;
      const y2 = r.y;
      const apex = Math.min(y1, y2) - ARC_H;
      const path = a.x <= b.x ? `M ${x1} ${y1} C ${x1} ${apex} ${x2} ${apex} ${x2} ${y2}` : `M ${x2} ${y2} C ${x2} ${apex} ${x1} ${apex} ${x1} ${y1}`;
      return { ...e, path, labelX: r1((x1 + x2) / 2), labelY: r1(Math.min(y1, y2) - ARC_H * 0.75), arrow, ...(shown ? { shown } : {}), gap: a.layer - 1 };
    }
    const pts: [number, number][] = [];
    const first = nodes.get(c.pts[0])!;
    const last = nodes.get(c.pts.at(-1)!)!;
    pts.push([port.get(`${e.id}:out`)!, first.y + first.h]);
    for (const id of c.pts.slice(1, -1)) {
      const d = nodes.get(id)!;
      pts.push([d.x, d.y], [d.x, d.y + d.h]);
    }
    pts.push([port.get(`${e.id}:in`)!, last.y]);
    const seg: string[] = [`M ${pts[0][0]} ${pts[0][1]}`];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      if (x0 === x1 || i % 2 === 0) seg.push(`L ${x1} ${y1}`);
      else {
        const my = r1((y0 + y1) / 2);
        seg.push(`C ${x0} ${my} ${x1} ${my} ${x1} ${y1}`);
      }
    }
    const [[x0, y0], [x1, y1]] = pts;
    return { ...e, path: seg.join(" "), labelX: r1((x0 + x1) / 2), labelY: r1((y0 + y1) / 2), arrow, ...(shown ? { shown } : {}), gap: first.layer };
  });
}

/** 一条线第一段（M 之后的 L 或 C）上 t 处的点：短句贴着自己的线放 */
function pointOnFirst(path: string, t: number): [number, number] | null {
  const n = path.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
  if (n.length < 4) return null;
  const cubic = /^M\s*\S+\s+\S+\s*C/.test(path);
  if (!cubic) return [n[0] + (n[2] - n[0]) * t, n[1] + (n[3] - n[1]) * t];
  if (n.length < 8) return null;
  const u = 1 - t;
  const b = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [b[0] * n[0] + b[1] * n[2] + b[2] * n[4] + b[3] * n[6], b[0] * n[1] + b[1] * n[3] + b[2] * n[5] + b[3] * n[7]];
}

/** 短句沿自己的线试的位置：正中，再往两头挪 */
const LABEL_TS = [0.5, 0.36, 0.64, 0.24, 0.76];
const LABEL_MARGIN = 4;

/**
 * 关系短句的位置（布局时对全部短句做一次；大图只显示聚焦的那几条时界面对显示的那几条再做一次）：
 * 每条短句只沿自己的线挪（正中 → 两头），不和已经放下的短句、卡片相压；哪儿都放不下就不画这条短句
 * （线还在，指向线看全句；侧栏「关系」里也有）——不再把短句横着推离自己的线，挤成「有多个 = 有多个」。
 * 先放短的线（离得近的两张卡片之间空间小），顺序固定。返回新的边（不改传进来的）。
 */
export function placeLabels<E extends PlacedMapEdge>(edges: E[], obstacles: Box[]): E[] {
  const placed: Box[] = [];
  const hit = (b: Box) => placed.some((p) => overlaps(b, p)) || obstacles.some((o) => overlaps(b, o));
  const pad = (b: Box): Box => ({ x: b.x - LABEL_MARGIN, y: b.y - LABEL_MARGIN / 2, w: b.w + LABEL_MARGIN * 2, h: b.h + LABEL_MARGIN });
  const order = edges
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.shown)
    .sort((a, b) => a.e.labelX - b.e.labelX || byName(a.e.id, b.e.id));
  const out = edges.map((e) => {
    if (!e.shown) return e;
    const { labelBox: _b, ...rest } = e;
    return rest as E;
  });
  for (const { e, i } of order) {
    const w = labelBoxW(e.shown!);
    for (const t of LABEL_TS) {
      const p = pointOnFirst(e.path, t);
      if (!p) continue;
      const box = { x: r1(p[0] - w / 2), y: r1(p[1] - EDGE_LABEL_H / 2), w, h: EDGE_LABEL_H };
      if (hit(pad(box))) continue;
      placed.push(box);
      out[i] = { ...out[i], labelX: r1(p[0]), labelY: r1(p[1]), labelBox: box };
      break;
    }
  }
  return out;
}

/** 路径里的坐标整体平移（只有绝对坐标的 M / L / C，数字成对是 x y） */
function shiftPath(path: string, dx: number, dy: number): string {
  let i = 0;
  return path.replace(/-?\d+(\.\d+)?/g, (m) => String(r1(Number(m) + (i++ % 2 ? dy : dx))));
}

/**
 * 拆连通块、各块分层布局（相对坐标）。ask：「还没有关系」区末尾留一张「+ 让助手补关系」占位卡。
 * 块的顺序：类型数从多到少 → 最小的 id；「还没有关系」放最后。
 */
export function mapBlocks(nodesIn: MapNode[], edgesIn: MapEdge[], opts: { ask?: boolean } = {}): MapBlock[] {
  const nodes = [...nodesIn].sort((a, b) => byName(a.id, b.id));
  if (!nodes.length) return [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = [...edgesIn].filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to).sort((a, b) => byName(a.id, b.id));
  const typeNodes = nodes.filter((n) => n.kind === "type");
  const cardW = cardWidth(
    typeNodes.map((n) => n.label),
    typeNodes.map(statusLine),
  );
  const size = (id: string) => {
    const n = byId.get(id)!;
    return n.kind === "type" ? { w: cardW, h: TYPE_H } : { w: capsuleW(n), h: METRIC_H };
  };
  // 连通块（并查集）
  const parent = new Map(nodes.map((n) => [n.id, n.id]));
  const find = (x: string): string => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
  for (const e of edges) {
    const [a, b] = [find(e.from), find(e.to)];
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
  }
  const groups = new Map<string, string[]>();
  for (const n of nodes) groups.set(find(n.id), [...(groups.get(find(n.id)) ?? []), n.id]);
  const degree = new Map<string, number>();
  for (const e of edges) if (e.kind === "link") for (const x of [e.from, e.to]) degree.set(x, (degree.get(x) ?? 0) + 1);
  const metricsOf = (ids: string[]) => ids.reduce((s, id) => s + (byId.get(id)!.metrics?.length ?? 0) + (byId.get(id)!.crossFirst ?? 0), 0);
  const orphans: string[] = [];
  const graphs: string[][] = [];
  for (const ids of groups.values()) {
    if (ids.length === 1) orphans.push(ids[0]);
    else graphs.push(ids);
  }
  const typeCount = (ids: string[]) => ids.filter((id) => byId.get(id)!.kind === "type").length;
  graphs.sort((a, b) => typeCount(b) - typeCount(a) || byName(a[0], b[0]));
  const blocks: MapBlock[] = graphs.map((ids) => {
    const set = new Set(ids);
    const own = edges.filter((e) => set.has(e.from));
    let res = layoutComponent(ids, own, size);
    for (const k of ROW_TRIES.slice(1)) {
      const xs = [...res.nodes.values()].filter((n) => !n.dummy);
      if (Math.max(...xs.map((n) => n.x + n.w)) - Math.min(...xs.map((n) => n.x)) <= WRAP_W) break;
      res = layoutComponent(ids, own, size, k);
    }
    const { nodes: ln, chains } = res;
    const placed = ids.map((id) => {
      const l = ln.get(id)!;
      return { ...byId.get(id)!, x: l.x, y: l.y, w: l.w, h: l.h, layer: l.layer, block: "" } as PlacedMapNode;
    });
    const routed = placeLabels(routeChains(ln, chains), placed);
    // 外框：节点 + 短句底框 + 同层弧
    const xs = [...placed.flatMap((n) => [n.x, n.x + n.w]), ...routed.flatMap((e) => (e.labelBox ? [e.labelBox.x, e.labelBox.x + e.labelBox.w] : []))];
    const ys = [...placed.flatMap((n) => [n.y, n.y + n.h]), ...routed.flatMap((e) => (e.labelBox ? [e.labelBox.y, e.labelBox.y + e.labelBox.h] : []))];
    const [minX, minY] = [Math.min(...xs), Math.min(0, ...ys)];
    const types = ids.filter((id) => byId.get(id)!.kind === "type");
    const core = [...types].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || ln.get(a)!.layer - ln.get(b)!.layer || byName(a, b))[0];
    const id = `b:${core}`;
    return {
      id,
      kind: "graph" as const,
      title: byId.get(core)!.label,
      core,
      typeCount: types.length,
      metricCount: metricsOf(types),
      x: 0,
      y: 0,
      w: Math.ceil(Math.max(...xs) - minX),
      h: Math.ceil(Math.max(...ys) - minY),
      nodes: placed.map((n) => ({ ...n, x: r1(n.x - minX), y: r1(n.y - minY), block: id })),
      edges: routed.map(({ gap: _g, ...e }) => ({ ...e, path: shiftPath(e.path, -minX, -minY), labelX: r1(e.labelX - minX), labelY: r1(e.labelY - minY), ...(e.labelBox ? { labelBox: { ...e.labelBox, x: r1(e.labelBox.x - minX), y: r1(e.labelBox.y - minY) } } : {}) })),
    };
  });
  if (orphans.length) {
    const cells = orphans.length + (opts.ask ? 1 : 0);
    const cols = Math.min(3, Math.ceil(cells / 3));
    const cell = (i: number) => ({ x: (i % cols) * (cardW + ORPHAN_GAP), y: ORPHAN_HEAD + Math.floor(i / cols) * (TYPE_H + ORPHAN_GAP), w: cardW, h: TYPE_H });
    const rows = Math.ceil(cells / cols);
    blocks.push({
      id: "orphans",
      kind: "orphans",
      title: t("还没有关系"),
      core: orphans[0],
      typeCount: orphans.length,
      metricCount: metricsOf(orphans),
      x: 0,
      y: 0,
      w: cols * cardW + (cols - 1) * ORPHAN_GAP,
      h: ORPHAN_HEAD + rows * TYPE_H + (rows - 1) * ORPHAN_GAP,
      ...(opts.ask ? { ask: cell(orphans.length) } : {}),
      nodes: orphans.map((id, i) => ({ ...byId.get(id)!, ...cell(i), layer: 0, block: "orphans" })),
      edges: [],
    });
  }
  return blocks;
}

/** 按宽度一行行打包（shelf）：每行顶对齐，放不下就换行；只平移整块 */
export function packBlocks(blocks: MapBlock[], width: number): MapLayout {
  if (!blocks.length) return { width: 0, height: 0, blocks: [], nodes: [], edges: [] };
  let x = PAD;
  let y = PAD;
  let rowH = 0;
  let maxX = 0;
  const out: MapLayout = { width: 0, height: 0, blocks: [], nodes: [], edges: [] };
  for (const b of blocks) {
    if (x > PAD && x + b.w > width - PAD) {
      x = PAD;
      y += rowH + BLOCK_GAP_Y;
      rowH = 0;
    }
    const { nodes, edges, ...rest } = b;
    out.blocks.push({ ...rest, x, y, ...(b.ask ? { ask: { ...b.ask, x: b.ask.x + x, y: b.ask.y + y } } : {}) });
    for (const n of nodes) out.nodes.push({ ...n, x: n.x + x, y: n.y + y });
    for (const e of edges)
      out.edges.push({ ...e, path: shiftPath(e.path, x, y), labelX: e.labelX + x, labelY: e.labelY + y, ...(e.labelBox ? { labelBox: { ...e.labelBox, x: e.labelBox.x + x, y: e.labelBox.y + y } } : {}) });
    maxX = Math.max(maxX, x + b.w);
    rowH = Math.max(rowH, b.h);
    x += b.w + BLOCK_GAP_X;
  }
  out.width = Math.ceil(maxX + PAD);
  out.height = Math.ceil(y + rowH + PAD);
  return out;
}

/** 分层 + 打包（width：画布宽，按它换行） */
export function mapLayout(nodes: MapNode[], edges: MapEdge[], opts: { width?: number; ask?: boolean } = {}): MapLayout {
  return packBlocks(mapBlocks(nodes, edges, { ask: opts.ask }), opts.width ?? 1200);
}

/** 打开时的缩放：在 1、0.95 … 0.75 里挑最大的、让整张图（按 宽 ÷ 缩放 打包）放进画布宽与最高高度的；都放不下就 0.75（往下滚着看） */
export const FIT_STEPS = [1, 0.95, 0.9, 0.85, 0.8, 0.75];
export function fitPack(blocks: MapBlock[], boxW: number, maxH: number): { scale: number; layout: MapLayout } {
  if (!blocks.length || !boxW) return { scale: 1, layout: packBlocks(blocks, boxW || 1200) };
  for (const s of FIT_STEPS) {
    const layout = packBlocks(blocks, boxW / s);
    if (layout.width * s <= boxW + 0.5 && layout.height * s <= maxH) return { scale: s, layout };
  }
  const s = FIT_STEPS.at(-1)!;
  const layout = packBlocks(blocks, boxW / s);
  // 单块比画布还宽：再缩到放得下宽度（不小于缩放下限由界面管）
  return { scale: Math.max(0.6, Math.min(s, boxW / layout.width)), layout };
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
