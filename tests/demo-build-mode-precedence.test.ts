// 演示主线缺陷 1：用户用「+」选了新建本体 / 新建应用 / 新建 Agent（会话 build 已激活）后，
// 发「我要每天盯 Meta 投放，钱花得值不值、哪些活动该停」——话里没有「新建 / 搭」，explicitBuildKind 认不出搭建，
// automationHintPlan 就给了「第一步就调用 create_automation」，Kumi 起草了自动化而不进本体搭建。
// 修：已选的搭建模式（activeBuild）优先于文字；自动化只作结尾建议；create_automation / create_rule 在搭建里、用户没明确要定时发 / 提醒时服务端拒绝。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { automationHintPlan, automationIntent, automationRefusedInBuild } = await import("../shared/automation-intent.ts");
const { explicitBuildKind } = await import("../server/engine/build-modes.ts");

const SAYS = [
  "我要每天盯 Meta 投放，钱花得值不值、哪些活动该停",
  "每天看一下各渠道花费，哪些该停",
  "每周复盘一下投放效果",
  "毎日 Meta の広告をチェックしたい",
  "I want to watch Meta ads every day and see which campaigns to pause",
];

test("已选搭建模式（本体 / 应用 / Agent）：含时间词的描述都进对应搭建，不给「第一步调 create_automation」", () => {
  for (const kind of ["ontology", "app", "agent"] as const)
    for (const s of SAYS) {
      assert.equal(explicitBuildKind(s), null, `文字里没有搭建说法：${s}`);
      assert.ok(automationIntent(s), `也像自动化：${s}`);
      const p = automationHintPlan(s, { explicitBuild: explicitBuildKind(s), activeBuild: kind, hasRuleTools: true });
      assert.equal(p.build, true, `${kind}：${s}`);
      assert.doesNotMatch(p.automation ?? "", /第一步就调用 create_(automation|rule)/, `${kind}：${s}`);
      assert.match(p.automation ?? "", /^（补充）/, `${kind}：${s}`);
      assert.match(p.automation ?? "", /已经在搭建/, `${kind}：${s}`);
    }
});

test("没选搭建模式时照旧走自动化", () => {
  const p = automationHintPlan(SAYS[0], { explicitBuild: null, activeBuild: null, hasRuleTools: true });
  assert.equal(p.build, false);
  assert.match(p.automation!, /第一步就调用 create_automation/);
});

test("搭建里调 create_automation / create_rule：用户没明确要定时发 / 提醒时拒绝并说明；明确要了照常", () => {
  for (const kind of ["ontology", "app", "agent"] as const) {
    assert.match(automationRefusedInBuild(SAYS[0], kind) ?? "", /搭建/);
    assert.equal(automationRefusedInBuild("搭完每天 9 点把结果发给我", kind), null);
    assert.equal(automationRefusedInBuild("ROAS 低于 1 就提醒我", kind), null);
  }
  assert.equal(automationRefusedInBuild(SAYS[0], null), null, "不在搭建里不拦");
});

test("接线：intent-hints 把会话已选的搭建传进 automationHintPlan；两个工具的预览按搭建模式拦", () => {
  const hints = readFileSync(new URL("../server/engine/intent-hints.ts", import.meta.url), "utf8");
  assert.match(hints, /activeBuild:\s*activeBuild\(tc\.build\)\?\.kind/);
  assert.match(readFileSync(new URL("../server/automations/tools.ts", import.meta.url), "utf8"), /automationRefusedInBuild\(/);
  assert.match(readFileSync(new URL("../server/ontology/rule-tools.ts", import.meta.url), "utf8"), /automationRefusedInBuild\(/);
});
