// 变更前后对比的纯函数（本体 P1 E2，设计 §12.2；计划 §A.8）：
// - judgeCase：五种严重退步、变好 / 退步 / 持平 / 没比较；
// - compareGate：严重退步拦、变好 ≤ 退步拦、全部持平不拦、没有受影响的题只提醒、出错只提醒、场景只提醒、还在比较时公共本体拦；
// - compareLine：三语句子；
// - affectedCases / compareChanges：按改到的指标、度量、分群、类型、动作找受影响的题，最多 20 道。
import test from "node:test";
import assert from "node:assert/strict";
import { affectedCases, compareChanges, compareGate, compareLine, judgeCase, summarize, type CaseSide, type CompareRecord, type CompareResult } from "../shared/ontology/compare.ts";
import { diffDefs } from "../shared/ontology/diff.ts";
import { emptyDef, type ChangeOp, type OntologyDef } from "../shared/ontology/types.ts";

const ok: CaseSide = { status: "done", answerable: true };
const c = (draft: CaseSide, published: CaseSide, pairwise?: "draft" | "published" | "tie" | null) => judgeCase({ id: "q1", input: "上周 ROAS", draft, published, pairwise });

test("judgeCase：五种严重退步", () => {
  assert.deepEqual([c({ ...ok, answerable: false }, ok).outcome, c({ ...ok, answerable: false }, ok).hard], ["hard", "unanswerable"]);
  assert.equal(c({ ...ok, expected: "fail" }, { ...ok, expected: "pass" }).hard, "wrong_number");
  assert.equal(c({ status: "error", answerable: true }, ok).hard, "errored");
  assert.equal(c({ ...ok, consistency: 0.5 }, { ...ok, consistency: 1 }).hard, "made_up_number");
  // 动作题：期望动作对错
  const act = (name: string, refused = false, object = "春季拉新 A") => ({ name, object, refused });
  assert.equal(c({ ...ok, expected: "fail", action: act("set_budget") }, { ...ok, expected: "pass", action: act("pause_campaign") }).hard, "wrong_action");
  // 没有期望值的动作题：草稿换了动作 / 对象，或绕过了前置条件
  assert.equal(c({ ...ok, action: act("set_budget") }, { ...ok, action: act("pause_campaign") }).hard, "wrong_action");
  assert.equal(c({ ...ok, action: act("pause_campaign", false, "品牌词 B") }, { ...ok, action: act("pause_campaign") }).hard, "wrong_action");
  assert.equal(c({ ...ok, action: act("pause_campaign", false) }, { ...ok, action: act("pause_campaign", true) }).hard, "wrong_action");
  // 严重退步的原因是一句话（不带题目，列表里题目单独显示）
  const h = c({ ...ok, answerable: false }, ok);
  assert.equal(h.caseId, "q1");
  assert.equal(h.input, "上周 ROAS");
  assert.match(h.reason.message, /答不了/);
});

test("judgeCase：变好 / 退步 / 持平 / 没比较", () => {
  assert.equal(c({ ...ok, expected: "pass" }, { ...ok, expected: "fail" }).outcome, "better");
  assert.equal(c({ ...ok, expected: "pass" }, { ...ok, expected: "pass" }).outcome, "same");
  assert.equal(c({ ...ok, expected: "fail" }, { ...ok, expected: "fail" }).outcome, "same");
  assert.equal(c(ok, { ...ok, answerable: false }).outcome, "better");
  assert.equal(c(ok, { status: "error", answerable: true }).outcome, "better");
  assert.equal(c(ok, ok, "draft").outcome, "better");
  assert.equal(c(ok, ok, "published").outcome, "worse");
  assert.equal(c(ok, ok, "tie").outcome, "same");
  // 没有期望值也没有裁判结论（没配评判模型）：没比较
  assert.equal(c(ok, ok, null).outcome, "skipped");
  assert.equal(c(ok, ok).outcome, "skipped");
  // 两边都出错：没比较
  assert.equal(c({ status: "error", answerable: true }, { status: "error", answerable: true }).outcome, "skipped");
  // 两边都答不了：一样
  assert.equal(c({ ...ok, answerable: false }, { ...ok, answerable: false }, null).outcome, "same");
  // 严重退步优先于裁判
  assert.equal(c({ ...ok, consistency: 0.2 }, { ...ok, consistency: 0.95 }, "draft").outcome, "hard");
  // 一致性都低：不算严重退步
  assert.equal(c({ ...ok, consistency: 0.2 }, { ...ok, consistency: 0.3 }, "tie").outcome, "same");
});

test("summarize：计数", () => {
  const r = summarize([c(ok, ok, "draft"), c(ok, ok, "published"), c(ok, ok, "tie"), c({ ...ok, answerable: false }, ok), c(ok, ok, null)]);
  assert.deepEqual([r.better, r.worse, r.same, r.hard, r.skipped, r.cases.length], [1, 1, 1, 1, 1, 5]);
});

const rec = (o: Partial<CompareRecord> & { result?: CompareResult | null } = {}): CompareRecord => ({ draftHash: "h", baseV: 1, caseIds: ["q1"], runs: null, status: "done", startAt: 0, startedAt: 0, finishedAt: 1, result: null, ...o });
const res = (better: number, worse: number, same: number, hard = 0, skipped = 0): CompareResult => {
  const cases = [
    ...Array.from({ length: hard }, (_, i) => ({ caseId: `h${i}`, input: `双 11 各渠道 ROAS ${i}`, outcome: "hard" as const, hard: "wrong_number" as const, reason: { message: "x" } })),
    ...Array.from({ length: worse }, (_, i) => ({ caseId: `w${i}`, input: `退步题 ${i}`, outcome: "worse" as const, reason: { message: "x" } })),
  ];
  return { better, worse, same, hard, skipped, cases };
};

test("compareGate：公共本体——严重退步拦、变好 ≤ 退步拦、全部持平不拦、通过不出提醒", () => {
  const core = { layer: "core" as const, needed: true };
  const hard = compareGate(rec({ result: res(3, 0, 0, 1) }), core);
  assert.equal(hard.block, true);
  assert.equal(hard.issue!.code, "compare_hard");
  assert.equal(hard.issue!.severity, "error");
  assert.match(String(hard.issue!.params!.questions), /双 11 各渠道 ROAS 0/);
  assert.match(hard.issue!.message, /让助手看看/);
  const worse = compareGate(rec({ result: res(1, 1, 2) }), core);
  assert.equal(worse.block, true);
  assert.equal(worse.issue!.code, "compare_worse");
  const same = compareGate(rec({ result: res(0, 0, 4) }), core);
  assert.deepEqual(same, { block: false, issue: null }, "全部持平不拦（设计细化）");
  assert.deepEqual(compareGate(rec({ result: res(2, 1, 1) }), core), { block: false, issue: null });
  // 都没比较成（没配评判模型）：只提醒
  const skipped = compareGate(rec({ result: res(0, 0, 0, 0, 3) }), core);
  assert.equal(skipped.block, false);
  assert.equal(skipped.issue!.code, "compare_skipped");
  assert.equal(skipped.issue!.severity, "warn");
});

test("compareGate：没有受影响的题、出错只提醒；还在比较时公共本体拦；场景一律只提醒；不需要比较时什么都没有", () => {
  const core = { layer: "core" as const, needed: true };
  const none = compareGate(rec({ status: "none" }), core);
  assert.deepEqual([none.block, none.issue!.code, none.issue!.severity], [false, "compare_none", "warn"]);
  assert.match(none.issue!.message, /建议让助手补一道/);
  const err = compareGate(rec({ status: "error", error: { message: "评估任务出错" } }), core);
  assert.deepEqual([err.block, err.issue!.code, err.issue!.severity], [false, "compare_error", "warn"]);
  for (const r of [null, rec({ status: "waiting" }), rec({ status: "running" })]) {
    const p = compareGate(r, core);
    assert.deepEqual([p.block, p.issue!.code, p.issue!.severity], [true, "compare_pending", "error"]);
  }
  const scenario = { layer: "scenario" as const, needed: true };
  for (const r of [rec({ result: res(0, 0, 0, 2) }), rec({ result: res(0, 3, 0) }), null]) {
    const g = compareGate(r, scenario);
    assert.equal(g.block, false);
    assert.equal(g.issue!.severity, "warn");
  }
  assert.deepEqual(compareGate(rec({ result: res(0, 0, 0, 5) }), { layer: "core", needed: false }), { block: false, issue: null });
});

test("compareLine：三语", () => {
  assert.equal(compareLine(rec({ result: res(3, 0, 1) }), "zh"), "前后对比：3 道变好 · 0 道退步 · 没有严重退步");
  assert.equal(compareLine(rec({ result: res(1, 0, 0, 2) }), "zh"), "前后对比：1 道变好 · 0 道退步 · 2 道严重退步");
  assert.equal(compareLine(rec({ result: res(0, 0, 4) }), "zh"), "前后对比：答案没变化");
  assert.equal(compareLine(rec({ result: res(1, 0, 0, 0, 2) }), "zh"), "前后对比：1 道变好 · 0 道退步 · 没有严重退步 · 2 道没比较");
  assert.equal(compareLine(rec({ status: "running" }), "zh"), "前后对比：正在比较…");
  assert.equal(compareLine(rec({ status: "none" }), "zh"), "前后对比：没有基准题用到这次改动");
  assert.equal(compareLine(rec({ status: "error" }), "zh"), "前后对比：这次没比较成");
  assert.equal(compareLine(null, "zh"), "");
  assert.equal(compareLine(rec({ result: res(3, 0, 1) }), "en"), "Before / after: 3 better · 0 worse · no regressions");
  assert.equal(compareLine(rec({ result: res(0, 0, 4) }), "en"), "Before / after: answers unchanged");
  assert.equal(compareLine(rec({ result: res(3, 1, 1, 2) }), "ja"), "変更前後の比較：改善 3 件 · 悪化 1 件 · 重大な劣化 2 件");
});

const def = (): OntologyDef => ({
  ...emptyDef(),
  types: [{ name: "ad_campaign", title: "广告活动", titleProperty: "name", origin: "source", properties: [{ name: "name", title: "名称", type: "string" }] } as never],
  measures: [
    { name: "spend_m", on: "ad_campaign", agg: "sum", property: "spend" } as never,
    { name: "revenue_m", on: "ad_campaign", agg: "sum", property: "revenue" } as never,
  ],
  metrics: [
    { name: "spend", title: "花费", type: "simple", measure: "spend_m" } as never,
    { name: "roas", title: "ROAS", type: "ratio", numerator: "revenue_m", denominator: "spend_m" } as never,
    { name: "orders", title: "订单数", type: "simple", measure: "revenue_m" } as never,
  ],
  segments: [{ name: "high_roas", title: "高 ROAS", on: "ad_campaign", where: "metric('roas') > 3" }],
  actions: [{ name: "pause_campaign", title: "暂停", type: "ad_campaign", op: "update", kind: "integration" } as never],
});
const q = (id: string, metrics: string[], o: Record<string, unknown> = {}) => ({ id, input: `题 ${id}`, ontologyRefs: { types: [], metrics }, ...o });

test("compareChanges：只看必须评审的口径 / 动作分组变更；没发布过不比较", () => {
  const before = def();
  const after = def();
  (after.metrics[1] as { numerator: string }).numerator = "spend_m";
  assert.equal(compareChanges(before, after).length, 1);
  assert.equal(compareChanges(null, after).length, 0, "没发布过：没有改前");
  const descOnly = def();
  (descOnly.metrics[0] as { description?: string }).description = "新说明";
  assert.equal(compareChanges(before, descOnly).length, 0, "只改说明不比较");
  const act = def();
  (act.actions[0] as { preconditions?: string[] }).preconditions = ["status != 'paused'"];
  assert.equal(compareChanges(before, act).length, 1);
});

test("affectedCases：按指标、度量、分群用到的指标、类型、动作找受影响的题；最多 20 道", () => {
  const before = def();
  const cases = [
    q("a", ["roas"]),
    q("b", ["spend"]),
    q("c", ["orders"]),
    { id: "d", input: "暂停春季拉新 A", expectedAction: { action: "pause_campaign", object: "春季拉新 A" } },
    { id: "e", input: "广告活动有哪些", ontologyRefs: { types: ["ad_campaign"], metrics: [] } },
    q("f", ["roas"], { needsStored: true }),
  ];
  // 改 ROAS 的口径：只有用到 roas 的题（同意存储后可答的不跑）
  const a1 = def();
  (a1.metrics[1] as { numerator: string }).numerator = "spend_m";
  assert.deepEqual(affectedCases(diffDefs(before, a1), cases, { before, after: a1 }).map((x) => x.id), ["a"]);
  // 改度量：用到它的指标（spend、roas）的题
  const a2 = def();
  (a2.measures[0] as { property: string }).property = "cost";
  assert.deepEqual(affectedCases(diffDefs(before, a2), cases, { before, after: a2 }).map((x) => x.id), ["a", "b"]);
  // 改分群：分群条件里用到的指标（roas）的题
  const a3 = def();
  a3.segments![0]!.where = "metric('roas') > 4";
  assert.deepEqual(affectedCases(diffDefs(before, a3), cases, { before, after: a3 }).map((x) => x.id), ["a"]);
  // 改动作：期望动作是它的题（场景里写全名也认）
  const a4 = def();
  (a4.actions[0] as { preconditions?: string[] }).preconditions = ["x"];
  assert.deepEqual(affectedCases(diffDefs(before, a4), [...cases, { id: "g", input: "暂停", expectedAction: { action: "promo.pause_campaign" } }], { before, after: a4 }).map((x) => x.id), ["d", "g"]);
  // 最多 20 道（按话题轮流挑）
  const many = Array.from({ length: 30 }, (_, i) => q(`m${i}`, [i % 2 ? "roas" : "spend"]));
  const a5 = def();
  (a5.measures[0] as { property: string }).property = "cost";
  assert.equal(affectedCases(diffDefs(before, a5), many, { before, after: a5 }).length, 20);
  // 改类型：用到这个类型的题
  const ops: ChangeOp[] = [{ id: "x", op: "update", kind: "property", type: "ad_campaign", name: "name", group: "structure" }];
  assert.deepEqual(affectedCases(ops, cases).map((x) => x.id), ["e"]);
});
