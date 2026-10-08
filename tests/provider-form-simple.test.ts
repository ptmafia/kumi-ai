/**
 * 走查 K-29：模型连接表单对业务用户太技术。新建时默认用「常用服务商」（内置列表），只露名称、服务商、模型、API Key；
 * 单价、上下文窗口、缓存、重试、模型能力都收进「高级设置」，默认值从内置列表带出。连接名称留空时用模型名。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { newProviderDraft, providerDraftFrom, withBuiltinModel } from "../src/features/settings/providers/providerForm.ts";
import { ProviderFields } from "../src/features/settings/providers/ProviderFields.tsx";

const catalog = [
  { id: "openai", name: "OpenAI", models: [
    { id: "gpt-x", name: "GPT X", api: "openai-responses", contextWindow: 400000, maxTokens: 32000, reasoning: true, input: ["text", "image"], cost: { input: 2, output: 8, cacheRead: 0, cacheWrite: 0 } },
    { id: "gpt-y", name: "GPT Y", api: "openai-responses", contextWindow: 128000, maxTokens: 32000, reasoning: false, input: ["text"], cost: { input: 1, output: 4, cacheRead: 0, cacheWrite: 0 } },
  ] },
] as any;

test("newProviderDraft：新建连接默认是常用服务商（内置列表），不用填 Base URL", () => {
  const d = newProviderDraft();
  assert.equal(d.protocol, "builtin");
  assert.equal(d.baseUrl, "");
});

test("withBuiltinModel：连接名称留空时用模型名；换模型时跟着换；自己写过的名字不动", () => {
  const a = withBuiltinModel(newProviderDraft(), "openai", "gpt-x", catalog);
  assert.equal(a.name, "GPT X");
  assert.equal(withBuiltinModel(a, "openai", "gpt-y", catalog).name, "GPT Y");
  assert.equal(withBuiltinModel({ ...a, name: "团队默认模型" }, "openai", "gpt-y", catalog).name, "团队默认模型");
});

const visiblePart = (html: string) => html.split("<details")[0];

test("ProviderFields：常用服务商只露名称、服务商、模型、API Key；单价、上下文、能力在「高级设置」里", () => {
  const html = renderToStaticMarkup(h(ProviderFields, { draft: newProviderDraft(), errors: {}, onChange() {}, isNew: true, hasSecret: false, readOnly: false, catalogue: [], builtinCatalog: catalog }));
  const top = visiblePart(html);
  for (const id of ["provider-name", "provider-builtin-provider", "provider-builtin-model", "provider-secret"]) assert.match(top, new RegExp(`id="${id}"`));
  for (const hidden of ["输入单价", "上下文窗口（tokens）", "模型能力", "失败重试次数", "Base URL"]) assert.doesNotMatch(top, new RegExp(hidden), `${hidden} 不该在第一屏`);
  assert.match(html, /<details[^>]*>.*输入单价.*模型能力/s);
});

test("ProviderFields：自定义接口（OpenAI 兼容）露 Base URL 与模型 ID，单价同样在「高级设置」里", () => {
  const draft = { ...providerDraftFrom(null), protocol: "openai" as const };
  const top = visiblePart(renderToStaticMarkup(h(ProviderFields, { draft, errors: {}, onChange() {}, isNew: true, hasSecret: false, readOnly: false, catalogue: [] })));
  assert.match(top, /Base URL/);
  assert.match(top, /id="provider-model"/);
  assert.doesNotMatch(top, /输入单价/);
});

test("ProviderFields：「高级设置」里的字段出错时自动展开", () => {
  const html = renderToStaticMarkup(h(ProviderFields, { draft: newProviderDraft(), errors: { inputCost: "请输入 0 到 10000 之间的数字" }, onChange() {}, isNew: true, hasSecret: false, readOnly: false, catalogue: [] }));
  assert.match(html, /<details open=""/);
});

test("ProviderFields：服务商、模型还没选时下拉显示占位文字，不是空白", () => {
  const html = renderToStaticMarkup(h(ProviderFields, { draft: newProviderDraft(), errors: {}, onChange() {}, isNew: true, hasSecret: false, readOnly: false, catalogue: [], builtinCatalog: catalog }));
  assert.match(html, /选择服务商…/);
  assert.match(html, /先选服务商/);
  const picked = renderToStaticMarkup(h(ProviderFields, { draft: { ...newProviderDraft(), builtinProvider: "openai" }, errors: {}, onChange() {}, isNew: true, hasSecret: false, readOnly: false, catalogue: [], builtinCatalog: catalog }));
  assert.match(picked, /选择模型…/);
});

test("添加 / 改模型连接的底栏：主按钮是「测试并保存」（先测，通过才存），左下是次要的「仍然保存」；没有改动时主按钮是「测试」（用户决定 2026-10-09）", async () => {
  const { providerFooter } = await import("../src/features/settings/providers/providerForm.ts");
  assert.deepEqual(providerFooter({ readOnly: false, testSaves: true, done: false }), { primary: "测试并保存", secondary: "取消", start: "仍然保存" });
  assert.deepEqual(providerFooter({ readOnly: false, testSaves: false, done: false }), { primary: "测试", secondary: "关闭", start: null });
  assert.deepEqual(providerFooter({ readOnly: false, testSaves: false, done: true }), { primary: "让 Agent 用它", secondary: "完成", start: null });
  assert.deepEqual(providerFooter({ readOnly: true, testSaves: false, done: false }), { primary: null, secondary: "关闭", start: null });
});
