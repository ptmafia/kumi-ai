// 选择题扩展（计划 M2-6，设计 §3.5）：shared/schema-form.ts 的推荐项、选项说明、「全部按推荐」、「先按推荐，之后再看」（pending），
// 以及提问卡上的显示（选项下方说明、「推荐」标记与理由、底部「全部按推荐」、每题的「先按推荐，之后再看」）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PENDING_KEY, normalizeFormSchema, recommendedOf, recommendedValues, splitPending, withPending, type FormSchema } from "../shared/schema-form.ts";
import { QuestionCard, answerText } from "../src/features/cards/QuestionCard.tsx";

const revenue: FormSchema = {
  type: "object",
  "x-kumi-accept-recommended": true,
  "x-kumi-step": 6,
  properties: {
    base: {
      type: "string",
      title: "收入按哪种算？",
      default: "net",
      "x-kumi-reason": "和你上传的周报一致",
      oneOf: [
        { const: "gross", title: "实付含税", description: "上个月 ¥1,284,000" },
        { const: "net", title: "不含税、不含运费", description: "上个月 ¥1,102,000", "x-kumi-recommended": true },
        { const: "refund", title: "再扣掉退款", description: "上个月 ¥1,051,000" },
      ],
    },
    platforms: {
      type: "array",
      title: "在用哪些平台？",
      default: ["meta", "shopify"],
      "x-kumi-reason": "这两个已经连上了",
      items: {
        oneOf: [
          { const: "meta", title: "Meta 广告", description: "已连接 · 近 30 天 412 个广告活动", "x-kumi-recommended": true },
          { const: "google", title: "Google Ads", description: "还没连接 · 0 条数据" },
          { const: "shopify", title: "Shopify", description: "已连接 · 近 30 天 1,284 单", "x-kumi-recommended": true },
        ],
      },
    },
  },
  required: ["base"],
};

const reason = (raw: unknown) => {
  const r = normalizeFormSchema(raw);
  return r.ok ? null : r.error.message;
};

test("normalizeFormSchema：接受选项说明、推荐项、推荐理由、全部按推荐与步骤", () => {
  const r = normalizeFormSchema(revenue);
  assert.equal(r.ok, true, r.ok ? "" : r.error.message);
  if (!r.ok) return;
  assert.equal(r.schema["x-kumi-accept-recommended"], true);
  assert.equal(r.schema["x-kumi-step"], 6);
  const base = r.schema.properties.base;
  assert.equal(base.type === "string" && base.oneOf?.[1].description, "上个月 ¥1,102,000");
});

test("推荐项：单选最多一个、必须同时是 default；多选的推荐项就是 default 那一组；说明 ≤ 300 字", () => {
  const one = (patch: Record<string, unknown>) => ({ type: "object", properties: { a: { type: "string", oneOf: [{ const: "x", title: "X" }, { const: "y", title: "Y" }], ...patch } } });
  assert.match(reason(one({ oneOf: [{ const: "x", "x-kumi-recommended": true }, { const: "y", "x-kumi-recommended": true }], default: "x" }))!, /最多一个推荐项/);
  assert.match(reason(one({ oneOf: [{ const: "x", "x-kumi-recommended": true }, { const: "y" }] }))!, /推荐项要同时是默认值/);
  assert.match(reason(one({ oneOf: [{ const: "x", "x-kumi-recommended": true }, { const: "y" }], default: "y" }))!, /推荐项要同时是默认值/);
  assert.match(reason(one({ oneOf: [{ const: "x", "x-kumi-recommended": "yes" }], default: "x" }))!, /选项不对/);
  assert.match(reason(one({ oneOf: [{ const: "x", description: "说".repeat(301) }] }))!, /选项不对/);
  assert.match(reason(one({ "x-kumi-reason": "理".repeat(201) }))!, /推荐理由太长/);
  const multi = { type: "object", properties: { p: { type: "array", default: ["a"], items: { oneOf: [{ const: "a", "x-kumi-recommended": true }, { const: "b", "x-kumi-recommended": true }] } } } };
  assert.match(reason(multi)!, /推荐项要同时是默认值/);
  assert.equal(reason({ ...multi, properties: { p: { ...multi.properties.p, default: ["b", "a"] } } }), null);
  // 保留字段名：x-kumi- 开头的留给回答里的待定标记
  assert.match(reason({ type: "object", properties: { [PENDING_KEY]: { type: "string" } } })!, /不合法/);
  assert.match(reason({ type: "object", properties: { a: { type: "string" } }, "x-kumi-step": 0 })!, /步骤/);
});

test("recommendedOf / recommendedValues：每题的推荐值（全部按推荐 = 填入这些值）", () => {
  const r = normalizeFormSchema(revenue);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(recommendedOf(r.schema.properties.base), "net");
  assert.deepEqual(recommendedOf(r.schema.properties.platforms), ["meta", "shopify"]);
  assert.deepEqual(recommendedValues(r.schema), { base: "net", platforms: ["meta", "shopify"] });
  assert.equal(recommendedOf({ type: "string", title: "x" }), undefined);
});

test("待定（先按推荐，之后再看）：回答里带着、拆出来；只认有推荐项的题，值换成推荐值", () => {
  const r = normalizeFormSchema(revenue);
  assert.ok(r.ok);
  if (!r.ok) return;
  const stored = withPending(r.schema, { base: "gross", platforms: ["meta"] }, ["base", "nope"]);
  assert.deepEqual(stored, { base: "net", platforms: ["meta"], [PENDING_KEY]: ["base"] });
  assert.deepEqual(splitPending(stored), { values: { base: "net", platforms: ["meta"] }, pending: ["base"] });
  assert.deepEqual(splitPending({ base: "net" }), { values: { base: "net" }, pending: [] });
});

test("提问卡：选项下方显示说明（数字），推荐项带「推荐」和理由；底部「全部按推荐」；每题「先按推荐，之后再看」", () => {
  const html = renderToStaticMarkup(h(QuestionCard, { question: { actionId: "act_r", title: "收入口径", form: revenue, allowSkip: true }, canAnswer: true, onAnswer: async () => ({ ok: true }) }));
  assert.match(html, /上个月 ¥1,284,000/);
  assert.match(html, /不含税、不含运费[\s\S]*推荐/);
  assert.match(html, /和你上传的周报一致/);
  assert.match(html, /data-accept-recommended/);
  assert.match(html, /全部按推荐/);
  assert.match(html, /先按推荐，之后再看/);
  // 复测 P2：它是一个按钮（aria-pressed），不是和选项长得一样的复选框
  assert.match(html, /<button[^>]*data-pending-option[^>]*aria-pressed="false"|<button[^>]*aria-pressed="false"[^>]*data-pending-option/);
  assert.doesNotMatch(html, /<label[^>]*data-pending-option/);
  // 没开「全部按推荐」的表单不出这个按钮
  const plain = renderToStaticMarkup(h(QuestionCard, { question: { actionId: "act_p", title: "x", form: { ...revenue, "x-kumi-accept-recommended": undefined }, allowSkip: true }, canAnswer: true, onAnswer: async () => ({ ok: true }) }));
  assert.doesNotMatch(plain, /data-accept-recommended/);
});

test("回答的一行文字：待定的题标「先按推荐，之后再看」", () => {
  assert.equal(answerText(revenue, { base: "net", platforms: ["meta"] }, ["base"]), "收入按哪种算？：不含税、不含运费（先按推荐，之后再看）；在用哪些平台？：Meta 广告");
});
