/**
 * 误伤清单（稳定性反馈 2026-10-14「误伤控制」）：给人看的文字统一出口与外露核对不能动用户要的东西。
 *   - 用户要代码：代码块、缩进代码块、行内代码里的内容原样（含伪调用、think、[step:]、标识符）；
 *   - 用户自己提到的词：问题里写过的工具名 / 字段名 / $ref 可以照写（回答、卡片、提问卡、记忆都一样）；
 *   - 技术用户问技术问题：问「怎么用 JSON 调 compute_metric」时回答里的代码示例不动；
 *   - 搭建应用 / 技能 / 集成：在建的动作名、字段名放行，路径、端口、内部 id 仍拦；
 *   - 数据的值：活动名 summer_sale、产品名 Core Pro 不当外露。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { humanText, plainHumanText } from "../shared/human-text.ts";
import { implementationLeaks } from "../shared/implementation-leak.ts";
import { cardTexts, questionTexts, textLeaks } from "../server/engine/text-guard.ts";
import { memoryRejectReason } from "../shared/personal-memory.ts";
import { finalAnswerText } from "../shared/final-answer.ts";

test("用户要代码：代码块 / 缩进代码块 / 行内代码里的伪调用、think、step、标识符原样", () => {
  const answer = [
    "按你要的格式，一次调用长这样：",
    "```json",
    '{"name": "compute_metric", "arguments": {"metric": "roas"}}',
    "```",
    "",
    "DeepSeek 的原生写法：",
    "",
    "    <｜tool▁calls▁begin｜><｜tool▁call▁begin｜>compute_metric<｜tool▁sep｜>{}<｜tool▁call▁end｜><｜tool▁calls▁end｜>",
    "    <think>推理</think> [step:call_1]",
    "",
    "行内写法 `[TOOL_CALLS]`、`<function=x>`、`store.city` 也一样。",
  ].join("\n");
  assert.equal(humanText(answer), answer);
  assert.equal(finalAnswerText([{ role: "assistant", content: [{ type: "text", text: answer }] }]), answer);
});

test("技术用户问技术问题：问到的工具名、字段名、$ref 回答里照写，不算外露", () => {
  const q = "show_card 里的 $ref 和 store.city 这个字段怎么写？compute_metric 返回什么";
  assert.deepEqual(implementationLeaks("show_card 的格子用 $ref 引用结果；store.city 是门店城市；compute_metric 返回指标值。", { question: q }), []);
  assert.deepEqual(textLeaks([{ text: "store.city 的取值" }, { text: "$ref 示例", data: true }], { question: q, technical: false }), []);
});

test("搭建应用 / 集成：在建的动作名、字段名放行；路径、端口、内部 id 仍拦", () => {
  const ctx = { question: "", technical: true };
  assert.deepEqual(textLeaks([{ text: "读动作 list_notes 已接好，字段 note.title" }], ctx), []);
  assert.ok(textLeaks([{ text: "预览在 localhost:5173" }], ctx).length);
  assert.ok(textLeaks([{ text: "已存成 artifact_8c347125ae6341bd9d1c64f173bb78bf" }], ctx).length);
});

test("卡片：数据的值（活动名、产品名）不拦；列名、标题里的字段名拦", () => {
  const card = { type: "table", title: "活动花费", data: { columns: [{ key: "name", label: "活动", type: "text" }], rows: [{ name: "summer_sale_2026" }, { name: "Core Pro" }, { name: "spring.launch" }] } };
  assert.deepEqual(textLeaks(cardTexts(card), { question: "", technical: false }), []);
  const bad = { ...card, data: { ...card.data, columns: [{ key: "name", label: "campaign_name", type: "text" }] } };
  // 只认本体里登记过的英文名（#32）：campaign_name 是本体属性时拦，不是时（可能是用户的叫法）不拦
  assert.deepEqual(textLeaks(cardTexts(bad), { question: "", technical: false, names: ["campaign_name"] }), ["campaign_name"]);
  assert.deepEqual(textLeaks(cardTexts(bad), { question: "", technical: false }), []);
  // 渠道预览（营销文案本身）只看标题
  assert.deepEqual(textLeaks(cardTexts({ type: "email", title: "上新邮件", data: { subject: "store.city 限时", text: "landing_page" } }), { question: "", technical: false }), []);
});

test("提问卡：选项名是业务名按数据的值；字段说明里的英文标识拦；用户问到的词放行", () => {
  const form = { type: "object", properties: { basis: { type: "string", title: "按哪个口径", description: "口径会写进本体", oneOf: [{ const: "a", title: "summer_sale 活动" }, { const: "b", title: "全部" }] } } };
  assert.deepEqual(textLeaks(questionTexts({ title: "确认口径", form }), { question: "", technical: false }), []);
  const bad = { ...form, properties: { basis: { ...form.properties.basis, description: "写进 marketing_initiative 字段" } } };
  assert.deepEqual(textLeaks(questionTexts({ title: "确认口径", form: bad }), { question: "", technical: false, names: ["marketing_initiative"] }), ["marketing_initiative"]);
  assert.deepEqual(textLeaks(questionTexts({ title: "确认口径", form: bad }), { question: "marketing_initiative 要不要拆开", technical: false, names: ["marketing_initiative"] }), []);
});

test("记忆：用户自己说过的词能记；Agent 自己写的实现细节不记；用户在设置页写的不查", () => {
  assert.equal(memoryRejectReason("用户的 Shopify 店铺账号叫 john_doe", { agentWritten: true, question: "记住我的店铺账号叫 john_doe" }), null);
  assert.equal(memoryRejectReason("用户常用 compute_metric 按 store.city 拆", { agentWritten: true }), "implementation");
  assert.equal(memoryRejectReason("我常用 compute_metric 看数"), null);
});

test("plain 只去格式不丢字：表格竖线、数字、标点、下划线标识照留", () => {
  assert.equal(plainHumanText("ROAS 2.34 | CPA $12_5 · landing_page 与 a*b*c"), "ROAS 2.34 | CPA $12_5 · landing_page 与 a*b*c");
});

test("内部 id：纯数字的业务编号（Meta 广告账户 act_245270797688710）不算；引用块里带进来的内部 id 不算「用户问过」", () => {
  assert.deepEqual(implementationLeaks("账户编号就用 act_245270797688710。"), []);
  const q = "这里有啥\n\n<references>\n[{\"id\":\"folder_744102216c01494d825413c23ccde74e\"}]\n</references>";
  assert.deepEqual(implementationLeaks("目录 test（folder_744102216c01494d825413c23ccde74e）", { question: q }), ["folder_744102216c01494d825413c23ccde74e"]);
});
