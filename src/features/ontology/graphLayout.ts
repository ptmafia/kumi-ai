/**
 * 关系图的自动布局（计划 M1-10）：分层（从左到右）、不引第三方库。纯函数，node 测试直接加载。
 * 1. 去环：按名字排好序做 DFS，回边反过来算层（布局用，画的时候箭头方向不变）；
 * 2. 分层：最长路径（每个节点在它所有前驱的右边一层）；没有任何关系的类型单独放最后一列；
 * 3. 层内排序：重心法上下各扫两遍，平手按名字，结果与输入顺序无关；
 * 4. 坐标：每列宽取列里最宽的节点，列内纵向等距、整体垂直居中；
 * 5. 边：从起点右侧到终点左侧的三次贝塞尔；同层或往回的边绕成弧；自己连自己画成顶上的小环；同一对节点的多条边错开。
 */

export type GraphNode = {
  id: string;
  label: string;
  sub?: string;
  dashed?: boolean;
};
export type GraphEdge = {
  id: string;
  from: string;
  to: string;
  /** 关系名（用户写的） */ label: string;
  /** 基数等界面文案，接在关系名后面 */ note?: string;
  dashed?: boolean;
};
export type PlacedNode = GraphNode & {
  x: number;
  y: number;
  w: number;
  h: number;
  layer: number;
};
export type PlacedEdge = GraphEdge & {
  path: string;
  labelX: number;
  labelY: number;
};
export type GraphLayout = {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
};

export const NODE_H = 52;
const GAP_X = 120;
const GAP_Y = 32;
const PAD = 24;
const MIN_W = 120;
const MAX_W = 200;

/** 估算文字宽度（px，界面字号 13）：中日文字按全宽，其余按半宽 */
export function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[⺀-鿿가-힯＀-￯]/.test(ch) ? 13 : 7.2;
  return Math.ceil(w);
}

/**
 * 边的文字标签的底框（和画布同色）：画在所有连线之上，连线从框后面穿过，文字不会被压住。
 * 标签字号是 micro（11px，按 textWidth 的 13px 估算等比缩小），框在标签点正上方（文字在曲线上方一点），左右各留 4px。
 */
export function edgeLabelBox(text: string, labelX: number, labelY: number): { x: number; y: number; w: number; h: number; cy: number } {
  const w = Math.ceil((textWidth(text) * 11) / 13) + 8;
  const h = 16;
  const y = labelY - h;
  return { x: Math.round(labelX - w / 2), y, w, h, cy: y + h / 2 };
}

export const nodeWidth = (n: Pick<GraphNode, "label" | "sub">) => Math.max(MIN_W, Math.min(MAX_W, Math.max(textWidth(n.label), textWidth(n.sub ?? "") * 0.85) + 28));

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function graphLayout(nodesIn: GraphNode[], edgesIn: GraphEdge[]): GraphLayout {
  const nodes = [...nodesIn].sort(byId);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = [...edgesIn].filter((e) => ids.has(e.from) && ids.has(e.to)).sort(byId);
  if (!nodes.length) return { width: 0, height: 0, nodes: [], edges: [] };

  // 1. 去环（DFS，按名字顺序）
  const out = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) if (e.from !== e.to) out.get(e.from)!.push(e.to);
  for (const list of out.values()) list.sort();
  const state = new Map<string, 1 | 2>();
  const dag = new Map<string, Set<string>>(nodes.map((n) => [n.id, new Set()]));
  const visit = (id: string) => {
    state.set(id, 1);
    for (const to of out.get(id)!) {
      const s = state.get(to);
      if (s === 1)
        dag.get(to)!.add(id); // 回边：反过来
      else {
        dag.get(id)!.add(to);
        if (!s) visit(to);
      }
    }
    state.set(id, 2);
  };
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);

  // 2. 分层：最长路径
  const preds = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const [from, tos] of dag) for (const to of tos) preds.get(to)!.push(from);
  const layer = new Map<string, number>();
  const layerOf = (id: string, seen = new Set<string>()): number => {
    const hit = layer.get(id);
    if (hit !== undefined) return hit;
    if (seen.has(id)) return 0;
    seen.add(id);
    const l = Math.max(-1, ...preds.get(id)!.map((p) => layerOf(p, seen))) + 1;
    layer.set(id, l);
    return l;
  };
  const connected = new Set(edges.flatMap((e) => (e.from === e.to ? [] : [e.from, e.to])));
  for (const n of nodes) if (connected.has(n.id)) layerOf(n.id);
  const maxLayer = Math.max(-1, ...[...layer.values()]);
  // 孤立的类型（或只有自环的）放最后一列
  for (const n of nodes) if (!connected.has(n.id)) layer.set(n.id, maxLayer + 1);
  const layerCount = Math.max(...layer.values()) + 1;
  const columns: string[][] = Array.from({ length: layerCount }, () => []);
  for (const n of nodes) columns[layer.get(n.id)!].push(n.id);

  // 3. 层内排序：重心法
  const undirected = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges)
    if (e.from !== e.to) {
      undirected.get(e.from)!.push(e.to);
      undirected.get(e.to)!.push(e.from);
    }
  const pos = new Map<string, number>();
  const index = () => columns.forEach((c) => c.forEach((id, i) => pos.set(id, i)));
  index();
  const sweep = (from: number, to: number, step: number) => {
    for (let l = from; l !== to; l += step) {
      const ref = l - step;
      const col = columns[l];
      const bary = new Map<string, number>();
      for (const id of col) {
        const nb = undirected.get(id)!.filter((x) => layer.get(x) === ref);
        bary.set(id, nb.length ? nb.reduce((s, x) => s + pos.get(x)!, 0) / nb.length : pos.get(id)!);
      }
      col.sort((a, b) => bary.get(a)! - bary.get(b)! || (a < b ? -1 : a > b ? 1 : 0));
      col.forEach((id, i) => pos.set(id, i));
    }
  };
  for (let i = 0; i < 2; i++) {
    sweep(1, layerCount, 1);
    sweep(layerCount - 2, -1, -1);
  }

  // 4. 坐标
  const nodeOf = new Map(nodes.map((n) => [n.id, n]));
  const colW = columns.map((c) => Math.max(MIN_W, ...c.map((id) => nodeWidth(nodeOf.get(id)!))));
  const colH = columns.map((c) => c.length * NODE_H + Math.max(0, c.length - 1) * GAP_Y);
  const innerH = Math.max(...colH);
  const placed = new Map<string, PlacedNode>();
  let x = PAD;
  columns.forEach((c, l) => {
    const top = PAD + (innerH - colH[l]) / 2;
    c.forEach((id, i) => {
      const n = nodeOf.get(id)!;
      const w = nodeWidth(n);
      placed.set(id, {
        ...n,
        layer: l,
        w,
        h: NODE_H,
        x: Math.round(x + (colW[l] - w) / 2),
        y: Math.round(top + i * (NODE_H + GAP_Y)),
      });
    });
    x += colW[l] + GAP_X;
  });
  const width = Math.round(x - GAP_X + PAD);
  let height = Math.round(innerH + PAD * 2);

  // 5. 边
  const pairCount = new Map<string, number>();
  const placedEdges: PlacedEdge[] = edges.map((e) => {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    const pair = [e.from, e.to].sort().join("\n");
    const k = pairCount.get(pair) ?? 0;
    pairCount.set(pair, k + 1);
    const shift = k * 18;
    if (e.from === e.to) {
      const cx = a.x + a.w / 2;
      const r = 18 + shift;
      return {
        ...e,
        path: `M ${cx - 14} ${a.y} C ${cx - 30} ${a.y - r * 2} ${cx + 30} ${a.y - r * 2} ${cx + 14} ${a.y}`,
        labelX: cx,
        labelY: a.y - r * 1.6,
      };
    }
    if (b.layer > a.layer) {
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const dx = (x2 - x1) / 2;
      return {
        ...e,
        path: `M ${x1} ${y1} C ${x1 + dx} ${y1 + shift} ${x2 - dx} ${y2 + shift} ${x2} ${y2}`,
        labelX: Math.round((x1 + x2) / 2),
        labelY: Math.round((y1 + y2) / 2 + shift),
      };
    }
    if (b.layer < a.layer) {
      // 往回的边：从起点左侧绕到终点右侧
      const x1 = a.x;
      const y1 = a.y + a.h / 2;
      const x2 = b.x + b.w;
      const y2 = b.y + b.h / 2;
      const dx = (x1 - x2) / 2;
      return {
        ...e,
        path: `M ${x1} ${y1} C ${x1 - dx} ${y1 - 40 - shift} ${x2 + dx} ${y2 - 40 - shift} ${x2} ${y2}`,
        labelX: Math.round((x1 + x2) / 2),
        labelY: Math.round((y1 + y2) / 2 - 30 - shift),
      };
    }
    // 同一列：从右侧绕一个弧
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x + b.w;
    const y2 = b.y + b.h / 2;
    const bulge = 56 + shift;
    return {
      ...e,
      path: `M ${x1} ${y1} C ${x1 + bulge} ${y1} ${x2 + bulge} ${y2} ${x2} ${y2}`,
      labelX: Math.round(Math.max(x1, x2) + bulge * 0.75),
      labelY: Math.round((y1 + y2) / 2),
    };
  });
  // 自环与往回的边可能伸到上边界外：整体下移
  const minY = Math.min(0, ...placedEdges.map((e) => e.labelY - 16));
  if (minY < 0) {
    const dy = Math.ceil(-minY);
    for (const n of placed.values()) n.y += dy;
    for (const e of placedEdges) {
      e.labelY += dy;
      e.path = shiftPath(e.path, dy);
    }
    height += dy;
  }
  const maxX = Math.max(width, ...placedEdges.map((e) => e.labelX + 60));
  return {
    width: Math.round(maxX),
    height,
    nodes: nodes.map((n) => placed.get(n.id)!),
    edges: placedEdges,
  };
}

/** 路径整体下移 dy（只有 M / C 和数字） */
function shiftPath(path: string, dy: number): string {
  const parts = path.split(" ");
  let isY = false;
  return parts
    .map((p) => {
      if (p === "M" || p === "C") {
        isY = false;
        return p;
      }
      const v = Number(p);
      const r = isY ? String(v + dy) : p;
      isY = !isY;
      return r;
    })
    .join(" ");
}

/** 两个节点矩形是否重叠（测试与自查用） */
export const overlaps = (a: Pick<PlacedNode, "x" | "y" | "w" | "h">, b: Pick<PlacedNode, "x" | "y" | "w" | "h">) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 把整张图缩放到容器里（不放大超过 1） */
export function fitView(layout: Pick<GraphLayout, "width" | "height">, box: { width: number; height: number }): { scale: number; x: number; y: number } {
  if (!layout.width || !layout.height || !box.width || !box.height) return { scale: 1, x: 0, y: 0 };
  const scale = Math.min(1, box.width / layout.width, box.height / layout.height);
  return {
    scale,
    x: Math.round((box.width - layout.width * scale) / 2),
    y: Math.round((box.height - layout.height * scale) / 2),
  };
}

/** 以 (cx, cy) 为中心缩放，限制在 0.3–2.5 */
export function zoomAt(view: { scale: number; x: number; y: number }, factor: number, cx: number, cy: number): { scale: number; x: number; y: number } {
  const scale = Math.max(0.3, Math.min(2.5, view.scale * factor));
  const k = scale / view.scale;
  return {
    scale,
    x: Math.round(cx - (cx - view.x) * k),
    y: Math.round(cy - (cy - view.y) * k),
  };
}
