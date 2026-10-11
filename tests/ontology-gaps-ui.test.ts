// 使用缺口的界面逻辑（本体 P1 E1）：缺指标交给助手时用自带的预填；场景「待处理」的预填；评审卡「依据」一行。
import test from "node:test";
import assert from "node:assert/strict";
import { assistantPrefill, driftLine } from "../src/features/ontology/driftModel.ts";
import { findingsPrefill } from "../src/features/ontology/ChangesPanel.tsx";
import { evidenceParts } from "../src/features/cards/bodies/ontologyChangesModel.ts";
import { GAP_TEXT } from "../shared/ontology/gaps.ts";
import type { DriftItem } from "../shared/ontology/drift.ts";

const f = { term: "复购率", need: "老客户再次下单的比例", days: 30, count: 5, users: 3 };
const metric: DriftItem = { id: "gap:m", kind: "usage_gap", status: "pending", gap: "g1", text: { message: GAP_TEXT.metricPending, params: f }, next: { kind: "assistant", prefill: { message: GAP_TEXT.metricPrefill, params: f } } };
const plain: DriftItem = { id: "gap:p", kind: "usage_gap", status: "pending", gap: "g2", text: { message: GAP_TEXT.unmatchedPending, params: { term: "笔记本", days: 30, count: 3, users: 2 } }, next: { kind: "assistant" } };

test("检查变化「让助手处理」：缺指标用自带的预填，别的用句子", () => {
  const s = assistantPrefill("共享核心", "ontology_1", [driftLine(metric), driftLine(plain)]);
  assert.match(s, /1\. 补指标「复购率」：老客户再次下单的比例。最近 30 天问到 5 次 · 3 个人；口径写好后提交评审/);
  assert.match(s, /2\. 「笔记本」在本体里对不上/);
});

test("场景「待处理」：不带变更的条目整批交给助手", () => {
  const s = findingsPrefill("大促复盘", "ontology_2", [
    { id: "gap:m", text: "还没有「复购率」这个指标", next: { kind: "assistant", prefill: { message: GAP_TEXT.metricPrefill, params: f } } },
    { id: "gap:p", text: "「笔记本」在本体里对不上" },
  ]);
  assert.match(s, /^处理「大促复盘」（ontology_2）待处理里的 2 项/);
  assert.match(s, /1\. 补指标「复购率」/);
  assert.match(s, /2\. 「笔记本」在本体里对不上/);
});

test("评审卡「依据」：来自缺口的变更多一段依据句子", () => {
  const parts = evidenceParts({ usage: { gapId: "g", kind: "resolve_none", term: "复购", count: 4, users: 3, lastSeenAt: 1 } });
  assert.deepEqual(parts, [{ label: "依据", value: "最近 30 天有 4 次问到「复购」没找到 · 3 个人" }]);
});
