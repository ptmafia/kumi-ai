// 本体按需加载（用户 2026-10-11：「应用读本体不应该每次都读取完整的实体……按需加载，像 skill 一样」）：
// 系统提示词的 <ontology> 摘要与 describe_ontology / kumi.ontology.describe() 不带参数的概览都有体积上限；
// 大本体（100 个类型、300 个指标；用户的本体会有 40+ 个类型）只列名字与每类数量，可以翻页，q 按关键词筛。纯函数，不连库。
import test from "node:test";
import assert from "node:assert/strict";
import { ontologySummary, estimateTokens, SUMMARY_TOKEN_BUDGET } from "../server/ontology/summary.ts";
import { describeOverview, OVERVIEW_FULL_MAX, OVERVIEW_MAX_CHARS } from "../server/ontology/tools.ts";
import type { OntologyRuntime } from "../server/ontology/runtime.ts";

function bigRuntime(nTypes: number, nMetrics: number): OntologyRuntime {
  const types = new Map();
  for (let i = 0; i < nTypes; i++) {
    const name = `object_type_${i}`;
    types.set(name, {
      name,
      title: `业务对象${i}`,
      description: `第 ${i} 种业务对象，团队每天都会看它的花费、转化和负责人。数据来自广告平台，按天汇总。`,
      kind: "entity",
      origin: "source",
      primaryKey: ["id"],
      titleProperty: "name",
      properties: Array.from({ length: 30 }, (_, k) => ({ name: `prop_${k}`, title: `属性${k}`, type: "text", description: `属性 ${k} 的业务说明` })),
      storage: "live",
      ontologyId: "core_id",
    });
  }
  const metrics = new Map();
  for (let i = 0; i < nMetrics; i++) {
    const name = `metric_number_${i}`;
    metrics.set(name, {
      name,
      ontologyId: "core_id",
      v: 3,
      definitionHash: "h",
      scope: "core",
      def: { name, title: `指标${i}`, description: `第 ${i} 个指标：按平台口径算，回答「投了多少钱带回多少」。`, type: "simple", measure: "spend", dimensions: ["platform", "date", "object_type_1"], grains: ["day"], timezone: "UTC", perspective: "platform", format: "number", synonyms: [`别名${i}`] },
    });
  }
  const links = new Map();
  for (let i = 0; i + 1 < nTypes; i++) links.set(`link_${i}`, { name: `link_${i}`, title: "属于", inverseTitle: "有", from: `object_type_${i}`, to: `object_type_${i + 1}`, fromType: `object_type_${i}`, toType: `object_type_${i + 1}`, cardinality: "many_to_one", basis: "manual", ontologyId: "core_id" });
  return {
    core: { id: "core_id", title: "共享核心", slug: "core", v: 7, layer: "core", def: { description: "团队的业务模型。", types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] } },
    scenarios: [],
    types,
    links,
    measures: new Map(),
    metrics,
    actions: new Map(),
    segments: new Map(),
    settings: { autoApply: true, values: {}, timezone: "UTC", currency: "USD" },
    skipped: [],
    draft: false,
    coreBound: true,
  } as unknown as OntologyRuntime;
}

const size = (x: unknown) => JSON.stringify(x).length;

for (const [nTypes, nMetrics] of [
  [100, 300],
  [45, 120],
]) {
  test(`大本体（${nTypes} 个类型、${nMetrics} 个指标）：<ontology> 摘要在 ${SUMMARY_TOKEN_BUDGET} tokens 以内，不列属性`, () => {
    const rt = bigRuntime(nTypes, nMetrics);
    for (const lang of ["zh", "en", "ja"] as const) {
      const s = ontologySummary(rt, lang);
      assert.ok(estimateTokens(s) <= SUMMARY_TOKEN_BUDGET, `${lang}: ${estimateTokens(s)} tokens`);
      assert.doesNotMatch(s, /prop_\d|属性\d/, "不列属性");
      assert.match(s, /describe_ontology/);
      assert.match(s, /<\/ontology>$/, "规则一节总在");
    }
  });

  test(`大本体（${nTypes} 个类型、${nMetrics} 个指标）：describe 概览只列名字与每类数量、在 ${OVERVIEW_MAX_CHARS} 字符以内，可以翻页、按 q 筛`, async () => {
    const rt = bigRuntime(nTypes, nMetrics);
    const o: any = await describeOverview({} as never, rt, {});
    assert.ok(size(o) <= OVERVIEW_MAX_CHARS, `${size(o)} chars`);
    assert.deepEqual(o.counts, { types: nTypes, links: nTypes - 1, metrics: nMetrics, segments: 0, actions: 0 });
    assert.equal(o.detail, "names");
    assert.ok(o.types.every((t: any) => Object.keys(t).sort().join() === "name,title"), "只有名字");
    assert.ok(o.metrics.every((t: any) => !("dimensions" in t) && !("description" in t)));
    assert.ok(o.note);
    // 翻页：所有名字都能翻到，每页都在上限内
    const seen = new Set<string>();
    for (let page = 1; page <= o.pages; page++) {
      const p: any = await describeOverview({} as never, rt, { page });
      assert.ok(size(p) <= OVERVIEW_MAX_CHARS, `page ${page}: ${size(p)} chars`);
      for (const k of ["types", "links", "metrics"]) for (const x of p[k]) seen.add(`${k}:${x.name}`);
    }
    assert.equal(seen.size, nTypes + (nTypes - 1) + nMetrics);
    // q：按名字、标题、同义词、说明筛；命中少时每条带一句话
    const q: any = await describeOverview({} as never, rt, { q: "指标12" });
    assert.equal(q.detail, "summary");
    assert.ok(q.metrics.some((m: any) => m.name === "metric_number_12" && /平台口径/.test(m.summary)));
    assert.ok(q.metrics.every((m: any) => /12/.test(m.title)));
    assert.deepEqual(q.types, []);
    const syn: any = await describeOverview({} as never, rt, { q: "别名 7" });
    assert.ok(syn.metrics.some((m: any) => m.name === "metric_number_7"), "按同义词（规范化后）");
  });
}

test(`小本体（≤ ${OVERVIEW_FULL_MAX} 条）：概览每条是名字 + 一句话`, async () => {
  const rt = bigRuntime(5, 8);
  const o: any = await describeOverview({} as never, rt, {});
  assert.equal(o.detail, "summary");
  assert.equal(o.pages, 1);
  const t = o.types[0];
  assert.equal(t.name, "object_type_0");
  assert.equal(t.summary, "第 0 种业务对象，团队每天都会看它的花费、转化和负责人。", "说明只取第一句");
  assert.equal(t.mode, "live");
  assert.equal(o.metrics[0].version, 3);
  assert.ok(!("dimensions" in o.metrics[0]), "可按的维度看 describe({ metric })");
});
