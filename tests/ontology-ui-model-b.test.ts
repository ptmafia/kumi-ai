/**
 * 本体界面 B 的纯逻辑（计划 M1-10）：指标抽屉（口径的结构化展示、维度叫法、数字格式、分组文字、版本历史、出错时的下一步、截断说明）、
 * 对象页签（能浏览的类型、属性 → 列、实时范围说明、要不要日期、本地排序、版本记录、写入失败落到哪个字段）、关系图的节点与边。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MetricDef, OntologyDef } from "../shared/ontology/types.ts";
import {
  buildPrefill,
  coverageNote,
  dimensionLabel,
  formatChange,
  formatMetricValue,
  groupDisplay,
  groupText,
  metricDefOf,
  metricHistory,
  metricMeasures,
  problemOf,
  resultCaption,
  sourceProblems,
  tryOptionsOf,
} from "../src/features/ontology/metricsModel.ts";
import { mapData } from "../src/features/ontology/mapModel.ts";
import {
  browseTypes,
  columnsOf,
  editableColumns,
  fullTypeName,
  liveScopeLabel,
  objectTitle,
  sortLocal,
  typeNeedsRange,
  versionLine,
  writeErrorOf,
} from "../src/features/ontology/objectsModel.ts";

const fixture = (f: string): OntologyDef => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/ontology", f), "utf8"));
const core = fixture("dtc-core.json");
const promo = fixture("promo-scenario.json");
const metric = (name: string) => core.metrics.find((m) => "name" in m && m.name === name) as MetricDef;

test("指标定义：场景里复用的指标到公共本体里找", () => {
  assert.equal(metricDefOf(core, null, "platform_roas")?.reused, false);
  const r = metricDefOf(promo, core, "spend");
  assert.ok(r);
  assert.equal(r!.reused, true);
  assert.equal(r!.def.title, metric("spend").title);
  assert.equal(metricDefOf(promo, core, "nope"), null);
});

test("口径的结构化展示：比率写分子、分母（聚合、作用的类型、属性、过滤）", () => {
  const rows = metricMeasures(core, null, metric("platform_roas"));
  assert.deepEqual(
    rows.map((r) => [r.role, r.title, r.agg, r.onTitle, r.propertyTitle]),
    [
      ["分子", "转化价值（平台自报）", "求和", "每日广告花费", rows[0].propertyTitle],
      ["分母", "花费", "求和", "每日广告花费", rows[1].propertyTitle],
    ],
  );
  const orders = metricMeasures(core, null, metric("orders"));
  assert.equal(orders.length, 1);
  assert.equal(orders[0].role, "计算方式");
  assert.equal(orders[0].filter, "is_test == false");
  assert.equal(orders[0].agg, "计数");
});

test("维度叫法：度量类型的属性、对象类型、类型.属性、日期", () => {
  const m = metric("platform_roas");
  const platform = core.types.find((x) => x.name === "ad_spend_daily")!.properties.find((p) => p.name === "platform")!;
  assert.equal(dimensionLabel(core, null, m, "platform"), platform.title);
  assert.equal(dimensionLabel(core, null, m, "campaign"), "广告活动");
  assert.equal(dimensionLabel(core, null, m, "marketing_initiative"), "营销活动");
  assert.equal(dimensionLabel(core, null, m, "date"), "日期");
  assert.match(dimensionLabel(core, null, m, "campaign.platform"), /^广告活动 · /);
  // UX 审查 #11：完整的维度名先当类型名查（类型名本身可能带点）；查不到不输出原始标识
  const dotted = { ...core, types: [...core.types, { name: "shop.region", title: "店铺地区", properties: [] }] } as any;
  assert.equal(dimensionLabel(dotted, null, m, "shop.region"), "店铺地区");
  assert.equal(dimensionLabel(core, null, m, "no_such_dim"), "分组");
  assert.equal(dimensionLabel(core, null, m, "campaign.no_such_prop"), "广告活动");
  assert.equal(dimensionLabel(core, null, m, "nope.x_y"), "分组");
  assert.deepEqual(tryOptionsOf(m), {
    dims: ["platform", "campaign", "marketing_initiative"],
    grains: ["day", "week", "month"],
  });
  assert.deepEqual(tryOptionsOf({ ...m, dimensions: ["platform"] }), {
    dims: ["platform"],
    grains: [],
  });
});

test("数字格式：比值两位小数、百分比、金额带币种；null 是「—」；变化带正负号", () => {
  assert.equal(formatMetricValue(2.774193, "ratio"), "2.77");
  assert.equal(formatMetricValue(null, "ratio"), "—");
  assert.equal(formatMetricValue(0.125, "percent"), "12.5%");
  assert.match(formatMetricValue(1234.5, "currency", "CNY"), /1,234\.5/);
  assert.equal(formatMetricValue(1234.567, "number"), "1,234.57");
  assert.equal(formatChange(0.125), "+12.5%");
  assert.equal(formatChange(-0.03), "−3%");
  assert.equal(formatChange(null), "—");
});

test("分组文字：对象用标题、未关联、空值；平台标识换成显示名", () => {
  assert.equal(groupText({ id: "o1", title: "双 11" }), "双 11");
  assert.equal(groupText({ title: "（未关联）", unlinked: true }), "（未关联）");
  // 走查 11 一般 5：对不上的那组写明未关联到谁，不是「等级为空的会员」
  assert.equal(groupText({ title: "（未关联到会员）", unlinked: true, target: "会员" }), "（未关联到会员）");
  assert.equal(groupText(null), "（空）");
  assert.equal(groupDisplay("platform", "google_ads"), "Google Ads");
  assert.equal(groupDisplay("date", "2026-11-01"), "2026-11-01");
});

test("指标的版本历史：口径版本变了的那次发布算一条，新的在前；中途去掉再加回也记", () => {
  const vs = [
    {
      v: 1,
      kind: "publish" as const,
      publishedAt: 1,
      publishedBy: "u1",
      metricVersions: { roas: 1, spend: 1 },
    },
    {
      v: 2,
      kind: "publish" as const,
      publishedAt: 2,
      publishedBy: "u1",
      metricVersions: { roas: 1, spend: 1 },
    },
    {
      v: 3,
      kind: "publish" as const,
      publishedAt: 3,
      publishedBy: "u2",
      metricVersions: { roas: 2, spend: 1 },
    },
    {
      v: 4,
      kind: "rollback" as const,
      publishedAt: 4,
      publishedBy: "u2",
      metricVersions: { roas: 1, spend: 1 },
    },
  ];
  assert.deepEqual(
    metricHistory(vs, "roas").map((x) => [x.version, x.v, x.kind]),
    [
      [1, 4, "rollback"],
      [2, 3, "publish"],
      [1, 1, "publish"],
    ],
  );
  assert.deepEqual(
    metricHistory([...vs].reverse(), "spend").map((x) => x.v),
    [1],
  );
  assert.deepEqual(metricHistory(vs, "nope"), []);
});

test("出错的原因与下一步：暂不可算带对照指标；缺集成给集成构建（预填平台与标准读动作）；没连接给去连接", () => {
  const u = problemOf({
    message: "「ROAS」暂不可算：要先把数据同步存储下来，这项功能还没开放",
    code: "metric_unavailable",
    details: {
      counterpart: {
        name: "platform_roas",
        title: "ROAS（平台口径）",
        available: true,
      },
    },
  });
  assert.equal(u.counterpart?.name, "platform_roas");
  assert.equal(u.next, undefined);
  const miss = problemOf({
    message: "还没有 shopify",
    code: "integration_missing",
    details: {
      next: {
        kind: "build_integration",
        integration: "shopify",
        platform: "shopify",
      },
    },
  });
  assert.equal(miss.next?.kind, "build_integration");
  assert.match(buildPrefill(miss.next as never, core, null), /^接入 shopify，给本体用：按标准读动作 .*get_shop.*list_customers.*list_orders.* 建$/);
  const conn = problemOf({
    message: "x",
    code: "integration_not_connected",
    details: {
      next: {
        kind: "connect",
        integrationId: "integration_1",
        connectUrl: "#/connections/integrations?id=integration_1",
      },
    },
  });
  assert.equal(conn.next?.kind, "connect");
  assert.equal(problemOf(null).message, "出错了，请稍后再试");
  const sp = sourceProblems([
    {
      code: "not_connected",
      message: "「{name}」拒绝了这次查询（HTTP {status}）：凭据可能已失效或缺少权限，重新连接后再试",
      params: { name: "Meta", status: 401 },
      next: { kind: "connect", integrationId: "i", connectUrl: "#/x" },
    },
  ]);
  assert.equal(sp[0].message, "「Meta」拒绝了这次查询（HTTP 401）：凭据可能已失效或缺少权限，重新连接后再试");
});

test("截断说明：带覆盖率与覆盖到的日期；没截断不说", () => {
  assert.equal(coverageNote({ truncated: false, coverage: { rows: 10, ratio: 1 } }), null);
  assert.equal(
    coverageNote({
      truncated: true,
      coverage: { rows: 1000, ratio: 0.62, through: "2026-11-06" },
    }),
    "只取到前 1,000 条（约覆盖 62%，到 2026-11-06），数字偏小。缩小期间或加筛选后再试。",
  );
  assert.equal(coverageNote({ truncated: true, coverage: { rows: 1000, ratio: null } }), "只取到前 1,000 条，数字偏小。缩小期间或加筛选后再试。");
  assert.equal(
    resultCaption({
      period: { from: "2026-11-01", to: "2026-11-11" },
      timezone: "Asia/Shanghai",
      grain: "day",
      sourceLabel: "实时 · 含 Meta、Google Ads",
    }),
    "实时 · 含 Meta、Google Ads · 2026-11-01 ~ 2026-11-11 · Asia/Shanghai · 按日",
  );
});

test("能浏览的类型：团队维护的排前面；只在草稿里的标未发布；场景页带引用的公共类型与扩展属性", () => {
  const draft = {
    ...core,
    types: [
      ...core.types,
      {
        ...core.types.find((x) => x.name === "marketing_initiative")!,
        name: "draft_only",
        title: "草稿类型",
      },
    ],
  };
  const list = browseTypes({
    layer: "core",
    slug: "core",
    draft,
    published: core,
    core: null,
  });
  assert.equal(list[0].type.origin, "native");
  assert.equal(list.find((x) => x.name === "draft_only")!.published, false);
  assert.equal(list.find((x) => x.name === "campaign")!.published, true);
  const scenario: OntologyDef = {
    ...promo,
    types: [
      {
        ...core.types.find((x) => x.name === "marketing_initiative")!,
        name: "target",
        title: "目标",
      },
    ],
    extends: {
      marketing_initiative: {
        properties: [{ name: "gmv_goal", title: "GMV 目标", type: "currency" }],
      },
    },
  };
  const sl = browseTypes({
    layer: "scenario",
    slug: "promo",
    draft: scenario,
    published: scenario,
    core,
  });
  assert.equal(sl[0].name, "promo.target");
  assert.equal(sl[0].core, false);
  const mi = sl.find((x) => x.name === "marketing_initiative")!;
  assert.equal(mi.core, true);
  assert.deepEqual(
    mi.extension.map((p) => p.name),
    ["gmv_goal"],
  );
  assert.equal(fullTypeName("scenario", "promo", "promo.target"), "promo.target");
  assert.equal(fullTypeName("core", "core", "campaign"), "campaign");
});

test("属性 → 列：外部 ID 当文本、停用的不显示、扩展属性接在后面；编辑时主键不能改", () => {
  const order = core.types.find((x) => x.name === "order")!;
  const cols = columnsOf(order);
  assert.equal(cols.find((c) => c.name === "order_id")!.type, "text");
  assert.equal(cols.find((c) => c.name === "total")!.type, "currency");
  const mi = core.types.find((x) => x.name === "marketing_initiative")!;
  const withExt = columnsOf(
    {
      properties: [...mi.properties, { name: "old", title: "旧", type: "text", retired: true }],
    },
    [{ name: "gmv_goal", title: "GMV 目标", type: "currency" }],
  );
  assert.deepEqual(
    withExt.map((c) => c.name),
    [...mi.properties.map((p) => p.name), "gmv_goal"],
  );
  assert.ok(!editableColumns(mi, [], "edit").some((c) => c.name === "code"));
  assert.equal(editableColumns(mi, [], "insert").find((c) => c.name === "code")!.required, true);
});

test("实时范围说明与要不要日期；对象标题；本地排序空值在后", () => {
  const spend = core.types.find((x) => x.name === "ad_spend_daily")!;
  assert.equal(liveScopeLabel(spend), "实时 · 来自 Meta、Google Ads · 最多 1,000 条");
  assert.equal(typeNeedsRange(spend), true);
  assert.equal(typeNeedsRange(core.types.find((x) => x.name === "campaign")!), false);
  assert.equal(liveScopeLabel({ sources: [] }), "实时 · 还没有来源");
  assert.equal(objectTitle({ titleProperty: "name" }, { name: "", _key: "d11" }), "d11");
  const rows = [{ n: 2 }, { n: null }, { n: 10 }, { n: 1 }];
  assert.deepEqual(
    sortLocal(rows, { column: "n", direction: "asc" }).map((r) => r.n),
    [1, 2, 10, null],
  );
  assert.deepEqual(
    sortLocal(rows, { column: "n", direction: "desc" }).map((r) => r.n),
    [10, 2, 1, null],
  );
  assert.equal(sortLocal(rows, null), rows);
});

test("版本记录：新建 / 修改了哪些属性（含扩展）/ 删除", () => {
  const cols = [{ name: "budget", title: "预算" }];
  assert.equal(
    versionLine(
      {
        version: 1,
        diff: { op: "insert", value: { budget: 1 } },
        by: "u",
        at: 1,
      },
      cols,
    ).op,
    "insert",
  );
  const u = versionLine(
    {
      version: 2,
      diff: {
        op: "update",
        changes: { budget: [1, 2] },
        extension: { gmv_goal: [null, 9] },
      },
      by: "u",
      at: 2,
    },
    cols,
  );
  assert.deepEqual(u.changes, [
    { name: "budget", title: "预算", before: 1, after: 2 },
    { name: "gmv_goal", title: "gmv_goal", before: null, after: 9 },
  ]);
  const d = versionLine({ version: 3, diff: { op: "delete", reason: "user" }, by: "u", at: 3 }, cols);
  assert.equal(d.op, "delete");
  assert.equal(d.reason, "user");
});

test("写入失败落到字段：不合法的值、唯一重复落到那一格；违反验证规则写在表单上方", () => {
  assert.deepEqual(
    writeErrorOf({
      message: "x",
      code: "invalid_value",
      details: { property: "budget" },
    }),
    { field: "budget", message: "x", form: false },
  );
  assert.deepEqual(
    writeErrorOf({
      message: "y",
      code: "unique_violation",
      details: { properties: ["code"] },
    }),
    { field: "code", message: "y", form: false },
  );
  assert.deepEqual(
    writeErrorOf({
      message: "z",
      code: "constraint_violation",
      details: { constraint: "dates_ordered" },
    }),
    { message: "z", form: true },
  );
  assert.deepEqual(writeErrorOf(null), { message: "保存失败", form: true });
});

test("关系图的数据：公共本体页节点是全部类型（加指标）；场景页引用的公共类型画虚线、公共本体的关系画虚线、场景关系画实线", () => {
  const g = mapData({
    layer: "core",
    slug: "core",
    def: core,
    core: null,
    typeTitle: (n) => n,
  });
  assert.equal(g.nodes.filter((n) => n.kind === "type").length, core.types.length);
  assert.equal(g.edges.filter((e) => e.kind === "link").length, core.links.length);
  assert.ok(g.nodes.every((n) => !n.dashed));
  const scenario: OntologyDef = {
    ...promo,
    types: [
      {
        ...core.types.find((x) => x.name === "marketing_initiative")!,
        name: "target",
        title: "目标",
      },
    ],
    links: [
      {
        name: "target_initiative",
        from: "target",
        to: "marketing_initiative",
        title: "属于",
        inverseTitle: "目标",
        cardinality: "many_to_one",
        basis: "manual",
      },
    ],
  };
  const s = mapData({
    layer: "scenario",
    slug: "promo",
    def: scenario,
    core,
    typeTitle: (n) => n,
  });
  const ids = s.nodes.map((n) => n.id).sort();
  assert.ok(ids.includes("promo.target"));
  assert.ok(s.nodes.filter((n) => n.id !== "promo.target" && n.kind === "type").every((n) => n.dashed));
  const own = s.edges.find((e) => e.id === "promo.target_initiative")!;
  // 关系图的线从「一」指向「多」：多对一反过来画，短句用反向的说法
  assert.equal(own.from, "marketing_initiative");
  assert.equal(own.to, "promo.target");
  assert.ok(!own.dashed);
  assert.equal(own.label, "目标多个");
  assert.equal(own.title, "每个目标属于一个营销活动");
  const coreEdge = s.edges.find((e) => e.id === "initiative_campaigns")!;
  assert.equal(coreEdge.dashed, true);
});

test("对象抽屉能建的关系：手动关联两个方向都算；外键关系不算；场景页带上公共本体里两端都被引用的手动关联", async () => {
  const { manualLinksFor, singlePeer, rangeOf } = await import("../src/features/ontology/objectsModel.ts");
  const title = (n: string) => n;
  const mi = manualLinksFor({
    layer: "core",
    slug: "core",
    def: core,
    core: null,
    type: "marketing_initiative",
    typeTitle: title,
  });
  assert.deepEqual(
    mi.map((x) => [x.link, x.dir, x.peerType]),
    [["initiative_campaigns", "out", "campaign"]],
  );
  assert.equal(singlePeer(mi[0]), false);
  const camp = manualLinksFor({
    layer: "core",
    slug: "core",
    def: core,
    core: null,
    type: "campaign",
    typeTitle: title,
  });
  assert.deepEqual(
    camp.map((x) => [x.link, x.dir, x.peerType]),
    [["initiative_campaigns", "in", "marketing_initiative"]],
  );
  assert.equal(singlePeer(camp[0]), true, "一对多的 to 一侧只能属于一个");
  assert.deepEqual(
    manualLinksFor({
      layer: "core",
      slug: "core",
      def: core,
      core: null,
      type: "ad_spend_daily",
      typeTitle: title,
    }),
    [],
  );
  const sc = manualLinksFor({
    layer: "scenario",
    slug: "promo",
    def: promo,
    core,
    type: "marketing_initiative",
    typeTitle: title,
  });
  assert.deepEqual(
    sc.map((x) => x.link),
    ["initiative_campaigns"],
  );
  assert.deepEqual(rangeOf("last_7_days", new Date(2026, 10, 12, 15)), {
    from: "2026-11-05",
    to: "2026-11-11",
  });
  assert.deepEqual(rangeOf("last_30_days", new Date(2026, 0, 3)), {
    from: "2025-12-04",
    to: "2026-01-02",
  });
});

test("对象页签的分群下拉（P1 N1）：只列定义这个类型的本体里、圈这个类型的分群；引用的公共类型用公共本体的分群", async () => {
  const { typeSegments } = await import("../src/features/ontology/objectsModel.ts");
  const seg = (name: string, on: string) => ({ name, title: name, on, where: "status == 'x'" });
  const pub = { segments: [seg("a", "campaign"), seg("b", "marketing_initiative")] } as any;
  const core = { segments: [seg("c", "campaign")] } as any;
  const ty = { name: "campaign" } as any;
  assert.deepEqual(typeSegments({ type: ty, core: false }, pub, core).map((s) => s.name), ["a"]);
  assert.deepEqual(typeSegments({ type: ty, core: true }, pub, core).map((s) => s.name), ["c"]);
  assert.deepEqual(typeSegments({ type: { name: "promo.target" } as any, core: false }, { segments: [seg("t", "target")] } as any, null).map((s) => s.name), ["t"]);
  assert.deepEqual(typeSegments({ type: ty, core: false }, null, core), []);
});
