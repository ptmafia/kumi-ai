// 评判出错的原因按界面语言显示（src/features/evals/model.ts 的 errorReason）：服务端落库的是中文固定句式（server/evals/deepeval.ts）。
import test from "node:test";
import assert from "node:assert/strict";

// 界面语言取英文：前端模块加载时按本机存的语言定
Object.defineProperty(globalThis, "localStorage", { value: { getItem: (k: string) => (k === "kumi-locale" ? "en" : null), setItem: () => {}, removeItem: () => {} }, configurable: true });
(globalThis as any).window ??= globalThis;
const { errorReason } = await import("../src/features/evals/model.ts");
const m = (error: string) => ({ id: "answer_relevancy", key: "answer_relevancy", name: "answer_relevancy", threshold: 0.5, error }) as any;

test("评判超时、回复被截断、重试仍失败按界面语言显示；上游原文原样", () => {
  assert.equal(errorReason(m("评判超时（180 秒）")), "Judging timed out (180 s)");
  assert.equal(errorReason(m("评判模型的回复被截断（超过 4096 tokens 上限）")), "The judge model's reply was cut off (over the 4096-token limit)");
  assert.equal(errorReason(m("评判模型调用重试 2 次仍失败：连接中断")), "The judge model call still failed after 2 retries: Connection lost");
  assert.equal(errorReason(m("评判模型调用重试 2 次仍失败：503 upstream overloaded")), "The judge model call still failed after 2 retries: 503 upstream overloaded");
  assert.equal(errorReason(m("评判出错")), "Judge error");
  assert.equal(errorReason(m("401 invalid api key")), "401 invalid api key");
});
