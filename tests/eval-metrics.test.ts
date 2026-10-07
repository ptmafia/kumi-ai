/** deepeval（TypeScript SDK）在服务端进程内跑通全部指标：用按 schema 生成合法 JSON 的假评判模型，不需要网络与 API Key。 */
import test from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("eval-metrics");
const { makeJudge, fakeCompleter, extractJson } = await import("../server/evals/deepeval");
const { scoreCase, casePassed, missingFields } = await import("../server/evals/metrics");
test.after(teardownTestDb);

const CASE = {
  input: "法国的首都是哪里？",
  actualOutput: "巴黎。",
  expectedOutput: "巴黎",
  context: ["法国首都是巴黎。"],
  retrievalContext: ["法国首都是巴黎。"],
  toolsCalled: [{ name: "search", input: { q: "法国首都" } }],
  expectedTools: ["search"],
};

test("extractJson：去掉代码块围栏、截取正文里的 JSON", () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('结果：{"a":{"b":2}} 完'), { a: { b: 2 } });
});

test("全部指标都能打分（评判模型回调我们的补全函数），分数在 0–1", async () => {
  const prompts: string[] = [];
  const judge = await makeJudge(async (p, s) => {
    prompts.push(p);
    return fakeCompleter(p, s);
  }, "fake");
  const results = await scoreCase(
    CASE,
    [
      { id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 },
      { id: "task_completion", key: "task_completion", threshold: 0.5 },
      { id: "correctness", key: "correctness", threshold: 0.5 },
      { id: "faithfulness", key: "faithfulness", threshold: 0.5 },
      { id: "hallucination", key: "hallucination", threshold: 0.5 },
      { id: "tool_correctness", key: "tool_correctness", threshold: 0.5 },
      { id: "tone", key: "custom", name: "礼貌", criteria: "回答是否礼貌", threshold: 0.5 },
    ],
    judge,
  );
  for (const r of results) {
    assert.equal(r.error, undefined, `${r.id}: ${r.error}`);
    assert.ok(r.score! >= 0 && r.score! <= 1, r.id);
  }
  assert.equal(results.find((r) => r.id === "tool_correctness")!.score, 1);
  assert.equal(results.find((r) => r.id === "tone")!.name, "礼貌");
  assert.ok(prompts.length >= 6, "LLM 指标都调用了评判模型");
});

test("缺字段的指标不适用（不算失败）；评判模型出错只影响用到它的指标", async () => {
  const judge = await makeJudge(async () => {
    throw new Error("模型连接不可用");
  }, "broken");
  const results = await scoreCase({ input: "你好", actualOutput: "你好！", expectedTools: ["search"], toolsCalled: [{ name: "search" }] }, [
    { id: "correctness", key: "correctness", threshold: 0.5 },
    { id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 },
    { id: "tool_correctness", key: "tool_correctness", threshold: 0.5 },
  ], judge);
  assert.deepEqual(results[0].skipped, ["expectedOutput"]);
  assert.match(results[1].error!, /模型连接不可用/);
  assert.equal(results[2].score, 1, "工具正确性不需要评判模型");
  assert.equal(casePassed(results), false, "有指标出错不算通过");
  assert.deepEqual(missingFields("hallucination", { input: "x", actualOutput: "y" }), ["context"]);
});

test("评判模型回复不合 schema：带错误再要一次", async () => {
  let n = 0;
  const judge = await makeJudge(async (p, s) => (++n === 1 ? "我觉得还行" : fakeCompleter(p, s)), "flaky");
  const [r] = await scoreCase(CASE, [{ id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 }], judge);
  assert.equal(r.error, undefined);
  assert.ok(n >= 2);
});

test("deepeval 不读 .env、不开遥测", async () => {
  assert.equal(process.env.DEEPEVAL_TELEMETRY_OPT_OUT, "YES");
  assert.equal(process.env.DEEPEVAL_DISABLE_DOTENV, "1");
});
