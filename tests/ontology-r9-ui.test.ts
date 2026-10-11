// 真实模型走查 9 的界面修正（静态渲染）：
// - 页头构建进度：截断时能读全（按钮带悬停全文，点开弹出完整进度）；
// - 提问卡选项标题能换行，不截断；
// - 输入框底栏：运行状态可以收缩，停止键不收缩（420 宽下不被挤出去）；窄时有失败 / 待处理就先省掉「运行中 · 用时」。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

const step = (toolName: string, result: unknown) => ({ id: "x", kind: "ontology", kindLabel: "本体", name: "", toolName, args: {}, argsSummary: "", result: `[step:x] ${JSON.stringify(result)}`, status: "done", children: [] }) as any;
const turn = (steps: any[]) => ({ id: "t", user: null, items: [{ type: "steps", id: "s", steps }], running: false }) as any;

test("页头构建进度是一个按钮：悬停看全文、点开弹出完整进度（aria-label 写全文）", async () => {
  const { ConversationHeader } = await import("../src/features/conversation/ConversationHeader.tsx");
  const base = { title: "从零搭建门店活动", session: { id: "s1" } as any, data: { resources: [], settings: {} } as any, runs: [], canEdit: true, onRename: async () => {}, menu: null };
  const html = renderToStaticMarkup(h(ConversationHeader, { ...base, turns: [turn([step("update_build_progress", { progress: { step: 1, stepKey: "build-step::定范围", decided: 0, total: 14, pending: 0 } })])] }));
  assert.match(html, /<button[^>]*data-build-progress/);
  assert.match(html, /aria-label="构建进度：第 1 步 · 定范围 · 已决定 0 \/ 约 14"/);
  assert.match(html, /aria-haspopup="dialog"/);
});

test("提问卡选项标题可以换行，不截断", async () => {
  const { SchemaForm } = await import("../src/components/SchemaForm.tsx");
  const schema = {
    type: "object",
    properties: {
      where: { type: "string", title: "门店活动的数据现在在哪", oneOf: [{ const: "sheet", title: "我们自己的表格（门店清单、活动表、销售流水）", description: "你上传 CSV / Excel，我直接读", "x-kumi-recommended": true }, { const: "pos", title: "公司内部系统" }] },
    },
  };
  const html = renderToStaticMarkup(h(SchemaForm, { schema: schema as never, value: {}, onChange: () => {}, idPrefix: "q" }));
  const title = html.match(/<span data-option-title="true" class="([^"]*)">我们自己的表格/);
  assert.ok(title, html);
  assert.doesNotMatch(title![1], /truncate/);
  assert.match(title![1], /break-words/);
});

test("输入框底栏：运行状态可以收缩，有失败 / 待处理时窄处先省掉用时", async () => {
  const { RunStatusBar } = await import("../src/features/conversation/RunStatus.tsx");
  const html = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 1, failed: 1, awaiting: 1 }, startedAt: Date.now() - 13_000, scrollRoot: null }));
  const bar = html.match(/<span data-run-status="true"[^>]*class="([^"]*)"/);
  assert.ok(bar, html);
  assert.match(bar![1], /\bshrink\b/);
  assert.doesNotMatch(bar![1], /shrink-0/);
  assert.match(html, /data-run-status-part="running" class="[^"]*hidden @min-\[400px\]:inline-flex/);
  // 只有「运行中」时照常显示
  const only = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 1, failed: 0, awaiting: 0 }, startedAt: Date.now(), scrollRoot: null }));
  assert.doesNotMatch(only, /data-run-status-part="running" class="[^"]*hidden/);
});
