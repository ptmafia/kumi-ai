/** 评估页在数据多时的前端纯逻辑（规模化审查 S-50 / S-52）：任务列表的请求参数；运行中增量结果按 id 合并。 */
import test from "node:test";
import assert from "node:assert/strict";
import { evalRunsPath, mergeResults, runPollPath } from "../src/features/evals/model.ts";

test("evalRunsPath：每页 50；Agent、类型、状态、游标有就带上", () => {
  assert.equal(evalRunsPath({}), "/evals/runs?limit=50");
  assert.equal(evalRunsPath({ agentId: "a1", kind: "dataset", status: "running", cursor: "c" }), "/evals/runs?limit=50&agentId=a1&kind=dataset&status=running&cursor=c");
});

test("runPollPath：第一次全量；之后带上回来的 asOf（往前留 2 秒余量，按 id 合并不会重复）", () => {
  assert.equal(runPollPath("er 1", null), "/evals/runs/er%201");
  assert.equal(runPollPath("er1", 10_000), "/evals/runs/er1?changedSince=8000");
});

test("mergeResults：按 id 替换变了的、保持原来的顺序；新出现的追加在后", () => {
  const prev = [{ id: "a", status: "pending" }, { id: "b", status: "running" }, { id: "c", status: "pending" }] as any[];
  const merged = mergeResults(prev, [{ id: "b", status: "done" }, { id: "d", status: "pending" }] as any[]);
  assert.deepEqual(merged.map((r) => `${r.id}:${r.status}`), ["a:pending", "b:done", "c:pending", "d:pending"]);
});
