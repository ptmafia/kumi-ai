// 业务地图（计划 §F.1，M1-13）：按数据来源分组、指标是另一种节点、边上写短句；布局确定、不重叠；缩放有下限。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { OntologyDef } from "../shared/ontology/types.ts";
import { edgeLabelBox, fitView, fitWidth, offscreenGroups, overlaps, selectionBarAt, zoomAt } from "../src/features/ontology/graphLayout.ts";
import { mapData, mapFocus, mapLayout, metricNodeId, type MapEdge, type MapNode } from "../src/features/ontology/mapModel.ts";

const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8")) as OntologyDef;
const data = () => mapData({ layer: "core", slug: "core", def: dtc, core: null, typeTitle: (n) => n });

test("地图的数据：每个类型落在所属的数据来源组里（孤立的也是），指标是另一种节点，连到它用到的类型", () => {
  const d = data();
  const group = (id: string) => d.nodes.find((n) => n.id === id)!.group;
  assert.equal(group("ad_account"), "ads", "没有关系的广告账户也在广告平台组里");
  assert.equal(group("shop"), "store");
  assert.equal(group("session_daily"), "analytics");
  assert.equal(group("marketing_initiative"), "team");
  const roas = d.nodes.find((n) => n.id === metricNodeId("platform_roas"))!;
  assert.equal(roas.kind, "metric");
  assert.equal(roas.group, "ads");
  assert.equal(roas.sub, "平台口径");
  assert.deepEqual(
    d.edges.filter((e) => e.from === roas.id).map((e) => [e.kind, e.to]),
    [["uses", "ad_spend_daily"]],
  );
  // 我方口径 ROAS 用到订单与每日花费：两条线
  assert.deepEqual(
    d.edges.filter((e) => e.from === metricNodeId("roas")).map((e) => e.to),
    ["order", "ad_spend_daily"],
  );
  const link = d.edges.find((e) => e.id === "initiative_campaigns")!;
  assert.equal(link.label, "包含多个");
  assert.equal(link.title, "一个营销活动包含多个广告活动");
  assert.equal(d.nodes.filter((n) => n.kind === "type").length, 8);
  assert.equal(d.nodes.filter((n) => n.kind === "metric").length, 9);
  // 不画指标
  assert.equal(mapData({ layer: "core", slug: "core", def: dtc, core: null, typeTitle: (n) => n, metrics: false }).nodes.length, 8);
});

test("节点写数据状态：给了状态就用状态的短标签", () => {
  const d = mapData({
    layer: "core",
    slug: "core",
    def: dtc,
    core: null,
    typeTitle: (n) => n,
    status: (n) => (n === "order" ? { key: "missing_integration", label: "缺集成", tone: "warn", detail: "还没有接入 Shopify" } : null),
    metricStatus: (m) => (m.name === "orders" ? { key: "missing_integration", label: "缺集成", tone: "warn", detail: "还没有接入 Shopify" } : null),
  });
  assert.equal(d.nodes.find((n) => n.id === "order")!.sub, "缺集成");
  assert.equal(d.nodes.find((n) => n.id === "campaign")!.sub, "实时");
  assert.equal(d.nodes.find((n) => n.id === "marketing_initiative")!.sub, "团队维护");
  assert.equal(d.nodes.find((n) => n.id === metricNodeId("orders"))!.sub, "我方口径 · 缺集成");
});

test("布局确定：打乱输入顺序结果相同；组的顺序是团队维护、广告平台、店铺、分析工具", () => {
  const d = data();
  const a = mapLayout(d.nodes, d.edges);
  const b = mapLayout([...d.nodes].reverse(), [...d.edges].reverse());
  assert.deepEqual(a, b);
  assert.deepEqual(
    a.groups.map((g) => g.group),
    ["team", "ads", "store", "analytics", "cross"],
  );
  const cols = a.groups.filter((g) => g.group !== "cross");
  for (let i = 1; i < cols.length; i++) assert.ok(cols[i].x > cols[i - 1].x + cols[i - 1].w, "组从左到右排开、不重叠");
});

test("不重叠：节点之间、节点都在自己组的框里；指标在类型下面；有关系的类型挨着", () => {
  const d = data();
  const l = mapLayout(d.nodes, d.edges);
  for (let i = 0; i < l.nodes.length; i++) for (let j = i + 1; j < l.nodes.length; j++) assert.ok(!overlaps(l.nodes[i], l.nodes[j]), `${l.nodes[i].id} 与 ${l.nodes[j].id} 重叠`);
  for (const n of l.nodes) {
    const g = l.groups.find((x) => x.group === n.group)!;
    assert.ok(n.x >= g.x && n.x + n.w <= g.x + g.w && n.y >= g.y && n.y + n.h <= g.y + g.h, `${n.id} 不在组框里`);
  }
  const at = (id: string) => l.nodes.find((n) => n.id === id)!;
  const lowestType = Math.max(...l.nodes.filter((n) => n.group === "ads" && n.kind === "type").map((n) => n.y + n.h));
  for (const m of l.nodes.filter((n) => n.group === "ads" && n.kind === "metric")) assert.ok(m.y > lowestType, `${m.id} 在类型下面`);
  const ads = l.nodes.filter((n) => n.group === "ads" && n.kind === "type").sort((a, b) => a.y - b.y).map((n) => n.id);
  assert.equal(ads.indexOf("ad_spend_daily"), ads.indexOf("campaign") + 1);
  assert.equal(at("campaign").y, Math.min(...ads.map((id) => at(id).y)), "和左边营销活动相连的广告活动排在最上面");
});

test("边：相邻组从侧边连、同组在右侧绕弧、隔组沿顶上绕；短句标签在两组之间的空白里", () => {
  const d = data();
  const l = mapLayout(d.nodes, d.edges);
  const e = (id: string) => l.edges.find((x) => x.id === id)!;
  const team = l.groups.find((g) => g.group === "team")!;
  const ads = l.groups.find((g) => g.group === "ads")!;
  const ic = e("initiative_campaigns");
  assert.ok(ic.labelX > team.x + team.w && ic.labelX < ads.x, "标签在团队维护与广告平台之间");
  const sc = e("spend_campaign");
  assert.ok(sc.labelX > ads.x + ads.w, "同组的关系在右侧绕弧");
  const nodes: MapNode[] = [
    { id: "a", kind: "type", label: "A", group: "team" },
    { id: "b", kind: "type", label: "B", group: "ads" },
    { id: "c", kind: "type", label: "C", group: "store" },
  ];
  const edges: MapEdge[] = [{ id: "ac", kind: "link", from: "a", to: "c", label: "包含多个" }];
  const far = mapLayout(nodes, edges);
  const ac = far.edges[0];
  assert.ok(ac.labelY < far.groups[0].y, "标签在组框上方");
  assert.ok(far.groups[0].y > 20);
  assert.match(ac.path, /^M .* L .* Q /);
});

test("跨来源指标：用到多个数据来源组的指标单独放进「跨来源指标」区，在各组下面、横跨整张图；只用一个组的留在组里", () => {
  const d = data();
  const group = (id: string) => d.nodes.find((n) => n.id === id)!.group;
  assert.equal(group(metricNodeId("roas")), "cross", "我方口径 ROAS 用到店铺的订单和广告平台的花费");
  assert.equal(group(metricNodeId("platform_roas")), "ads");
  assert.equal(group(metricNodeId("orders")), "store");
  // 团队维护 + 广告平台也算跨来源
  const nodes: MapNode[] = [
    { id: "a", kind: "type", label: "A", group: "team" },
    { id: "b", kind: "type", label: "B", group: "ads" },
  ];
  const mixed = mapData({
    layer: "core",
    slug: "core",
    def: {
      ...dtc,
      metrics: [{ name: "spend_per_initiative", title: "每个活动花费", type: "ratio", numerator: "spend", denominator: "initiatives", perspective: "ours", format: "currency" }],
      measures: [...dtc.measures, { name: "initiatives", on: "marketing_initiative", agg: "count" }],
    } as OntologyDef,
    core: null,
    typeTitle: (n) => n,
  });
  const m = mixed.nodes.find((n) => n.id === metricNodeId("spend_per_initiative"));
  assert.equal(m?.group, "cross");
  const l = mapLayout(d.nodes, d.edges);
  const band = l.groups.find((g) => g.group === "cross")!;
  const cols = l.groups.filter((g) => g.group !== "cross");
  assert.ok(band.y > Math.max(...cols.map((g) => g.y + g.h)), "跨来源区在各组下面");
  assert.equal(band.x, cols[0].x);
  assert.equal(band.x + band.w, cols.at(-1)!.x + cols.at(-1)!.w, "横跨整张图");
  const roas = l.nodes.find((n) => n.id === metricNodeId("roas"))!;
  assert.ok(roas.x >= band.x && roas.x + roas.w <= band.x + band.w && roas.y >= band.y && roas.y + roas.h <= band.y + band.h, "ROAS 在跨来源区里");
  assert.ok(l.height >= band.y + band.h);
  // 没有跨来源指标就不画这一区
  const noCross = mapLayout(nodes, []);
  assert.ok(!noCross.groups.some((g) => g.group === "cross"));
});

test("选中 / 悬停：指标只亮它和它用到的类型、它的虚线；类型亮它、相连的类型与关系、用到它的指标；没选就不亮", () => {
  const d = data();
  assert.equal(mapFocus(d.edges, null), null);
  const r = mapFocus(d.edges, metricNodeId("roas"))!;
  assert.deepEqual([...r.nodes].sort(), [metricNodeId("roas"), "ad_spend_daily", "order"].sort());
  assert.deepEqual([...r.edges].sort(), [`${metricNodeId("roas")}>ad_spend_daily`, `${metricNodeId("roas")}>order`].sort());
  const o = mapFocus(d.edges, "order")!;
  for (const id of ["order", "customer", metricNodeId("orders"), metricNodeId("net_sales"), metricNodeId("roas")]) assert.ok(o.nodes.has(id), `${id} 应该亮`);
  assert.ok(!o.nodes.has("ad_spend_daily"), "只通过 ROAS 间接相连的不亮");
  assert.ok(o.edges.has("order_customer"));
  assert.ok(o.edges.has(`${metricNodeId("roas")}>order`));
  assert.ok(!o.edges.has(`${metricNodeId("roas")}>ad_spend_daily`));
});

test("适应宽度：打开时按宽度缩放（不放大、不小于下限）；放不下时右边还有哪些组", () => {
  assert.deepEqual(fitWidth({ width: 1000, height: 500 }, 800, 0.75), { scale: 0.8, x: 0 });
  assert.deepEqual(fitWidth({ width: 400, height: 500 }, 800, 0.75), { scale: 1, x: 200 });
  assert.equal(fitWidth({ width: 2000, height: 500 }, 400, 0.75).scale, 0.75);
  assert.deepEqual(fitWidth({ width: 1000, height: 500 }, 1000, 0.75, 400), { scale: 0.8, x: 100 }, "画布最高 400：缩到 80%，水平居中");
  assert.equal(fitWidth({ width: 1000, height: 1000 }, 1000, 0.75, 400).scale, 0.75, "高度也有下限");
  const groups = [
    { group: "team" as const, x: 20, w: 100 },
    { group: "ads" as const, x: 300, w: 100 },
    { group: "store" as const, x: 600, w: 100 },
  ];
  assert.deepEqual(offscreenGroups(groups, { scale: 1, x: 0 }, 1000), { left: [], right: [] });
  assert.deepEqual(offscreenGroups(groups, { scale: 1, x: 0 }, 410), { left: [], right: ["store"] });
  assert.deepEqual(offscreenGroups(groups, { scale: 1, x: 0 }, 350), { left: [], right: ["ads", "store"] }, "只露出一部分的也算");
  assert.deepEqual(offscreenGroups(groups, { scale: 1, x: -400 }, 380), { left: ["team", "ads"], right: [] });
});

test("组宽按组标题自适应（M1-14）：英文「Maintained by your team」这类长标题和平台行不被截断；太长的才封顶", async () => {
  const { textWidth } = await import("../src/features/ontology/graphLayout.ts");
  const d = data();
  const title = (g: string) => (g === "team" ? ["Maintained by your team"] : g === "ads" ? ["From ad platforms", "Meta · Google Ads · TikTok Ads"] : ["X"]);
  const l = mapLayout(d.nodes, d.edges, { groupTitle: title });
  const g = (id: string) => l.groups.find((x) => x.group === id)!;
  assert.ok(g("team").w - 24 >= textWidth("Maintained by your team"), `团队维护组宽 ${g("team").w}`);
  assert.ok(g("ads").w - 24 >= textWidth("Meta · Google Ads · TikTok Ads"), `广告平台组宽 ${g("ads").w}`);
  for (const n of l.nodes.filter((x) => x.group === "team")) assert.equal(n.w, g("team").w - 28, "节点跟着组变宽");
  const long = mapLayout(d.nodes, d.edges, { groupTitle: (x) => [x === "team" ? "A".repeat(200) : "x"] });
  assert.ok(long.groups.find((x) => x.group === "team")!.w <= 300, "太长的封顶，剩下的截断、全文进提示");
  // 不给就按中文组名，和以前一样宽
  assert.deepEqual(mapLayout(d.nodes, d.edges).groups.map((x) => x.w), mapLayout(d.nodes, d.edges, {}).groups.map((x) => x.w));
});

test("选中后的说明条浮在画布里（M1-14）：选中的节点在下半边时放顶上，否则放底下，不压住选中的节点", () => {
  assert.equal(selectionBarAt({ y: 400, h: 30 }, { scale: 1, y: 0 }, 500), "top");
  assert.equal(selectionBarAt({ y: 60, h: 52 }, { scale: 1, y: 0 }, 500), "bottom");
  assert.equal(selectionBarAt({ y: 400, h: 30 }, { scale: 0.5, y: 0 }, 500), "bottom", "按缩放后的位置算");
  assert.equal(selectionBarAt(null, { scale: 1, y: 0 }, 500), "bottom");
});

test("同组关系的短句标签（英文更长，「belongs to one」）在弧的右边：不压住节点，也不伸进下一组", () => {
  const nodes: MapNode[] = [
    { id: "a", kind: "type", label: "A", group: "ads" },
    { id: "b", kind: "type", label: "B", group: "ads" },
    { id: "c", kind: "type", label: "C", group: "store" },
  ];
  const l = mapLayout(nodes, [{ id: "ab", kind: "link", from: "a", to: "b", label: "belongs to one" }]);
  const e = l.edges[0];
  const box = edgeLabelBox("belongs to one", e.labelX, e.labelY);
  const ads = l.groups.find((g) => g.group === "ads")!;
  const store = l.groups.find((g) => g.group === "store")!;
  const a = l.nodes.find((n) => n.id === "a")!;
  assert.ok(box.x > a.x + a.w, `标签左边 ${box.x} 压住了节点（右边 ${a.x + a.w}）`);
  assert.ok(box.x + box.w < store.x, "不伸进下一组");
  assert.ok(e.labelX > ads.x + ads.w);
});

test("空图", () => {
  assert.deepEqual(mapLayout([], []), { width: 0, height: 0, groups: [], nodes: [], edges: [] });
  assert.equal(mapLayout([{ id: "a", kind: "type", label: "A", group: "team" }], [{ id: "x", kind: "link", from: "a", to: "zzz" }]).edges.length, 0);
});

test("缩放：适配容器不放大；有下限，放不下时从左上角开始、靠平移看；以指针为中心缩放并限制范围", () => {
  assert.deepEqual(fitView({ width: 400, height: 200 }, { width: 800, height: 400 }), { scale: 1, x: 200, y: 100 });
  assert.equal(fitView({ width: 1600, height: 400 }, { width: 800, height: 400 }).scale, 0.5);
  assert.deepEqual(fitView({ width: 1600, height: 400 }, { width: 400, height: 400 }, 0.8), { scale: 0.8, x: 0, y: 40 });
  const z = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 100, 100);
  assert.deepEqual(z, { scale: 2, x: -100, y: -100 });
  assert.equal(zoomAt({ scale: 2.4, x: 0, y: 0 }, 2, 0, 0).scale, 2.5);
  assert.equal(zoomAt({ scale: 0.7, x: 0, y: 0 }, 0.5, 0, 0).scale, 0.6, "缩小有下限");
});

test("边的文字标签有同底色的底框：以标签点为中心，宽度按字数估算、中文更宽，框把文字整个盖住", () => {
  const a = edgeLabelBox("包含多个", 300, 200);
  assert.ok(a.x < 300 && a.x + a.w > 300, "水平居中在标签点上");
  assert.equal(a.cy, a.y + a.h / 2);
  assert.ok(a.h >= 16, "至少一行 micro 字高");
  const wide = edgeLabelBox("包含包含包含", 0, 0);
  const narrow = edgeLabelBox("abcabc", 0, 0);
  assert.ok(wide.w > narrow.w, "中文比同字数的英文宽");
  assert.ok(wide.w >= 6 * 11 + 8);
  assert.ok(a.y < 200 && a.y + a.h >= 196);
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
