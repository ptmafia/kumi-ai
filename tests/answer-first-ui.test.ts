// 首页「接上就答」与「默认口径」出处的界面规则（纯函数）：显示哪一块、候选的第二行、期间写法；确认后旧卡片的出处也不再写「默认口径」；
// 工具结果里的「审批超时未处理」显示成「确认已过期，这一步没有执行」（不是「你拒绝了」）
import test from "node:test";
import assert from "node:assert/strict";
import { answerFirstView, choiceOptionLine, periodText } from "../src/features/home/answerFirstModel.ts";
import { sourceLabel } from "../src/features/cards/sources.ts";
import { setBasisConfirmed } from "../src/features/cards/basisState.ts";
import { toolFailure, toolFailureView } from "../shared/tool-error.ts";
import type { AnswerFirstState, FirstAnswer } from "../shared/ontology/answer-first.ts";

const answer: FirstAnswer = {
  metric: "spend",
  title: "花费",
  format: "currency",
  value: 7600,
  currency: "CNY",
  previous: 8360,
  change: -0.0909,
  period: { from: "2026-10-16", to: "2026-10-16" },
  periodLabel: "昨天",
  provenance: { title: "花费", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], defaultBasis: true },
  ontologyId: "ontology_x",
};
const st = (o: Partial<AnswerFirstState>): AnswerFirstState => ({ state: "default", canConfirm: true, platforms: [{ platform: "meta", label: "Meta" }], ...o });

test("answerFirstView：要选账户 → 选择卡；默认口径 → 数字卡 + 提示；刚确认过还有数 → 只留数字卡；其余不占首页", () => {
  const choices = [{ key: "meta_account_id", platform: "meta" as const, label: "Meta", title: "Meta 广告账户", options: [{ value: "act_1", label: "国内" }, { value: "act_2", label: "日本" }] }];
  assert.deepEqual(answerFirstView(st({ state: "choose", choices })), { kind: "choose", choices });
  assert.deepEqual(answerFirstView(st({ answer })), { kind: "default", answer });
  assert.deepEqual(answerFirstView(st({ state: "default" })), { kind: "default", answer: null }, "没取到数也给提示（带原因）");
  assert.deepEqual(answerFirstView(st({ state: "confirmed", answer })), { kind: "confirmed", answer });
  for (const s of ["confirmed", "custom", "no_platform", "ready", "building", "unavailable", "waiting"] as const) assert.equal(answerFirstView(st({ state: s })), null, s);
  assert.equal(answerFirstView(null), null);
});

test("候选的第二行：编号 + 同一条记录带上的币种；期间：「昨天（10/16）」", () => {
  assert.equal(choiceOptionLine({ value: "act_2002", label: "日本", also: { meta_account_currency: "JPY" } }), "act_2002 · JPY");
  assert.equal(choiceOptionLine({ value: "act_1", label: "x" }), "act_1");
  assert.equal(periodText(answer), "昨天（10/16）");
});

test("出处：默认口径没确认时写「默认口径」；确认过后（确认不改定义）旧卡片也不再写", () => {
  const src = { stepId: "s1", label: "", metric: { name: "spend", title: "花费", perspective: "platform" as const, version: 1, scope: "core", mode: "live" as const, platforms: ["Meta"], defaultBasis: true as const } };
  setBasisConfirmed(false);
  assert.equal(sourceLabel(src, "zh"), "花费 · 平台口径 v1 · 默认口径 · 实时 · 只含 Meta");
  assert.equal(sourceLabel(src, "en"), "花费 · Platform-reported v1 · Default definition · Live · Meta only");
  setBasisConfirmed(true);
  assert.equal(sourceLabel(src, "zh"), "花费 · 平台口径 v1 · 实时 · 只含 Meta");
  setBasisConfirmed(false);
});

test("确认卡超时的工具结果：显示成「确认已过期，这一步没有执行」，不是「你拒绝了这一步」", () => {
  const f = toolFailure("审批超时未处理：确认卡等到时限也没有人点，这一步没有执行，要保存的内容也没有保存。");
  assert.deepEqual(f, { kind: "expired" });
  assert.equal(toolFailureView(f).key, "确认已过期，这一步没有执行");
});
