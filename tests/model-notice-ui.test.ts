/**
 * Kumi 的模型低于推荐水平时关键环节的一行提示（fix/sp-speed-model）的前端：src/features/conversation/ModelNoticeLine.tsx、runState、
 * 「换模型」打开「Kumi 助手」并定位到默认模型（#/settings/assistant?focus=model）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initialLive, liveReducer, type RunEvent } from "../src/features/conversation/runState.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { ModelNoticeLine, modelNoticeText } from "../src/features/conversation/ModelNoticeLine.tsx";
import { parseHash, toHash } from "../src/app/routes.ts";

let id = 0;
const ev = (type: string, data: any = {}): { type: "event"; event: RunEvent; epoch: number } => ({ type: "event", event: { id: ++id, type, data, createdAt: Date.now() }, epoch: 0 });
const model = { moment: "table" as const, current: "GPT-5.6 Luna", recommended: "Claude Sonnet 5.5" };

test("run_notice 带 data.model：进到这一轮的条目里（回放同一事件不重复），别的提示照旧", () => {
  const e = ev("run_notice", { tone: "info", text: "这一步对模型要求高……", model });
  const s = [e, e, ev("run_notice", { tone: "info", text: "已请 Agent 核对后重写回答" })].reduce(liveReducer, initialLive([], "r1"));
  assert.equal(s.notices.filter((n) => n.model).length, 1);
  assert.equal(s.notices.length, 2);
  const turns = buildTurns({ messages: [{ id: "u1", role: "user", content: "这是线索表", data: {}, runId: "r1", createdAt: 1 } as any], running: true, partial: "", tools: {}, approvals: [], notices: s.notices, error: null } as any);
  const item = turns.at(-1)!.items.find((i) => i.type === "notice" && "model" in i && i.model) as any;
  assert.deepEqual(item.model, model);
  // 形状不对的不当成换模型提示
  const bad = [ev("run_notice", { text: "x", model: { moment: "nope", current: 1 } })].reduce(liveReducer, initialLive([], "r1"));
  assert.equal(bad.notices[0].model, undefined);
});

test("一行文字按环节写原因和推荐；所有者有「换模型」，别人只写请所有者换", () => {
  assert.equal(modelNoticeText(model, true), "分析表格对模型要求高，现在用的「GPT-5.6 Luna」可能算不全。推荐换成 Claude Sonnet 5.5。");
  assert.match(modelNoticeText({ ...model, moment: "metric_change" }, true), /^改口径对模型要求高/);
  assert.match(modelNoticeText({ ...model, moment: "multi_hop" }, true), /^跨层级的问法对模型要求高/);
  assert.match(modelNoticeText(model, false), /请工作空间所有者在 Kumi 设置里换。$/);
  const owner = renderToStaticMarkup(h(ModelNoticeLine, { notice: model, canChange: true }));
  assert.match(owner, /data-model-notice="table"/);
  assert.match(owner, />换模型</);
  assert.doesNotMatch(renderToStaticMarkup(h(ModelNoticeLine, { notice: model, canChange: false })), /换模型/);
});

test("「换模型」的去处：#/settings/assistant?focus=model，来回解析一致", () => {
  const r = { name: "settings", tab: "assistant", focus: "model" } as const;
  assert.equal(toHash(r), "#/settings/assistant?focus=model");
  assert.deepEqual(parseHash("#/settings/assistant?focus=model"), r);
  assert.deepEqual(parseHash("#/settings/models?focus=model"), { name: "settings", tab: "models" }, "只有 Kumi 助手认 focus");
});
