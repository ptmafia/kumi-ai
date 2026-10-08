// 评估页的交互界面部分（前端纯逻辑）：期望界面多选、导入时带 expectedUi、确定性指标的理由、写明假设的显示名。
import test from "node:test";
import assert from "node:assert/strict";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { toggleUi, parseCases, reasonLine, metricLabel, assumptionPreset, UI_OPTIONS, uiNames, skippedReason } = await import("../src/features/evals/model.ts");

test("期望界面多选：选「不出卡片也不提问」清掉别的，选别的去掉它；取消勾选", () => {
  assert.deepEqual(toggleUi(["card:kpi", "ask_user"], "none", true), ["none"]);
  assert.deepEqual(toggleUi(["none"], "card:kpi", true), ["card:kpi"]);
  assert.deepEqual(toggleUi(["card:kpi"], "card:chart", true), ["card:kpi", "card:chart"]);
  assert.deepEqual(toggleUi(["card:kpi", "card:chart"], "card:kpi", false), ["card:chart"]);
  assert.equal(UI_OPTIONS.length, 14);
  assert.equal(UI_OPTIONS.find((o: any) => o.value === "card:kpi")!.label, "指标卡片");
});

test("导入：JSON 的 expectedUi 数组、CSV 的 expectedUi 列（| 分隔）", () => {
  const j = parseCases(JSON.stringify([{ input: "上周投放怎么样", expectedUi: ["card:kpi", "card:chart"] }]));
  assert.deepEqual(j.cases[0].expectedUi, ["card:kpi", "card:chart"]);
  const c = parseCases("input,expectedUi\nCTR 是什么意思,none\n帮我做方案,ask_user|card:compare\n");
  assert.deepEqual(c.cases.map((x: any) => x.expectedUi), [["none"], ["ask_user", "card:compare"]]);
});

test("确定性指标的理由按依据拼；不适用写缺的是什么", () => {
  const line = reasonLine({ id: "ui_choice", key: "ui_choice", name: "ui_choice", threshold: 0.5, score: 2 / 3, success: true, facts: { expected: ["card:kpi", "card:chart"], actual: ["card:kpi"], precision: 1, recall: 0.5 } } as any);
  assert.match(line, /期望：指标卡片、图表卡片；实际：指标卡片；精确率 1\.00，召回率 0\.50/);
  assert.match(reasonLine({ id: "g", key: "card_grounding", name: "card_grounding", threshold: 0.8, score: 0.5, facts: { verified: 1, checked: 2 } } as any), /1 \/ 2 张带数字的卡片核对通过/);
  assert.equal(uiNames([]), "没有卡片、提问或预览");
  assert.match(skippedReason({ skipped: ["numericCards"] } as any), /带数字的卡片/);
  assert.match(skippedReason({ skipped: ["expectedUi"] } as any), /期望界面/);
});

test("写明假设：预置标准是 custom，显示名是「写明假设」", () => {
  const p = assumptionPreset();
  assert.equal(p.key, "custom");
  assert.equal(metricLabel(p), "写明假设");
  assert.equal(metricLabel({ key: "ui_choice" }), "界面选择");
  assert.equal(metricLabel({ key: "写明假设", name: "写明假设" }), "写明假设");
});
