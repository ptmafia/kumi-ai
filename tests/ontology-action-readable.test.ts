// 动作的句子（P1 N3）：前置条件、强制确认、集成动作、自动执行；三语。
import test from "node:test";
import assert from "node:assert/strict";
import { approvalSentence, automatableSentence, integrationActionSentence, preconditionSentence, type PropLite } from "../shared/ontology/action-readable.ts";

const props: PropLite[] = [
  { name: "status", title: "状态", type: "text" },
  { name: "daily_budget", title: "日预算", type: "currency" },
];

test("前置条件：比较、或者连起来的取值、没填 / 已填；认不出来是 null", () => {
  assert.equal(preconditionSentence("status != 'paused'", props, "zh"), "只在状态不是 paused 时才能执行");
  assert.equal(preconditionSentence("status == 'active' || status == 'enabled'", props, "zh"), "只在状态是 active、enabled 之一时才能执行");
  assert.equal(preconditionSentence("daily_budget != null", props, "zh"), "只在日预算已填时才能执行");
  assert.equal(preconditionSentence("daily_budget > 1000", props, "en"), "Only when 日预算 is over 1,000");
  assert.equal(preconditionSentence("abs(daily_budget) > 1", props, "zh"), null);
  assert.equal(preconditionSentence("((", props, "zh"), null);
  assert.match(preconditionSentence("status == 'paused'", props, "ja")!, /状態|status|状态/);
});

test("强制确认、集成动作、自动执行：三语", () => {
  assert.equal(approvalSentence("调整超过 20% 时先请你确认", "zh"), "调整超过 20% 时先请你确认（自动运行也不跳过）");
  assert.equal(integrationActionSentence(["meta.update_campaign_status", "google_ads.mutate_campaign_status", "meta.update_campaign_budget"], "zh"), "会改 Meta、Google Ads 里的设置");
  assert.equal(integrationActionSentence(["meta.update_campaign_status"], "en"), "Changes settings in Meta");
  assert.equal(automatableSentence("en"), "Can run automatically in automated rules");
  for (const l of ["en", "ja"] as const) {
    assert.doesNotMatch(approvalSentence("x", l), /自动运行也不跳过/);
    assert.doesNotMatch(automatableSentence(l), /可在自动规则/);
  }
});
