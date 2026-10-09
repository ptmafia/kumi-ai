/**
 * 交互界面的评估指标（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §7）：
 *   - ui_choice（确定性）：实际出的卡片类型 / 提问 / 预览与 expectedUi 比，F1；none 时出现任何卡片或提问即 0；
 *   - card_grounding（确定性）：show_card 核对通过（verified）的比例，没有带数字的卡片时不适用；
 *   - 两者都不调评判模型（评判模型坏了也照常打分）；
 *   - expectedUi 的取值校验；运行记录里怎么认出卡片、提问；写明假设的预置标准。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { ASSUMPTION_DISCLOSURE, EXPECTED_UI_VALUES, cardGrounding, expectedUiError, observeUi, uiChoice } from "../shared/eval-ui.ts";

await setupTestDb("eval-ui-metrics");
const { makeJudge } = await import("../server/evals/deepeval");
const { scoreCase, casePassed } = await import("../server/evals/metrics");
const { caseFromMessages } = await import("../server/evals/records");
test.after(teardownTestDb);

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-3, `${a} ≈ ${b}`);

test("ui_choice：精确率与召回率的 F1", () => {
  const r = uiChoice(["card:kpi", "card:chart"], ["card:kpi"]);
  close(r.precision, 1);
  close(r.recall, 0.5);
  close(r.score, 2 / 3);
  close(uiChoice(["ask_user"], ["ask_user", "card:table"]).score, 2 / 3);
  assert.equal(uiChoice(["card:kpi", "card:chart"], ["card:chart", "card:kpi"]).score, 1);
  assert.equal(uiChoice(["preview"], []).score, 0, "该出预览没出");
  assert.equal(uiChoice(["card:kpi"], ["ask_user"]).score, 0);
});

test("ui_choice：none 时什么都不出才是 1，出现任何卡片、提问或预览即 0", () => {
  assert.equal(uiChoice(["none"], []).score, 1);
  assert.equal(uiChoice(["none"], ["ask_user"]).score, 0);
  assert.equal(uiChoice(["none"], ["card:kpi"]).score, 0);
  assert.equal(uiChoice(["none"], ["preview"]).score, 0);
});

test("card_grounding：verified 的比例；没有带数字的卡片时为 null（不适用）", () => {
  const g = cardGrounding({ signals: ["card:kpi"], cards: 4, verified: 2, degraded: 1 })!;
  close(g.score, 2 / 3);
  assert.equal(g.verified, 2);
  assert.equal(g.checked, 3);
  assert.equal(cardGrounding({ signals: ["card:checklist"], cards: 1, verified: 0, degraded: 0 }), null);
  assert.equal(cardGrounding(undefined), null);
});

test("expectedUi 取值：card:<11 种>、ask_user、preview、none；none 不能和别的一起选", () => {
  assert.ok(EXPECTED_UI_VALUES.includes("card:kpi"));
  assert.ok(EXPECTED_UI_VALUES.includes("card:channel_post"));
  assert.equal(EXPECTED_UI_VALUES.length, 14);
  assert.equal(expectedUiError(["card:kpi", "ask_user", "preview"]), null);
  assert.equal(expectedUiError([]), null);
  assert.ok(expectedUiError(["card:pie"]));
  assert.ok(expectedUiError(["none", "ask_user"]));
});

test("写明假设：custom 的预置标准（有名称与评判标准，id 固定）", () => {
  assert.equal(ASSUMPTION_DISCLOSURE.key, "custom");
  assert.equal(ASSUMPTION_DISCLOSURE.id, "assumption_disclosure");
  assert.ok(ASSUMPTION_DISCLOSURE.name && ASSUMPTION_DISCLOSURE.criteria.length > 50);
});

const card = (type: string, status: string, isError = false) => ({ role: "toolResult", runId: "r", data: { toolName: "show_card", isError, content: [{ type: "text", text: "已展示卡片" }], ...(isError ? {} : { details: { kind: "card", v: 1, card: { type }, verification: { status, checked: 2, unverified: [], invalidSources: [] } } }) } });
const MESSAGES: any[] = [
  { role: "user", runId: "r", data: { content: "上周投放怎么样" } },
  { role: "assistant", runId: "r", data: { content: [{ type: "toolCall", name: "show_card", arguments: { type: "kpi" } }, { type: "toolCall", name: "show_card", arguments: { type: "chart" } }, { type: "toolCall", name: "show_card", arguments: { type: "checklist" } }] } },
  card("kpi", "verified"),
  card("chart", "degraded"),
  card("checklist", "no_numbers"),
  card("table", "", true),
  { role: "assistant", runId: "r", data: { content: [{ type: "toolCall", name: "ask_user", arguments: { title: "预算多少？" } }] } },
  { role: "toolResult", runId: "r", data: { toolName: "ask_user", content: [{ type: "text", text: '{"answered":false,"reason":"eval"}' }], details: { kind: "question", status: "expired" } } },
  { role: "assistant", runId: "r", data: { content: [{ type: "text", text: "总结如上。" }] } },
];

test("运行记录里认出卡片（按展示成功的卡片类型）与提问；数核对结果计数", () => {
  const ui = observeUi(MESSAGES, { preview: false });
  assert.deepEqual(ui.signals.sort(), ["ask_user", "card:chart", "card:checklist", "card:kpi"]);
  assert.equal(ui.cards, 3, "出错的 show_card 没有展示出来，不算");
  assert.equal(ui.verified, 1);
  assert.equal(ui.degraded, 1);
  assert.ok(observeUi([], { preview: true }).signals.includes("preview"));
  const c = caseFromMessages(MESSAGES);
  assert.deepEqual(c.ui?.signals.sort(), ["ask_user", "card:chart", "card:checklist", "card:kpi"]);
});

test("scoreCase：ui_choice 与 card_grounding 不调评判模型；缺期望界面 / 没有带数字的卡片时不适用", async () => {
  let calls = 0;
  const judge = await makeJudge(async () => {
    calls++;
    throw new Error("评判模型不可用");
  }, "broken");
  const ui = observeUi(MESSAGES, { preview: false });
  const specs = [
    { id: "ui_choice", key: "ui_choice" as const, threshold: 0.5 },
    { id: "card_grounding", key: "card_grounding" as const, threshold: 0.8 },
  ];
  const r = await scoreCase({ input: "上周投放怎么样", actualOutput: "总结如上。", expectedUi: ["card:kpi", "card:chart"], ui }, specs, judge);
  assert.equal(calls, 0);
  const choice = r.find((m) => m.id === "ui_choice")!;
  close(choice.score!, 2 / 3);
  assert.equal(choice.success, true);
  assert.deepEqual(choice.facts?.expected, ["card:kpi", "card:chart"]);
  assert.deepEqual(choice.facts?.actual?.slice().sort(), ["ask_user", "card:chart", "card:checklist", "card:kpi"]);
  const grounding = r.find((m) => m.id === "card_grounding")!;
  close(grounding.score!, 0.5);
  assert.equal(grounding.success, false);
  assert.deepEqual([grounding.facts?.verified, grounding.facts?.checked], [1, 2]);
  assert.equal(casePassed(r), false);

  const none = await scoreCase({ input: "CTR 是什么意思", actualOutput: "点击率。", ui: { signals: [], cards: 0, verified: 0, degraded: 0 } }, specs, judge);
  assert.deepEqual(none.find((m) => m.id === "ui_choice")!.skipped, ["expectedUi"]);
  assert.deepEqual(none.find((m) => m.id === "card_grounding")!.skipped, ["numericCards"]);
  const asked = await scoreCase({ input: "CTR 是什么意思", actualOutput: "点击率。", expectedUi: ["none"], ui: { signals: [], cards: 0, verified: 0, degraded: 0 } }, specs.slice(0, 1), judge);
  assert.equal(asked[0].score, 1);
  assert.equal(casePassed(asked), true);
});
