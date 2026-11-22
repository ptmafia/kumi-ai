// 区块数据建议的「看改动」（Task 16 评审 I2 / Minor 1）：jsdom 里真实挂载。
// - 预览开在另一层（打开函数用替身）：用户编辑器的历史不动；退出就销毁那一层，编辑器的「看改动中」标志跟着回去；
// - 看改动期间 AI 改好了一笔（onEdited）/ 发消息（beforeSend）/ AI 开始改（setAiRunning(true)）都先退出对照：useLpEditor 在应用之前调 previewGuard；
// - 打开还没完成时就退出了：打开好的那一层直接销毁、不挂上。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";

const dom = new JSDOM("<!doctype html><div id=root></div>", { url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
g.IS_REACT_ACT_ENVIRONMENT = true;
g.requestAnimationFrame ??= (cb: (n: number) => void) => setTimeout(() => cb(0), 0);
g.localStorage ??= dom.window.localStorage;
const { createRoot } = await import("react-dom/client");

const details = {
  kind: "lp_block_suggestions",
  v: 1,
  pageId: "lp1",
  pageName: "页",
  sessionId: "s1",
  baseRev: 3,
  device: "pc",
  range: null,
  version: 1,
  level: "blocks",
  createdAt: 0,
  suggestions: [
    { key: "s1", title: "改标题", why: null, evidence: [], ops: [{ op: "set", id: "t1", text: "新" }], changes: [{ id: "t1", block: "首屏", kind: "text", before: "旧", after: "新" }], summary: [], touched: [] },
    { key: "s2", title: "挪一块", why: null, evidence: [], ops: [{ op: "move", id: "b2", parentId: "root", index: 0 }], changes: [{ id: "b2", block: "痛点", kind: "move", to: "首屏" }], summary: [], touched: [] },
  ],
} as never;

test("看改动在另一层：退出 / AI 改好一笔 / 发消息 / AI 开始改都先拆掉预览层；用户编辑器不动", async () => {
  const { useSuggestionHostValue } = await import("../src/features/landing-pages/editor/block-data/suggestionHost.tsx");
  // 画布容器（预览层挂在它的父元素里）
  document.getElementById("root")!.insertAdjacentHTML("afterend", `<div id="canvas-host"><div data-lp-canvas-mount data-lp-focus-only="pc"></div></div>`);
  let guard: (() => void) | null = null;
  const previewing: boolean[] = [];
  const mainCalls: string[] = [];
  const handle = {
    clearSelection: () => mainCalls.push("clearSelection"),
    inspector: () => ({ open: false }),
    closeInspector: () => mainCalls.push("closeInspector"),
    highlight: () => {},
    history: () => ({ version: 7 }),
  };
  const ed = {
    id: "lp1",
    handle,
    canEdit: true,
    aiRunning: false,
    draft: { status: "saved", rev: 3, flush: async () => {} },
    setPreviewGuard: (fn: (() => void) | null) => void (guard = fn),
    setPreviewing: (on: boolean) => void previewing.push(on),
    revertApplied: () => {},
    reload: async () => {},
    onEdited: () => {},
    askAi: () => {},
  } as never;
  const opened: { ops: unknown[]; changed: string[]; focusOnly: string | null | undefined; destroyed: number }[] = [];
  let release: (() => void) | null = null;
  let hold = false;
  const opener = async (o: { ops: unknown[]; changed: string[]; focusOnly?: string | null }) => {
    const rec = { ops: o.ops, changed: o.changed, focusOnly: o.focusOnly, destroyed: 0 };
    opened.push(rec);
    if (hold) await new Promise<void>((r) => (release = r));
    return { handle: { highlight: () => {} } as never, focusOn: () => {}, destroy: () => void rec.destroyed++ };
  };
  let host: ReturnType<typeof useSuggestionHostValue> = null!;
  function Probe() {
    host = useSuggestionHostValue(ed, undefined, opener as never);
    return h("div");
  }
  const root = createRoot(document.getElementById("root")!);
  await act(async () => root.render(h(Probe)));
  assert.equal(typeof guard, "function", "注册了 previewGuard");

  // 看第 1 条：预览层拿到这组 op 与要强调的那几处、专注布局同一帧；用户画布清掉选中
  await act(async () => host.startPreview("c1", details, "s1"));
  assert.equal(host.preview?.suggestion.key, "s1");
  assert.deepEqual(opened[0], { ops: [{ op: "set", id: "t1", text: "新" }], changed: ["t1"], focusOnly: "pc", destroyed: 0 });
  assert.deepEqual(mainCalls, ["clearSelection"]);
  assert.deepEqual(previewing, [true]);

  // AI 改好了一笔 / 发消息 / AI 开始改：useLpEditor 在应用前调 guard → 预览层拆掉、标志回去
  await act(async () => guard!());
  assert.equal(host.preview, null);
  assert.equal(opened[0].destroyed, 1);
  assert.deepEqual(previewing, [true, false]);

  // 换一条看：上一层先拆
  await act(async () => host.startPreview("c1", details, "s1"));
  await act(async () => host.startPreview("c1", details, "s2"));
  assert.equal(opened[1].destroyed, 1, "换一条时上一层拆掉");
  assert.equal((host as { preview: { suggestion: { key: string } } | null }).preview?.suggestion.key, "s2");
  await act(async () => host.endPreview());
  assert.equal(opened[2].destroyed, 1);

  // 打开还没好就退出：好了之后直接销毁、不挂上
  hold = true;
  let pending!: Promise<void>;
  await act(async () => void (pending = host.startPreview("c1", details, "s1")));
  assert.equal(host.opening, "s1");
  await act(async () => host.endPreview());
  await act(async () => {
    release!();
    await pending;
  });
  assert.equal(host.preview, null);
  assert.equal(opened[3].destroyed, 1, "迟到的那一层直接销毁");
  await act(async () => root.unmount());
  assert.equal(guard, null, "卸载时注销");
});

test("useLpEditor：onEdited / beforeSend / AI 开始改之前先调 previewGuard，AI 结束时不调", async () => {
  // 页面接口替身：编辑器不挂（没有画布容器），只测钩子的调用顺序
  g.fetch = async () => new Response(JSON.stringify({ id: "lp1", name: "页", draft: "", draftRev: 3, settings: {}, permission: "edit" }), { status: 200, headers: { "content-type": "application/json" } });
  const { useLpEditor } = await import("../src/features/landing-pages/editor/useLpEditor.ts");
  let ed: ReturnType<typeof useLpEditor> = null!;
  function Probe() {
    ed = useLpEditor("lp1", "owner");
    return h("div");
  }
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(h(Probe)));
  const order: string[] = [];
  await act(async () => ed.setPreviewGuard(() => order.push("guard")));
  await act(async () => ed.onEdited({ assetId: "lp1", module: "landing_page", rev: 9, baseRev: 8, label: "x", ops: [] } as never));
  assert.deepEqual(order, ["guard"], "AI 改好一笔前先退出对照");
  await act(async () => void (await ed.beforeSend().catch(() => {})));
  assert.deepEqual(order, ["guard", "guard"], "发消息前先退出对照");
  await act(async () => ed.setAiRunning(true));
  assert.deepEqual(order, ["guard", "guard", "guard"], "AI 开始改前先退出对照");
  await act(async () => ed.setAiRunning(false));
  assert.equal(order.length, 3, "AI 结束时不调");
  await act(async () => root.unmount());
});
