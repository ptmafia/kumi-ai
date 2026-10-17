// 真实模型走查 9（严重 1、严重 3）：构建助手的选择题自动修补与数字出处。
// - 有 oneOf 没写 type 自动补；多选的 items.enum 转 oneOf、default 当推荐项、说明可以为空；
// - 第 1 步的时区 / 币种选项不要求说明；「两个都要 / 都不要 / 其他」这类组合选项不要求数字；
// - 题序按模型给的顺序（重交时按上一次的顺序；第 1 步时区、币种放最后）；
// - 回放走查 9 被退回的 15 张表单：除了真的缺数字的选项，都一次通过；
// - 选项、确认卡依据里的数字要能对上本会话的试算结果（按显示精度；B 的 ¥1,187,000 = 两个数相减，不认）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fillMissingTypes, normalizeFormSchema } from "../shared/schema-form.ts";
import { decisionFormProblems, isComboOption, isTimezoneOrCurrencyField, keepFieldOrder, repairDecisionForm } from "../shared/ontology/decisions.ts";
import { collectNumbers, isBacked, shownNumbers, unbackedNumbers } from "../shared/ontology/build/number-provenance.ts";
import { parseFormString } from "../server/engine/cards/ask-user.ts";

const calls = JSON.parse(readFileSync(new URL("./fixtures/ontology/real-walk-9-ask-user.json", import.meta.url), "utf8")).calls as { title: string; form: unknown }[];

/** 构建助手那条路：修补 → 规范化 → 选择题规则；返回问题（空 = 能问出去） */
const problemsOf = (raw: unknown, step?: number) => {
  const r = normalizeFormSchema(repairDecisionForm(raw, { step }).form);
  if (!r.ok) return [`表单不对：${r.error.message} ${JSON.stringify(r.error.params ?? {})}`];
  return decisionFormProblems(r.schema).map((p) => p.problem);
};

test("有 oneOf / enum 没写 type 自动补 string；多选把选项写在题上的挪进 items", () => {
  const raw = {
    type: "object",
    "x-kumi-step": 6,
    properties: {
      basis: { title: "下单转化率按哪个口径算？", "x-kumi-kind": "metric", default: "per_member", oneOf: [{ const: "per_member", title: "下单数 ÷ 成员数", description: "新品尝鲜群 25.2%" }, { const: "per_active", title: "下单数 ÷ 发言人数", description: "新品尝鲜群 31.0%" }] },
      keep: { type: "array", title: "保留哪些", enum: ["a", "b"], default: ["a"] },
    },
  };
  const fixed = fillMissingTypes(raw) as any;
  assert.equal(fixed.properties.basis.type, "string");
  assert.deepEqual(fixed.properties.keep.items, { enum: ["a", "b"] });
  assert.equal((raw.properties.basis as { type?: string }).type, undefined, "不改传入的对象");
  assert.deepEqual(problemsOf(raw), []);
});

test("多选的 items.enum 转成 oneOf：default 当推荐项，没有 default 默认全部勾上；推荐理由、选项说明可以不写", () => {
  // 走查 10 严重 6：只有 q1…q3 用户看不懂——enumNames（或说明里逐行写的题目）带成选项标题
  const withDefault = { type: "object", "x-kumi-step": 6, properties: { questions: { type: "array", title: "以后最想问的问题，保留哪些", default: ["q1", "q3"], items: { enum: ["q1", "q2", "q3"], enumNames: ["上个月哪家店成交最多", "各城市活动费用", "单客成本最高的店"] } } } };
  const r = repairDecisionForm(withDefault).form as any;
  const opts = r.properties.questions.items.oneOf;
  assert.deepEqual(opts.map((o: any) => o.const), ["q1", "q2", "q3"]);
  assert.deepEqual(opts.filter((o: any) => o["x-kumi-recommended"]).map((o: any) => o.const), ["q1", "q3"]);
  assert.deepEqual(problemsOf(withDefault), []);
  assert.deepEqual(opts.map((o: any) => o.title), ["上个月哪家店成交最多", "各城市活动费用", "单客成本最高的店"]);
  const ids = structuredClone(withDefault);
  delete (ids.properties.questions.items as any).enumNames;
  assert.ok(problemsOf(ids).some((p) => /只有标识/.test(p)), "只有 q1…q3：退回");
  const bare = { type: "object", "x-kumi-step": 5, properties: { dims: { type: "array", title: "指标要能按什么拆开看", items: { enum: ["城市", "门店"] } } } };
  assert.deepEqual((repairDecisionForm(bare).form as any).properties.dims.default, ["城市", "门店"]);
  assert.deepEqual(problemsOf(bare), []);
});

test("单选没写推荐理由：用推荐项的说明补一句", () => {
  const raw = { type: "object", "x-kumi-step": 5, properties: { b: { type: "string", title: "单客成本按什么算", "x-kumi-kind": "metric", default: "v", oneOf: [{ const: "v", title: "按到店人数", description: "9 月 ¥12.50 / 人。和门店日报一致" }, { const: "o", title: "按成交单数", description: "9 月 ¥43.20 / 单" }] } } };
  const f = (repairDecisionForm(raw).form as any).properties.b;
  // 界面写「推荐「按到店人数」：理由」，理由里不再重复「推荐「X」」（走查 10）
  assert.equal(f["x-kumi-reason"], "9 月 ¥12.50 / 人");
  assert.deepEqual(problemsOf(raw), []);
});

test("第 1 步：时区 / 币种选项不要求说明；步骤写在每题上的提到顶层；时区、币种放到最后，其余按模型给的顺序", () => {
  const raw = {
    type: "object",
    properties: {
      currency: { type: "string", title: "报表币种", "x-kumi-step": 1, default: "CNY", oneOf: [{ const: "CNY", title: "人民币（CNY）" }, { const: "USD", title: "美元（USD）" }] },
      scope: { type: "string", title: "这套本体主要回答什么？", "x-kumi-step": 1, default: "a", oneOf: [{ const: "a", title: "各渠道线索转商机", description: "按渠道看" }, { const: "b", title: "销售跟进效果", description: "按销售看" }] },
      timezone: { type: "string", title: "报表时区", "x-kumi-step": 1, default: "Asia/Shanghai", oneOf: [{ const: "Asia/Shanghai", title: "北京" }, { const: "Asia/Tokyo", title: "东京" }] },
      data_source: { type: "string", title: "数据在哪", "x-kumi-step": 1, default: "files", oneOf: [{ const: "files", title: "我们自己的表格", description: "上传 CSV" }, { const: "crm", title: "CRM 接口", description: "在这里接" }] },
    },
  };
  const f = repairDecisionForm(raw).form as any;
  assert.equal(f["x-kumi-step"], 1);
  assert.equal(f.properties.scope["x-kumi-step"], undefined);
  assert.deepEqual(Object.keys(f.properties), ["scope", "data_source", "currency", "timezone"]);
  // 门槛 A07：一张提问卡 ≤ 3 题——这张 4 题的只剩「题太多」这一条（时区、币种选项不要求说明）
  assert.deepEqual(problemsOf(raw), ["一次问了 4 题，超过 3 题"]);
  // 认设置题看声明（x-kumi-setting）或选项全是时区 / 币种代码（结构），不看标题字眼（WP10，审计 #123）
  assert.ok(isTimezoneOrCurrencyField({ "x-kumi-setting": "timezone" }, ["madrid", "canarias"]));
  assert.ok(!isTimezoneOrCurrencyField({ title: "Reporting time zone" } as never, ["a", "b"]));
  assert.ok(isTimezoneOrCurrencyField({}, ["Asia/Shanghai", "UTC", "America/Los_Angeles"]));
  assert.ok(!isTimezoneOrCurrencyField({}, ["a", "b"]));
  // 第 1 步以外的时区题：选项是时区代码，修补标成设置题，同样不要求说明
  const { "x-kumi-step": _s, ...tz } = raw.properties.timezone;
  assert.deepEqual(problemsOf({ type: "object", "x-kumi-accept-recommended": true, properties: { timezone: { ...tz, "x-kumi-reason": "和店铺后台一致" } } }, 6), []);
});

test("「两个都要 / 都不要 / 其他」这类组合选项不要求数字，单独的口径选项照样要", () => {
  const raw = {
    type: "object",
    "x-kumi-step": 5,
    properties: {
      basis: {
        type: "string",
        title: "单客成本按到店人数还是成交单数算",
        "x-kumi-kind": "metric",
        default: "visitor",
        "x-kumi-reason": "和门店日报一致",
        oneOf: [
          { const: "visitor", title: "按到店人数", description: "9 月 ¥12.50 / 人" },
          { const: "order", title: "按成交单数", description: "9 月 ¥43.20 / 单" },
          { const: "both", title: "两个都要", description: "两个指标都建，分开看", "x-kumi-option-role": "combo" },
          { const: "other", title: "其他算法", description: "告诉我你们怎么算", "x-kumi-option-role": "other" },
        ],
      },
    },
  };
  assert.deepEqual(problemsOf(raw), []);
  // 组合选项看声明的角色（WP10，审计 #87），不按文字认
  for (const r of ["combo", "none", "other"] as const) assert.ok(isComboOption({ title: "x", "x-kumi-option-role": r }), r);
  assert.ok(isComboOption({ title: "自己填", "x-kumi-other": true }));
  for (const t of ["两个都要", "Both", "どちらも", "按成交单数"]) assert.ok(!isComboOption({ title: t }), t);
  const noDigit = structuredClone(raw);
  noDigit.properties.basis.oneOf[1].description = "按成交单数算";
  assert.ok(problemsOf(noDigit).some((p) => /「按成交单数」没有数字依据/.test(p)));
});

test("题序：同一题重交时按上一次的顺序（模型重交时把键按字母重排），新加的题放后面", () => {
  const sorted = { type: "object", properties: { conversion_basis: {}, cost_per_visitor_basis: {}, metric_dimensions: {}, roi_basis: {}, extra: {} } };
  const prev = ["roi_basis", "cost_per_visitor_basis", "conversion_basis", "metric_dimensions"];
  assert.deepEqual(Object.keys((keepFieldOrder(sorted, prev) as any).properties), ["roi_basis", "cost_per_visitor_basis", "conversion_basis", "metric_dimensions", "extra"]);
  // 换了一批题：不按上一次的排
  assert.deepEqual(Object.keys((keepFieldOrder({ type: "object", properties: { a: {}, b: {}, c: {} } }, ["x", "a"]) as any).properties), ["a", "b", "c"]);
  // 规范化不改顺序（存下的参数、界面都按 properties 的顺序）
  const r = normalizeFormSchema({ type: "object", properties: { scope: { type: "string" }, timezone: { type: "string" }, currency: { type: "string" } } });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(Object.keys(r.schema.properties), ["scope", "timezone", "currency"]);
});

test("回放走查 9 被退回的 15 张表单：修补后都能问出去，剩下的只有真的缺数字（或不是选择题）的选项", () => {
  const step1 = /先定范围|先弄清/;
  const remaining: string[] = [];
  for (const c of calls) {
    const form = typeof c.form === "string" ? parseFormString(c.form) : c.form;
    for (const p of problemsOf(form, step1.test(c.title) ? 1 : 5)) remaining.push(p);
  }
  // 门槛 A07 以后一张卡 ≤ 3 题：题多的表单多一条「超过 3 题」（改法是按影响排序分几张卡问），不算内容问题
  const content = remaining.filter((p) => !/^一次问了 \d+ 题，超过 3 题$/.test(p));
  // 走查 9 的表单都没声明题目种类（WP10 起单选题必须声明，修补补不上就退回）
  for (const p of content) assert.match(p, /没有数字依据|不是选择题|没写题目种类/, p);
  // 缺 type、多选 enum、第 1 步时区 / 币种、组合选项、推荐理由的问题都不再出现
  assert.ok(!content.some((p) => /推荐项|推荐理由|没写依据|类型不支持|表单不对/.test(p)), content.join("\n"));
  assert.ok(content.filter((p) => !/没写题目种类/.test(p)).length <= 10, `还剩 ${content.length} 条：${content.join("；")}`);
});

test("form 字符串漏了最外层的 \"properties\"：补上后能解析", () => {
  const c = calls.find((x) => typeof x.form === "string" && !/"properties"/.test(x.form as string))!;
  const v = parseFormString(c.form as string) as any;
  assert.ok(v.properties.items, "第一个字段在 properties 里");
  assert.equal(v.properties.items.type, "array");
  assert.ok(v.properties.items.items.enum.length >= 10, "多选的选项挪进 items");
});

test("数字出处：只核像算出来的数，按显示精度比；百分比认相除与相对变化，金额不认相减", () => {
  assert.deepEqual(
    shownNumbers("2026-10-05 起 9 月 = ¥1,187,000（8 条能对上线索）；转化 32%；UTC+8；第 3 步；2026 年").map((n) => n.text),
    ["¥1,187,000", "32%"],
  );
  assert.equal(shownNumbers("约 113.5 万")[0].value, 1_135_000);
  const values = collectNumbers({ total: { value: 1_367_000 }, rows: [{ value: 180_000 }, { value: 52_000 }, { value: 1_135_000 }], counts: [8, 25], at: 1791694095053 });
  assert.ok(isBacked(shownNumbers("¥1,135,000")[0], values));
  assert.ok(isBacked(shownNumbers("¥113.5 万")[0], values), "四舍五入到显示精度");
  assert.ok(isBacked(shownNumbers("32%")[0], values), "8 ÷ 25");
  assert.ok(!isBacked(shownNumbers("¥1,187,000")[0], values), "1,367,000 − 180,000 不认");
  assert.deepEqual(unbackedNumbers(["按负责销售算 ¥1,187,000（8 条）", "按线索 ¥1,135,000"], values), ["¥1,187,000"]);
  assert.ok(isBacked(shownNumbers("25.2%")[0], collectNumbers({ rows: [{ value: 0.2523 }] })), "比例 × 100");
  assert.ok(!values.includes(1791694095053), "时间戳不当数");
});
