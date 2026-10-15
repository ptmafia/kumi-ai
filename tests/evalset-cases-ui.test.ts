// 评估集用例页：用例多时搜索（输入、期望输出、工具、标签）与分批显示；增删改按条调用接口，不再整份 PUT。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { filterCases, casePatch, CASE_PAGE } = await import("../src/features/evals/model.ts");

const cases = Array.from({ length: 200 }, (_, i) => ({ id: "c" + i, input: i === 42 ? "退款要多久到账？" : `问题 ${i}`, expectedOutput: i === 7 ? "3–5 个工作日" : undefined, expectedTools: i === 9 ? ["search_orders"] : undefined, tags: i === 11 ? ["售后"] : undefined }));

test("filterCases：按输入、期望输出、工具、标签搜；保留原来的序号；空关键词返回全部", () => {
  assert.equal(filterCases(cases as any, "").length, 200);
  assert.deepEqual(filterCases(cases as any, "退款").map((x: any) => [x.c.id, x.index]), [["c42", 42]]);
  assert.deepEqual(filterCases(cases as any, "工作日").map((x: any) => x.c.id), ["c7"]);
  assert.deepEqual(filterCases(cases as any, "search_orders").map((x: any) => x.c.id), ["c9"]);
  assert.deepEqual(filterCases(cases as any, "售后").map((x: any) => x.c.id), ["c11"]);
  assert.equal(CASE_PAGE, 50);
});

test("casePatch：编辑时发全部可改字段（清空的发空值让服务端去掉），不带 id、来源与基线", () => {
  assert.deepEqual(casePatch({ id: "c1", input: " 问 ", expectedOutput: "", expectedTools: [], context: [], sourceRunId: "r", baseline: {} } as any), { input: "问", expectedOutput: "", expectedTools: [], context: [], expectedUi: [] });
});

test("EvalSetPage：增删改按条（POST / PATCH / DELETE …/cases），不再 PUT 整个评估集", () => {
  const src = readFileSync(new URL("../src/features/evals/EvalSetPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\bput[<(]/);
  assert.match(src, /const base = `\/evals\/sets\/\$\{/);
  assert.match(src, /patch<[^>]*>\(`\$\{base\}\/cases\/\$\{/);
  assert.match(src, /del\(`\$\{base\}\/cases\/\$\{/);
  assert.match(src, /post<[^>]*>\(`\$\{base\}\/cases`/);
});

test("importOutcome：导入后说清加了几条、跳过几条重复的；全部重复时不说「已导入」（稳定性 M21）", async () => {
  const { importOutcome } = await import("../src/features/evals/model.ts");
  assert.deepEqual(importOutcome({ added: 3, skipped: 0 }), { tone: "success", text: "已导入 3 条" });
  assert.deepEqual(importOutcome({ added: 3, skipped: 2 }), { tone: "success", text: "已导入 3 条，跳过 2 条评估集里已有的题" });
  assert.deepEqual(importOutcome({ added: 0, skipped: 4 }), { tone: "info", text: "没有导入：这 4 条题目评估集里都已经有了" });
});
