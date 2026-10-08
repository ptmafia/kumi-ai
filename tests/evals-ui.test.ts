// 评估前端：加入评估集的期望输出默认值（K-16）、回归结果与加入时 / 上一次的逐条对比（K-18）。纯函数 + 静态渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { addToSetDefaults, CompareChip, ComparisonSummary } from "../src/features/evals/parts.tsx";

test("加入评估集：低分不预填这次回答，提示写正确答案；通过的预填并说明来自这次回答；不知道好坏的不预填但可一键填入", () => {
  const low = addToSetDefaults({ answer: "错误的回答", passed: false });
  assert.equal(low.initial, "");
  assert.equal(low.offerAnswer, true);
  assert.match(low.hint, /没有通过评估/);
  const high = addToSetDefaults({ answer: "好的回答", passed: true });
  assert.equal(high.initial, "好的回答");
  assert.equal(high.offerAnswer, false);
  assert.match(high.hint, /这次的回答/);
  const unknown = addToSetDefaults({ answer: "会话里的回答", passed: null });
  assert.equal(unknown.initial, "");
  assert.equal(unknown.offerAnswer, true);
  // 评估集重跑的结果再加入：沿用原来的期望输出
  const kept = addToSetDefaults({ answer: "这次", passed: false, expected: "原来的期望" });
  assert.equal(kept.initial, "原来的期望");
  assert.equal(addToSetDefaults({ answer: "", passed: null }).offerAnswer, false, "没有回答就不提供「用这次回答」");
});

test("逐条对比标签：原分 → 新分，按升降着色，悬停说明按哪些指标比较", () => {
  const up = renderToStaticMarkup(h(CompareChip, { label: "加入时", c: { before: 0.2, after: 0.85, tone: "improved", metrics: ["task_completion"] } }));
  assert.match(up, /加入时 0\.20 → 0\.85/);
  assert.match(up, /text-ok-fg/);
  assert.match(up, /title="按任务完成度的平均分比较"/);
  const down = renderToStaticMarkup(h(CompareChip, { label: "上一次", c: { before: 0.9, after: 0.4, tone: "regressed", metrics: [] } }));
  assert.match(down, /上一次 0\.90 → 0\.40/);
  assert.match(down, /text-err-fg/);
  assert.match(down, /两次的指标不同/);
});

test("汇总：与加入时、与上一次的改善 / 退步 / 持平条数；没有可比的不显示", () => {
  const html = renderToStaticMarkup(h(ComparisonSummary, { comparison: { baseline: { improved: 2, regressed: 1, unchanged: 0, n: 3 }, previous: { improved: 0, regressed: 0, unchanged: 3, n: 3 } } }));
  assert.match(html, /与加入评估集时相比/);
  assert.match(html, /改善 2/);
  assert.match(html, /退步 1/);
  assert.match(html, /与上一次相比/);
  assert.match(html, /持平 3/);
  assert.equal(renderToStaticMarkup(h(ComparisonSummary, { comparison: { baseline: null, previous: null } })), "");
  assert.equal(renderToStaticMarkup(h(ComparisonSummary, { comparison: null })), "");
});

test("K-45：评判理由为空时说明是评判模型没给，不写「没有理由」", async () => {
  const { reasonLine } = await import("../src/features/evals/model.ts");
  const m = { id: "task_completion", key: "task_completion", name: "task_completion", threshold: 0.5, score: 0.2, success: false } as any;
  assert.equal(reasonLine({ ...m, reason: "没有说清到账时间" }), "0.20（通过线 0.5）— 没有说清到账时间");
  assert.equal(reasonLine(m), "0.20（通过线 0.5）· 评判模型没有给出理由");
  assert.equal(reasonLine({ ...m, reason: "  " }), "0.20（通过线 0.5）· 评判模型没有给出理由");
});
