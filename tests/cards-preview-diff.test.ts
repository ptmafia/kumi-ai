// 确认卡的前后对比（shared/cards/preview.ts previewCard）：原来没有值（null）时显示为空（「—」），不显示字面的 "null"（M1-11 走查：改预算的确认卡）
import test from "node:test";
import assert from "node:assert/strict";
import { previewCard } from "../shared/cards/preview.ts";

test("diff：before / after 是 null 时保持 null（界面显示「—」），数字与文字照旧", () => {
  const card = previewCard({ component: "diff", data: { rows: [{ label: "预算", before: null, after: 6000 }, { label: "名称", before: "双 11", after: null }, { label: "状态", before: "active", after: "paused" }] } });
  const rows = (card.data as { rows: { before: unknown; after: unknown }[] }).rows;
  assert.deepEqual(rows.map((r) => [r.before, r.after]), [[null, 6000], ["双 11", null], ["active", "paused"]]);
});
