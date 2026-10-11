/**
 * ask_user 的表单容错（2026-10-11 真实使用：普通 Agent 用 deepseek 时 ask_user 常要失败一两次才成功）。
 * 回归样本是用户库里真实失败的参数（tests/fixtures/ask-user-forms.json，/tmp/form1.txt 即其中的 form1）：
 *   1. form 写成 JSON 字符串且字符串本身坏了（结尾少 }、多写 } 提前关上最外层、字段名前多一个 {）：保守修复，修好且表单合规就用；
 *      修不好时报第几个字符附近、附近原文，能按原内容修好的给出修好的 form；
 *   2. 交给 harness 校验时 form 一定是对象：不会出现「form: must be object」（编码了两次、多转义一层也能解开）；
 *   3. 选项写了 "x-kumi-recommended": false 视同没写；不认识的 / 这种字段用不上的 x-kumi-* 键忽略；
 *      其余选项错误写清哪个字段、第几个选项、哪个键、期望什么、怎么改，附最小正确示例；
 *   4. 同一次运行里同一类错误连续第二次：结果里附上按模型内容改好的完整 form，照抄即可通过。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { fixFormSchema, normalizeFormSchema } from "../shared/schema-form.ts";
import { repairJson } from "../shared/tool-args.ts";

const samples = JSON.parse(readFileSync(new URL("./fixtures/ask-user-forms.json", import.meta.url), "utf8")) as {
  form1: string;
  jsonStrings: { error: string; form: string }[];
  options: { error: string; form: unknown }[];
  unknownKey: { error: string; form: unknown }[];
};

await setupTestDb("ask-user-form-robust");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("robust-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "robust-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "表单容错", { prompt: "p", providerId: provider.id, model: "robust-model", memoryEnabled: false, status: "draft" });

const { askUserTool } = await import("../server/engine/cards/ask-user.ts");
const { validateToolArguments } = await import("@earendil-works/pi-ai");
const tool = askUserTool();
/** 走 harness 的同一条路：prepareArguments → 参数校验 */
const prepared = (args: unknown) => validateToolArguments(tool as any, { type: "toolCall", id: "c", name: "ask_user", arguments: tool.prepareArguments!(args) } as any) as any;
const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  assert.fail("应当报错");
};

// ---------------------------------------------------------------- 1、2

test("1. /tmp/form1.txt（第 791 个字符附近少了闭合的 }）：一次通过，字段都在", () => {
  assert.throws(() => JSON.parse(samples.form1));
  const p = prepared({ title: "确认几个做法", form: samples.form1 });
  const norm = normalizeFormSchema(p.form);
  assert.equal(norm.ok, true, norm.ok ? "" : norm.error.message);
  assert.deepEqual(Object.keys(p.form.properties), ["fetch_mode", "score_dim", "output", "history"]);
  assert.equal(p.form.properties.history.default, "要（工作空间共享）");
});

test("1. 真实失败的 form 字符串（结尾少 }、多写 }、字段名前多一个 {、含 10-08 那次「must be object」）：全部一次通过", () => {
  assert.ok(samples.jsonStrings.length >= 6);
  for (const s of samples.jsonStrings) {
    const p = prepared({ title: "q", form: s.form });
    const norm = normalizeFormSchema(p.form);
    assert.equal(norm.ok, true, `${s.error}：${norm.ok ? "" : norm.error.hint}`);
    // 修补不丢内容：原文里写到的字段名都还在
    for (const key of s.form.match(/"([A-Za-z_]+)":\s*\{\s*"type"/g)!.map((m) => /"([A-Za-z_]+)"/.exec(m)![1])) assert.ok(key in p.form.properties, `${key} 丢了`);
  }
  // 多写了 } 的那份：required 仍在最外层
  const extra = samples.jsonStrings.find((s) => s.form.includes("platform_integration"))!;
  assert.deepEqual(prepared({ title: "q", form: extra.form }).form.required, ["platform_integration"]);
});

test("2. 编码了两次、多转义一层、代码块、尾随逗号：都解得开，不会被「must be object」拦下", () => {
  const form = { type: "object", properties: { budget: { type: "number", title: "预算" } } };
  const once = JSON.stringify(form);
  for (const s of [JSON.stringify(once), once.replace(/"/g, '\\"'), "```json\n" + once + "\n```", '{"type":"object","properties":{"budget":{"type":"number",},},}'])
    assert.deepEqual(prepared({ title: "q", form: s }).form.properties.budget.type, "number", s);
  // 整份参数是坏的 JSON 字符串（少一个 }）也能修
  assert.equal(prepared(JSON.stringify({ title: "q", form }).slice(0, -1)).title, "q");
  // 不是对象的 form：清楚的说法，不是 must be object
  for (const bad of [["x"], 3, null]) {
    const m = errorOf(() => prepared({ title: "q", form: bad }));
    assert.match(m, /form 要是对象/);
    assert.doesNotMatch(m, /must be object/);
  }
  assert.match(errorOf(() => prepared({ title: "q" })), /缺少 form/);
});

test("1. 修不好的：报第几个字符附近与附近原文、最小示例；能按原内容修好但表单还有问题的，给出改好的 form", () => {
  // 字符串被截断：不猜内容
  const cut = '{"type": "object", "properties": {"goal": {"type": "string", "title": "目标是';
  const m = errorOf(() => prepared({ title: "q", form: cut }));
  assert.match(m, /^form 是字符串且不是合法 JSON（第 \d+ 个字符附近），请直接传对象/);
  assert.match(m, /你传的内容在第 \d+ 个字符附近：.*⟪这里⟫/);
  assert.match(m, /最小示例：\{"type":"object"/);
  assert.doesNotMatch(m, /must be object/);

  // 少了 }，而且选项写成了 value / label：补括号后表单仍不合规 → 不直接用，给出按原内容改好的 form
  const s = '{"type": "object", "properties": {"goal": {"type": "string", "title": "目标", "oneOf": [{"value": "a", "label": "拉新"}, {"value": "b", "label": "转化"}]}}';
  const m2 = errorOf(() => prepared({ title: "q", form: s }));
  assert.match(m2, /按原内容做了这些修补（末尾补上了缺的 }）后能解析，但表单还有问题：字段「goal」的选项不对。字段「goal」的 oneOf 第 1 个选项的「const」要是文字.*你写的「value」「label」不是选项的键：值写在 const，显示名写在 title/);
  const fixed = JSON.parse(/改好的 form（[^）]*）：(.*)$/m.exec(m2)![1]);
  assert.deepEqual(fixed.properties.goal.oneOf, [{ const: "a", title: "拉新" }, { const: "b", title: "转化" }]);
  // 照着改好的传，一次通过
  assert.equal(normalizeFormSchema(prepared({ title: "q", form: fixed }).form).ok, true);
});

test("1. repairJson 只做保守修补：交给 accept 判断，不合格就不用", () => {
  assert.equal(repairJson('{"a": 1', () => false), null);
  assert.deepEqual(repairJson('{"a": [1, 2}')?.value, undefined);
  assert.deepEqual(repairJson('{"a": [1, 2,')?.value, { a: [1, 2] });
});

// ---------------------------------------------------------------- 3

test("3. 真实样本：x-kumi-recommended: false 视同没写；多选上的 x-kumi-widget 忽略（存下的表单里也去掉）", () => {
  for (const s of [...samples.options, ...samples.unknownKey]) {
    const norm = normalizeFormSchema(s.form);
    assert.equal(norm.ok, true, `${s.error}：${norm.ok ? "" : norm.error.hint}`);
    const text = JSON.stringify(norm.ok && norm.schema);
    assert.doesNotMatch(text, /"x-kumi-recommended":false/);
  }
  const ch = normalizeFormSchema(samples.unknownKey[0].form);
  assert.ok(ch.ok && !("x-kumi-widget" in ch.schema.properties.channels));
  // 不认识的 x-kumi-* 键（字段、选项、最外层）忽略；值不认识的控件忽略
  const r = normalizeFormSchema({
    type: "object",
    "x-kumi-theme": "dark",
    properties: { a: { type: "string", "x-kumi-widget": "radio", "x-kumi-foo": 1, oneOf: [{ const: "x", "x-kumi-color": "red" }] }, b: { type: "boolean", "x-kumi-widget": "switch" } },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && r.schema.properties, { a: { type: "string", oneOf: [{ const: "x" }] }, b: { type: "boolean" } });
});

test("3. 选项错误写清：哪个字段、第几个选项、哪个键、期望什么、怎么改，附最小正确示例", () => {
  const one = (f: Record<string, unknown>) => {
    const r = normalizeFormSchema({ type: "object", properties: { cost_basis: { type: "string", title: "口径", ...f } } });
    assert.equal(r.ok, false);
    return r.ok ? "" : r.error.hint!;
  };
  const h1 = one({ oneOf: [{ const: "net" }, { const: "gross", "x-kumi-recommended": "yes" }] });
  assert.match(h1, /字段「cost_basis」的 oneOf 第 2 个选项的「x-kumi-recommended」只能写 true（标推荐项）或者不写；收到 "yes"/);
  assert.match(h1, /正确的单选题示例：\{"type":"string"/);
  assert.match(one({ oneOf: [{ const: "net", value: "net" }] }), /第 1 个选项有不认识的键「value」：选项只能有 const、title/);
  assert.match(one({ oneOf: [{ const: 3 }] }), /第 1 个选项的「const」要是文字.*收到 3/);
  assert.match(one({ oneOf: [{ const: "a", description: "说".repeat(301) }] }), /「description」要是不超过 300 字的文字（现在 301 字）/);
  assert.match(one({ enum: ["a", 2] }), /字段「cost_basis」的 enum 第 2 项要是文字/);
  assert.match(one({ oneOf: [{ const: "a", "x-kumi-recommended": true }, { const: "b" }], default: "b" }), /推荐项是 "a"，把 "default" 也写成 "a"/);
  // 多选的 items 问题同样写清
  const r = normalizeFormSchema({ type: "object", properties: { ch: { type: "array", items: { type: "number" } } } });
  assert.match(r.ok ? "" : r.error.hint!, /字段「ch」的 items 的 type 只能是 "string".*正确的多选题示例/);
});

test("4. fixFormSchema：按模型自己的内容改好（选项转成 { const }、value / label 改名、推荐项与 default 对齐、多余的键去掉）", () => {
  const fixed = fixFormSchema({
    type: "object",
    properties: {
      basis: { type: "string", title: "口径", oneOf: [{ value: "net", label: "不含税" }, { const: "gross", title: "含税", "x-kumi-recommended": true, note: "x" }], default: "net" },
      channels: { type: "array", items: { type: "string", oneOf: ["Meta", "Google"] }, default: "Meta", "x-kumi-widget": "choice" },
      budget: { type: "number", minimum: "1,000", "x-kumi-widget": "slider" },
    },
    required: ["basis"],
  });
  assert.ok(fixed);
  assert.deepEqual(fixed.properties.basis, { type: "string", title: "口径", oneOf: [{ const: "net", title: "不含税" }, { const: "gross", title: "含税", "x-kumi-recommended": true }], default: "gross" });
  assert.deepEqual(fixed.properties.channels, { type: "array", items: { oneOf: [{ const: "Meta" }, { const: "Google" }] }, default: ["Meta"] });
  assert.deepEqual(fixed.properties.budget, { type: "number", minimum: 1000 });
  assert.equal(fixFormSchema({ type: "object", properties: { a: { type: "object" } } }), null);
});

test("5. 工具说明与 kumi-cards 技能：写清 form 传对象、选项与推荐项的写法，给出的示例本身合规", async () => {
  const d = tool.description;
  assert.match(d, /form 直接传 JSON 对象，不要先序列化成字符串/);
  assert.match(d, /值写在 const（文字），不要写 value、label/);
  assert.match(d, /其余选项不写这个键/);
  assert.match(String((tool.parameters as any).properties.form.description), /直接传对象，不要写成字符串/);
  const example = JSON.parse(/完整示例：(.*)$/m.exec(d)![1]);
  assert.equal(normalizeFormSchema(example).ok, true);
  const { FORM_EXAMPLE, FORM_EXAMPLE_CHOICE, FORM_EXAMPLE_MULTI } = await import("../shared/schema-form.ts");
  assert.equal(normalizeFormSchema(JSON.parse(FORM_EXAMPLE)).ok, true);
  for (const f of [FORM_EXAMPLE_CHOICE, FORM_EXAMPLE_MULTI]) assert.equal(normalizeFormSchema({ type: "object", properties: { f: JSON.parse(f) } }).ok, true);
  const skill = readFileSync(new URL("../server/engine/builtin-skills/kumi-cards/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /`form` 直接传对象，不要写成 JSON 字符串/);
  const field = JSON.parse(/一个能直接用的单选字段：`(.*)`。/.exec(skill)![1]);
  assert.equal(normalizeFormSchema({ type: "object", properties: { goal: field } }).ok, true);
});

// ---------------------------------------------------------------- 端到端

async function start(input: string) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
const toolTexts = (i: ScriptInput) => i.toolResults.map((r: any) => String(r.content));

test("端到端：模型传 form1 字符串，一次就问出去（不报错）", async () => {
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_form1", name: "ask_user", args: { title: "确认几个做法", form: samples.form1 } }] });
  const runId = await start("做一个 GEO 评分应用");
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = run.actions.find((a: any) => a.kind === "question");
  assert.ok(act, "问出去了");
  assert.deepEqual(Object.keys(act.args.form.properties), ["fetch_mode", "score_dim", "output", "history"]);
  assert.equal((await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true })).status, 200);
  assert.equal((await app.waitRun(runId)).status, "completed");
});

test("端到端：同一类选项错误连续第二次，结果里给出改好的完整 form；照抄后通过", async () => {
  const bad = {
    title: "按什么口径算成本？",
    form: { type: "object", properties: { cost_basis: { type: "string", title: "口径", oneOf: [{ value: "net", label: "不含税" }, { value: "gross", label: "含税" }] } }, required: ["cost_basis"] },
  };
  let fixed: unknown;
  script = (i) => {
    const texts = toolTexts(i);
    if (texts.length < 2) return { calls: [{ id: `call_bad_${texts.length}`, name: "ask_user", args: bad }] };
    if (texts.length === 2) {
      assert.match(texts[0], /表单不对：字段「cost_basis」的选项不对。字段「cost_basis」的 oneOf 第 1 个选项的「const」要是文字/);
      assert.doesNotMatch(texts[0], /改好的完整 form/);
      const m = /改好的完整 form，直接把它作为 form 的对象值重试：(.*)$/m.exec(texts[1]);
      assert.ok(m, texts[1]);
      fixed = JSON.parse(m[1]);
      return { calls: [{ id: "call_fixed", name: "ask_user", args: { ...bad, form: fixed } }] };
    }
    return { text: "好" };
  };
  const runId = await start("算一下成本");
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval" || r.status === "completed" || r.status === "failed");
  const act = run.actions?.find((a: any) => a.kind === "question");
  assert.ok(act, `照抄改好的 form 后问出去了：${run.status} ${run.error ?? ""}`);
  assert.deepEqual(act.args.form.properties.cost_basis.oneOf, [{ const: "net", title: "不含税" }, { const: "gross", title: "含税" }]);
  assert.equal((await app.request(`/actions/${act.id}/answer`, "POST", { values: { cost_basis: "net" } })).status, 200);
  assert.equal((await app.waitRun(runId)).status, "completed");
});
