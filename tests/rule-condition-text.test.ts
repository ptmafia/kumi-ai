// 自动化列表「按条件」的描述与规则的自动标题：去掉句子开头的「每天 09:00 检查：」（走查 2026-10-15 P2-6：
// 旧正则在「09:00」的半角冒号处截断，描述成了「00 检查：…」）。三种语言、全角 / 半角冒号都要对。
import test from "node:test";
import assert from "node:assert/strict";
import { ruleConditionText } from "../shared/ontology/rules.ts";

test("中文：「每天 09:00 检查：」整段去掉，不在时间的冒号处截断", () => {
  assert.equal(ruleConditionText("每天 09:00 检查：当出现 ROAS（平台口径）连续 2 天低于 1 的广告活动时，通知我。"), "当出现 ROAS（平台口径）连续 2 天低于 1 的广告活动时，通知我。");
  assert.equal(ruleConditionText("每天 09:00 检查：花费高于 100"), "花费高于 100");
  assert.equal(ruleConditionText("每小时检查：今天花费高于 100，通知我。"), "今天花费高于 100，通知我。");
});

test("全角冒号与半角冒号都认；时间里用全角冒号也不截断", () => {
  assert.equal(ruleConditionText("每天 09:00 检查:花费高于 100"), "花费高于 100");
  assert.equal(ruleConditionText("每天 09：00 检查：花费高于 100"), "花费高于 100");
  assert.equal(ruleConditionText("每天 21:30 检查：花费高于 100"), "花费高于 100");
});

test("英文：「Checked daily at 09:00: 」与「Daily at 09:00: check…」", () => {
  assert.equal(ruleConditionText("Checked daily at 09:00: when a campaign's ROAS is below 1 for 2 days in a row, notify me."), "when a campaign's ROAS is below 1 for 2 days in a row, notify me.");
  assert.equal(ruleConditionText("Daily at 09:00: check spend above 100"), "check spend above 100");
  assert.equal(ruleConditionText("Checked hourly: today's spend is above 100."), "today's spend is above 100.");
});

test("日文：「毎日 09:00 にチェック：」「毎時チェック：」", () => {
  assert.equal(ruleConditionText("毎日 09:00 にチェック：ROAS が 2 日連続で 1 を下回る広告キャンペーンが出たとき、自分に通知。"), "ROAS が 2 日連続で 1 を下回る広告キャンペーンが出たとき、自分に通知。");
  assert.equal(ruleConditionText("毎時チェック：今日の費用が 100 を超えたとき。"), "今日の費用が 100 を超えたとき。");
});

test("条件里的时间不被当成前缀；没有前缀的句子原样返回", () => {
  assert.equal(ruleConditionText("每天 09:00 检查：12:30 之后花费高于 100"), "12:30 之后花费高于 100");
  assert.equal(ruleConditionText("花费高于 100"), "花费高于 100");
  assert.equal(ruleConditionText("12:30 之后花费高于 100"), "12:30 之后花费高于 100");
});
