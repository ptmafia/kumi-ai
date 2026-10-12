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
