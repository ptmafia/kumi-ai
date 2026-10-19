/**
 * 给人看的文字（稳定性反馈 2026-10-14 第一节）：shared/human-text.ts 与它下面的 shared/tool-markup.ts、shared/implementation-leak.ts。
 * 每类外露一条「该去掉」（文档里的真实片段与各家模型的原生格式），每类一条「不该动」（误伤：用户要的代码、缩进代码、行内代码、
 * 用户自己提到的词、技术问题、搭建时的必要标识符）；流式跨分片与整段一致。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { humanText, plainHumanText, plainMarkdown, createHumanTextStream } from "../shared/human-text.ts";
import { hasToolMarkup, markupKinds } from "../shared/tool-markup.ts";
import { implementationLeaks } from "../shared/implementation-leak.ts";

// ---------------------------------------------------------------- 该去掉
const STRIP: [string, string, string][] = [
  // M1：DeepSeek 原生 token
  ["deepseek", "我查一下。<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>compute_metric\n```json\n{\"metric\":\"roas\"}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>", "我查一下。"],
  ["deepseek-v3.1", "好的<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>compute_metric<｜tool▁sep｜>{\"metric\":\"roas\"}<｜tool▁call▁end｜><｜tool▁calls▁end｜><｜end▁of▁sentence｜>", "好的"],
  // DeepSeek 吐出的占位记号残片（WP19）：多出来的「<」与记号后的「 calls>」一起去掉，不留「< calls>」
  ["deepseek 占位记号残片", "上周 ROAS 是 2.3。<<｜place▁holder▁no▁571｜> calls>", "上周 ROAS 是 2.3。"],
  ["deepseek 占位记号残片在中间", "先看花费<<｜place▁holder▁no▁12｜> calls>，再看 ROAS。", "先看花费，再看 ROAS。"],
  ["deepseek 没收尾", "先算。<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>compute_metric<｜tool▁sep｜>{\"met", "先算。"],
  // Kimi
  ["kimi", "我来看看。<|tool_calls_section_begin|><|tool_call_begin|>functions.compute_metric:0<|tool_call_argument_begin|>{\"metric\":\"roas\"}<|tool_call_end|><|tool_calls_section_end|>", "我来看看。"],
  // Llama
  ["llama python_tag", "Let me check.\n<|python_tag|>{\"name\": \"compute_metric\", \"parameters\": {\"metric\": \"roas\"}}<|eom_id|>", "Let me check."],
  ["llama function=", "查一下 <function=compute_metric>{\"metric\": \"roas\"}</function> 稍等", "查一下  稍等"],
  ["llama eot", "回答完了。<|eot_id|>", "回答完了。"],
  // Mistral
  ["mistral", "我去取数。[TOOL_CALLS][{\"name\": \"compute_metric\", \"arguments\": {\"metric\": \"roas\"}}]", "我去取数。"],
  ["mistral v11", "我去取数。[TOOL_CALLS]compute_metric[ARGS]{\"metric\": \"roas\"} 然后告诉你", "我去取数。 然后告诉你"],
  // GLM 没有开头
  ["glm 无开头", "我来保存。\nsave_ontology\n<arg_key>changes</arg_key>\n<arg_value>[]</arg_value>\n</tool_call>\n好了。", "我来保存。\n\n好了。"],
  ["glm 有开头", "我来保存。<tool_call>save_ontology\n<arg_key>changes</arg_key>\n<arg_value>[]</arg_value>\n</tool_call>", "我来保存。"],
  // 裸 JSON 伪调用（工具名认得、整段一次调用）
  ["json 伪调用", "我先算一下。\n\n{\"name\": \"compute_metric\", \"arguments\": {\"metric\": \"roas\", \"window\": \"last_7d\"}}\n\n算好了告诉你。", "我先算一下。\n\n算好了告诉你。"],
  ["json function 形", "{\"type\":\"function\",\"function\":{\"name\":\"show_card\",\"arguments\":\"{\\\"title\\\":\\\"x\\\"}\"}}", ""],
  // M3：思考
  ["think", "<think>用户想看 ROAS，我先调 compute_metric。</think>\nROAS 是 2.34。", "ROAS 是 2.34。"],
  ["think 没收尾", "ROAS 是 2.34。<think>再核对一下", "ROAS 是 2.34。"],
  ["单独的 </think>", "嗯</think>ROAS 是 2.34。", "嗯ROAS 是 2.34。"],
  // I6：步骤标记（3008 真实：卡片说明里带 [step:call_…]）
  ["step", "花费 8,612 美元 [step:call_00_K3dX9pQ]，ROAS 2.34。", "花费 8,612 美元，ROAS 2.34。"],
  ["step 后跟文字", "见 [step:c1] 的结果", "见  的结果"],
  // C2 尾巴形态（已在主线修，回归）
  ["尾巴", "沙箱回收了，我先恢复源码。\n\napp\" string=\"true\">artifact_8c347125ae6341bd9d1c64f173bb78bf", "沙箱回收了，我先恢复源码。"],
];

test("各类残缺调用 / 思考 / 步骤标记都去掉（整段）", () => {
  for (const [name, input, want] of STRIP) assert.equal(humanText(input), want, name);
});

test("hasToolMarkup 只对没真正调用的工具调用为真：思考、步骤标记、单独特殊记号不触发「请重发调用」", () => {
  assert.equal(hasToolMarkup(STRIP[0][1]), true);
  assert.equal(hasToolMarkup("我来保存。\nsave_ontology\n<arg_key>c</arg_key><arg_value>1</arg_value></tool_call>"), true);
  assert.equal(hasToolMarkup("<think>x</think>答案"), false);
  assert.equal(hasToolMarkup("答案 [step:call_1]"), false);
  assert.equal(hasToolMarkup("答案<|eot_id|>"), false);
  assert.deepEqual([...markupKinds("<think>x</think>答案 [step:c1]")].sort(), ["step", "think"]);
});

// ---------------------------------------------------------------- 不该动（误伤）
const KEEP: [string, string][] = [
  ["用户要的代码块里的伪调用", "调用格式是这样：\n```json\n{\"name\": \"compute_metric\", \"arguments\": {\"metric\": \"roas\"}}\n```\n照这个写。"],
  ["缩进代码块（M2）", "示例：\n\n    <invoke name=\"save_ontology\">\n    <parameter name=\"x\">1</parameter>\n    </invoke>\n\n就这些。"],
  ["缩进代码块里的 think 与 step", "日志：\n\n    <think>debug</think> [step:abc]\n\n完。"],
  ["行内代码", "模型会输出 `<｜tool▁calls▁begin｜>` 与 `[TOOL_CALLS]`、`<think>` 这类记号。"],
  ["不是工具名的 JSON 段", "返回是这样的：\n\n{\"name\": \"张三\", \"arguments\": {\"age\": 3}}\n\n结束。"],
  ["JSON 段带别的键", "{\"name\": \"compute_metric\", \"arguments\": {}, \"note\": \"示例\"}"],
  ["JSON 段后面还有话", "{\"name\": \"compute_metric\", \"arguments\": {}} 就是一次调用的样子。"],
  ["普通方括号", "第 [1] 条与 [Step 2] 都对，[TOOL] 不是记号。"],
  ["比较号", "ROAS < 3 且 CPA > 20 时暂停。"],
  ["列表缩进续行（不是代码块，照样去标记）", "1. 第一条\n    继续说明"],
  ["英文 think 动词", "I think the ROAS is 2.34; thinking about it, spend fell."],
  ["Markdown 正文照留（非 plain）", "## 结论\n\n**ROAS 2.34**，见 `compute_metric` 的说明。"],
];

test("误伤：代码块 / 缩进代码块 / 行内代码 / 普通 JSON / 普通文字原样", () => {
  for (const [name, t] of KEEP) assert.equal(humanText(t), t, name);
});

test("列表里接着上一行的缩进不算代码块（里面的残缺标记照样去掉）", () => {
  assert.equal(humanText("1. 第一条\n    parameter name=\"x\" string=\"true\">artifact_1"), "1. 第一条");
});

// ---------------------------------------------------------------- plain
test("plain：去行内 Markdown（标题、强调、行内代码、链接、围栏、表格分隔行），文字与代码内容照留", () => {
  assert.equal(plainHumanText("**先看** `ROAS`，再按 [渠道](https://x.com) 拆。"), "先看 ROAS，再按 渠道 拆。");
  assert.equal(plainHumanText("## 结论\n- **ROAS** 2.34\n- CPA 12"), "结论\nROAS 2.34\nCPA 12");
  assert.equal(plainMarkdown("```js\nconst a_b = 1\n```"), "const a_b = 1");
  assert.equal(plainMarkdown("| 渠道 | ROAS |\n|---|---|\n| Meta | 2.3 |"), "| 渠道 | ROAS |\n| Meta | 2.3 |");
  assert.equal(plainHumanText("先查 landing_page 的数 [step:c1]"), "先查 landing_page 的数");
  assert.equal(plainHumanText(undefined), "");
});

// ---------------------------------------------------------------- 流式
const streamed = (text: string, sizes: number[]) => {
  let out = "";
  const s = createHumanTextStream((d) => (out += d));
  let i = 0;
  let k = 0;
  while (i < text.length) {
    const n = sizes[k++ % sizes.length];
    s.push(text.slice(i, i + n));
    i += n;
  }
  s.flush();
  return out;
};
const norm = (s: string) => s.replace(/[ \t]+\n/g, "\n").trim().replace(/\n{3,}/g, "\n\n");

test("流式：任意切分与整段结果一致，标记不先漏出来；正常文字与代码不丢", () => {
  for (const [name, input] of STRIP)
    for (const sizes of [[1], [2, 3], [5], [7, 1, 4], [64]]) {
      const out = streamed(input, sizes);
      assert.doesNotMatch(out, /tool▁|tool_call|python_tag|TOOL_CALLS|<function=|arg_key|<think>|\[step:|string="|"arguments"/, `${name} ${JSON.stringify(sizes)}`);
      // 整段版另把步骤标记前、中文标点前的空格收掉（流式不收：前面的空格可能已经放出去了）
      assert.equal(norm(out).replace(/[ \t]+([，。、；：！？）」』])/g, "$1"), humanText(input).replace(/[ \t]+([，。、；：！？）」』])/g, "$1"), `${name} ${JSON.stringify(sizes)}`);
    }
  for (const [name, t] of KEEP) for (const sizes of [[1], [3], [5, 2]]) assert.equal(streamed(t, sizes), t, `${name} ${JSON.stringify(sizes)}`);
});

test("流式：以「{」开头的一段等整段写完再判断；普通一行不压", () => {
  let out = "";
  const s = createHumanTextStream((d) => (out += d));
  s.push("结论：ROAS 2.34。\n\n{\"name\": \"compute_metric\",");
  assert.equal(out, "结论：ROAS 2.34。\n\n");
  s.push(" \"arguments\": {}}\n\n下一段");
  assert.equal(out, "结论：ROAS 2.34。\n\n\n\n下一段");
  s.flush();
});

// ---------------------------------------------------------------- 实现细节核对（I6 / I8）
test("实现细节：$ref / $calc / [step:]、数字开头的十六进制内部 id 都认", () => {
  const has = (text: string, want: string) => assert.ok(implementationLeaks(text).some((x) => x.includes(want)), `${text} → ${implementationLeaks(text)}`);
  has("这一格用 $ref 指向第 3 行", "$ref");
  has("合计按 $calc 算出", "$calc");
  has("数据来自 [step:call_00_K3dX9pQ]", "[step:");
  has("已保存到 ontology_13317d52d92c476ea3bd4f8ef036cb40", "ontology_13317d52d92c");
  has("应用 artifact_8c347125ae63 已更新", "artifact_8c347125ae63");
  has("运行 run_0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d 失败", "run_0a1b2c3d4e5f");
});

test("实现细节误伤：用户问到的词、普通英文、短编号、技术搭建时的动作名照写", () => {
  assert.deepEqual(implementationLeaks("$ref 是卡片引用结果的写法。", { question: "卡片里的 $ref 是什么" }), []);
  assert.deepEqual(implementationLeaks("订单号 order_12345 已发货，会话 id 写在设置里"), []);
  assert.deepEqual(implementationLeaks("Step 3: refresh the report."), []);
  assert.deepEqual(implementationLeaks("读动作 list_notes 已接好。", { technical: true }), []);
  assert.ok(implementationLeaks("读动作 list_notes 已接好，id 是 integration_9f8e7d6c5b4a3f2e", { technical: true }).length > 0, "搭建时内部 id 仍拦");
});
