// 确认卡的前后对比（shared/cards/preview.ts previewCard）：原来没有值（null）时显示为空（「—」），不显示字面的 "null"（M1-11 走查：改预算的确认卡）
import test from "node:test";
import assert from "node:assert/strict";
import { previewCard } from "../shared/cards/preview.ts";

test("diff：before / after 是 null 时保持 null（界面显示「—」），数字与文字照旧", () => {
  const card = previewCard({ component: "diff", data: { rows: [{ label: "预算", before: null, after: 6000 }, { label: "名称", before: "双 11", after: null }, { label: "状态", before: "active", after: "paused" }] } });
  const rows = (card.data as { rows: { before: unknown; after: unknown }[] }).rows;
  assert.deepEqual(rows.map((r) => [r.before, r.after]), [[null, 6000], ["双 11", null], ["active", "paused"]]);
});

// P1 N7：单选 / 多选属性在前后对比里显示选项名，不显示原始值（「paused → active」→「已暂停 → 投放中」）
test("diff：行带选项时显示选项名；多选逐个换；不认识的值原样", async () => {
  const { diffValueText } = await import("../shared/cards/preview.ts");
  const options = [
    { value: "active", label: "投放中" },
    { value: "paused", label: "已暂停" },
  ];
  const card = previewCard({ component: "diff", data: { rows: [{ label: "状态", before: "paused", after: "active", options }] } });
  const row = (card.data as { rows: { before: unknown; after: unknown; options?: unknown }[] }).rows[0];
  assert.deepEqual(row.options, options);
  assert.equal(diffValueText("paused", options), "已暂停");
  assert.equal(diffValueText("active", options), "投放中");
  assert.equal(diffValueText('["active","paused"]', options), "投放中、已暂停");
  assert.equal(diffValueText("archived", options), "archived");
  assert.equal(diffValueText(null, options), null);
  assert.equal(diffValueText("x", undefined), "x");
});

test("本体动作的确认卡：单选属性的前后对比带选项名", async () => {
  const { actionPreview } = await import("../server/ontology/action-preview.ts");
  const view = actionPreview(
    { name: "pause", title: "暂停", parameters: { type: "object", properties: {} } } as never,
    { action: { op: "update", typeTitle: "广告活动" }, object: { _oid: "o1", title: "春季拉新 A" }, changes: [{ property: "status", title: "状态", before: "active", after: "paused", options: [{ value: "active", label: "投放中" }, { value: "paused", label: "已暂停" }] }], linksAdded: [], linksRemoved: [], warnings: [] } as never,
    {},
  );
  const rows = view.data.rows as { label: string; options?: { value: string; label: string }[] }[];
  assert.deepEqual(rows[0].options?.map((o) => o.label), ["投放中", "已暂停"]);
});
