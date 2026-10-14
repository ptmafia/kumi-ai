// 确认卡上的自动维度（服务端兜底「按单个对象拆」）：条目下写「已自动加上按『达人』拆」，确认卡上可以取消（参数 noAutoDimensions），取消后能恢复。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OntologyChangesView } from "../src/features/cards/bodies/OntologyChanges.tsx";
import { toggleAutoDimensions } from "../src/features/cards/bodies/ontologyChangesModel.ts";
import type { OntologyChangesData } from "../shared/ontology/changes.ts";

const data = (off = false): OntologyChangesData =>
  ({
    ontologyId: "o",
    ontologyName: "公共本体",
    layer: "core",
    target: "core",
    counts: { add: 1, update: 0, remove: 0, mustReview: 1, autoApply: 0, owner: 0 },
    groups: [{ section: "metric", items: [{ id: "metric:cost_total", op: "add", kind: "metric", name: "cost_total", title: "合作费用", section: "metric", classification: "review", mustReview: true, rows: [], arg: 1, autoDimensions: [{ name: "influencer", title: "达人", ...(off ? { off: true } : {}) }] }] }],
  }) as never;

test("确认卡写明自动加上的维度，能取消；取消后写「不按『达人』拆」并能恢复", () => {
  const html = renderToStaticMarkup(h(OntologyChangesView, { data: data(), args: { changes: [] }, onArgs: () => {} }));
  assert.match(html, /已自动加上按「达人」拆/);
  assert.match(html, /type="button"[^>]*>取消</);
  const offHtml = renderToStaticMarkup(h(OntologyChangesView, { data: data(true), args: { changes: [], noAutoDimensions: [1] }, onArgs: () => {} }));
  assert.match(offHtml, /不自动加按「达人」拆/);
  assert.match(offHtml, />恢复</);
  // 结果卡（没有 onArgs）：只写明，没有按钮
  const saved = renderToStaticMarkup(h(OntologyChangesView, { data: data() }));
  assert.match(saved, /已自动加上按「达人」拆/);
  assert.doesNotMatch(saved, />取消</);
});

test("toggleAutoDimensions：按提交的序号切换 noAutoDimensions", () => {
  const a = toggleAutoDimensions({ changes: [] }, 1);
  assert.deepEqual(a.noAutoDimensions, [1]);
  assert.equal("noAutoDimensions" in toggleAutoDimensions(a, 1), false);
});

test("稳定性 S3：改公共本体的确认卡卡头写「会影响所有场景（N 个）」；场景卡上写另有改公共本体的条目没放进来；结果卡不再写影响", () => {
  const core = renderToStaticMarkup(h(OntologyChangesView, { data: { ...data(), affectsScenarios: 3 } as never, args: { changes: [] }, onArgs: () => {} }));
  assert.match(core, /role="note"[^>]*>改的是公共本体：会影响所有场景（3 个）</);
  const scen = renderToStaticMarkup(h(OntologyChangesView, { data: { ...data(), layer: "scenario", heldCore: { coreId: "c", coreName: "公共本体", titles: ["ROAS（平台口径）"] } } as never, args: { changes: [] }, onArgs: () => {} }));
  assert.match(scen, /另有 1 条改的是公共本体（ROAS（平台口径））/);
  assert.doesNotMatch(scen, /会影响所有场景（/, "场景卡不写公共本体的影响横幅");
  const saved = renderToStaticMarkup(h(OntologyChangesView, { data: { ...data(), affectsScenarios: 3, saved: {} } as never }));
  assert.doesNotMatch(saved, /会影响所有场景（/, "结果卡（已保存）不再提示");
});
