// 本体构建会话的页头进度（计划 M2-4）：从最近一次 update_build_progress / get_ontology 的结果读出「第 6 步 · 口径 · 已决定 12 / 约 22」，
// 暂定项另写一句；页头渲染进度标签。纯函数 + 静态渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

const { latestBuildProgress, progressOfStep } = await import("../src/features/conversation/buildProgress.ts");
const step = (toolName: string, result: unknown, status = "done") => ({ id: Math.random().toString(36), kind: "ontology", kindLabel: "本体", name: "", toolName, args: {}, argsSummary: "", result: typeof result === "string" ? result : `[step:x] ${JSON.stringify(result)}`, status, children: [] }) as any;
const turn = (steps: any[]) => ({ id: "t" + Math.random(), user: null, items: [{ type: "steps", id: "s", steps }], running: false }) as any;

test("进度：取最近一次；get_ontology 的 build.line 也认；暂定项；没有进度时 null", () => {
  const turns = [
    turn([step("update_build_progress", { line: "第 1 步 · 定范围", step: 1 })]),
    turn([step("list_sources", { platforms: [] }), step("update_build_progress", { line: "第 6 步 · 口径 · 已决定 12 / 约 22", pendingLine: "还有 2 项按推荐暂定，之后再看" })]),
  ];
  assert.deepEqual(latestBuildProgress(turns), { line: "第 6 步 · 口径 · 已决定 12 / 约 22", pending: "还有 2 项按推荐暂定，之后再看" });
  assert.deepEqual(latestBuildProgress([...turns, turn([step("get_ontology", { build: { line: "第 7 步 · 划分 · 已决定 14 / 约 22" }, definition: {} })])]), { line: "第 7 步 · 划分 · 已决定 14 / 约 22" });
  // 结果太长、JSON 解析不了：只认 build.line
  assert.deepEqual(progressOfStep(step("get_ontology", '[step:x] {"id":"o","build":{"line":"第 8 步 · 基准问题","step":8}, "definition": {"types": [ …截断')), { line: "第 8 步 · 基准问题" });
  assert.equal(progressOfStep(step("update_build_progress", { line: "x" }, "error")), null, "失败的不算");
  assert.equal(latestBuildProgress([turn([step("list_sources", {})])]), null);
});

test("页头：有进度时显示进度标签，暂定时用提醒色、悬停看暂定一句", async () => {
  const { ConversationHeader } = await import("../src/features/conversation/ConversationHeader.tsx");
  const base = { title: "搭本体", session: { id: "s1" } as any, data: { resources: [], settings: {} } as any, runs: [], canEdit: true, onRename: async () => {}, menu: null };
  const html = renderToStaticMarkup(h(ConversationHeader, { ...base, turns: [turn([step("update_build_progress", { line: "第 6 步 · 口径 · 已决定 12 / 约 22", pendingLine: "还有 2 项按推荐暂定，之后再看" })])] }));
  assert.match(html, /data-build-progress/);
  assert.match(html, /第 6 步 · 口径 · 已决定 12 \/ 约 22/);
  assert.match(html, /还有 2 项按推荐暂定/);
  const none = renderToStaticMarkup(h(ConversationHeader, { ...base, turns: [] }));
  assert.doesNotMatch(none, /data-build-progress/);
});

test("「让助手完善」的预填写本体名和 id", async () => {
  const { ontologyRefinePrompt } = await import("../src/features/ontology/api.ts");
  assert.equal(ontologyRefinePrompt("共享核心", "core"), "接着完善本体「共享核心」（core）：");
});
