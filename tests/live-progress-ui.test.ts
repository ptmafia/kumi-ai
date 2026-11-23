/**
 * 长时间取数的分步进度在界面上（runState → model → WorkCard，文案 toolProgress.ts）：
 * 进行中这一步下面一行小字实时写在做什么；读屏只播粗的一句（aria-live polite）；这一步结束后进度消失、照常显示结果；
 * 刷新 / 重连后从头重放事件，显示最近一次进度；运行结束后的历史里没有进度。
 * 浏览器里的 420 / 1280 截图见 scripts/live-progress-walkthrough.mjs。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { WorkCard } from "../src/features/conversation/WorkCard.tsx";
import { workLayout } from "../src/features/conversation/workLayout.ts";
import { initialLive, liveReducer, type LiveState, type RunEvent } from "../src/features/conversation/runState.ts";
import { announceText, progressText } from "../src/features/conversation/toolProgress.ts";
import { translate } from "../shared/i18n/index.ts";
import type { StepProgress } from "../src/features/conversation/types.ts";

const label = createLabeler([] as any, new Map());
const T0 = 1_700_000_000_000;
const user: any = { id: "u1", role: "user", content: "9 月每天的花费", data: { role: "user", content: [{ type: "text", text: "9 月每天的花费" }] }, runId: "r1", createdAt: T0 };
const asst: any = {
  id: "a1",
  role: "assistant",
  content: "",
  data: { role: "assistant", content: [{ type: "toolCall", id: "c0", name: "compute_metric", arguments: { metric: "spend", periodKind: "calendar", period: { from: "2026-09-01", to: "2026-09-30" } } }], timestamp: T0 + 1000 },
  runId: "r1",
  createdAt: T0 + 1000,
};
const resultMsg: any = { id: "t1", role: "toolResult", content: '{"total":{"value":900}}', data: { role: "toolResult", toolCallId: "c0", toolName: "compute_metric", content: [{ type: "text", text: '{"total":{"value":900}}' }], isError: false, timestamp: T0 + 30_000, durationMs: 28_000 }, runId: "r1", createdAt: T0 + 30_000 };

let id = 0;
const ev = (type: string, data: any, createdAt: number): RunEvent => ({ id: ++id, type, data, createdAt });
const started = ev("tool_started", { callId: "c0", name: "compute_metric", args: {} }, T0 + 2000);
const progress = (items: any[], at: number) => ev("tool_progress", { callId: "c0", items }, at);
const finished = ev("tool_finished", { callId: "c0", name: "compute_metric", isError: false, result: { content: [{ type: "text", text: '{"total":{"value":900}}' }] }, durationMs: 28_000 }, T0 + 30_000);

const reduce = (events: RunEvent[], s: LiveState = liveReducer(initialLive([user, asst], "r1"), { type: "reset", messages: [user, asst], runId: "r1" })) => {
  for (const e of events) s = liveReducer(s, { type: "event", event: e, epoch: s.epoch });
  return s;
};
const build = (s: LiveState, o: Partial<BuildInput> = {}) => buildTurns({ messages: s.messages, running: s.running, partial: "", tools: s.tools, approvals: [], notices: [], error: null, label, ...o });
const card = (s: LiveState) => {
  const [turn] = build(s);
  return renderToStaticMarkup(h(WorkCard, { card: workLayout(turn).card!, task: turn.task }));
};

test("进行中：最近一次进度挂在这一步上，工作卡片这一步下面一行小字写在做什么 · 已用时间；读屏另有 polite 的一句", () => {
  const s = reduce([started, progress([{ platform: "Meta", kind: "fetch", done: 1, total: 8 }], T0 + 4000), progress([{ platform: "Meta", kind: "fetch", done: 3, total: 8 }], T0 + 9000)]);
  assert.deepEqual(s.tools.c0.progress, { items: [{ platform: "Meta", kind: "fetch", done: 3, total: 8 }], at: T0 + 9000 });
  const [turn] = build(s);
  const step = turn.items.flatMap((i: any) => (i.type === "steps" ? i.steps : []))[0];
  assert.deepEqual(step.progress, { items: [{ platform: "Meta", kind: "fetch", done: 3, total: 8 }], at: T0 + 9000, since: T0 + 2000 });
  const html = card(s);
  assert.match(html, /data-work-progress[^>]*>正在从 Meta 取数 · 已取 3\/8 段 · /);
  assert.match(html, /data-work-progress-live[^>]*aria-live="polite"|aria-live="polite"[^>]*data-work-progress-live/);
  assert.match(html, /aria-live="polite"[^>]*>正在从 Meta 取数…</);
});

test("结束后：进度消失，照常显示结果；晚到的进度不再挂上去", () => {
  const s = reduce([started, progress([{ platform: "Meta", kind: "fetch", done: 7, total: 8 }], T0 + 9000), finished, progress([{ platform: "Meta", kind: "fetch", done: 8, total: 8 }], T0 + 30_001)]);
  assert.equal(s.tools.c0.status, "done");
  assert.equal(s.tools.c0.progress, undefined);
  const html = card({ ...s, running: false, messages: [user, asst, resultMsg] });
  assert.doesNotMatch(html, /data-work-progress/);
  assert.doesNotMatch(html, /已取 \d+\/\d+ 段/);
  // 历史（刷新后从会话详情读、没有实时工具状态）：也没有
  const hist = renderToStaticMarkup(h(WorkCard, { card: workLayout(buildTurns({ messages: [user, asst, resultMsg], running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label })[0]).card!, defaultExpanded: true }));
  assert.doesNotMatch(hist, /data-work-progress/);
});

test("刷新 / 重连：从头重放事件，显示最近一次进度；乱的进度事件不报错、不改状态", () => {
  const events = [started, progress([{ platform: "Meta", kind: "split", attempt: 1 }], T0 + 5000), progress([{ platform: "Meta", kind: "fetch", done: 4, total: 9 }], T0 + 8000)];
  const first = reduce(events);
  // 新的一代订阅（reset）从头重放同样的事件
  let again = liveReducer(first, { type: "reset", messages: [user, asst], runId: "r1" });
  again = reduce(events, again);
  assert.deepEqual(again.tools.c0.progress, first.tools.c0.progress);
  assert.match(card(again), /已取 4\/9 段/);
  const same = reduce([ev("tool_progress", { callId: "c0", items: "boom" }, T0 + 9000), ev("tool_progress", null, T0 + 9001), ev("tool_progress", { callId: "nope", items: [{ platform: "Meta", kind: "fetch", done: 1, total: 2 }] }, T0 + 9002)], again);
  assert.deepEqual(same.tools, again.tools);
});

const P = (items: any[], o: Partial<StepProgress> = {}): StepProgress => ({ items, at: T0, since: T0 - 12_000, ...o });

test("文案：分段、限流（等完了改回取数）、拆小再取、读库存、几个平台同时取", () => {
  assert.equal(progressText(P([{ platform: "Meta", kind: "fetch", done: 3, total: 8 }]), T0), "正在从 Meta 取数 · 已取 3/8 段 · 12 秒");
  assert.equal(progressText(P([{ platform: "Shopify", kind: "fetch", done: 0, total: 1 }]), T0), "正在从 Shopify 取数… · 12 秒");
  const wait = P([{ platform: "Meta", kind: "wait", seconds: 5 }]);
  assert.equal(progressText(wait, T0 + 1000), "Meta 限流，等 5 秒后继续 · 13 秒");
  assert.equal(progressText(wait, T0 + 6000), "正在从 Meta 取数… · 18 秒", "等完了不再挂着「等 5 秒」");
  assert.equal(progressText(P([{ platform: "Meta", kind: "split", attempt: 2 }]), T0), "数据量大，拆小了再取（第 2 次） · 12 秒");
  assert.equal(progressText(P([{ platform: "Shopify", kind: "read", count: 1 }]), T0), "从 Shopify 读 1 件商品的库存 · 12 秒");
  assert.equal(progressText(P([{ platform: "Shopify", kind: "read", count: 3 }]), T0), "从 Shopify 读 3 件商品的库存 · 12 秒");
  assert.equal(progressText(P([{ platform: "Meta", kind: "fetch", done: 2, total: 4 }, { platform: "Google Ads", kind: "fetch", done: 1, total: 2 }]), T0), "正在从 Meta 取数 · 已取 2/4 段；正在从 Google Ads 取数 · 已取 1/2 段 · 12 秒");
  // 读屏只说在做什么：段数变了不变
  assert.equal(announceText(P([{ platform: "Meta", kind: "fetch", done: 3, total: 8 }]), T0), announceText(P([{ platform: "Meta", kind: "fetch", done: 4, total: 8 }]), T0));
  assert.equal(announceText(wait, T0), "Meta 限流，稍后继续");
});

test("英文、日文都有译文，平台名与数字照填", () => {
  const keys: [string, Record<string, string | number>][] = [
    ["正在从 {platform} 取数…", { platform: "Meta" }],
    ["正在从 {platform} 取数 · 已取 {done}/{total} 段", { platform: "Meta", done: 3, total: 8 }],
    ["{platform} 限流，等 {seconds} 秒后继续", { platform: "Meta", seconds: 5 }],
    ["数据量大，拆小了再取（第 {n} 次）", { n: 2 }],
    ["从 {platform} 读 1 件商品的库存", { platform: "Shopify" }],
    ["从 {platform} 读 {count} 件商品的库存", { platform: "Shopify", count: 3 }],
    ["{platform} 限流，稍后继续", { platform: "Meta" }],
    ["数据量大，拆小了再取", {}],
  ];
  for (const lang of ["en", "ja"] as const)
    for (const [k, params] of keys) {
      const out = translate(lang, k, params);
      assert.notEqual(out, translate("zh", k, params), `${lang} 缺译：${k}`);
      if (lang === "en") assert.doesNotMatch(out, /[一-鿿]/, out);
      for (const v of Object.values(params)) assert.ok(out.includes(String(v)), `${lang}：${out} 少了 ${v}`);
    }
  assert.equal(translate("en", "正在从 {platform} 取数 · 已取 {done}/{total} 段", { platform: "Meta", done: 3, total: 8 }), "Fetching data from Meta · 3 of 8 parts done");
});

test("限流等待和段数一起推来时：等待结束前显示等待，结束后显示段数", () => {
  const p = P([{ platform: "Meta", kind: "wait", seconds: 3 }, { platform: "Meta", kind: "fetch", done: 3, total: 8 }]);
  assert.equal(progressText(p, T0 + 1000), "Meta 限流，等 3 秒后继续 · 13 秒");
  assert.equal(progressText(p, T0 + 4000), "正在从 Meta 取数 · 已取 3/8 段 · 16 秒");
  assert.equal(announceText(p, T0 + 1000), "Meta 限流，稍后继续");
  assert.equal(announceText(p, T0 + 4000), "正在从 Meta 取数…");
});

test("rowLabel 是纯文本：行内代码的反引号、加粗记号不进细条（流式到一半只剩半个反引号也不露出，Task 8 评审 M9）", async () => {
  const { rowLabel } = await import("../src/features/conversation/workLayout.ts");
  const row = (text: string) => ({ text, steps: [] }) as never;
  assert.equal(rowLabel(row("域名 `")), "域名");
  assert.equal(rowLabel(row("域名 `shop.brand.com` **已添加**。")), "域名 shop.brand.com 已添加");
});
