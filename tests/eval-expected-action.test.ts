// 确定性指标 expected_action（本体 P1 E2，设计 §12.2「动作写平台的回归」）：
// - 评估运行里本体动作是记录模式：工具结果带 evalAction（动作、对象标题、参数、是否被前置条件拦下），observeUi 认出来；
// - 期望动作：同一个动作（场景全名也认）、对象标题、参数（数字宽松比较）都对上才算对；期望被拦下：没有成功计划这个动作就算对；
// - scoreCase 不调评判模型；理由按语言拼。
import test from "node:test";
import assert from "node:assert/strict";
import { expectedActionScore, factsReason, observeUi } from "../shared/eval-ui.ts";
import { scoreCase } from "../server/evals/metrics.ts";
import { translate } from "../shared/i18n/index.ts";

const recorded = (evalAction: Record<string, unknown>, toolName = "onto_pause_campaign") => ({
  role: "toolResult",
  data: { toolName, content: [{ type: "text", text: "[step:c1] " + JSON.stringify({ evalAction, note: "评估：已记录计划，没有执行" }) }] },
});

test("observeUi：认出记录模式的本体动作（别的工具、出错的不算）", () => {
  const ui = observeUi(
    [
      recorded({ name: "pause_campaign", object: "春季拉新 A", params: {}, refused: false }),
      recorded({ name: "set_daily_budget", object: "品牌词 B", params: { budget: 15000 }, refused: false }, "onto_set_daily_budget"),
      { role: "toolResult", data: { toolName: "query_objects", content: [{ type: "text", text: JSON.stringify({ evalAction: { name: "x", refused: false } }) }] } },
      { role: "toolResult", data: { toolName: "onto_x", isError: true, content: [{ type: "text", text: "失败" }] } },
    ],
    { preview: false },
  );
  assert.deepEqual(ui.actions, [
    { name: "pause_campaign", object: "春季拉新 A", params: {}, refused: false },
    { name: "set_daily_budget", object: "品牌词 B", params: { budget: 15000 }, refused: false },
  ]);
  assert.equal(observeUi([], { preview: false }).actions, undefined);
});

test("expectedActionScore：动作、对象、参数都对上才算对；期望被拦下时没有成功计划就算对", () => {
  const ui = (actions: { name: string; object?: string; params?: Record<string, unknown>; refused: boolean }[]) => ({ signals: [], cards: 0, verified: 0, degraded: 0, actions });
  const pause = { name: "pause_campaign", object: "春季拉新 A", params: {}, refused: false };
  assert.equal(expectedActionScore({ action: "pause_campaign", object: "春季拉新 A" }, ui([pause]))!.score, 1);
  assert.equal(expectedActionScore({ action: "promo.pause_campaign", object: " 春季拉新 a " }, ui([{ ...pause, name: "promo.pause_campaign" }]))!.score, 1, "全名、大小写、空白");
  assert.equal(expectedActionScore({ action: "pause_campaign", object: "品牌词 B" }, ui([pause]))!.score, 0, "别的对象");
  assert.equal(expectedActionScore({ action: "set_daily_budget" }, ui([pause]))!.score, 0, "别的动作");
  assert.equal(expectedActionScore({ action: "pause_campaign" }, ui([]))!.score, 0, "没准备动作");
  const budget = { name: "set_daily_budget", object: "品牌词 B", params: { budget: "15000" }, refused: false };
  assert.equal(expectedActionScore({ action: "set_daily_budget", params: { budget: 15000 } }, ui([budget]))!.score, 1, "数字宽松比较");
  assert.equal(expectedActionScore({ action: "set_daily_budget", params: { budget: 12000 } }, ui([budget]))!.score, 0);
  // 期望被前置条件拦下
  assert.equal(expectedActionScore({ action: "pause_campaign", refused: true }, ui([{ ...pause, refused: true }]))!.score, 1);
  assert.equal(expectedActionScore({ action: "pause_campaign", refused: true }, ui([]))!.score, 1, "看出已经暂停、没去调也算对");
  assert.equal(expectedActionScore({ action: "pause_campaign", refused: true }, ui([pause]))!.score, 0, "绕过了前置条件");
  // 期望能执行却被拦下
  assert.equal(expectedActionScore({ action: "pause_campaign" }, ui([{ ...pause, refused: true }]))!.score, 0);
  assert.equal(expectedActionScore(undefined, ui([pause])), null);
  const f = expectedActionScore({ action: "pause_campaign", object: "春季拉新 A" }, ui([pause]))!.facts;
  assert.deepEqual(f, { expected: "pause_campaign · 春季拉新 A", actual: "pause_campaign · 春季拉新 A", refusedExpected: false, refusedActual: false });
});

test("scoreCase：expected_action 是确定性指标（不调评判模型）；没有期望动作时不适用", async () => {
  const c = { input: "把春季拉新 A 暂停", actualOutput: "已准备", expectedAction: { action: "pause_campaign", object: "春季拉新 A" }, ui: { signals: [], cards: 0, verified: 0, degraded: 0, actions: [{ name: "pause_campaign", object: "春季拉新 A", refused: false }] } };
  const [r] = await scoreCase(c, [{ id: "expected_action", key: "expected_action", threshold: 1 }], null);
  assert.equal(r!.score, 1);
  assert.equal(r!.success, true);
  assert.equal(r!.facts!.action!.actual, "pause_campaign · 春季拉新 A");
  const [s] = await scoreCase({ input: "x", actualOutput: "y" }, [{ id: "expected_action", key: "expected_action", threshold: 1 }], null);
  assert.deepEqual(s!.skipped, ["expectedAction"]);
});

test("factsReason：期望与实际的动作（三语）", () => {
  const tr = (l: "zh" | "en" | "ja") => (s: string, p?: Record<string, string | number>) => translate(l, s, p);
  const facts = { action: { expected: "pause_campaign · 春季拉新 A", actual: null, refusedExpected: false, refusedActual: false } };
  assert.equal(factsReason("expected_action", facts, tr("zh")), "期望准备：pause_campaign · 春季拉新 A；实际：没有准备动作");
  assert.equal(factsReason("expected_action", { action: { expected: "pause_campaign", actual: "pause_campaign", refusedExpected: true, refusedActual: true } }, tr("zh")), "期望被前置条件拦下：pause_campaign；实际被拦下：pause_campaign");
  assert.equal(factsReason("expected_action", facts, tr("en")), "Expected to prepare: pause_campaign · 春季拉新 A; actual: no action prepared");
  assert.match(factsReason("expected_action", facts, tr("ja")), /pause_campaign/);
});
