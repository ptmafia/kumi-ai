// 真实模型走查 10（R10-1）纯函数部分：场景里带关系的指标维度（阻断 1）、指标定义里的未知字段与乘数（严重 1）、
// 提问规则按题目种类（严重 2）、选项标题与推荐理由（严重 6、一般）。
import test from "node:test";
import assert from "node:assert/strict";
import { interpolate } from "../shared/i18n/index.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { dimensionsFor, entityDimensions, newStructureProblems, shapeProblems, structureRefusalText } from "../shared/ontology/structure-check.ts";
import type { MetricDef, OntologyDef } from "../shared/ontology/types.ts";

/** 场景「member_points」：积分流水（事件）多对一指向会员（实体）——类型名都是带场景前缀的全名 */
const memberDef = (): OntologyDef =>
  ({
    types: [
      { name: "member_points.member", title: "会员", description: "会员名单", kind: "entity", origin: "native", storage: "stored", primaryKey: ["member_no"], titleProperty: "name", properties: [
        { name: "member_no", title: "会员号", type: "text", description: "会员号" },
        { name: "name", title: "姓名", type: "text", description: "姓名" },
        { name: "level", title: "等级", type: "single_select", options: [{ value: "普通" }, { value: "银卡" }, { value: "金卡" }], description: "会员等级" },
      ] },
      { name: "member_points.points_record", title: "积分流水", description: "每一笔积分变动", kind: "event", origin: "native", storage: "stored", primaryKey: ["member_no", "record_date", "kind"], titleProperty: "member_no", timeProperty: "record_date", properties: [
        { name: "member_no", title: "会员号", type: "text", description: "会员号" },
        { name: "record_date", title: "日期", type: "date", description: "日期" },
        { name: "kind", title: "类型", type: "single_select", options: [{ value: "获得" }, { value: "兑换" }], description: "获得或兑换" },
        { name: "points", title: "积分", type: "number", description: "积分" },
        { name: "order_amount", title: "订单金额", type: "number", description: "订单金额" },
      ] },
    ],
    links: [{ name: "member_points.points_record_member", from: "member_points.points_record", to: "member_points.member", title: "流水的会员", inverseTitle: "会员的流水", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["member_no"], to: ["member_no"] }, description: "按会员号对上" }],
    constraints: [],
    guidance: [],
    measures: [
      { name: "member_points.order_amount_earn", on: "member_points.points_record", agg: "sum", property: "order_amount", filter: "kind == '获得'", time: "record_date", title: "订单金额（获得）" },
      { name: "member_points.earn_count", on: "member_points.points_record", agg: "count", filter: "kind == '获得'", time: "record_date", title: "获得笔数" },
    ],
    metrics: [],
    actions: [],
  }) as unknown as OntologyDef;
const scn = { layer: "scenario" as const, slug: "member_points", core: null };
const metric = (dims: string[], extra: Record<string, unknown> = {}): MetricDef =>
  ({ name: "member_points.avg_order", title: "平均订单金额", description: "订单金额 ÷ 获得笔数", type: "ratio", numerator: "member_points.order_amount_earn", denominator: "member_points.earn_count", dimensions: dims, grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY", ...extra }) as MetricDef;
const withMetric = (m: MetricDef) => ({ ...memberDef(), metrics: [m] }) as OntologyDef;
const dimIssues = (d: OntologyDef) => validateDef(d, scn).filter((i) => i.code === "unknown_dimension").map((i) => interpolate(i.message, i.params as never));

test("阻断 1：服务端自动补上的「按单个会员拆」维度（带场景前缀的全名），自己的校验不退回", () => {
  const add = entityDimensions(memberDef(), scn, metric([]));
  assert.deepEqual(add, [{ name: "member_points.member", title: "会员" }]);
  // 原则：服务端自动补上的东西，绝不能被自己的校验退回
  assert.deepEqual(dimIssues(withMetric(metric(add.map((x) => x.name)))), []);
});

test("阻断 1：维度的全名、全名.属性、短名、短名.属性都认（和运行时 resolveDimension 同一套拆法）", () => {
  for (const d of ["member_points.member", "member_points.member.level", "member", "member.level", "member_points.points_record_member", "member_points.points_record_member.level", "kind", "date"])
    assert.deepEqual(dimIssues(withMetric(metric([d]))), [], d);
  assert.equal(dimIssues(withMetric(metric(["member_points.member.nope"]))).length, 1, "属性不存在照样退回");
  assert.equal(dimIssues(withMetric(metric(["nope"]))).length, 1);
});

test("阻断 1：退回时给的「可用写法」每一个都能原样通过校验", () => {
  const dims = dimensionsFor(memberDef(), scn, "member_points.points_record");
  assert.ok(dims.includes("member_points.member") && dims.includes("member_points.member.level"), dims.join(","));
  for (const d of dims) assert.deepEqual(dimIssues(withMetric(metric([d]))), [], d);
  // 退回文案里列的就是这些
  const before = memberDef();
  const probs = newStructureProblems(before, withMetric(metric(["member_points.member.nope"])), { layer: "scenario", slug: "member_points", core: null });
  const text = structureRefusalText(probs);
  assert.match(text, /member_points\.member\.level/);
});

test("退回文案里重复的「改法」去重：同样的改法只写一次，没有具体改法的不写「按这句改」", () => {
  const text = structureRefusalText([
    { what: "指标「a」", problem: "p1", fix: "按这句改" },
    { what: "指标「b」", problem: "p2", fix: "按这句改" },
    { what: "指标「c」", problem: "p3", fix: "写度量名" },
    { what: "指标「d」", problem: "p4", fix: "写度量名" },
    { what: "指标「d」", problem: "p4", fix: "写度量名" },
  ]);
  assert.doesNotMatch(text, /按这句改/);
  assert.equal(text.match(/写度量名/g)?.length, 1, text);
  assert.match(text, /同第 3 条/);
  assert.equal(text.match(/指标「d」/g)?.length, 1, "完全相同的一条只列一次");
});

// ── 严重 1：未知字段一律报错；乘数 ──

test("严重 1：指标 / 度量里不认识的字段（scale）报错，不悄悄丢掉；改法里给乘数的写法", () => {
  const before = memberDef();
  const after = withMetric(metric([], { scale: 1000 }));
  const probs = shapeProblems(before, after);
  const hit = probs.find((p) => p.what.includes("avg_order"));
  assert.ok(hit, JSON.stringify(probs));
  assert.match(hit!.problem, /scale/);
  assert.match(hit!.fix, /multiplier/);
  const m2 = { ...memberDef(), measures: [...memberDef().measures, { name: "member_points.x", on: "member_points.points_record", agg: "sum", property: "points", title: "积分", factor: 2 }] } as unknown as OntologyDef;
  assert.ok(shapeProblems(before, m2).some((p) => /factor/.test(p.problem)));
  // 度量的业务说明是认识的字段
  const m3 = { ...memberDef(), measures: [...memberDef().measures, { name: "member_points.y", on: "member_points.points_record", agg: "sum", property: "points", title: "积分", description: "积分合计" }] } as unknown as OntologyDef;
  assert.deepEqual(shapeProblems(before, m3), []);
});

test("严重 1：ratio 可以写 multiplier（每千次 × 1000）；写在别的指标上、写成非正数都报错", () => {
  const ok = withMetric(metric([], { multiplier: 1000 }));
  assert.deepEqual(shapeProblems(memberDef(), ok), []);
  assert.deepEqual(validateDef(ok, scn).filter((i) => i.code === "multiplier"), []);
  const bad = withMetric(metric([], { multiplier: 0 }));
  assert.ok(shapeProblems(memberDef(), bad).length || validateDef(bad, scn).some((i) => i.code === "multiplier"));
  const simple = withMetric({ ...metric([]), type: "simple", measure: "member_points.order_amount_earn", numerator: undefined, denominator: undefined, multiplier: 1000 } as never);
  assert.ok(validateDef(simple, scn).some((i) => i.code === "multiplier"));
});

// ── 严重 2：提问规则按题目种类 ──

import { decisionFormProblems, decisionKindOf, repairDecisionForm } from "../shared/ontology/decisions.ts";
import { normalizeFormSchema, type FormSchema } from "../shared/schema-form.ts";

const choice = (title: string, opts: { const: string; title: string; description: string }[], extra: Record<string, unknown> = {}) => ({
  type: "string",
  title,
  default: opts[0].const,
  "x-kumi-reason": "和你们现在的做法一致",
  oneOf: opts.map((o, i) => ({ ...o, ...(i === 0 ? { "x-kumi-recommended": true } : {}) })),
  ...extra,
});
const formOf = (props: Record<string, unknown>, extra: Record<string, unknown> = {}): FormSchema => {
  const n = normalizeFormSchema({ type: "object", "x-kumi-accept-recommended": true, "x-kumi-step": 3, properties: props, ...extra });
  assert.ok(n.ok, JSON.stringify(n));
  return (n as { schema: FormSchema }).schema;
};
// 走查 10 B 第 3 步的结构题、A 的处理方式题：没有数字
const amountStore = choice("成本这一列怎么存", [{ const: "yuan", title: "按元存", description: "和表格里的写法一样" }, { const: "fen", title: "按分存", description: "整数，不会有小数误差" }]);
const phoneHandling = choice("手机号导不进去怎么办", [{ const: "plus86", title: "自动补上 +86 再导入", description: "大陆手机号都能导进去" }, { const: "skip", title: "这一列先不导", description: "其余列照常导入" }]);
const basis = choice("人均订单金额按哪种口径算", [{ const: "per_order", title: "按笔数算", description: "订单金额合计 ÷ 流水笔数" }, { const: "per_member", title: "按会员人数算", description: "订单金额合计 ÷ 会员人数" }]);

test("严重 2：结构题、处理方式题、范围题不要求数字（标了种类或按内容认）；口径题照样要数字", () => {
  assert.deepEqual(decisionFormProblems(formOf({ store: amountStore, phone: phoneHandling })), [], "没标种类、按内容认不出是口径题：按最宽松的规则");
  assert.deepEqual(decisionFormProblems(formOf({ store: { ...amountStore, "x-kumi-kind": "structure" } })), []);
  assert.deepEqual(decisionFormProblems(formOf({ phone: phoneHandling }, { "x-kumi-kind": "handling" })), []);
  const p = decisionFormProblems(formOf({ basis })).map((x) => x.problem + x.fix);
  assert.ok(p.some((x) => /没有数字依据/.test(x)), "按内容认得出是口径题");
  assert.ok(p.some((x) => /x-kumi-kind/.test(x)), "改法里写明：不是口径题就标种类");
  // 标成结构题就不要求数字（模型说了算）
  assert.deepEqual(decisionFormProblems(formOf({ basis: { ...basis, "x-kumi-kind": "structure" } })), []);
  // 标成口径题：哪怕题目看不出来，也要数字
  assert.ok(decisionFormProblems(formOf({ store: { ...amountStore, "x-kumi-kind": "metric" } })).some((x) => /没有数字依据/.test(x.problem)));
});

test("严重 2：题目种类的判定——字段上的覆盖表单上的；第 1 步是范围题；不认识的种类退回", () => {
  const f = formOf({ a: { ...amountStore, "x-kumi-kind": "metric" }, b: amountStore, c: basis }, { "x-kumi-kind": "structure" });
  assert.equal(decisionKindOf(f, "a"), "metric");
  assert.equal(decisionKindOf(f, "b"), "structure");
  assert.equal(decisionKindOf(f, "c"), "structure", "表单标了种类：按表单的");
  const g = formOf({ b: amountStore, c: basis });
  assert.equal(decisionKindOf(g, "b"), undefined, "看不出来：不归类（最宽松）");
  assert.equal(decisionKindOf(g, "c"), "metric");
  assert.equal(decisionKindOf(formOf({ c: basis }, { "x-kumi-step": 1 }), "c"), "scope");
  const bad = normalizeFormSchema({ type: "object", properties: { b: { ...amountStore, "x-kumi-kind": "money" } } });
  assert.equal(bad.ok, false);
  assert.match((bad as { error: { hint?: string } }).error.hint ?? "", /metric/);
});

// ── 推荐理由不重复；enum 修补带上题目文字 ──

test("一般：推荐理由不再写成「推荐「X」：推荐「X」：…」——自动补的理由只写推荐项的说明", () => {
  const r = repairDecisionForm({ type: "object", properties: { basis: { ...basis, "x-kumi-reason": undefined } } });
  const reason = String(((r.form as any).properties.basis)["x-kumi-reason"]);
  assert.doesNotMatch(reason, /推荐「/);
  assert.equal(reason, "订单金额合计 ÷ 流水笔数");
});

test("严重 6：items.enum 修补成选项时带上题目文字（enumNames / 说明里逐行列出的）；只有标识没有文字的退回", () => {
  const qs = ["上个月各渠道的每千次阅读成本", "哪个渠道的转化最好", "小红书上个月花了多少钱"];
  const withNames = repairDecisionForm({ type: "object", "x-kumi-step": 6, properties: { keep: { type: "array", title: "要保留哪些基准问题", items: { enum: ["q1", "q2", "q3"], enumNames: qs }, default: ["q1", "q2", "q3"] } } });
  assert.deepEqual(((withNames.form as any).properties.keep.items.oneOf as any[]).map((o) => o.title), qs);
  const inDesc = repairDecisionForm({ type: "object", "x-kumi-step": 6, properties: { keep: { type: "array", title: "要保留哪些基准问题", description: qs.map((q, i) => `q${i + 1}：${q}`).join("\n"), items: { enum: ["q1", "q2", "q3"] } } } });
  assert.deepEqual(((inDesc.form as any).properties.keep.items.oneOf as any[]).map((o) => o.title), qs);
  // 只有 q1…q3、英文标识（cost_total）：用户看不懂，退回
  const bare = repairDecisionForm({ type: "object", "x-kumi-step": 6, properties: { keep: { type: "array", title: "要保留哪些基准问题", items: { enum: ["q1", "q2", "q3"] } }, more: { type: "array", title: "还要加哪些指标", items: { oneOf: [{ const: "cost_total" }, { const: "cost_per_conversion" }] } } } });
  const n = normalizeFormSchema(bare.form);
  assert.ok(n.ok);
  const p = decisionFormProblems((n as { schema: FormSchema }).schema).map((x) => x.problem);
  assert.ok(p.some((x) => /「q1」/.test(x)), p.join("\n"));
  assert.ok(p.some((x) => /「cost_total」/.test(x)), p.join("\n"));
});

test("一般：界面上推荐理由开头已经是「推荐「X」：」的去掉，只写一次", async () => {
  const { stripRecommendPrefix } = await import("../src/components/SchemaForm.tsx");
  const rec = { const: "per_order", title: "按笔数算（推荐）" };
  assert.equal(stripRecommendPrefix("推荐「按笔数算（推荐）」：推荐「按笔数算（推荐）」：订单金额合计 ÷ 流水笔数", rec), "订单金额合计 ÷ 流水笔数");
  assert.equal(stripRecommendPrefix("和周报一致", rec), "和周报一致");
});
