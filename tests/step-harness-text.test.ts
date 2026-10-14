/**
 * 步骤行不露出 pi-durable 的诊断包装（3008 走查 2026-10-14：「保存基准问题（15 道）失败：<harness>」）。
 *   - 工具报错（<harness>\n[error] 说明\n</harness>）：步骤行与发布失败卡写里面的说明；
 *   - 调到用不了的工具：搭建工具写「这个对话现在不在搭建里（或搭建已经结束）」，别的写「这次对话里用不了这个工具」；三语；
 *   - 参数校验失败（英文原文）写「参数不对」；被拦下的去掉「Tool call blocked:」；运行停止时补的「Tool x was aborted」算未完成，不算失败；
 *   - 模型把工具调用标记写进了正文（「parameter name="ontology" string="true">…」）：会话里不显示。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { firstSentence, stepSummary } from "../src/features/conversation/stepSummary.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { translate } from "../shared/i18n/index.ts";
import { harnessDiagnostics, unwrapHarness, unavailableToolName } from "../shared/harness-result.ts";

const wrap = (...lines: string[]) => `<harness>\n${lines.join("\n")}\n</harness>`;
const step = (o: any = {}) => ({ id: "s1", kind: "ontology", kindLabel: "本体", name: "保存基准问题（15 道）", toolName: "save_benchmark_questions", args: {}, argsSummary: "", status: "error", children: [], ...o });

test("harness 诊断：取出说明、去掉包装", () => {
  assert.deepEqual(harnessDiagnostics(wrap("[error] 缺少路径参数「ad_account_id」")), [{ severity: "error", message: "缺少路径参数「ad_account_id」" }]);
  assert.equal(unwrapHarness("前面的输出\n" + wrap("[error] 坏了")), "前面的输出\n坏了");
  assert.equal(unwrapHarness(wrap("[error] Tool call blocked: 这一步要先确认")), "这一步要先确认");
  assert.equal(unavailableToolName(wrap("[error] Tool save_benchmark_questions is not available")), "save_benchmark_questions");
  assert.equal(unavailableToolName("Tool x is not available"), null, "没有包装的不算");
  assert.equal(unwrapHarness("普通结果"), "普通结果");
});

test("步骤行：工具报错写里面的说明，不出现 <harness>", () => {
  const s = stepSummary(step({ name: "取样「Meta 广告」", toolName: "sample_source", result: wrap("[error] 缺少路径参数「ad_account_id」") }));
  assert.equal(s, "取样「Meta 广告」失败：缺少路径参数「ad_account_id」");
  assert.equal(firstSentence(wrap("[error] 发布前检查没过。请先修好。")), "发布前检查没过。");
});

test("步骤行：调到用不了的搭建工具 / 别的工具写人话（三语）", () => {
  const unavailable = step({ result: wrap("[error] Tool save_benchmark_questions is not available") });
  const zh = stepSummary(unavailable);
  assert.doesNotMatch(zh, /<harness>|not available/);
  assert.equal(zh, "保存基准问题（15 道）没有执行：这个对话现在不在搭建里（或搭建已经结束）");
  const other = stepSummary(step({ name: "made_up_tool", toolName: "made_up_tool", result: wrap("[error] Tool made_up_tool is not available") }));
  assert.equal(other, "made_up_tool没有执行：这次对话里用不了这个工具");
  // 英文 / 日文有译文（node 测试里界面语言固定是中文，直接查字典）
  for (const key of ["{name}没有执行：这个对话现在不在搭建里（或搭建已经结束）", "{name}没有执行：这次对话里用不了这个工具", "{name}失败：参数不对，Kumi 会改好再试"]) {
    assert.match(translate("en", key, { name: "X" }), /^X /, key);
    assert.doesNotMatch(translate("en", key, { name: "X" }), /[\u4e00-\u9fff]/, key);
    assert.match(translate("ja", key, { name: "X" }), /^X/, key);
    assert.notEqual(translate("ja", key, { name: "X" }), translate("zh", key, { name: "X" }), key);
  }
});

test("步骤行：参数校验失败写「参数不对」，不出现英文原文", () => {
  const s = stepSummary(step({ name: "记录进度：第 3 步", toolName: "update_build_progress", result: wrap('[error] Validation failed for tool "update_build_progress":', "  - decisions.0.title: must have required properties title") }));
  assert.equal(s, "记录进度：第 3 步失败：参数不对，Kumi 会改好再试");
});

const label = (name: string) => ({ kind: "tool" as const, kindLabel: "工具", name });
const build = (messages: any[]) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: label as any } as any);

test("运行停止时补的「Tool x was aborted」算未完成，不算失败", () => {
  const turns = build([
    { id: "u1", role: "user", content: "问", data: { content: "问" }, runId: "r1", createdAt: 1 },
    { id: "a1", role: "assistant", content: "", data: { content: [{ type: "toolCall", id: "c1", name: "ask_user", arguments: {} }] }, runId: "r1", createdAt: 2 },
    { id: "t1", role: "toolResult", content: "", data: { toolCallId: "c1", isError: true, content: [{ type: "text", text: wrap("[error] Tool ask_user was aborted") }] }, runId: "r1", createdAt: 3 },
  ]);
  const steps = turns[0].items.flatMap((i: any) => (i.type === "steps" ? i.steps : i.step ? [i.step] : []));
  assert.equal(steps[0].status, "stopped");
});

test("模型把工具调用标记写进了正文：会话里不显示（正常的代码块不受影响）", () => {
  const turns = build([
    { id: "u1", role: "user", content: "写基准问题", data: { content: "写基准问题" }, runId: "r1", createdAt: 1 },
    {
      id: "a1",
      role: "assistant",
      content: "",
      data: { content: [{ type: "text", text: 'parameter name="ontology" string="true">ontology_13317d52d92c476ea3bd4f8ef036cb40' }, { type: "toolCall", id: "c1", name: "save_benchmark_questions", arguments: {} }] },
      runId: "r1",
      createdAt: 2,
    },
    { id: "t1", role: "toolResult", content: "", data: { toolCallId: "c1", content: [{ type: "text", text: "{}" }] }, runId: "r1", createdAt: 3 },
    { id: "a2", role: "assistant", content: "", data: { content: [{ type: "text", text: "写好了。示例：\n```xml\n<invoke name=\"x\">\n```" }] }, runId: "r1", createdAt: 4 },
  ]);
  const texts = turns[0].items.filter((i: any) => i.type === "text").map((i: any) => i.markdown);
  assert.deepEqual(texts, ["写好了。示例：\n```xml\n<invoke name=\"x\">\n```"]);
});
