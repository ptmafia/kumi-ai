// 关系图（调研 docs/research/2026-10-11-ontology-map-viz.md）：按关系布局——连通块分层（「一」在上、「多」在下）、
// 块按画布宽度从左到右换行、孤立的类型进「还没有关系」区；只用到一个类型的指标收进卡片，用到多个类型的才是胶囊；
// 关系线从「一」指向「多」、短句顺着箭头读；搜索、两跳邻居、大图阈值；布局确定、不重叠。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { OntologyDef } from "../shared/ontology/types.ts";
import { PERF, perfBudget, median, timeRunsSync } from "./helpers/load.ts";
import { edgeLabelBox, fitView, overlaps, zoomAt } from "../src/features/ontology/graphLayout.ts";
import {
  placeLabels,
  ROW_MAX,
  WRAP_W,
  BIG_MAP_TYPES,
  CROSS_FOLD,
  fitPack,
  isBigMap,
  mapBlocks,
  mapData,
  mapFocus,
  mapLayout,
  metricNodeId,
  neighborhood,
  packBlocks,
  searchMap,
  visibleMap,
  type MapEdge,
  type MapLayout,
  type MapNode,
} from "../src/features/ontology/mapModel.ts";
import { largeDef, mediumDef, scratchDef } from "./fixtures/ontology/map-fixtures.ts";

const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8")) as OntologyDef;
const of = (def: OntologyDef) => mapData({ layer: "core", slug: "core", def, core: null, typeTitle: (n) => n });
const data = () => of(dtc);
const type = (n: string): MapNode => ({ id: n, kind: "type", label: n.toUpperCase(), group: "team" });
const link = (from: string, to: string, label = "有多个"): MapEdge => ({ id: `${from}>${to}`, kind: "link", from, to, label, title: `${from} ${to}` });
const at = (l: MapLayout, id: string) => l.nodes.find((n) => n.id === id)!;
const center = (n: { x: number; w: number }) => n.x + n.w / 2;

/** 节点之间、节点与关系标签之间都不重叠；节点在自己的块里 */
function assertClean(l: MapLayout, what: string) {
  for (let i = 0; i < l.nodes.length; i++) for (let j = i + 1; j < l.nodes.length; j++) assert.ok(!overlaps(l.nodes[i], l.nodes[j]), `${what}：${l.nodes[i].id} 与 ${l.nodes[j].id} 重叠`);
  // 短句：放得下才画（放不下的不画，线还在）；画了的不压卡片、不互相压
  const labeled = l.edges.filter((x) => x.labelBox);
  for (const e of labeled) for (const n of l.nodes) assert.ok(!overlaps(e.labelBox!, n), `${what}：关系「${e.label}」(${e.id}) 的标签压住了 ${n.id}`);
  for (let i = 0; i < labeled.length; i++) for (let j = i + 1; j < labeled.length; j++) assert.ok(!overlaps(labeled[i].labelBox!, labeled[j].labelBox!), `${what}：「${labeled[i].id}」与「${labeled[j].id}」的标签重叠`);
  for (const b of l.blocks) for (const c of l.blocks) if (b !== c) assert.ok(!overlaps(b, c), `${what}：块 ${b.id} 与 ${c.id} 重叠`);
  for (const n of l.nodes) {
    const b = l.blocks.find((x) => x.id === n.block)!;
    assert.ok(n.x >= b.x - 0.5 && n.x + n.w <= b.x + b.w + 0.5 && n.y >= b.y - 0.5 && n.y + n.h <= b.y + b.h + 0.5, `${what}：${n.id} 出了自己的块`);
  }
}

test("地图的数据：只用到一个类型的指标收进类型卡片，用到多个类型的才是胶囊节点，连到它用到的类型", () => {
  const d = data();
  assert.equal(d.nodes.filter((n) => n.kind === "type").length, 8);
  assert.deepEqual(
    d.nodes.filter((n) => n.kind === "metric").map((n) => n.id),
    [metricNodeId("roas")],
    "只有自有口径 ROAS（订单 + 每日广告花费）是胶囊",
  );
  const spend = d.nodes.find((n) => n.id === "ad_spend_daily")!;
  assert.deepEqual(
    spend.metrics!.map((m) => m.name),
    ["spend", "platform_conversion_value", "platform_roas"],
  );
  assert.equal(spend.metrics![2].formula, "ROAS（平台口径） = 转化价值（平台自报） ÷ 花费", "一句话公式");
  assert.deepEqual(
    d.edges.filter((e) => e.kind === "uses").map((e) => [e.from, e.to]),
    [
      ["order", metricNodeId("roas")],
      ["ad_spend_daily", metricNodeId("roas")],
    ],
    "跨类型指标的线从类型连到胶囊（胶囊在类型下面）",
  );
  assert.equal(d.metrics.length, 9, "全部指标（侧栏、搜索用）");
  assert.equal(d.nodes.find((n) => n.id === "campaign")!.platforms!.join(" · "), "Meta · Google Ads");
  const scratch = of(scratchDef());
  assert.equal(scratch.nodes.length, 7, "从零搭建的 21 个指标都收进卡片");
  assert.equal(scratch.nodes.find((n) => n.id === "collab")!.metrics!.length, 5);
  assert.equal(scratch.metrics.length, 21);
});

test("关系线从「一」指向「多」，线上的短句顺着箭头读；完整句子仍按定义的方向写", () => {
  const d = data();
  const e = (id: string) => d.edges.find((x) => x.id === id)!;
  // 一对多：方向不变
  assert.deepEqual([e("initiative_campaigns").from, e("initiative_campaigns").to, e("initiative_campaigns").label], ["marketing_initiative", "campaign", "包含多个"]);
  // 多对一（每日花费属于广告活动）：反过来，从广告活动指向每日花费，用反向的说法「有多个」
  assert.deepEqual([e("spend_campaign").from, e("spend_campaign").to, e("spend_campaign").label], ["campaign", "ad_spend_daily", "有多个"]);
  assert.equal(e("spend_campaign").title, "每条每日广告花费属于一个广告活动");
  assert.deepEqual([e("order_customer").from, e("order_customer").to, e("order_customer").label], ["customer", "order", "下了多个"]);
  // 多对多：没有方向，两头都画箭头
  const m2m = of({ ...dtc, links: [{ name: "x", from: "order", to: "shop", title: "关联", inverseTitle: "关联", cardinality: "many_to_many", basis: "manual" }] }).edges.find((x) => x.id === "x")!;
  assert.equal(m2m.twoWay, true);
});

test("按关系布局：从零搭建的 7 个类型排成 4 块铺成一行，「一」在上、「多」在下，孤立的社群在最右边的「还没有关系」区", () => {
  const d = of(scratchDef());
  const l = mapLayout(d.nodes, d.edges, { width: 1100, ask: true });
  assert.equal(l.blocks.length, 4);
  assert.deepEqual(
    l.blocks.map((b) => b.kind),
    ["graph", "graph", "graph", "orphans"],
  );
  assert.equal(new Set(l.blocks.map((b) => b.y)).size, 1, "一行放得下");
  const orphans = l.blocks.at(-1)!;
  assert.ok(
    l.blocks.every((b) => b === orphans || b.x < orphans.x),
    "「还没有关系」在最右",
  );
  assert.equal(at(l, "community").block, orphans.id);
  assert.ok(orphans.ask, "区里有「+ 让助手补关系」");
  assert.ok(!overlaps(orphans.ask!, at(l, "community")));
  assert.ok(at(l, "kol").y < at(l, "collab").y, "达人（一）在合作（多）上面");
  assert.ok(at(l, "lead").y < at(l, "opportunity").y);
  assert.ok(at(l, "store").y < at(l, "store_event").y);
  assert.ok(l.width <= 1100);
  assert.ok(l.height < 400, `不是竖条：高 ${l.height}`);
  assertClean(l, "从零搭建");
  // 不给 ask 就不留占位卡
  assert.equal(mapLayout(d.nodes, d.edges, { width: 1100 }).blocks.at(-1)!.ask, undefined);
});

test("块按画布宽度换行：窄了就往下排，竖向变长、横向不超出（单块比画布还宽的除外）", () => {
  const d = of(scratchDef());
  const wide = mapLayout(d.nodes, d.edges, { width: 1100 });
  const narrow = mapLayout(d.nodes, d.edges, { width: 520 });
  assert.ok(new Set(narrow.blocks.map((b) => b.y)).size > 1, "换行了");
  assert.ok(narrow.width <= 520);
  assert.ok(narrow.height > wide.height);
  assertClean(narrow, "窄");
  // 块内布局不变：只是整块平移
  const rel = (l: MapLayout, id: string) => {
    const n = at(l, id);
    const b = l.blocks.find((x) => x.id === n.block)!;
    return [n.x - b.x, n.y - b.y];
  };
  assert.deepEqual(rel(wide, "collab"), rel(narrow, "collab"));
  // packBlocks 只重新打包
  const blocks = mapBlocks(d.nodes, d.edges);
  assert.deepEqual(packBlocks(blocks, 520), narrow);
});

test("布局确定：打乱输入顺序结果相同；块按类型数从多到少、再按名字", () => {
  for (const def of [dtc, scratchDef(), mediumDef()]) {
    const d = of(def);
    const a = mapLayout(d.nodes, d.edges, { width: 1000, ask: true });
    const b = mapLayout([...d.nodes].reverse(), [...d.edges].reverse(), { width: 1000, ask: true });
    assert.deepEqual(a, b);
  }
  const m = of(mediumDef());
  const l = mapLayout(m.nodes, m.edges, { width: 1000 });
  const sizes = l.blocks.filter((b) => b.kind === "graph").map((b) => b.typeCount);
  assert.deepEqual(sizes, [...sizes].sort((x, y) => y - x));
});

test("分层：链按层往下；只有「多」端的源头贴着它的下一层；环不卡死", () => {
  const nodes = ["a", "b", "c", "x"].map(type);
  const l = mapLayout(nodes, [link("a", "b"), link("b", "c"), link("x", "c")], { width: 2000 });
  assert.ok(at(l, "a").y < at(l, "b").y && at(l, "b").y < at(l, "c").y);
  assert.equal(at(l, "x").y, at(l, "b").y, "x 只连 c：放在 c 的上一层，不留在最顶上");
  // 跨层的线：经过中间层的空位，不穿过中间的节点
  const skip = mapLayout(["a", "b", "c", "d"].map(type), [link("a", "b"), link("b", "c"), link("a", "c"), link("a", "d")], { width: 2000 });
  assertClean(skip, "跨层");
  const cyc = mapLayout(["a", "b", "c"].map(type), [link("a", "b"), link("b", "c"), link("c", "a")], { width: 2000 });
  assert.equal(cyc.nodes.length, 3);
  assert.equal(new Set(cyc.nodes.map((n) => n.y)).size, 3, "环按名字断开一条，仍然分层");
  assert.equal(cyc.edges.find((e) => e.id === "c>a")!.arrow, "start", "被断开的那条箭头画在起点那头");
});

test("重心排序减少交叉：a→d、b→c 时 d 排在 c 前面；独立的一对父子上下对齐", () => {
  const l = mapLayout(["a", "b", "c", "d"].map(type), [link("a", "d"), link("b", "c"), link("a", "b", "x")], { width: 2000 });
  assert.ok(at(l, "d").y !== at(l, "c").y || center(at(l, "d")) <= center(at(l, "c")));
  const two = mapLayout(["p", "q", "c", "d"].map(type), [link("p", "d"), link("q", "c")], { width: 2000 });
  assert.equal(center(at(two, "p")), center(at(two, "d")));
});

test("跨类型指标的胶囊在它用到的类型下面；超过 6 个时默认收起（visibleMap）", () => {
  const d = data();
  const l = mapLayout(d.nodes, d.edges, { width: 1000 });
  const roas = at(l, metricNodeId("roas"));
  assert.ok(roas.y > at(l, "order").y + at(l, "order").h && roas.y > at(l, "ad_spend_daily").y + at(l, "ad_spend_daily").h);
  assert.equal(roas.block, at(l, "order").block, "胶囊把它连的两块接成一块");
  assertClean(l, "营销模板");
  const uses = l.edges.filter((e) => e.kind === "uses");
  assert.equal(uses.length, 2);
  assert.ok(uses.every((e) => e.arrow === "none"));
  const big = of(largeDef());
  const crossN = big.nodes.filter((n) => n.kind === "metric").length;
  assert.ok(crossN > CROSS_FOLD);
  const folded = visibleMap(big, { cross: false });
  assert.equal(folded.nodes.filter((n) => n.kind === "metric").length, 0);
  assert.equal(folded.edges.filter((e) => e.kind === "uses").length, 0);
  assert.equal(visibleMap(big, { cross: true }).nodes.length, big.nodes.length);
  assert.equal(visibleMap(d, { cross: false }).nodes.length, d.nodes.length, "不超过 6 个时一直画");
});

test("关系的线：从上面类型的底边出发、到下面类型的顶边，标签在两层之间", () => {
  const d = data();
  const l = mapLayout(d.nodes, d.edges, { width: 1000 });
  const e = l.edges.find((x) => x.id === "initiative_campaigns")!;
  const a = at(l, "marketing_initiative");
  const b = at(l, "campaign");
  const nums = e.path.match(/-?\d+(\.\d+)?/g)!.map(Number);
  assert.equal(nums[1], a.y + a.h, "起点在上面类型的底边");
  assert.equal(nums.at(-1), b.y, "终点在下面类型的顶边");
  assert.equal(e.arrow, "end");
  assert.ok(e.labelY > a.y + a.h && e.labelY < b.y);
});

test("指向 / 点选：类型亮它、相连的类型与关系、用到它的跨类型指标；没选就不亮", () => {
  const d = data();
  assert.equal(mapFocus(d.edges, null), null);
  const r = mapFocus(d.edges, metricNodeId("roas"))!;
  assert.deepEqual([...r.nodes].sort(), [metricNodeId("roas"), "ad_spend_daily", "order"].sort());
  const o = mapFocus(d.edges, "order")!;
  for (const id of ["order", "customer", metricNodeId("roas")]) assert.ok(o.nodes.has(id), `${id} 应该亮`);
  assert.ok(!o.nodes.has("ad_spend_daily"));
});

test("两跳邻居：选中一个类型时只画它两跳以内的", () => {
  const edges = [link("a", "b"), link("b", "c"), link("c", "d"), link("e", "a")];
  assert.deepEqual([...neighborhood(edges, "a")].sort(), ["a", "b", "c", "e"]);
  assert.deepEqual([...neighborhood(edges, "a", 1)].sort(), ["a", "b", "e"]);
});

test("搜索：类型和指标都能搜；命中指标时选中它所在的类型；大小写不敏感，完全一致的在前", () => {
  const d = of(scratchDef());
  const hits = searchMap(d, "合作");
  assert.deepEqual(hits[0], { kind: "type", node: "collab", label: "合作" });
  assert.ok(hits.some((h) => h.kind === "metric" && h.label === "合作费用合计" && h.node === "collab" && h.metric === "collab_k0"));
  assert.deepEqual(searchMap(d, "  "), []);
  const t = data();
  const roas = searchMap(t, "roas");
  assert.equal(roas[0].label, "ROAS", "完全一致的在前");
  assert.equal(roas[0].node, metricNodeId("roas"), "跨类型指标选中胶囊");
  assert.equal(roas.find((h) => h.metric === "platform_roas")!.node, "ad_spend_daily");
  assert.ok(searchMap(of(largeDef()), "广告").length <= 8);
});

test("大图：40 个类型起打开时先看连通块概览；块名是最关键的类型（关系最多）", () => {
  assert.equal(BIG_MAP_TYPES, 40);
  const n = (k: number) => Array.from({ length: k }, (_, i) => type(`t${i}`));
  assert.equal(isBigMap(n(39)), false);
  assert.equal(isBigMap(n(40)), true);
  const d = of(largeDef());
  assert.equal(d.nodes.filter((x) => x.kind === "type").length, 100);
  assert.equal(d.edges.filter((x) => x.kind === "link").length, 150);
  assert.equal(d.metrics.length, 300);
  const v = visibleMap(d, { cross: false });
  const blocks = mapBlocks(v.nodes, v.edges);
  assert.equal(blocks.length, 9, "8 个连通块 + 还没有关系");
  assert.equal(blocks.reduce((s, b) => s + b.typeCount, 0), 100);
  assert.equal(blocks.reduce((s, b) => s + b.metricCount, 0), 300, "每个指标算在一块里（跨类型的算在它的类型所在的块）");
  for (const b of blocks.filter((x) => x.kind === "graph")) {
    const deg = (id: string) => v.edges.filter((e) => e.kind === "link" && (e.from === id || e.to === id)).length;
    const best = Math.max(...b.nodes.map((x) => deg(x.id)));
    assert.equal(deg(b.nodes.find((x) => x.id === b.core)!.id), best, `${b.title} 是块里关系最多的`);
  }
});

// 150ms 是空闲机器上的预算（实测约 15ms）：PERF=1 时严格断言；平时放宽 10 倍、取 5 次中位数。
// 理由：满载时同步计算被调度拖慢 10 倍以上（实测 182ms 误报）；这条要抓的是布局算法退化成平方 / 立方级（100 个类型时是秒级），放宽后照样拦得住
test("性能：100 个类型、300 个指标、150 条关系，数据 + 布局 + 打包在 150ms 以内；中型 45 个类型不重叠", () => {
  const def = largeDef();
  let d!: ReturnType<typeof of>;
  let l!: ReturnType<typeof packBlocks>;
  const ms = median(
    timeRunsSync(5, () => {
      d = of(def);
      const v = visibleMap(d, { cross: false });
      const blocks = mapBlocks(v.nodes, v.edges, { ask: true });
      l = packBlocks(blocks, 1000);
    }),
  );
  const budget = perfBudget(150);
  console.log(`  大图：数据 + 布局 + 打包 ${ms.toFixed(1)}ms（5 次中位数；${l.nodes.length} 个节点、${l.edges.length} 条线）`);
  assert.ok(ms < budget, `${ms.toFixed(1)}ms，预算 ${budget}ms${PERF ? "（PERF=1 严格）" : "（平时放宽 10 倍）"}`);
  assertClean(l, "大型");
  const t1 = performance.now();
  const all = visibleMap(d, { cross: true });
  const lc = mapLayout(all.nodes, all.edges, { width: 1000 });
  console.log(`  大图（展开 ${all.nodes.length - 100} 个跨类型指标）：${(performance.now() - t1).toFixed(1)}ms`);
  assertClean(lc, "大型展开");
  const m = of(mediumDef());
  assertClean(mapLayout(m.nodes, m.edges, { width: 980, ask: true }), "中型");
});

test("适配：在 75%–100% 里挑最大的、让整张图放得进画布最高高度的缩放；打包宽度 = 画布宽 ÷ 缩放", () => {
  const d = of(scratchDef());
  const blocks = mapBlocks(d.nodes, d.edges, { ask: true });
  const f = fitPack(blocks, 1000, 600);
  assert.equal(f.scale, 1);
  assert.ok(f.layout.width <= 1000);
  const tight = fitPack(blocks, 400, 300);
  assert.ok(tight.scale >= 0.75 && tight.scale < 1);
  assert.ok(tight.layout.width <= 400 / tight.scale + 1);
  assert.deepEqual(fitPack([], 1000, 600).layout.nodes, []);
});

test("空图", () => {
  assert.deepEqual(mapLayout([], []), { width: 0, height: 0, blocks: [], nodes: [], edges: [] });
  assert.equal(mapLayout([type("a")], [{ id: "x", kind: "link", from: "a", to: "zzz" }]).edges.length, 0);
});

test("缩放：适配容器不放大；以指针为中心缩放并限制范围", () => {
  assert.deepEqual(fitView({ width: 400, height: 200 }, { width: 800, height: 400 }), { scale: 1, x: 200, y: 100 });
  const z = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 100, 100);
  assert.deepEqual(z, { scale: 2, x: -100, y: -100 });
  assert.equal(zoomAt({ scale: 2.4, x: 0, y: 0 }, 2, 0, 0).scale, 2.5);
  assert.equal(zoomAt({ scale: 0.7, x: 0, y: 0 }, 0.5, 0, 0).scale, 0.6, "缩小有下限");
});

test("边的文字标签有同底色的底框：以标签点为中心，宽度按字数估算、中文更宽", () => {
  const a = edgeLabelBox("包含多个", 300, 200);
  assert.ok(a.x < 300 && a.x + a.w > 300);
  assert.equal(a.cy, a.y + a.h / 2);
  assert.ok(edgeLabelBox("包含包含包含", 0, 0).w > edgeLabelBox("abcabc", 0, 0).w);
});

test("数据视图：对象自己的时间范围（开始、结束日期）；关键指标是能按这个类型分组、能算的，金额在前，最多 4 个", async () => {
  const { objectPeriod, keyMetricsFor } = await import("../src/features/ontology/mapModel.ts");
  const mi = dtc.types.find((x) => x.name === "marketing_initiative")!;
  assert.deepEqual(objectPeriod(mi, { start_date: "2026-11-01", end_date: "2026-11-11" }), { from: "2026-11-01", to: "2026-11-11" });
  assert.equal(objectPeriod(mi, { start_date: "2026-11-01" }), null);
  assert.equal(objectPeriod(mi, { start_date: "2026-11-11", end_date: "2026-11-01" }), null);
  const keys = keyMetricsFor(dtc, null, "marketing_initiative", (n) => n !== "roas").map((m) => m.name);
  assert.deepEqual(keys, ["spend", "platform_conversion_value", "platform_roas"]);
  assert.deepEqual(keyMetricsFor(dtc, null, "shop", () => true), []);
});

test("大图：一层太宽时折行（每行最多 ROW_MAX 个）；短句贴着自己的线，不横着推开，放不下的不画", () => {
  const d = of(largeDef());
  const v = visibleMap(d, { cross: false });
  const l = packBlocks(mapBlocks(v.nodes, v.edges, { ask: true }), 1000);
  for (const b of l.blocks.filter((x) => x.kind === "graph")) {
    const rows = new Map<number, number>();
    for (const n of l.nodes.filter((x) => x.block === b.id)) rows.set(n.y, (rows.get(n.y) ?? 0) + 1);
    for (const [y, k] of rows) assert.ok(k <= ROW_MAX, `块 ${b.id} 在 y=${y} 一行排了 ${k} 个`);
    assert.ok(b.w <= WRAP_W + 60, `块 ${b.id} 折行后还有 ${b.w} 宽`);
  }
  const m = of(mediumDef());
  for (const b of mapBlocks(m.nodes, m.edges).filter((x) => x.kind === "graph")) assert.ok(b.w <= WRAP_W + 60, `中型块 ${b.id} 有 ${b.w} 宽`);
  // 短句的中心在自己的线上（第一段曲线上某一点）：横坐标落在线的起止之间
  for (const e of l.edges.filter((x) => x.labelBox)) {
    const n = e.path.match(/-?\d+(\.\d+)?/g)!.map(Number);
    const [x0, x1] = /^M\s*\S+\s+\S+\s*C/.test(e.path) ? [n[0], n[6]] : [n[0], n[2]];
    assert.ok(e.labelX >= Math.min(x0, x1) - 0.5 && e.labelX <= Math.max(x0, x1) + 0.5, `${e.id} 的短句离开了自己的线`);
  }
  const shown = l.edges.filter((x) => x.labelBox).length;
  const all = l.edges.filter((x) => x.shown).length;
  assert.ok(shown >= all * 0.6, `大部分短句画得下：${shown} / ${all}`);
  // 同一处挤着几条「有多个」：只对显示的那几条再放一次，全都放得下
  const one = l.edges.filter((x) => x.kind === "link" && x.from === l.edges.find((y) => y.kind === "link")!.from);
  const again = placeLabels(one, l.nodes);
  assert.equal(again.filter((x) => x.labelBox).length, one.filter((x) => x.shown).length, "聚焦时只放显示的那几条：都画得下");
});
