// 通用的 Schema 表单（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.2）：shared/schema-form.ts 的子集检查、
// 默认值、逐字段校验与类型转换，src/components/SchemaForm.tsx 的渲染。输入框的模板参数表单与 ask_user 共用，这里只测通用行为。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { coerceFormValues, defaultsOf, formFieldKeys, normalizeFormSchema, validateFormValues, type FormSchema } from "../shared/schema-form.ts";
import { helpWidth, SchemaForm } from "../src/components/SchemaForm.tsx";

const schema: FormSchema = {
  type: "object",
  properties: {
    channel: { type: "string", title: "渠道", oneOf: [{ const: "meta", title: "Meta" }, { const: "google", title: "Google Ads" }] },
    budget: { type: "number", title: "预算", minimum: 0, maximum: 10000, description: "单位：元", "x-kumi-unit": "currency:CNY" },
    days: { type: "integer", title: "天数", default: 7, multipleOf: 1 },
    brief: { type: "string", title: "需求", "x-kumi-widget": "textarea", maxLength: 20 },
    code: { type: "string", title: "活动代码", pattern: "^[A-Z]{3}$" },
    mail: { type: "string", title: "抄送", format: "email" },
    weekly: { type: "boolean", title: "每周汇总", default: true },
    goals: { type: "array", title: "目标", items: { enum: ["转化", "曝光", "留存"] }, maxItems: 2 },
  },
  required: ["channel", "budget", "brief"],
  "x-kumi-order": ["brief"],
};

test("normalizeFormSchema：接受子集；字段按 x-kumi-order 排；不认识的关键字、嵌套、超过 12 个字段、超过 8 KB 都拒绝", () => {
  const r = normalizeFormSchema(schema);
  assert.equal(r.ok, true);
  assert.deepEqual(formFieldKeys(r.ok ? r.schema : schema)[0], "brief");
  const bad = (raw: unknown) => {
    const x = normalizeFormSchema(raw);
    return x.ok ? null : x.error.message;
  };
  assert.match(bad({ type: "object", properties: { a: { type: "string", anyOf: [] } } })!, /不支持/);
  assert.match(bad({ type: "object", properties: { a: { type: "object", properties: {} } } })!, /类型不支持/);
  assert.match(bad({ type: "object", properties: {}, $ref: "#" })!, /不支持/);
  assert.match(bad({ type: "object", properties: Object.fromEntries(Array.from({ length: 13 }, (_, i) => ["f" + i, { type: "string" }])) })!, /最多/);
  assert.match(bad({ type: "object", properties: { a: { type: "string", description: "x".repeat(9000) } } })!, /KB/);
  assert.match(bad({ type: "object", properties: { a: { type: "number", "x-kumi-widget": "slider" } } })!, /滑杆/);
  assert.match(bad({ type: "object", properties: { a: { type: "array", items: { type: "number" } } } })!, /多选/);
  assert.equal(bad({ type: "array" }) !== null, true);
});

test("defaultsOf：取 default；开关没有默认时为 false，多选为空数组", () => {
  assert.deepEqual(defaultsOf(schema), { days: 7, weekly: true, goals: [] });
});

test("validateFormValues：必填为空、数字不合法、超范围、不在选项里、太长、格式不对、多选超数都给出原因（源文案 + 参数）", () => {
  const e = validateFormValues(schema, { channel: "", budget: "abc", days: "1.5", brief: "x".repeat(21), code: "ab", mail: "x@", goals: ["转化", "曝光", "留存"] });
  assert.match(e.channel.message, /请选择/);
  assert.equal(e.channel.params?.label, "渠道");
  assert.match(e.budget.message, /数字/);
  assert.match(e.days.message, /整数/);
  assert.deepEqual(e.brief.params, { n: 20, len: 21 });
  assert.match(e.code.message, /格式/);
  assert.match(e.mail.message, /邮箱/);
  assert.match(e.goals.message, /最多选/);
  assert.match(validateFormValues(schema, { channel: "x", budget: 1, brief: "a" }).channel.message, /选项/);
  assert.deepEqual(validateFormValues(schema, { channel: "meta", budget: -1, brief: "a" }).budget.params, { n: 0 });
  assert.match(validateFormValues(schema, { channel: "meta", budget: "1", brief: "  " }).brief.message, /请填写/);
  assert.deepEqual(validateFormValues(schema, { channel: "meta", budget: "1,200.5", brief: "春季上新" }), {});
});

test("coerceFormValues：数字转成数字、文字去首尾空白、空的非必填不出现", () => {
  assert.deepEqual(coerceFormValues(schema, { channel: "meta", budget: " 1,200.5 ", days: "7", brief: " 春季上新 ", code: "", weekly: false, goals: ["转化"] }), {
    brief: "春季上新",
    channel: "meta",
    budget: 1200.5,
    days: 7,
    weekly: false,
    goals: ["转化"],
  });
});

const render = (props: any) => renderToStaticMarkup(h(SchemaForm, { schema, value: defaultsOf(schema), onChange: () => {}, idPrefix: "f", ...props }));

test("SchemaForm：每个字段有关联的标签；必填有标记、可选写明；说明、单位、多行文本、单选组、开关、多选", () => {
  const html = render({});
  assert.match(html, /for="f-budget"/);
  assert.match(html, /id="f-budget"[^>]*inputmode="decimal"|inputmode="decimal"[^>]*id="f-budget"/i);
  assert.match(html, /<textarea[^>]*id="f-brief"/);
  assert.match(html, /单位：元/);
  assert.match(html, />CNY</);
  assert.match(html, /aria-required="true"/);
  assert.match(html, /（可选）/);
  assert.match(html, /role="radiogroup"/);
  assert.match(html, /Google Ads/);
  assert.match(html, /role="switch"/);
  assert.match(html, /role="checkbox"/);
  assert.match(html, /type="email"/);
  assert.ok(html.indexOf('id="f-brief"') < html.indexOf('id="f-budget"'), "按 x-kumi-order 排");
  assert.doesNotMatch(html, /<button[^>]*type="submit"/, "按钮由调用方放");
});

test("SchemaForm：传入错误时控件带 aria-invalid，错误文字（翻译后的源文案）用 aria-describedby 关联；只读时不能改；紧凑模式说明进悬停提示", () => {
  const html = render({ errors: { budget: { message: "请填写{label}", params: { label: "预算" } } } });
  assert.match(html, /id="f-budget"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*id="f-budget"/);
  assert.match(html, /id="f-budget-error"[^>]*>请填写预算/);
  assert.match(render({ readOnly: true }), /<textarea[^>]*readOnly=""/i);
  const compact = render({ compact: true });
  assert.doesNotMatch(compact, /id="f-budget-help"/);
  assert.match(compact, /title="单位：元"/);
  // 多行的说明是内容（例如要确认的题目清单），紧凑模式也照常显示
  const list = renderToStaticMarkup(h(SchemaForm, { schema: { type: "object", properties: { outline: { type: "string", title: "题目大纲", description: "1. NPS\n2. 最喜欢的单品", enum: ["ok", "change"] } } }, value: {}, onChange: () => {}, compact: true, idPrefix: "q" }));
  assert.match(list, /id="q-outline-help"[^>]*>1\. NPS/);
  const long = "拟依次展示：首屏优惠与领券、敏感肌护理需求、产品介绍、成分与依据、使用方法、真实评价、优惠规则、常见问题和领券下单；页面中间穿插领券入口。";
  const one = renderToStaticMarkup(h(SchemaForm, { schema: { type: "object", properties: { s: { type: "string", title: "页面结构", description: long, enum: ["ok", "change"] } } }, value: {}, onChange: () => {}, compact: true, idPrefix: "q" }));
  assert.match(one, /id="q-s-help"[^>]*>拟依次展示/);
  // 长说明与普通说明同一字号、颜色（不比普通说明更显眼）
  const helpTag = one.match(/<p[^>]*id="q-s-help"[^>]*>/)?.[0] ?? "";
  assert.match(helpTag, /text-caption/);
  assert.match(helpTag, /text-ink-3/);
  assert.doesNotMatch(helpTag, /text-ui|text-ink-2/);
  // 按显示宽度算：31 个汉字（宽 62）照常显示，40 个半角字母只进悬停提示
  const cjk31 = "一".repeat(31);
  const zh = renderToStaticMarkup(h(SchemaForm, { schema: { type: "object", properties: { s: { type: "string", title: "a", description: cjk31 } } }, value: {}, onChange: () => {}, compact: true, idPrefix: "w" }));
  assert.match(zh, /id="w-s-help"/);
  const en = renderToStaticMarkup(h(SchemaForm, { schema: { type: "object", properties: { s: { type: "string", title: "a", description: "x".repeat(40) } } }, value: {}, onChange: () => {}, compact: true, idPrefix: "w" }));
  assert.doesNotMatch(en, /id="w-s-help"/);
});

test("helpWidth：中日韩宽字算 2，半角算 1，组合字素算一个", () => {
  assert.equal(helpWidth("abc"), 3);
  assert.equal(helpWidth("页面结构"), 8);
  assert.equal(helpWidth("テスト A"), 8);
  assert.equal(helpWidth("e\u0301"), 1);
  assert.equal(helpWidth("x".repeat(61)) > 60, true);
  assert.equal(helpWidth("一".repeat(30)) > 60, false);
});

test("SchemaForm：选项超过 8 个时换成搜索下拉；x-kumi-widget choice 渲染成按钮组", () => {
  const many: FormSchema = { type: "object", properties: { city: { type: "string", title: "城市", enum: Array.from({ length: 9 }, (_, i) => "c" + i) }, tone: { type: "string", title: "语气", enum: ["正式", "活泼"], "x-kumi-widget": "choice" } } };
  const html = renderToStaticMarkup(h(SchemaForm, { schema: many, value: {}, onChange: () => {}, idPrefix: "g" }));
  assert.match(html, /data-combobox="search"/);
  assert.match(html, /role="radiogroup"[\s\S]*正式/);
});
