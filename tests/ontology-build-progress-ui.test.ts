// 本体构建会话的页头进度（计划 M2-4 / M2-12）：从最近一次 update_build_progress / get_ontology 的结果读出结构化进度（步骤号、步骤键、已决定、预计、暂定），
// 按界面语言渲染「第 6 步 · 口径 · 已决定 12 / 约 22」，暂定项另写一句；页头渲染进度标签。纯函数 + 静态渲染。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

const { latestBuildProgress, progressOfStep } = await import("../src/features/conversation/buildProgress.ts");
const { buildProgressText } = await import("../shared/ontology/build/progress.ts");
const step = (toolName: string, result: unknown, status = "done") => ({ id: Math.random().toString(36), kind: "ontology", kindLabel: "本体", name: "", toolName, args: {}, argsSummary: "", result: typeof result === "string" ? result : `[step:x] ${JSON.stringify(result)}`, status, children: [] }) as any;
const turn = (steps: any[]) => ({ id: "t" + Math.random(), user: null, items: [{ type: "steps", id: "s", steps }], running: false }) as any;

test("进度：结构化数据，取最近一次；get_ontology 的 build.progress 也认（截断时也认）；没有进度时 null", () => {
  const p6 = { step: 6, stepKey: "build-step::口径", decided: 12, total: 22, pending: 2 };
  const turns = [
    turn([step("update_build_progress", { line: "第 1 步 · 定范围", progress: { step: 1, stepKey: "build-step::定范围", decided: 0, total: 0, pending: 0 } })]),
    turn([step("list_sources", { platforms: [] }), step("update_build_progress", { line: "Step 6", progress: p6, pendingTitles: ["退款算不算 GMV"] })]),
  ];
  assert.deepEqual(latestBuildProgress(turns), { ...p6, pendingTitles: ["退款算不算 GMV"] });
  const p7 = { step: 7, stepKey: "build-step::划分", decided: 14, total: 22, pending: 0 };
  assert.deepEqual(latestBuildProgress([...turns, turn([step("get_ontology", { build: { progress: p7, line: "第 7 步" }, definition: {} })])]), { ...p7, pendingTitles: [] });
  // 结果太长、JSON 解析不了：只认 build.progress（放在 build 的最前面）
  assert.deepEqual(progressOfStep(step("get_ontology", '[step:x] {"id":"o","build":{"progress":{"step":8,"stepKey":"build-step::基准问题","decided":3,"total":5,"pending":0},"line":"第 8 步", "definition": {"types": [ …截断')), { step: 8, stepKey: "build-step::基准问题", decided: 3, total: 5, pending: 0, pendingTitles: [] });
  assert.equal(progressOfStep(step("update_build_progress", { progress: p6 }, "error")), null, "失败的不算");
  assert.equal(progressOfStep(step("update_build_progress", { line: "第 6 步 · 口径" })), null, "只有句子、没有结构化数据的不认");
  assert.equal(latestBuildProgress([turn([step("list_sources", {})])]), null);
});

test("进度句子按界面语言渲染（三语）；用户写的暂定题目原样显示", () => {
  const p = { step: 9, stepKey: "build-step::校验", decided: 7, total: 7, pending: 2, pendingTitles: ["退款算不算 GMV", "Test orders"] };
  assert.equal(buildProgressText(p, "zh").line, "第 9 步 · 校验 · 已决定 7 / 约 7");
  assert.equal(buildProgressText(p, "en").line, "Step 9 · Checks · 7 of about 7 decided");
  assert.equal(buildProgressText(p, "ja").line, "ステップ 9 · チェック · 決定済み 7 / 約 7");
  assert.equal(buildProgressText(p, "en").pending, "2 items are provisionally set to the recommendation, to revisit later: 退款算不算 GMV, Test orders");
  assert.equal(buildProgressText(p, "ja").pending, "2 件は推奨で仮決定中です。あとで見直してください：退款算不算 GMV、Test orders");
  assert.equal(buildProgressText({ ...p, total: 0, decided: 0, pending: 0, pendingTitles: [] }, "en").line, "Step 9 · Checks");
  assert.equal(buildProgressText({ ...p, pending: 0, pendingTitles: [] }, "en").pending, undefined);
});

test("页头：有进度时显示进度标签，暂定时用提醒色、悬停看暂定一句", async () => {
  const { ConversationHeader } = await import("../src/features/conversation/ConversationHeader.tsx");
  const base = { title: "搭本体", session: { id: "s1" } as any, data: { resources: [], settings: {} } as any, runs: [], canEdit: true, onRename: async () => {}, menu: null };
  const html = renderToStaticMarkup(h(ConversationHeader, { ...base, turns: [turn([step("update_build_progress", { progress: { step: 6, stepKey: "build-step::口径", decided: 12, total: 22, pending: 2 }, pendingTitles: ["退款算不算 GMV"] })])] }));
  assert.match(html, /data-build-progress/);
  assert.match(html, /第 6 步 · 口径 · 已决定 12 \/ 约 22/);
  assert.match(html, /还有 2 项按推荐暂定/);
  assert.match(html, /退款算不算 GMV/);
  const none = renderToStaticMarkup(h(ConversationHeader, { ...base, turns: [] }));
  assert.doesNotMatch(none, /data-build-progress/);
});

test("「让助手完善」的预填写本体名，不带「（core）」这类内部标识（走查 8）", async () => {
  const { ontologyRefinePrompt } = await import("../src/features/ontology/api.ts");
  assert.equal(ontologyRefinePrompt("共享核心", "core"), "接着完善共享核心：");
  assert.equal(ontologyRefinePrompt("DTC 投放复盘", "onto_123"), "接着完善场景「DTC 投放复盘」：");
  assert.doesNotMatch(ontologyRefinePrompt("DTC 投放复盘", "onto_123"), /onto_123/);
});
