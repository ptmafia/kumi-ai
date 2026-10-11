// 构建进度按路走（真实模型走查 8）：从零搭建的步骤用自己的名字（长出类型那步不再显示「取样」）；
// 换路（模板 ↔ 从零搭建）或在新会话里从第 1 步重新开始时进度清零，不沿用上一条路的决定。
import test from "node:test";
import assert from "node:assert/strict";
import { buildProgressData, buildProgressText, mergeBuildState, scratchStepOf } from "../shared/ontology/build/progress.ts";

const at = 1;
const d = (id: string, choice?: string) => ({ id, title: id, ...(choice ? { choice } : {}) });

test("从零搭建：第 3 步是「长出类型」，第 5 步「定指标」；按模板流程写的第 8 步对到「基准问题」", () => {
  const s = mergeBuildState(null, { step: 3, path: "scratch" }, { at, sessionId: "a" });
  assert.equal(buildProgressText(buildProgressData(s), "zh").line, "第 3 步 · 长出类型");
  assert.equal(buildProgressText(buildProgressData(mergeBuildState(s, { step: 5 }, { at, sessionId: "a" })), "zh").line, "第 5 步 · 定指标");
  const s8 = mergeBuildState(s, { step: 8 }, { at, sessionId: "a" });
  assert.equal(s8.step, 6);
  assert.equal(buildProgressText(buildProgressData(s8), "en").line, "Step 6 · Benchmark questions");
  assert.equal(scratchStepOf(6), 5);
  // 模板路照旧
  assert.equal(buildProgressText(buildProgressData(mergeBuildState(null, { step: 3 }, { at })), "zh").line, "第 3 步 · 取样");
});

test("换路清零：从零搭建记了 12 个决定，换成模板后不沿用", () => {
  let s = mergeBuildState(null, { step: 1, path: "scratch", decisions: Array.from({ length: 12 }, (_, i) => d(`q${i}`, "x")) }, { at, sessionId: "a" });
  assert.equal(buildProgressData(s).decided, 12);
  s = mergeBuildState(s, { step: 1, path: "template", decisions: [d("revenue")] }, { at, sessionId: "a" });
  assert.equal(s.path, "template");
  assert.deepEqual(s.decisions.map((x) => x.id), ["revenue"]);
});

test("新会话从第 1 步重新开始清零；新会话接着往下（第 5 步）保留", () => {
  const s = mergeBuildState(null, { step: 4, decisions: [d("a", "x")] }, { at, sessionId: "a" });
  assert.equal(mergeBuildState(s, { step: 5 }, { at, sessionId: "b" }).decisions.length, 1);
  assert.equal(mergeBuildState(s, { step: 1 }, { at, sessionId: "b" }).decisions.length, 0);
  assert.equal(mergeBuildState(s, { step: 1 }, { at, sessionId: "a" }).decisions.length, 1, "同一会话回到第 1 步不清零");
});
