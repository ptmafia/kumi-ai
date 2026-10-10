// 关系图布局（计划 M1-10）：确定（与输入顺序无关）、节点不重叠、分层方向、环与自环、孤立节点、缩放适配。
import test from "node:test";
import assert from "node:assert/strict";
import { edgeLabelBox, fitView, graphLayout, overlaps, zoomAt, type GraphEdge, type GraphNode } from "../src/features/ontology/graphLayout.ts";

const N = (id: string, label = id, dashed = false): GraphNode => ({
  id,
  label,
  ...(dashed ? { dashed } : {}),
});
const E = (id: string, from: string, to: string): GraphEdge => ({
  id,
  from,
  to,
  label: id,
});

const DTC_NODES = ["ad_account", "campaign", "ad_spend_daily", "order", "customer", "shop", "session_daily", "marketing_initiative"].map((x) => N(x, x === "marketing_initiative" ? "营销活动" : x));
const DTC_EDGES = [E("initiative_campaigns", "marketing_initiative", "campaign"), E("spend_campaign", "ad_spend_daily", "campaign"), E("order_customer", "order", "customer")];

const noOverlap = (nodes: ReturnType<typeof graphLayout>["nodes"]) => {
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) assert.ok(!overlaps(nodes[i], nodes[j]), `${nodes[i].id} 与 ${nodes[j].id} 重叠`);
};

test("布局确定：同一份输入、打乱顺序，结果相同", () => {
  const a = graphLayout(DTC_NODES, DTC_EDGES);
  const b = graphLayout([...DTC_NODES].reverse(), [...DTC_EDGES].reverse());
  assert.deepEqual(a, b);
  assert.equal(a.nodes.length, 8);
  assert.equal(a.edges.length, 3);
});

test("节点不重叠；边从左往右：起点在终点左边一层；孤立类型放最后一列", () => {
  const l = graphLayout(DTC_NODES, DTC_EDGES);
  noOverlap(l.nodes);
  const at = (id: string) => l.nodes.find((n) => n.id === id)!;
  assert.ok(at("marketing_initiative").layer < at("campaign").layer);
  assert.ok(at("ad_spend_daily").layer < at("campaign").layer);
  assert.ok(at("order").x < at("customer").x);
  const last = Math.max(...l.nodes.map((n) => n.layer));
  for (const id of ["ad_account", "shop", "session_daily"]) assert.equal(at(id).layer, last);
  for (const n of l.nodes) {
    assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= l.width && n.y + n.h <= l.height, `${n.id} 在画布里`);
  }
});

test("环、自环、同一对节点的多条边：不报错、不重叠，路径都在画布里", () => {
  const nodes = [N("a"), N("b"), N("c", "C", true)];
  const edges = [E("ab", "a", "b"), E("ba", "b", "a"), E("bc", "b", "c"), E("ca", "c", "a"), E("aa", "a", "a"), E("ab2", "a", "b")];
  const l = graphLayout(nodes, edges);
  noOverlap(l.nodes);
  assert.equal(l.edges.length, 6);
  assert.equal(l.nodes.find((n) => n.id === "c")!.dashed, true);
  for (const e of l.edges) {
    assert.match(e.path, /^M [\d.-]+ [\d.-]+ C/);
    const nums = e.path
      .split(" ")
      .filter((x) => x !== "M" && x !== "C")
      .map(Number);
    for (let i = 1; i < nums.length; i += 2) assert.ok(nums[i] >= 0 && nums[i] <= l.height, `${e.id} 的 y 在画布里`);
    assert.ok(e.labelY >= 0);
  }
  const ab = l.edges.find((e) => e.id === "ab")!;
  const ab2 = l.edges.find((e) => e.id === "ab2")!;
  assert.notEqual(ab.labelY, ab2.labelY, "同一对节点的两条边错开");
});

test("指向不存在节点的边忽略；空图", () => {
  assert.deepEqual(graphLayout([], []), {
    width: 0,
    height: 0,
    nodes: [],
    edges: [],
  });
  assert.equal(graphLayout([N("a")], [E("x", "a", "zzz")]).edges.length, 0);
});

test("缩放：适配容器不放大；以指针为中心缩放并限制范围", () => {
  assert.deepEqual(fitView({ width: 400, height: 200 }, { width: 800, height: 400 }), { scale: 1, x: 200, y: 100 });
  const v = fitView({ width: 1600, height: 400 }, { width: 800, height: 400 });
  assert.equal(v.scale, 0.5);
  const z = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 100, 100);
  assert.deepEqual(z, { scale: 2, x: -100, y: -100 });
  assert.equal(zoomAt({ scale: 2.4, x: 0, y: 0 }, 2, 0, 0).scale, 2.5);
  assert.equal(zoomAt({ scale: 0.31, x: 0, y: 0 }, 0.5, 0, 0).scale, 0.3);
});

test("边的文字标签有同底色的底框：以标签点为中心，宽度按字数估算、中文更宽，框把文字整个盖住", () => {
  const a = edgeLabelBox("包含 · 一对多", 300, 200);
  assert.ok(a.x < 300 && a.x + a.w > 300, "水平居中在标签点上");
  assert.equal(a.cy, a.y + a.h / 2);
  assert.ok(a.h >= 16, "至少一行 micro 字高");
  const wide = edgeLabelBox("包含包含包含", 0, 0);
  const narrow = edgeLabelBox("abcabc", 0, 0);
  assert.ok(wide.w > narrow.w, "中文比同字数的英文宽");
  // 11px 的中文每字 11px，左右各留一点边
  assert.ok(wide.w >= 6 * 11 + 8);
  // 底框在标签点上方（文字在曲线上方一点），但仍盖住标签点附近的连线
  assert.ok(a.y < 200 && a.y + a.h >= 196);
});
