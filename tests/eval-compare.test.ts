// K-18：评估集回归与「加入评估集时的原始分数」、与上一次逐条对比。纯函数。
import test from "node:test";
import assert from "node:assert/strict";
import { baselineOf, compareScores, tallyTones } from "../shared/eval-compare.ts";

const m = (id: string, score: number | undefined, extra: Record<string, unknown> = {}) => ({ id, key: id, name: id, threshold: 0.5, ...(score === undefined ? {} : { score }), ...extra });

test("对比：按两边都打了分的指标求平均；差 0.05 以内算持平", () => {
  const before = [m("answer_relevancy", 0.9), m("task_completion", 0.2)];
  const after = [m("correctness", 0.1), m("answer_relevancy", 0.98)];
  // 共同指标只有回答相关性：0.9 → 0.98
  assert.deepEqual(compareScores(before, after), { before: 0.9, after: 0.98, tone: "improved", metrics: ["answer_relevancy"] });
  assert.equal(compareScores([m("a", 0.5)], [m("a", 0.53)])!.tone, "unchanged");
  assert.equal(compareScores([m("a", 0.8)], [m("a", 0.2)])!.tone, "regressed");
});

test("对比：没有共同指标时各取自己的平均；不适用、出错的指标不算；没有分数时为 null", () => {
  const r = compareScores([m("task_completion", 0.2)], [m("correctness", 0.8), m("faithfulness", undefined, { skipped: ["context"] }), m("x", 0.1, { error: "boom" })]);
  assert.deepEqual(r, { before: 0.2, after: 0.8, tone: "improved", metrics: [] });
  assert.equal(compareScores([], [m("a", 0.5)]), null);
  assert.equal(compareScores([m("a", 0.5)], [m("a", undefined, { skipped: ["input"] })]), null);
});

test("汇总：改善 / 退步 / 持平条数", () => {
  assert.deepEqual(tallyTones(["improved", "regressed", "unchanged", "improved", null]), { improved: 2, regressed: 1, unchanged: 1, n: 4 });
});

test("基线：只留有分数的指标（id、key、名称、分数）", () => {
  const b = baselineOf({ scores: [m("answer_relevancy", 0.9), m("faithfulness", undefined, { skipped: ["context"] }), m("custom_1", 0.3, { key: "custom", name: "语气" })], passed: false, at: 123, evalRunId: "evrun_1" });
  assert.deepEqual(b, {
    at: 123,
    passed: false,
    evalRunId: "evrun_1",
    scores: [
      { id: "answer_relevancy", key: "answer_relevancy", name: "answer_relevancy", score: 0.9 },
      { id: "custom_1", key: "custom", name: "语气", score: 0.3 },
    ],
  });
  assert.equal(baselineOf({ scores: [m("a", undefined, { error: "x" })], passed: null, at: 1 }), undefined, "一个分数都没有就不记基线");
});
