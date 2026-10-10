// 基准问题的界面纯函数（计划 M2-6）：总览「可以问的问题」优先用能回答的基准问题；发布确认框的可答率一行。
import test from "node:test";
import assert from "node:assert/strict";
import { answerableQuestions, benchmarkLine, type BenchmarkStatus } from "../src/features/ontology/benchmark.ts";
import { sampleQuestions } from "../src/features/ontology/readable.ts";
import { dtcCore } from "./helpers/ontology-live.ts";

const status = (o: Partial<BenchmarkStatus> = {}): BenchmarkStatus => ({
  setId: "evalset_1",
  visible: true,
  questions: [
    { id: "a", input: "双 11 各渠道 ROAS（平台口径）", needsStored: false },
    { id: "b", input: "上个月的获客成本", needsStored: false },
    { id: "c", input: "这批新客的复购", needsStored: false },
    { id: "d", input: "LTV", needsStored: true },
  ],
  answerability: {
    rate: 2 / 3,
    answerable: 2,
    total: 3,
    excluded: 1,
    cases: [
      { caseId: "a", input: "", status: "answerable", reasons: [] },
      { caseId: "b", input: "", status: "unanswerable", reasons: [], step: 6 },
      { caseId: "c", input: "", status: "answerable", reasons: [] },
      { caseId: "d", input: "", status: "needs_stored", reasons: [] },
    ],
  },
  lastRun: null,
  ...o,
});

test("能回答的基准问题：按顺序，只要能答的；看不到评估集时为空", () => {
  assert.deepEqual(answerableQuestions(status()), ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购"]);
  assert.deepEqual(answerableQuestions(status({ visible: false })), []);
  assert.deepEqual(answerableQuestions(null), []);
});

test("「可以问的问题」优先列基准问题，不够再按定义举例", () => {
  const qs = sampleQuestions(dtcCore(), { benchmarks: answerableQuestions(status()) });
  assert.deepEqual(qs.slice(0, 2), ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购"]);
  assert.ok(qs.length >= 3);
});

test("发布确认框的一行：可答率、同意存储后可答的题数；低于 80% 标出来；没有题时不显示", () => {
  const line = benchmarkLine(status())!;
  assert.equal(line.text, "基准问题：2 / 3 道能回答（67%） · 另有 1 道同意存储后可答");
  assert.equal(line.low, true);
  assert.equal(benchmarkLine(status({ answerability: { rate: null, answerable: 0, total: 0, excluded: 0, cases: [] } })), null);
});
