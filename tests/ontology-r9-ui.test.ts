// 真实模型走查 9 的界面修正（静态渲染）：
// - 页头搭建标签：细的进度能读全（按钮带悬停全文，点开弹出完整进度），窄屏换到第二行；
// - 提问卡选项标题能换行，不截断；
// - 输入框底栏：运行状态可以收缩，停止键不收缩（420 宽下不被挤出去）；放不下时先截「运行中 · 用时」。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

const step = (toolName: string, result: unknown) => ({ id: "x", kind: "ontology", kindLabel: "本体", name: "", toolName, args: {}, argsSummary: "", result: `[step:x] ${JSON.stringify(result)}`, status: "done", children: [] }) as any;
const turn = (steps: any[]) => ({ id: "t", user: null, items: [{ type: "steps", id: "s", steps }], running: false }) as any;

test("页头搭建标签：本体搭建时是一个按钮，悬停看细的进度、点开弹出完整进度；标签不换行，窄屏换到第二行", async () => {
  const { ConversationHeader } = await import("../src/features/conversation/ConversationHeader.tsx");
  const base = { title: "从零搭建门店活动", session: { id: "s1", build: { kind: "ontology", active: true, step: 1, total: 5 } } as any, data: { resources: [], settings: {} } as any, runs: [], canEdit: true, onRename: async () => {}, menu: null };
  const html = renderToStaticMarkup(h(ConversationHeader, { ...base, turns: [turn([step("update_build_progress", { progress: { step: 1, stepKey: "build-step::定范围", decided: 0, total: 14, pending: 0 } })])] }));
  assert.match(html, /<button[^>]*data-build-badge[^>]*title="第 1 步 · 定范围 · 已决定 0 \/ 约 14"/);
  assert.match(html, /aria-haspopup="dialog"/);
  assert.match(html, /data-build-header="true" class="[^"]*max-sm:basis-full/);
  assert.match(html, /whitespace-nowrap/);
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

test("输入框底栏：运行状态可以收缩，放不下时先截用时", async () => {
  const { RunStatusBar } = await import("../src/features/conversation/RunStatus.tsx");
  const html = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 1, failed: 1, awaiting: 1 }, startedAt: Date.now() - 13_000, scrollRoot: null }));
  const bar = html.match(/<span data-run-status="true"[^>]*class="([^"]*)"/);
  assert.ok(bar, html);
  assert.match(bar![1], /\bshrink\b/);
  assert.doesNotMatch(bar![1], /shrink-0/);
  // 放不下时先截「运行中 · 用时」，待处理不收缩（底栏不写失败数：运行没结束时的失败都是中途的，calm-failures.test.ts）
  assert.match(html, /data-run-status-part="running" class="[^"]*min-w-0 shrink overflow-hidden/);
  assert.doesNotMatch(html, /data-run-status-part="failed"/);
  assert.match(html, /data-run-status-part="awaiting" class="[^"]*shrink-0/);
});
