// 真实模型走查 10（R10-1）纯函数部分：场景里带关系的指标维度（阻断 1）、指标定义里的未知字段与乘数（严重 1）、
// 提问规则按题目种类（严重 2）、选项标题与推荐理由（严重 6、一般）。
import test from "node:test";
import assert from "node:assert/strict";
import { interpolate } from "../shared/i18n/index.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { lintDef } from "../shared/ontology/lint.ts";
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
// 发布检查的两套（validateDef、lintDef）都要认
const dimIssues = (d: OntologyDef) => [...validateDef(d, scn), ...lintDef(d)].filter((i) => i.code === "unknown_dimension" || i.code === "lint_unknown_dimension").map((i) => interpolate(i.message, i.params as never));

test("阻断 1：服务端自动补上的「按单个会员拆」维度（带场景前缀的全名），自己的校验不退回", () => {
  const add = entityDimensions(memberDef(), scn, metric([]));
  assert.deepEqual(add, [{ name: "member_points.member", title: "会员" }]);
  // 原则：服务端自动补上的东西，绝不能被自己的校验退回
  assert.deepEqual(dimIssues(withMetric(metric(add.map((x) => x.name)))), []);
});

test("阻断 1：维度的全名、全名.属性、短名、短名.属性都认（和运行时 resolveDimension 同一套拆法）", () => {
  for (const d of ["member_points.member", "member_points.member.level", "member", "member.level", "member_points.points_record_member", "member_points.points_record_member.level", "kind", "date"])
    assert.deepEqual(dimIssues(withMetric(metric([d]))), [], d);
  assert.ok(dimIssues(withMetric(metric(["member_points.member.nope"]))).length >= 1, "属性不存在照样退回");
  assert.ok(dimIssues(withMetric(metric(["nope"]))).length >= 1);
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

test("严重 2：结构题、处理方式题、范围题不要求数字（看声明的种类）；口径题照样要数字", () => {
  // 没声明种类的单选题退回、要求声明（WP10，审计 #68：不再按题目文字认，认不出就成了「最宽松」）
  const undeclared = decisionFormProblems(formOf({ store: amountStore, phone: phoneHandling })).map((x) => x.problem + x.fix);
  assert.equal(undeclared.length, 2);
  assert.ok(undeclared.every((x) => /没写题目种类/.test(x) && /"metric"/.test(x) && /"structure"/.test(x)), undeclared.join("\n"));
  assert.deepEqual(decisionFormProblems(formOf({ store: { ...amountStore, "x-kumi-kind": "structure" } })), []);
  assert.deepEqual(decisionFormProblems(formOf({ phone: phoneHandling }, { "x-kumi-kind": "handling" })), []);
  const p = decisionFormProblems(formOf({ basis: { ...basis, "x-kumi-kind": "metric" } })).map((x) => x.problem + x.fix);
  assert.ok(p.some((x) => /没有数字依据/.test(x)), "口径题要数字");
  assert.ok(p.some((x) => /x-kumi-kind/.test(x)), "改法里写明：不是口径题就改种类");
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
  assert.equal(decisionKindOf(g, "b"), undefined, "没声明：不归类（本体构建里会被退回要求声明）");
  assert.equal(decisionKindOf(g, "c"), undefined, "题目像口径题也不按文字猜");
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
  const { reasonWithoutOptionEcho } = await import("../shared/schema-form.ts");
  const rec = { const: "per_order", title: "按笔数算（推荐）" };
  assert.equal(reasonWithoutOptionEcho("推荐「按笔数算（推荐）」：推荐「按笔数算（推荐）」：订单金额合计 ÷ 流水笔数", rec), "订单金额合计 ÷ 流水笔数");
  assert.equal(reasonWithoutOptionEcho("和周报一致", rec), "和周报一致");
});

// ── 严重 3：用户选的口径要和保存的定义对得上 ──

import { choiceMismatches, choiceMismatchText } from "../shared/ontology/build/choice-check.ts";

test("严重 3：用户选了「按会员人数算」，保存的却是 订单金额 ÷ 流水笔数——对不上，退回；按人去重计数的定义通过", () => {
  const choices = [
    {
      question: "人均订单金额按哪种口径算",
      // 选项声明了各自的分母（x-kumi-binds，WP10）：按算法比，不按「人数 / 笔数」字眼
      picked: { const: "per_member", title: "按会员人数算", description: "订单金额合计 ÷ 会员人数。现在算不出来：要跨两个对象", binds: { on: "member_points.points_record", agg: "count_distinct", property: "member_no" } },
      others: [{ const: "per_order", title: "按笔数算（推荐）", description: "订单金额合计 ÷ 流水笔数。9 月整体 ¥396.07/笔；普通 ¥343.58", binds: { on: "member_points.points_record", agg: "count" } }],
    },
    {
      question: "积分兑换率按哪种口径算",
      picked: { const: "by_points", title: "按积分数量算", description: "兑换积分 ÷ 积分合计。9 月整体 31.2%" },
      others: [{ const: "by_count", title: "按笔数算", description: "兑换笔数 ÷ 流水笔数。9 月整体 26.7%" }],
    },
  ];
  const base = memberDef();
  const wrong = {
    ...base,
    measures: [
      { name: "member_points.order_amount_total", on: "member_points.points_record", agg: "sum", property: "order_amount", time: "record_date", title: "订单金额合计" },
      { name: "member_points.record_count", on: "member_points.points_record", agg: "count", time: "record_date", title: "流水笔数" },
    ],
    metrics: [{ ...metric([]), title: "平均订单金额", numerator: "member_points.order_amount_total", denominator: "member_points.record_count", reason: "用户选的口径：订单金额 ÷ 流水笔数" }],
  } as unknown as OntologyDef;
  const bad = choiceMismatches(choices, wrong, ["member_points.avg_order"]);
  assert.equal(bad.length, 1, JSON.stringify(bad));
  assert.equal(bad[0].picked.const, "per_member");
  assert.equal(bad[0].matched.const, "per_order");
  const text = choiceMismatchText(bad);
  assert.match(text, /选了「按会员人数算」/);
  assert.match(text, /count_distinct/);
  const right = {
    ...wrong,
    measures: [wrong.measures[0], { name: "member_points.member_count", on: "member_points.points_record", agg: "count_distinct", property: "member_no", time: "record_date", title: "会员人数" }],
    metrics: [{ ...(wrong.metrics[0] as object), denominator: "member_points.member_count" }],
  } as unknown as OntologyDef;
  assert.deepEqual(choiceMismatches(choices, right, ["member_points.avg_order"]), []);
});

// ── 一般：中国大陆手机号 ──

test("一般：纯数字的中国大陆手机号自动补 +86（导入整理、服务端校验同一套）；别的号码照旧要国际格式", async () => {
  const { coerceCell, isBareCnMobile } = await import("../shared/ontology/import.ts");
  const phone = { type: "phone" } as never;
  assert.equal(coerceCell(phone, "13248916473"), "+8613248916473");
  assert.equal(coerceCell(phone, 13248916473), "+8613248916473");
  assert.equal(coerceCell(phone, "86 132-4891-6473"), "+8613248916473");
  assert.equal(coerceCell(phone, "+8613248916473"), "+8613248916473");
  assert.equal(coerceCell(phone, "+81 90 1234 5678"), "+81 90 1234 5678");
  assert.ok(isBareCnMobile("13248916473") && !isBareCnMobile("+8613248916473") && !isBareCnMobile("12345"));
  const { normalizeProp } = await import("../server/ontology/normalize.ts");
  const p = { name: "mobile", title: "手机", type: "phone" } as never;
  assert.equal(normalizeProp(p, "13552328768"), "+8613552328768");
  assert.throws(() => normalizeProp(p, "12345"), /国际格式/);
});

// ── 一般：主键带日期、「本周」列要问周期 ──

import { readFileSync } from "node:fs";
import { growType } from "../shared/ontology/build/grow-type.ts";
const csvOf = (dir: string, file: string) => {
  const lines = readFileSync(new URL(`./fixtures/ontology/${dir}/${file}`, import.meta.url), "utf8").replace(/^﻿/, "").trim().split(/\r?\n/);
  const columns = lines[0].split(",");
  return { columns, rows: lines.slice(1).map((l) => Object.fromEntries(l.split(",").map((v, i) => [columns[i], v]))) };
};

test("一般：事件类数据（门店活动）的主键建议带上日期——「门店 + 活动名」下个月同名活动会覆盖", () => {
  const g = growType({ table: csvOf("real-walk-9", "store-events.csv"), name: "store_event", title: "门店活动", sourceLabel: "门店活动.csv", locale: "zh", currency: "CNY" });
  assert.equal(g.type.kind, "event");
  assert.ok(g.type.primaryKey.includes(g.type.timeProperty!), JSON.stringify(g.type.primaryKey));
  assert.match(g.primaryKey.why.message, /带上日期/);
  // 用户指定的主键不带日期：不改，提醒
  const asked = growType({ table: csvOf("real-walk-9", "store-events.csv"), name: "store_event", title: "门店活动", sourceLabel: "门店活动.csv", locale: "zh", currency: "CNY", primaryKey: ["门店", "活动名"] });
  assert.equal(asked.type.primaryKey.length, 2);
  assert.ok(asked.notes.some((n) => /换个日子再发生会覆盖/.test(n.message)));
});

test("一般：表里有日期、声明了 periodGrain 的列（本周新增关注）：标出周期、提示先问用户，不静默改名（WP11：按声明，不按周期词）", () => {
  const g = growType({ table: csvOf("real-walk-10", "content.csv"), name: "content", title: "内容", sourceLabel: "内容.csv", locale: "zh", currency: "CNY", columns: [{ column: "本周新增关注", periodGrain: "week" }] });
  assert.deepEqual(g.period, { columns: ["本周新增关注"], grain: "week", dated: "发布日期" });
  assert.ok(g.notes.some((n) => /要先问清楚/.test(n.message)));
  // 属性标题保留「本周」（改不改名要用户定）
  assert.equal(g.properties.find((p) => p.column === "本周新增关注")!.title, "本周新增关注");
});

test("一般：「本周新增关注」不能静默改名成「新增关注」；标题换个说法写清周期、或说明里写明原列名就行（WP11：声明了 periodGrain 的才核对）", async () => {
  const { periodRenameText } = await import("../shared/ontology/build/choice-check.ts");
  const proposed = { content: { name: "content", properties: [{ name: "weekly_new_follows", title: "本周新增关注" }] } };
  const periods = { content: { weekly_new_follows: "week" } };
  const change = (title: string, description = "新增关注数") => [{ kind: "type", op: "add", name: "content", value: { name: "content", properties: [{ name: "weekly_new_follows", title, description }] } }];
  assert.match(periodRenameText(proposed, change("新增关注"), periods) ?? "", /「本周新增关注」改成了「新增关注」.*先用选择题问用户/);
  assert.equal(periodRenameText(proposed, change("本周新增关注"), periods), null);
  assert.equal(periodRenameText(proposed, change("发布当周新增关注"), periods), null);
  assert.equal(periodRenameText(proposed, change("新增关注", "按发布日期所在的周统计（原列「本周新增关注」）"), periods), null);
  assert.equal(periodRenameText(proposed, change("新增关注")), null, "没声明周期不按周期词猜");
});

test("建议：场景名选项可以带「自己填」（x-kumi-other）——不要求数字和说明，回答可以是用户填的文字", async () => {
  const { validateFormValues } = await import("../shared/schema-form.ts");
  const form = formOf(
    {
      scenario: {
        type: "string",
        title: "这块业务的场景叫什么",
        default: "points",
        "x-kumi-reason": "和你说的业务一致",
        oneOf: [
          { const: "points", title: "会员积分", description: "积分获得与兑换", "x-kumi-recommended": true },
          { const: "crm", title: "会员运营", description: "会员、等级、积分" },
          { const: "other", title: "自己填", "x-kumi-other": true },
        ],
      },
    },
    { "x-kumi-step": 1 },
  );
  assert.equal((form.properties.scenario as any).oneOf[2]["x-kumi-other"], true);
  assert.deepEqual(decisionFormProblems(form), []);
  assert.deepEqual(validateFormValues(form, { scenario: "积分商城" }), {});
  assert.deepEqual(validateFormValues(form, { scenario: "points" }), {});
  assert.match(validateFormValues(form, { scenario: "other" }).scenario.message, /请填写/);
});
