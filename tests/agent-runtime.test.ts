import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { REASONING_OPTIONS, providerOptions, rangeHelp, reasoningHint } from "../src/features/agents/runtime.ts";
import { MemorySection, RuntimeSection } from "../src/features/agents/editor/RuntimeSections.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

const p = (id: string, data: any) => ({ id, kind: "provider", name: "团队默认模型", data }) as any;

test("providerOptions：演示模型排第一；选项写出模型、协议与是否支持推理；已删除的连接留一个占位选项", () => {
  const res = [p("prov_1", { model: "gpt-5", protocol: "openai", supportsReasoning: true }), p("prov_2", { model: "claude", protocol: "anthropic" })];
  const opts = providerOptions(res, "demo");
  assert.deepEqual(opts.map((o) => o.value), ["demo", "prov_1", "prov_2"]);
  assert.equal(opts[0].label, "演示模型 · 固定流程，无真实模型调用");
  assert.equal(opts[1].label, "团队默认模型 · gpt-5 · OpenAI 兼容 · 支持推理");
  assert.equal(opts[2].label, "团队默认模型 · claude · Anthropic · 不支持推理");
  assert.deepEqual(providerOptions(res, "prov_gone").at(-1), { value: "prov_gone", label: "已删除的模型连接" });
});

test("reasoningHint：所选连接不支持推理时提示档位不会生效；支持时不提示（spec §9.2）", () => {
  const res = [p("prov_1", { supportsReasoning: true }), p("prov_2", { supportsReasoning: false })];
  assert.equal(reasoningHint("prov_1", res), null);
  assert.equal(reasoningHint("prov_2", res), "这个模型连接不支持推理，档位不会生效");
  assert.equal(reasoningHint("demo", res), "演示模型不使用推理，档位不会生效");
  assert.equal(reasoningHint("prov_gone", res), null);
});

test("rangeHelp：范围与单位写进说明，后面接基线的说明文字（字段名取自 FIELD_LABEL，不带单位）", () => {
  assert.equal(rangeHelp("maxTurns"), "范围 1–200。一轮包含一次模型响应及其工具调用。");
  assert.equal(rangeHelp("maxTokens"), "范围 256–32000。");
  assert.equal(rangeHelp("timeoutSeconds"), "范围 15–7200 秒。包含等待工具确认的时间。");
  assert.equal(REASONING_OPTIONS.length, 7);
});

const form = (data: any) => ({ draft: draftFromConfig("A", { prompt: "p", ...data }), shown: {}, set() {}, touch() {} }) as any;

test("MemorySection：长期记忆关闭时「允许保存记忆」禁用并说明原因；查看者不禁用（只读 ≠ 禁用）", () => {
  const editor = renderToStaticMarkup(h(MemorySection, { form: form({ memoryEnabled: false, memoryWrite: true }), readOnly: false, data: {} as any, agentId: "a" }));
  assert.match(editor, /<button[^>]*disabled=""[^>]*aria-label="允许保存记忆"/);
  assert.match(editor, /先开启「使用长期记忆」/);
  const viewer = renderToStaticMarkup(h(MemorySection, { form: form({ memoryEnabled: false, memoryWrite: true }), readOnly: true, data: {} as any, agentId: "a" }));
  const sw = viewer.match(/<button[^>]*aria-label="允许保存记忆"[^>]*>/)?.[0] ?? "";
  assert.ok(sw, "找得到开关");
  assert.doesNotMatch(sw, /\sdisabled=""/);
  assert.match(sw, /aria-disabled="true"/);
});

test("RuntimeSection：查看者只读不禁用——数字框是 readOnly，选择器 aria-disabled，都不带 disabled", () => {
  const html = renderToStaticMarkup(h(RuntimeSection, { form: form({}), readOnly: true, data: { resources: [] } as any, agentId: "a" }));
  const inputs = html.match(/<input[^>]*>/g) ?? [];
  assert.ok(inputs.length >= 5, "五个数字字段都渲染了");
  for (const i of inputs) {
    assert.match(i, /readOnly=""/);
    assert.doesNotMatch(i, /\sdisabled=""/);
  }
  const triggers = html.match(/<button[^>]*role="combobox"[^>]*>/g) ?? [];
  assert.ok(triggers.length >= 2, "模型连接与推理档位两个选择器");
  for (const t of triggers) {
    assert.match(t, /aria-disabled="true"/);
    assert.doesNotMatch(t, /\sdisabled=""/);
  }
});

test("MemorySection：「允许产出资产」开关反映 draft.artifactEnabled（老数据按 !== false 读取的兜底在 Task 1 测）", () => {
  const on = renderToStaticMarkup(h(MemorySection, { form: form({ artifactEnabled: true }), readOnly: false, data: {} as any, agentId: "a" }));
  assert.match(on, /<button[^>]*role="switch"[^>]*aria-checked="true"[^>]*aria-label="允许产出资产"/);
  const off = renderToStaticMarkup(h(MemorySection, { form: form({ artifactEnabled: false }), readOnly: false, data: {} as any, agentId: "a" }));
  assert.match(off, /<button[^>]*role="switch"[^>]*aria-checked="false"[^>]*aria-label="允许产出资产"/);
});
