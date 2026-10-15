// 演示主线缺陷 7：中文界面出现英文步骤摘要「I'll set up a daily rule to watch Meta ROAS for you.」。
// 修：过程话的语言和界面语言不一致时，工作卡片这一行改写步骤的人话标签（复用过程话露了实现细节时的同一处改写，原话收进详情）。
import test from "node:test";
import assert from "node:assert/strict";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { workLayout } from "../src/features/conversation/workLayout.ts";
import { applyLocale } from "../src/lib/i18n.ts";
import { offLanguage } from "../shared/human-text.ts";

const label = createLabeler([] as any, new Map());
let seq = 0;
const at = () => 1000 + ++seq * 1000;
const user = (text: string): any => ({ id: `u${++seq}`, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId: "r1", createdAt: at() });
const asst = (text: string | null, calls: { id: string; name: string; args?: any }[] = []): any => ({
  id: `a${++seq}`,
  role: "assistant",
  content: text ?? "",
  data: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.args ?? {} }))], stopReason: calls.length ? "toolUse" : "stop", timestamp: at() },
  runId: "r1",
  createdAt: at(),
});
const result = (callId: string, name: string): any => ({ id: `t-${callId}`, role: "toolResult", content: "ok", data: { role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: at() }, runId: "r1", createdAt: at() });
const build = (messages: any[], o: Partial<BuildInput> = {}) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, ...o });

test("判断：过程话和界面语言不一致", () => {
  assert.equal(offLanguage("I'll set up a daily rule to watch Meta ROAS for you.", "zh"), true);
  assert.equal(offLanguage("我先看一下 Meta 最近 7 天的 ROAS。", "zh"), false);
  assert.equal(offLanguage("先看 ROAS（Meta）", "zh"), false, "中文里夹英文专名不算");
  assert.equal(offLanguage("Meta ROAS", "zh"), false, "太短、只有专名不算");
  assert.equal(offLanguage("我先看一下 Meta 最近 7 天的 ROAS。", "en"), true);
  assert.equal(offLanguage("Let me check last week's ROAS on Meta.", "en"), false);
  assert.equal(offLanguage("I'll check last week's spend first.", "ja"), true);
  assert.equal(offLanguage("まず先週の ROAS を確認します。", "ja"), false);
  assert.equal(offLanguage("まず先週の ROAS を確認します。", "zh"), true, "中文界面里的日文过程话");
});

test("中文界面：英文过程话那一行写步骤的人话标签，原话收进详情；中文的照原样", () => {
  applyLocale("zh");
  const [turn] = build([user("我要每天盯 Meta 投放"), asst("I'll set up a daily rule to watch Meta ROAS for you.", [{ id: "c1", name: "bash", args: { command: "ls" } }]), result("c1", "bash"), asst("好了。")]);
  const r = workLayout(turn).card!.rows[0];
  assert.equal(r.raw, "I'll set up a daily rule to watch Meta ROAS for you.");
  assert.equal(r.text, r.steps[0].name);
  const [ok] = build([user("看看"), asst("我先看一下配置。", [{ id: "c1", name: "bash" }]), result("c1", "bash"), asst("好了。")]);
  assert.equal(workLayout(ok).card!.rows[0].raw, undefined);
});

test("任务标题（进行中 / 完成）的语言和界面不一致时用通用说法", async () => {
  applyLocale("zh");
  const { workTitle } = await import("../src/features/conversation/WorkCard.tsx");
  assert.equal(workTitle({ state: "running", reason: null }, { doing: "Setting up the daily rule", done: "" }), "正在处理");
  assert.equal(workTitle({ state: "running", reason: null }, { doing: "正在建每天的规则", done: "" }), "正在建每天的规则");
  assert.equal(workTitle({ state: "done", reason: null }, { doing: "", done: "Rule created" }), "已完成");
});
