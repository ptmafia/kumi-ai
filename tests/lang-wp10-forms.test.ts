// WP10（语言无关设计 3.1）：本体构建的提问表单与构建语义改看声明，不按题目 / 选项文字认。
// 审计 #12 #15 #16 #20 #28 #55 #63 #64 #68 #69 #87 #102 #111 #122 #123 的例句（tests/fixtures/lang-repro/wp10.json）逐条写成单测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeFormSchema, reasonWithoutOptionEcho, type FormSchema } from "../shared/schema-form.ts";
import { decisionFormProblems, decisionKindOf, excludePicks, jargonIn, newScenarioChoiceProblem, questionJargon, repairDecisionForm } from "../shared/ontology/decisions.ts";
import { optionNumberIssues, type OptionFacts } from "../shared/ontology/build/number-provenance.ts";
import { choiceMismatches, resolveOptionFormulas, type ChoiceOption } from "../shared/ontology/build/choice-check.ts";
import { segmentPeriodRefusal } from "../server/ontology/build/segment-period.ts";
import type { ChangeOp, OntologyDef } from "../shared/ontology/types.ts";

const builder = (properties: Record<string, unknown>, top: Record<string, unknown> = {}) => ({ type: "object", "x-kumi-accept-recommended": true, "x-kumi-step": 6, ...top, properties });
/** 机械修补 + 规范化 + 选择题规则（和 ask_user 的搭建模式同一条路） */
function problems(raw: unknown, o: { step?: number } = {}): string[] {
  const r = normalizeFormSchema(repairDecisionForm(raw, o).form);
  if (!r.ok) return [`表单不合规：${r.error.hint ?? r.error.message}`];
  return decisionFormProblems(r.schema).map((p) => p.problem);
}
const metricField = (title: string, opts: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ type: "string", title, "x-kumi-reason": "x", default: String(opts[0].const), oneOf: opts.map((o, i) => (i === 0 ? { ...o, "x-kumi-recommended": true } : o)), ...extra });

// ── #68：x-kumi-kind 必填（按题目文字认口径题在西语、韩语里认不出，选项就可以不带数字了） ──

test("#68：单选题没写 x-kumi-kind 就退回（西语、韩语的口径题不再被当成「不要求数字」）", () => {
  for (const title of ["¿Cómo calculamos el ticket medio?", "객단가는 어떻게 계산할까요?"]) {
    const f = metricField(title, [{ const: "a", title: "A", description: "x" }, { const: "b", title: "B", description: "y" }]);
    const p = problems(builder({ q: f }));
    assert.ok(p.some((x) => /没写题目种类/.test(x)), `${title}：${p.join("；")}`);
    const declared = problems(builder({ q: { ...f, "x-kumi-kind": "metric" } }));
    assert.ok(declared.some((x) => /没有数字依据/.test(x)), `声明了口径题就要求数字：${declared.join("；")}`);
    assert.equal(decisionKindOf((normalizeFormSchema(builder({ q: { ...f, "x-kumi-kind": "metric" } })) as { schema: FormSchema }).schema, "q"), "metric");
  }
});

test("#68：第 1 步默认是范围题、多选清单不要求种类；表单顶层的种类对每题都算", () => {
  const f = metricField("¿Qué parte del negocio?", [{ const: "a", title: "A", description: "x" }, { const: "b", title: "B", description: "y" }]);
  assert.deepEqual(problems(builder({ q: f }, { "x-kumi-step": 1 })), []);
  assert.deepEqual(problems(builder({ q: f }, { "x-kumi-kind": "structure" })), []);
  const multi = { type: "array", title: "¿Cuáles conservar?", items: { oneOf: [{ const: "q1", title: "Gasto por canal" }, { const: "q2", title: "ROAS por campaña" }] } };
  assert.deepEqual(problems(builder({ keep: multi })), []);
});

// ── #87：组合 / 兜底选项看 x-kumi-option-role ──

test("#87：「Ninguno」「Ambos」「Otro」「둘 다」「기타」「Beide」「Keine」声明角色就免写依据、免数字；不声明不按文字猜", () => {
  for (const [t, role] of [["Ninguno", "none"], ["Ambos", "combo"], ["Otro", "other"], ["둘 다", "combo"], ["기타", "other"], ["Beide", "combo"], ["Keine", "none"]] as const) {
    const opts = [{ const: "a", title: "Por pedido", description: "¥396,07 por pedido" }, { const: "b", title: "Por miembro", description: "¥515,38 por miembro" }];
    const withRole = metricField("¿Cómo?", [...opts, { const: "c", title: t, "x-kumi-option-role": role }], { "x-kumi-kind": "metric" });
    assert.deepEqual(problems(builder({ q: withRole })), [], t);
    const bare = metricField("¿Cómo?", [...opts, { const: "c", title: t }], { "x-kumi-kind": "metric" });
    assert.ok(problems(builder({ q: bare })).some((x) => x.includes(`「${t}」没写依据`)), `${t} 不声明角色时照常要求依据`);
  }
});

test("#87：x-kumi-option-role 的取值是封闭集合；x-kumi-scenario 只能和 existing_scenario 一起写", () => {
  const bad = normalizeFormSchema(builder({ q: { type: "string", title: "x", oneOf: [{ const: "a", "x-kumi-option-role": "both" }] } }));
  assert.equal(bad.ok, false);
  assert.match((bad as { error: { hint?: string } }).error.hint ?? "", /x-kumi-option-role/);
  const orphan = normalizeFormSchema(builder({ q: { type: "string", title: "x", oneOf: [{ const: "a", "x-kumi-scenario": "o1" }] } }));
  assert.equal(orphan.ok, false);
  const noRef = normalizeFormSchema(builder({ q: { type: "string", title: "x", oneOf: [{ const: "a", "x-kumi-option-role": "existing_scenario" }] } }));
  assert.equal(noRef.ok, false);
});

// ── #69：推荐项算不出来看 x-kumi-computable / 引用的试算 ──

test("#69：推荐项声明了 x-kumi-computable: false 就退回（「계산 불가」「can't compute yet」「no se puede calcular」都一样）", () => {
  for (const d of ["계산 불가", "can't compute yet", "no se puede calcular"]) {
    const f = metricField("¿Cómo?", [{ const: "a", title: "Todos los miembros", description: d, "x-kumi-computable": false }, { const: "b", title: "Miembros con pedidos", description: "¥515,38" }], { "x-kumi-kind": "metric" });
    assert.ok(problems(builder({ q: f })).some((x) => /声明了现在算不出来/.test(x)), d);
    // 不推荐它就行：算不出来的选项照样列出，免数字
    const ok = metricField("¿Cómo?", [{ const: "b", title: "Miembros con pedidos", description: "¥515,38" }, { const: "a", title: "Todos los miembros", description: d, "x-kumi-computable": false }], { "x-kumi-kind": "metric" });
    assert.deepEqual(problems(builder({ q: ok })), [], d);
  }
});

const facts = (results: Record<string, { tool: string; value: unknown }>, values: number[] = [], fileValues: number[] = []): OptionFacts => ({
  values,
  fileValues,
  results: new Map(Object.entries(results)),
  fileTools: ["read_attachment", "list_import_files", "preview_import", "propose_type_from_data", "read_reference"],
});

test("#69：推荐项引用的 preview_metric 算不出来（unavailable）→ 退回；不推荐时不管", () => {
  const f = facts({ pv1: { tool: "preview_metric", value: { metric: "x", unavailable: "cross type" } } });
  assert.deepEqual(optionNumberIssues({ title: "Todos", description: "", "x-kumi-recommended": true, "x-kumi-binds": { previewRef: "pv1" } }, "metric", f).map((x) => x.kind), ["uncomputable_recommended"]);
  assert.deepEqual(optionNumberIssues({ title: "Todos", description: "", "x-kumi-binds": { previewRef: "pv1" } }, "metric", f), []);
  assert.deepEqual(optionNumberIssues({ title: "Todos", description: "", "x-kumi-binds": { previewRef: "nope" } }, "metric", f).map((x) => x.kind), ["ref_unresolved"]);
});

// ── #15 #16 #28：选项里的数看引用与声明 ──

test("#15：「1.187.000 €」「32,5 %」按引用的试算核对，各地写法都认", () => {
  const f = facts({ pv1: { tool: "preview_metric", value: { total: { value: 1187000 }, rows: [{ value: 0.325 }] } } });
  assert.deepEqual(optionNumberIssues({ title: "Ingresos netos", description: "Ingresos totales: 1.187.000 € (32,5 % del objetivo)", "x-kumi-binds": { previewRef: "pv1" } }, "metric", f), []);
  const wrong = optionNumberIssues({ title: "Ingresos netos", description: "Ingresos: 2.000.000 €", "x-kumi-binds": { previewRef: "pv1" } }, "metric", f);
  assert.deepEqual(wrong.map((x) => x.kind), ["unbacked"]);
});

test("#16：「ROAS 1.5 미만 캠페인 제외」——阈值声明在 x-kumi-threshold 就不要求出处；不声明照常核（不按「미만」这类字眼猜）", () => {
  const f = facts({}, [4.02, 5.87]);
  const o = { title: "제외", description: "ROAS 1.5 미만 캠페인 제외 · 평균 ROAS 4.02" };
  assert.deepEqual(optionNumberIssues({ ...o, "x-kumi-threshold": { cmp: "lt", value: 1.5 } }, "metric", f), []);
  assert.deepEqual(optionNumberIssues(o, "metric", f).flatMap((x) => (x.kind === "unbacked" ? x.numbers : [])), ["1.5"]);
  // 阈值以外的数照常核
  assert.deepEqual(optionNumberIssues({ title: "제외", description: "ROAS 1.5 미만 · ¥75.7/명", "x-kumi-threshold": { cmp: "lt", value: 1.5 } }, "metric", f).flatMap((x) => (x.kind === "unbacked" ? x.numbers : [])), ["¥75.7"]);
});

test("#28：「16개 캠페인」——条数声明 x-kumi-count，按那次读文件的 totalRows 核，写错就退回", () => {
  const f = facts({ ra1: { tool: "read_attachment", value: { columns: ["campaign"], totalRows: 20, rows: [] } } });
  assert.deepEqual(optionNumberIssues({ title: "전체", description: "16개 캠페인", "x-kumi-count": { ref: "ra1", value: 16 } }, "scope", f).map((x) => x.kind), ["count_not_in_result"]);
  assert.deepEqual(optionNumberIssues({ title: "전체", description: "16개 캠페인", "x-kumi-count": { ref: "ra1", value: 20 } }, "scope", f).map((x) => x.kind), ["count_not_in_text"]);
  assert.deepEqual(optionNumberIssues({ title: "전체", description: "20개 캠페인", "x-kumi-count": { ref: "ra1", value: 20 } }, "scope", f), []);
  assert.deepEqual(optionNumberIssues({ title: "전체", description: "20개 캠페인", "x-kumi-count": { ref: "pv9", value: 20 } }, "scope", f).map((x) => x.kind), ["ref_unresolved"]);
});

// ── #20 #55：新开 / 接着已有场景看角色 ──

const scenarios = [{ id: "ont_meta", slug: "meta_review", name: "[走查] Meta 投放复盘" }];
const scenarioForm = (opts: Record<string, unknown>[]) => ({ type: "object", properties: { which: { type: "string", title: "¿Cuál?", oneOf: opts } } });

test("#20：「새 시나리오 만들기」「Crear un escenario nuevo」「Neues Szenario anlegen」声明 new_scenario 就算有新开选项", () => {
  for (const t of ["새 시나리오 만들기", "Crear un escenario nuevo", "Neues Szenario anlegen"]) {
    const form = scenarioForm([{ const: "old", title: "Meta 리뷰 계속", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": "ont_meta" }, { const: "new", title: t, "x-kumi-option-role": "new_scenario" }]);
    assert.equal(newScenarioChoiceProblem(form, [], scenarios), null, t);
    const undeclared = scenarioForm([{ const: "old", title: "Meta 리뷰 계속", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": "ont_meta" }, { const: "new", title: t }]);
    assert.equal(newScenarioChoiceProblem(undeclared, [], scenarios)?.kind, "missing_new", `${t} 不声明角色时不按文字猜`);
  }
});

test("#55：场景名被翻译了，只要选项声明了 x-kumi-scenario 就认出说到了已有场景；名字原样出现是快路；id 对不上退回", () => {
  const translated = scenarioForm([{ const: "old", title: "Meta 광고 리뷰 이어서", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": "ont_meta" }, { const: "more", title: "추가할 지표" }]);
  assert.deepEqual(newScenarioChoiceProblem(translated, [], scenarios), { kind: "missing_new", hit: scenarios[0] });
  assert.equal(newScenarioChoiceProblem(scenarioForm([{ const: "a", title: "A" }, { const: "b", title: "B" }]), ["在「[走查] Meta 投放复盘」上补"], scenarios)?.kind, "missing_new");
  assert.equal(newScenarioChoiceProblem(scenarioForm([{ const: "a", title: "A" }, { const: "b", title: "B" }]), ["Meta 리뷰"], scenarios), null, "没声明、名字也没原样出现：不拦");
  assert.deepEqual(newScenarioChoiceProblem(scenarioForm([{ const: "old", title: "x", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": "ont_zzz" }]), [], scenarios), { kind: "unresolved", ref: "ont_zzz" });
  assert.equal(newScenarioChoiceProblem(scenarioForm([{ const: "old", title: "x", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": "meta_review" }, { const: "n", title: "y", "x-kumi-option-role": "new_scenario" }]), [], scenarios), null, "slug 也认");
});

// ── #63：用户选的「排除」看角色 ──

test("#63：「효과 통계에서 제외」「No contar en las métricas」声明 exclude 就记为排除决定；只写了文字不算", () => {
  for (const t of ["효과 통계에서 제외", "No contar en las métricas"]) {
    const form = { type: "object", properties: { test: { type: "string", title: "¿Pedidos de prueba?", oneOf: [{ const: "x", title: t, "x-kumi-option-role": "exclude" }, { const: "y", title: "Contarlos" }] } } };
    assert.deepEqual(excludePicks(form, { test: "x" }), [{ question: "¿Pedidos de prueba?", option: t }]);
    assert.deepEqual(excludePicks(form, { test: "y" }), []);
    const bare = { type: "object", properties: { test: { type: "string", title: "q", oneOf: [{ const: "exclude_tests", title: t }] } } };
    assert.deepEqual(excludePicks(bare, { test: "exclude_tests" }), [], "const 写成 exclude_* 也不猜");
  }
});

// ── #64：分群的时间段看 window ──

const segDef = (where: string, window?: string): OntologyDef => ({ types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [], segments: [{ name: "vip", title: "지난달 주문 1000 이상 회원", on: "member", where, ...(window ? { window } : {}) }] }) as unknown as OntologyDef;
const segChange = [{ op: "add", kind: "segment", name: "vip" }] as unknown as ChangeOp[];

test("#64：「지난달 주문 1000 이상 회원」「pedidos > 1000 el mes pasado」——条件只有累计时要声明 window: cumulative；声明了期间却是累计就退回", () => {
  const cum = "sum(link.orders, amount) > 1000";
  assert.match(segmentPeriodRefusal(segDef(cum), segChange) ?? "", /cumulative/, "没声明 window：退回要求声明");
  assert.match(segmentPeriodRefusal(segDef(cum, "last_month"), segChange) ?? "", /last_month/, "声明了上个月、条件是累计：退回");
  assert.equal(segmentPeriodRefusal(segDef(cum, "cumulative"), segChange), null);
  assert.equal(segmentPeriodRefusal(segDef("metric('order_amount', 'last_month') > 1000", "last_month"), segChange), null);
  assert.equal(segmentPeriodRefusal(segDef("metric('order_amount') > 1000"), segChange), null, "按期间算、window 默认最近 7 天");
  assert.match(segmentPeriodRefusal(segDef("metric('order_amount') > 1000", "cumulative"), segChange) ?? "", /没写期间/);
  assert.match(segmentPeriodRefusal(segDef("level == 'gold'", "last_month"), segChange) ?? "", /不起作用/);
  assert.equal(segmentPeriodRefusal(segDef("level == 'gold'"), segChange), null, "只看属性、没声明 window：不管");
});

// ── #12：口径题选的分母和保存的指标按算法比 ──

const memberDef = (den: { on: string; agg: string; property?: string }): OntologyDef =>
  ({
    types: [
      { name: "orders", title: "Pedidos", properties: [{ name: "amount", title: "Importe" }, { name: "member_no", title: "Socio" }] },
      { name: "member", title: "Miembros", properties: [{ name: "level", title: "Nivel" }] },
    ],
    links: [],
    constraints: [],
    guidance: [],
    actions: [],
    measures: [
      { name: "amount_total", on: "orders", agg: "sum", property: "amount", title: "Importe total" },
      { name: "den", ...den, title: "Denominador" },
    ],
    metrics: [{ name: "avg_ticket", title: "Ticket medio", type: "ratio", numerator: "amount_total", denominator: "den", dimensions: [] }],
  }) as unknown as OntologyDef;

test("#12：「Todos los miembros」vs「Miembros con pedidos」——选项用 x-kumi-binds 绑定分母，保存的和用户选的相反就退回", () => {
  const all: ChoiceOption = { const: "all", title: "Todos los miembros", description: "", binds: { on: "member", agg: "count" } };
  const active: ChoiceOption = { const: "active", title: "Miembros con pedidos", description: "", binds: { on: "orders", agg: "count_distinct", property: "member_no" } };
  const choice = { question: "¿Cómo calculamos el ticket medio?", picked: all, others: [active] };
  const bad = choiceMismatches([choice], memberDef({ on: "orders", agg: "count_distinct", property: "member_no" }), ["avg_ticket"]);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].matched.const, "active");
  assert.deepEqual(choiceMismatches([choice], memberDef({ on: "member", agg: "count" }), ["avg_ticket"]), []);
  // 选的那一项没有算法可比（没声明、没试算）：不按字面猜
  assert.deepEqual(choiceMismatches([{ ...choice, picked: { ...all, binds: undefined } }], memberDef({ on: "orders", agg: "count_distinct", property: "member_no" }), ["avg_ticket"]), []);
});

test("#12：x-kumi-binds.previewRef 用那次 preview_metric 的算法；没声明时按数字找试算（backedFormulas 是主路径）", () => {
  const previews = [
    { id: "pv_all", formula: "sum(orders.amount)/count(member)", numbers: [505.2] },
    { id: "pv_act", formula: "sum(orders.amount)/count_distinct(orders.member_no)", numbers: [690.71] },
  ];
  assert.deepEqual(resolveOptionFormulas({ const: "a", title: "Todos", description: "", binds: { previewRef: "pv_all" } }, previews), ["sum(orders.amount)/count(member)"]);
  assert.deepEqual(resolveOptionFormulas({ const: "b", title: "Con pedidos", description: "690,71 € por miembro" }, previews), ["sum(orders.amount)/count_distinct(orders.member_no)"]);
  const picked: ChoiceOption = { const: "a", title: "Todos", description: "", formulas: ["sum(orders.amount)/count(member)"] };
  const other: ChoiceOption = { const: "b", title: "Con pedidos", description: "", formulas: ["sum(orders.amount)/count_distinct(orders.member_no)"] };
  assert.equal(choiceMismatches([{ question: "q", picked, others: [other] }], memberDef({ on: "orders", agg: "count_distinct", property: "member_no" }), ["avg_ticket"]).length, 1);
  assert.deepEqual(choiceMismatches([{ question: "q", picked, others: [other] }], memberDef({ on: "member", agg: "count" }), ["avg_ticket"]), []);
});

// ── #122 #123：起名题、设置题看声明 ──

test("#122：key「nombre_escenario」、标题「¿Cómo se llama?」声明 x-kumi-kind: name 就免写依据，搭场景时去掉时区、币种题", () => {
  const name = { type: "string", title: "¿Cómo se llama?", "x-kumi-kind": "name", "x-kumi-reason": "x", default: "a", oneOf: [{ const: "a", title: "Revisión Meta", "x-kumi-recommended": true }, { const: "b", title: "Campañas Q4" }, { const: "c", title: "Otro", "x-kumi-other": true }] };
  const tz = { type: "string", title: "Zona horaria", "x-kumi-reason": "x", default: "Europe/Madrid", oneOf: [{ const: "Europe/Madrid", title: "Madrid", "x-kumi-recommended": true }, { const: "UTC", title: "UTC" }] };
  const raw = builder({ nombre_escenario: name, tz }, { "x-kumi-step": 1 });
  assert.deepEqual(problems(raw, { step: 1 }), []);
  const repaired = repairDecisionForm(raw).form as { properties: Record<string, unknown> };
  assert.deepEqual(Object.keys(repaired.properties), ["nombre_escenario"], "表单在问场景名 = 在搭场景：时区题去掉");
  const undeclared = { ...name, "x-kumi-kind": undefined };
  assert.ok(problems(builder({ nombre_escenario: undeclared })).some((x) => /没写题目种类/.test(x)), "不声明不按字段名猜");
});

test("#123：const 写成「madrid」这种非代码时，声明 x-kumi-setting 就认是时区题；全是 IANA / ISO 代码的照旧自动认", () => {
  const tz = (opts: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ type: "string", title: "Zona horaria", "x-kumi-reason": "x", default: String(opts[0].const), oneOf: opts.map((o, i) => (i === 0 ? { ...o, "x-kumi-recommended": true } : o)), ...extra });
  const nonCode = [{ const: "madrid", title: "Madrid" }, { const: "canarias", title: "Canarias" }];
  assert.deepEqual(problems(builder({ tz: tz(nonCode, { "x-kumi-kind": "setting", "x-kumi-setting": "timezone" }) })), []);
  const repaired = repairDecisionForm(builder({ tz: tz([{ const: "Europe/Madrid", title: "Madrid" }, { const: "Atlantic/Canary", title: "Canarias" }]) })).form as { properties: { tz: Record<string, unknown> } };
  assert.equal(repaired.properties.tz["x-kumi-kind"], "setting");
  assert.equal(repaired.properties.tz["x-kumi-setting"], "timezone");
  assert.equal(normalizeFormSchema(builder({ tz: tz(nonCode, { "x-kumi-setting": "zona" }) })).ok, false, "x-kumi-setting 是封闭集合");
});

// ── #102：建模术语表只作快路 ──

test("#102：snake_case 规则与语言无关；中英日术语表是快路（「객체 유형」「Fremdschlüssel」「clave foránea」不在表里，不当成「没有术语」用于别的决定）", () => {
  for (const t of ["객체 유형 member_points", "Fremdschlüssel order_id", "clave foránea customer_id"]) assert.ok(questionJargon(t), t);
  assert.equal(jargonIn(["订单的外键"]), "外键");
  for (const t of ["객체 유형", "Fremdschlüssel", "clave foránea"]) assert.equal(jargonIn([t]), null, `${t}：快路没命中只是少一条提醒`);
});

// ── #111：推荐理由只留「为什么」 ──

test("#111：理由开头重复了推荐项名字（任何语言的「推荐 X：」）就去掉，只认推荐项自己的名字", () => {
  const rec = { const: "net", title: "Neto sin impuestos" };
  assert.equal(reasonWithoutOptionEcho("Recomendado: Neto sin impuestos — coincide con el informe semanal", rec), "coincide con el informe semanal");
  assert.equal(reasonWithoutOptionEcho("추천「Neto sin impuestos」: 주간 보고서와 같음", rec), "주간 보고서와 같음");
  assert.equal(reasonWithoutOptionEcho("推荐「按笔数算」：推荐「按笔数算」：订单金额合计 ÷ 流水笔数", { const: "per_order", title: "按笔数算" }), "订单金额合计 ÷ 流水笔数");
  assert.equal(reasonWithoutOptionEcho("Coincide con el informe semanal", rec), "Coincide con el informe semanal");
  assert.equal(reasonWithoutOptionEcho("Neto sin impuestos coincide con el informe", rec), "Neto sin impuestos coincide con el informe", "名字后面没有分隔符：是正文，不动");
  const r = repairDecisionForm(builder({ q: { type: "string", title: "¿Ingresos?", "x-kumi-kind": "metric", "x-kumi-reason": "Recomendado: Neto sin impuestos — coincide", default: "net", oneOf: [{ const: "net", title: "Neto sin impuestos", description: "1.102.000 €", "x-kumi-recommended": true }, { const: "gross", title: "Bruto", description: "1.284.000 €" }] } })).form as { properties: { q: Record<string, unknown> } };
  assert.equal(r.properties.q["x-kumi-reason"], "coincide");
});
