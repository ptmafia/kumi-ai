// 「检查变化」结果的界面逻辑（计划 M2-7）：按已自动应用 / 待处理 / 提醒分组、没有变化、交给助手的预填。
import test from "node:test";
import assert from "node:assert/strict";
import { assistantPrefill, driftSections } from "../src/features/ontology/driftModel.ts";
import type { DriftItem, DriftReport } from "../shared/ontology/drift.ts";

const item = (id: string, status: DriftItem["status"], message: string, params?: Record<string, string>): DriftItem => ({ id, kind: "field_added", status, text: { message, params } });
const report = (items: DriftItem[]): DriftReport => ({ at: 1, by: "u", v: 2, items, autoApplied: null, sources: 3 });

test("分组：待处理以服务端算的为准，已自动应用与提醒取最近一次检查", () => {
  const applied = item("a", "applied", "{platform} 新增了「{field}」字段，已自动加进{type}", { platform: "Meta", field: "覆盖人数", type: "广告活动" });
  const pend = item("p", "pending", "x");
  const s = driftSections(report([applied, pend, item("i", "info", "y")]), []);
  assert.deepEqual(s.applied.map((l) => l.text), ["Meta 新增了「覆盖人数」字段，已自动加进广告活动"]);
  assert.equal(s.pending.length, 0, "草稿里已经处理掉的不算");
  assert.equal(s.info.length, 1);
  assert.equal(s.clear, false);
  assert.equal(driftSections(report([]), []).clear, true);
  assert.equal(driftSections(null, []).clear, false, "没检查过不说「没有变化」");
});

test("交给助手：带本体名、id 与逐条待处理", () => {
  const s = driftSections(report([]), [item("p1", "pending", "第一条"), item("p2", "pending", "第二条")]);
  const text = assistantPrefill("共享核心", "core", s.pending);
  assert.match(text, /处理「共享核心」（core）检查变化发现的 2 项待处理/);
  assert.match(text, /1\. 第一条\n2\. 第二条/);
});
