/**
 * 模型把工具调用标记写进了正文（3008 走查 2026-10-14，DeepSeek 类模型）：给人看的文字里去掉，代码里的不动；流式跨分片也一样。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createToolMarkupStream, hasToolMarkup, stripToolMarkup } from "../shared/tool-markup.ts";

const LEAK = 'parameter name="ontology" string="true">ontology_13317d52d92c476ea3bd4f8ef036cb40';
const CASES: [string, string][] = [
  [LEAK, ""],
  ["好，写进场景。\n\n" + LEAK, "好，写进场景。"],
  ['我来保存。<function_calls>\n<invoke name="save_ontology">\n<parameter name="changes">[{"op":"add"}]</parameter>\n</invoke>\n</function_calls>', "我来保存。"],
  ['先说结论。\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="compute_metric">\n<｜DSML｜parameter name="metric" string="true">花费</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>\n后面的话。', "先说结论。\n\n后面的话。"],
  ['看这里 <invoke name="x">没写完的调用', "看这里"],
  ["花费 2.3 万。</parameter>", "花费 2.3 万。"],
  ['<parameter name="questions">[1,2]</parameter>写好了。', "写好了。"],
  // 只剩尾巴的残片（3008 2026-10-14 21:02，Ontology Atlas 会话 message 1384 原文）：缺了「<parameter name=」前缀
  ["沙箱回收了，我先恢复源码，重点查「预览里能画出来、真机应用页里空白」的差异。\n\napp\" string=\"true\">artifact_8c347125ae6341bd9d1c64f173bb78bf", "沙箱回收了，我先恢复源码，重点查「预览里能画出来、真机应用页里空白」的差异。"],
  ['先查一下。 into" string="false">ontology-atlas</parameter>\n好了。', "先查一下。\n好了。"],
  ['name="app" string="true">artifact_x', ""],
  ['我来打开。\nontology">ontology_13317d52', "我来打开。"],
  ['开始。\n｜DSML｜parameter name="app" string="true">artifact_x', "开始。"],
];
const KEEP = [
  "普通回答：ROAS 是 2.34，<b>加粗</b> 不算。",
  "函数调用的格式是这样的：\n```xml\n<invoke name=\"save_ontology\">\n<parameter name=\"x\">1</parameter>\n</invoke>\n```\n就这些。",
  "行内代码 `<parameter name=\"x\">` 不动。",
  "The parameter name is up to you; invoke it when ready.",
  "这个参数（parameter）叫 name。",
  '他说 "true">不对，按 "string" 理解就行。',
  'HTML 里写 <a href="x">链接</a> 不算。',
  "Use the setting called app and set string to true.",
  '标题 "Q3 Report" 已经发出去了。',
];

test("去掉标记：DSML / antml / 丢了「<」的开头 / 单独的收尾标签；代码与正常文字不动", () => {
  for (const [input, want] of CASES) {
    assert.equal(stripToolMarkup(input), want, input);
    assert.equal(hasToolMarkup(input), true, input);
  }
  for (const t of KEEP) {
    assert.equal(stripToolMarkup(t), t, t);
    assert.equal(hasToolMarkup(t), false, t);
  }
});

const streamed = (text: string, sizes: number[]) => {
  let out = "";
  const s = createToolMarkupStream((d) => (out += d));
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

test("流式：任意切分（逐字、2/3/5/7 个字一片）拼起来与整段去标记的结果一致（不整理空白），标记一个字也不先漏出来", () => {
  for (const [input] of CASES)
    for (const sizes of [[1], [2, 3], [5], [7, 1, 4], [64]]) {
      const out = streamed(input, sizes);
      assert.doesNotMatch(out, /parameter name|invoke name|function_calls|DSML|<\/parameter>|string="|artifact_|ontology_/, `${JSON.stringify(sizes)} ${input}`);
      assert.equal(out.replace(/[ \t]+\n/g, "\n").trim().replace(/\n{3,}/g, "\n\n"), stripToolMarkup(input), `${JSON.stringify(sizes)} ${input}`);
    }
  for (const t of KEEP) for (const sizes of [[1], [3], [5, 2]]) assert.equal(streamed(t, sizes), t, `${JSON.stringify(sizes)} ${t}`);
});

test("流式：正常文字不压太久（没有像标记的尾巴就立刻放出去）", () => {
  let out = "";
  const s = createToolMarkupStream((d) => (out += d));
  s.push("上周 Meta 花了 8,612 美元，");
  assert.equal(out, "上周 Meta 花了 8,612 美元，");
  s.push("ROAS 2.34 <");
  assert.equal(out, "上周 Meta 花了 8,612 美元，ROAS 2.34 ", "「<」后面还没写完先压着");
  s.push(" 3（低于目标）");
  assert.equal(out, "上周 Meta 花了 8,612 美元，ROAS 2.34 < 3（低于目标）");
  s.push("\nparam");
  assert.equal(out, "上周 Meta 花了 8,612 美元，ROAS 2.34 < 3（低于目标）\n");
  s.push("eters 都对。");
  assert.equal(out, "上周 Meta 花了 8,612 美元，ROAS 2.34 < 3（低于目标）\nparameters 都对。");
});
