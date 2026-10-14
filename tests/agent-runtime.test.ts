import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { REASONING_OPTIONS, providerOptions, rangeHelp, reasoningHint } from "../src/features/agents/runtime.ts";
import { AdvancedTab, groupSummary } from "../src/features/agents/editor/AdvancedTab.tsx";
import { DICTS } from "../shared/i18n/locales/index.ts";
import { translate } from "../shared/i18n/index.ts";
import { draftFromConfig } from "../src/features/agents/model.ts";

const p = (id: string, data: any) => ({ id, kind: "provider", name: "团队默认模型", data }) as any;

test("providerOptions：演示模型排第一；选项写出模型、协议与是否推理模型；已删除的连接留一个占位选项", () => {
  const res = [p("prov_1", { model: "gpt-5", protocol: "openai", supportsReasoning: true }), p("prov_2", { model: "claude", protocol: "anthropic" })];
  const opts = providerOptions(res, "demo");
  assert.deepEqual(opts.map((o) => o.value), ["demo", "prov_1", "prov_2"]);
  assert.equal(opts[0].label, "演示模型 · 固定流程，无真实模型调用");
  assert.equal(opts[1].label, "团队默认模型 · gpt-5 · OpenAI 兼容 · 推理模型");
  assert.equal(opts[2].label, "团队默认模型 · claude · Anthropic");
  assert.deepEqual(providerOptions(res, "prov_gone").at(-1), { value: "prov_gone", label: "已删除的模型连接" });
});

test("reasoningHint：所选连接不推理模型时提示不生效、并说去哪里换；支持时不提示（spec §9.2）", () => {
  const res = [p("prov_1", { supportsReasoning: true }), p("prov_2", { supportsReasoning: false })];
  assert.equal(reasoningHint("prov_1", res), null);
  assert.equal(reasoningHint("prov_2", res), "这个模型连接不是推理模型，思考等级不生效。可以在「工作空间设置 → 模型连接」里换一个推理模型。");
  assert.equal(reasoningHint("demo", res), "演示模型没有思考等级，这项不生效");
  assert.equal(reasoningHint("prov_gone", res), null);
});

test("rangeHelp：先说它管什么、调了会怎样，再写范围；时长按分钟填、范围也只写分钟（一致性审查附录 A-31）（字段名取自 FIELD_LABEL，不带单位）", () => {
  assert.equal(rangeHelp("maxTurns"), "一次运行最多做几步（一步 = 想一次 + 调用这一步要用的工具）。范围 1–200。");
  assert.match(rangeHelp("maxTokens"), /长报告被截断时调大。范围 256–32000。$/);
  assert.equal(rangeHelp("timeoutSeconds"), "一次运行最多干多久，按分钟填，范围 0.25–360 分钟。等你确认或回答的时间不算。");
  assert.match(rangeHelp("approvalTimeoutSeconds"), /按不同意处理、提问按没人回答处理/);
  assert.equal(REASONING_OPTIONS.length, 7);
});

const form = (data: any) => ({ draft: draftFromConfig("A", { prompt: "p", ...data }), shown: {}, set() {}, touch() {} }) as any;
const all = new Set(["permissions", "limits", "templates"] as const);
const advanced = (f: any, readOnly = false, open: ReadonlySet<any> = all) => renderToStaticMarkup(h(AdvancedTab, { form: f, readOnly, data: { resources: [], settings: {} } as any, agentId: "a", open, onToggle() {} }));

test("providerOptions：标出工作空间默认模型", () => {
  const res = [p("prov_1", { model: "gpt-5", protocol: "openai" }), { ...p("prov_2", { model: "claude", protocol: "anthropic" }), hasSecret: true, createdAt: 1 }];
  assert.match(providerOptions(res, "prov_2", "prov_2")[2].label, /· 工作空间默认$/);
  assert.doesNotMatch(providerOptions(res, "prov_2", "prov_2")[1].label, /工作空间默认/);
});

test("AdvancedTab：三组默认收起，标题行写摘要；只有一句说明；权限摘要不重复数自动运行、直接列开着的能力", () => {
  const html = advanced(form({ soloMode: true, autoApprove: ["tool_x"], sandboxTools: true, skillCreator: true }), false, new Set());
  assert.equal(html.match(/aria-expanded="false"/g)?.length, 3);
  assert.match(html, /一般不用改。需要时再展开。/);
  assert.match(html, /自动运行：开 · 1 个自动执行的操作 · 代码执行、技能构建/);
  assert.doesNotMatch(html, /项已开启|Solo/);
  assert.match(html, /最多 200 轮 · 6 小时 · 思考：关闭/);
  assert.match(html, /0 条/);
  assert.doesNotMatch(html, /aria-label="自动运行"/, "收起时不渲染开关");
});

test("AdvancedTab 权限：记忆关闭时「保存记忆」不禁用、说明打开会一并打开记忆（tests/agent-memory.test.ts）；查看者只读不禁用", () => {
  const editor = advanced(form({ memoryEnabled: false, memoryWrite: true }));
  assert.doesNotMatch(editor.match(/<button[^>]*aria-label="保存记忆"[^>]*>/)?.[0] ?? "", /\sdisabled=""/);
  assert.match(editor, /打开时会一并打开「记忆」/);
  const viewer = advanced(form({ memoryEnabled: false, memoryWrite: true }), true);
  const sw = viewer.match(/<button[^>]*aria-label="保存记忆"[^>]*>/)?.[0] ?? "";
  assert.ok(sw, "找得到开关");
  assert.doesNotMatch(sw, /\sdisabled=""/);
  assert.match(sw, /aria-disabled="true"/);
  for (const label of ["自动运行", "代码执行", "技能构建", "应用构建", "集成构建", "自动执行的操作"]) assert.match(editor, new RegExp(label));
});

test("AdvancedTab 运行限制：查看者只读不禁用——数字框是 readOnly，选择器 aria-disabled，都不带 disabled", () => {
  const html = advanced(form({ providerId: "demo" }), true, new Set(["limits"]));
  const inputs = html.match(/<input[^>]*>/g) ?? [];
  assert.ok(inputs.length >= 5, "五个数字字段都渲染了");
  for (const i of inputs) {
    assert.match(i, /readOnly=""/);
    assert.doesNotMatch(i, /\sdisabled=""/);
  }
  const triggers = html.match(/<button[^>]*role="combobox"[^>]*>/g) ?? [];
  assert.ok(triggers.length >= 1, "推理档位选择器");
  for (const t of triggers) {
    assert.match(t, /aria-disabled="true"/);
    assert.doesNotMatch(t, /\sdisabled=""/);
  }
});

test("CapabilitiesTab 默认开启：「保存到资产库」开关反映 draft.artifactEnabled", async () => {
  const { CapabilitiesTab } = await import("../src/features/agents/editor/CapabilitiesTab.tsx");
  const tab = (artifactEnabled: boolean) => renderToStaticMarkup(h(CapabilitiesTab, { form: form({ artifactEnabled }), readOnly: false, data: { resources: [], settings: {} } as any, agentId: "a" }));
  assert.match(tab(true), /<button[^>]*role="switch"[^>]*aria-checked="true"[^>]*aria-label="保存到资产库"/);
  assert.match(tab(false), /<button[^>]*role="switch"[^>]*aria-checked="false"[^>]*aria-label="保存到资产库"/);
});

test("组摘要：名字和值之间有分隔——「思考：中」不写成「思考中」（读起来像正在思考），「自动运行：开」不写成「自动运行开」（r7 走查）", () => {
  const d = draftFromConfig("A", { prompt: "p", reasoningLevel: "medium", maxTurns: 60, timeoutSeconds: 3600, soloMode: false });
  assert.equal(groupSummary("limits", d), "最多 60 轮 · 1 小时 · 思考：中");
  assert.doesNotMatch(groupSummary("limits", d), /思考中/);
  assert.match(groupSummary("permissions", d), /^自动运行：关 · /);
  assert.match(groupSummary("permissions", { ...d, soloMode: true }), /^自动运行：开 · /);
  const limits = "最多 {turns} 轮 · {time} · 思考：{level}";
  assert.equal(translate("en", limits, { turns: 60, time: "1 hour", level: translate("en", "中") }), "Up to 60 turns · 1 hour · Thinking: Medium");
  assert.equal(translate("ja", limits, { turns: 60, time: "1 時間", level: translate("ja", "中") }), "最大 60 ターン · 1 時間 · 思考：中");
  assert.equal(DICTS.en["自动运行：开"], "Auto-run: on");
  // UX 审查 #18：会话级「自动运行」日文写「確認なしで実行」，与按动作授权的「自動で実行」区分开
  assert.equal(DICTS.ja["自动运行：关"], "確認なしで実行：オフ");
  for (const [k, v] of Object.entries(DICTS.ja)) if (k.includes("自动运行")) assert.doesNotMatch(v, /自動実行|自動で実行/, k);
});
