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
    awaitingPlatform: 0,
    byPlatform: [],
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
  assert.equal(line.text, "基准问题：2 / 3 道能回答（67%） · 另有 1 道同步数据后可答");
  assert.equal(line.low, true);
  assert.equal(benchmarkLine(status({ answerability: { rate: null, answerable: 0, total: 0, excluded: 0, awaitingPlatform: 0, byPlatform: [], cases: [] } })), null);
});

test("接入平台后可答：确认框写「另有 N 道接入 X 后可答」；数据接入清单上面写一句", async () => {
  const { platformWaitLine } = await import("../src/features/ontology/benchmark.ts");
  const s = status({ answerability: { ...status().answerability, awaitingPlatform: 2, byPlatform: [{ platform: "GA4", n: 2 }] } });
  assert.match(benchmarkLine(s)!.text, / · 另有 2 道接入 GA4 后可答$/);
  // 分母只算已接入的平台：开头写明，免得和概览里「12 道里能回答 4 道」对不上
  assert.match(benchmarkLine(s)!.text, /^基准问题：已接入的平台上 2 \/ 3 道能回答（67%）/);
  assert.equal(platformWaitLine([{ kind: "platform", label: "GA4", questions: ["a", "b"] }, { kind: "platform", label: "Google Ads", questions: [] }, { kind: "upload", label: "营销活动", questions: ["c"] }]), "另有 2 道接入 GA4 后可答，发布时不算进可答率");
  assert.equal(platformWaitLine([]), null);
});
