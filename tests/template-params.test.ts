// 提示词模板的参数（src/features/conversation/templateParams.ts）：从正文里的 $1…$N、$ARGUMENTS 推出要填哪些参数，
// 配置里可以给每个参数起名字、写说明、标必填；转成通用 Schema 表单（SchemaForm），填好后转成参数数组 / 输入框里的文字。
import test from "node:test";
import assert from "node:assert/strict";
import { argsFromForm, formFromArgs, quoteArgs, templateSchema, templateSlots } from "../src/features/conversation/templateParams.ts";
import { splitArgs } from "../src/features/conversation/slash.ts";

test("templateSlots：正文里用到第几个参数、有没有取全部参数", () => {
  assert.deepEqual(templateSlots("写一份 $1 的周报，重点是 $2"), { positions: 2, rest: false });
  assert.deepEqual(templateSlots("总结：$ARGUMENTS"), { positions: 0, rest: true });
  assert.deepEqual(templateSlots("$1 之后：${@:2}"), { positions: 1, rest: true });
  assert.deepEqual(templateSlots("固定的一段话"), { positions: 0, rest: false });
});

test("templateSchema：没有占位符时不需要表单；按位置的参数默认必填，用配置里的名字与说明；取全部参数的是一个多行文本", () => {
  assert.equal(templateSchema({ name: "a", content: "固定的一段话" }), null);
  const s = templateSchema({ name: "weekly", content: "写一份 $1 的周报，重点是 $2", params: [{ name: "部门", description: "例如 销售部" }, { name: "重点", required: false, options: ["转化", "留存"] }] })!;
  assert.deepEqual(Object.keys(s.properties), ["a1", "a2"]);
  assert.equal(s.properties.a1.title, "部门");
  assert.equal(s.properties.a1.description, "例如 销售部");
  assert.deepEqual((s.properties.a2 as any).enum, ["转化", "留存"]);
  assert.deepEqual(s.required, ["a1"]);
  const inferred = templateSchema({ name: "b", content: "对比 $1 和 $2" })!;
  assert.equal(inferred.properties.a2.title, "参数 2");
  assert.deepEqual(inferred.required, ["a1", "a2"]);
  const all = templateSchema({ name: "c", content: "总结：$ARGUMENTS" })!;
  assert.deepEqual(Object.keys(all.properties), ["rest"]);
  assert.equal((all.properties.rest as any)["x-kumi-widget"], "textarea");
  assert.deepEqual(all.required, ["rest"]);
  const mixed = templateSchema({ name: "d", content: "$1 之后：${@:2}" })!;
  assert.deepEqual(Object.keys(mixed.properties), ["a1", "rest"]);
  assert.deepEqual(mixed.required, ["a1"]);
});

test("argsFromForm / formFromArgs：按位置互转；中间空着的参数保留空位，末尾空的去掉；取全部参数的放在最后", () => {
  const tpl = { name: "x", content: "$1 $2 $3" };
  assert.deepEqual(argsFromForm(tpl, { a1: "销售部", a3: "Q3" }), ["销售部", "", "Q3"]);
  assert.deepEqual(argsFromForm(tpl, { a1: "销售部" }), ["销售部"]);
  assert.deepEqual(formFromArgs(tpl, ["销售部", "", "Q3"]), { a1: "销售部", a2: "", a3: "Q3" });
  const mixed = { name: "d", content: "$1 之后：${@:2}" };
  assert.deepEqual(argsFromForm(mixed, { a1: "A", rest: "多行\n内容" }), ["A", "多行\n内容"]);
  assert.deepEqual(formFromArgs(mixed, ["A", "B", "C"]), { a1: "A", rest: "B C" });
});

test("quoteArgs：含空白、引号或为空的参数加引号，splitArgs 解析回原样（手打的写法与表单互通）", () => {
  const cases = [["销售部", "第三 季度", ""], ['他说"好"', "it's"], ["多行\n内容", "a"], ["plain"]];
  for (const args of cases) assert.deepEqual(splitArgs(quoteArgs(args)), args);
  assert.equal(quoteArgs(["销售部", "第三 季度"]), '销售部 "第三 季度"');
});

test("服务端：Agent 配置的模板可以带参数说明（名字、说明、必填、选项），旧数据没有也照常通过", async () => {
  const { agentSchema } = await import("../server/store.ts");
  const ok = agentSchema.parse({ prompt: "p", providerId: "demo", promptTemplates: [{ name: "weekly", content: "$1 的周报", params: [{ name: "部门", description: "例如 销售部", required: true, options: ["销售部", "市场部"] }] }] });
  assert.equal(ok.promptTemplates[0].params?.[0].name, "部门");
  assert.equal(agentSchema.parse({ prompt: "p", providerId: "demo", promptTemplates: [{ name: "a", content: "x" }] }).promptTemplates[0].params, undefined);
  assert.throws(() => agentSchema.parse({ prompt: "p", providerId: "demo", promptTemplates: [{ name: "a", content: "$1", params: [{ name: "x".repeat(41) }] }] }));
});

test("Agent 编辑：保存时参数说明只留正文里用得到的位置，名字去空白；全空的不存", async () => {
  const { cleanTemplates } = await import("../src/features/agents/model.ts");
  const [a] = cleanTemplates([{ name: "w", content: "$1 和 $2", params: [{ name: " 部门 " }, { name: "", description: "" }, { name: "多余" }] }]);
  assert.deepEqual(a.params, [{ name: "部门" }, { name: "" }]);
  const [b] = cleanTemplates([{ name: "w", content: "$1", params: [{ name: " ", description: " " }] }]);
  assert.equal(b.params, undefined);
});
