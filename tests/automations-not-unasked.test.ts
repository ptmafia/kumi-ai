// 用户没要求时不主动建自动化（stab-a 复测发现：「建一个每天盯…的场景」被认成定时自动化，模型顺手起草每天 9:00 的自动化）：
// 搭建（本体 / 场景 / 应用…）的话里「每天盯…」说的是它要看什么，不是要定时做——给搭建的强提示，不给「第一步就调用 create_automation」，
// 只补一句「不要建自动化 / 规则，结尾可以提一句需要的话可以让它每天自动检查」；用户明确要定时发 / 条件提醒时照旧建（确认卡）。
import test from "node:test";
import assert from "node:assert/strict";
const { explicitBuildKind, buildIntentHint } = await import("../server/engine/build-modes.ts");
const { automationHintPlan, automationIntent } = await import("../shared/automation-intent.ts");
import { readFileSync } from "node:fs";

const plan = (s: string) => automationHintPlan(s, { explicitBuild: explicitBuildKind(s), hasRuleTools: true });

test("反例：搭建场景 / 本体时说「每天盯…」不是要自动化（中英日）——给搭建提示，不让第一步调 create_automation / create_rule", () => {
  for (const s of [
    "用已经接好的 Meta 广告数据，建一个每天盯各活动花费和 ROAS 的场景",
    "建一个每天盯 ROAS 的场景",
    "帮我搭一个每天看库存周转的场景本体",
    "新建一个每周复盘投放效果的场景",
    "Build a scenario ontology to watch campaign ROAS every day",
    "毎日 ROAS をチェックするシナリオ別オントロジーを作って",
  ]) {
    assert.equal(explicitBuildKind(s), "ontology", `是搭本体：${s}`);
    const p = plan(s);
    assert.equal(p.build, true, `给搭建的强提示：${s}`);
    assert.match(buildIntentHint(s, { role: "owner" })!, /kind: "ontology"/, s);
    assert.doesNotMatch(p.automation ?? "", /第一步就调用 create_(automation|rule)/, s);
    if (automationIntent(s)) {
      assert.match(p.automation!, /^（补充）/, s);
      assert.match(p.automation!, /不要调用 create_automation/, s);
      assert.match(p.automation!, /需要的话可以让它每天自动检查/, s);
    }
  }
});

test("反例：做应用时说「每天更新」也不建自动化", () => {
  const s = "做一个每天看各渠道花费的看板";
  assert.equal(explicitBuildKind(s), "app");
  const p = plan(s);
  assert.equal(p.build, true);
  assert.doesNotMatch(p.automation ?? "", /第一步就调用 create_automation/);
});

test("正例：明确要定时发 / 条件提醒时照旧起草自动化或规则", () => {
  for (const s of ["每天 9 点把昨天各活动花费发给我", "每周一 10 点把上周投放复盘发给我", "ROAS 低于 1 就提醒我", "Every Monday at 10, send me last week's ad review", "ROASが1を下回ったら知らせて"]) {
    const p = plan(s);
    assert.equal(p.build, false, s);
    assert.match(p.automation!, /第一步就调用 create_(automation|rule)/, s);
  }
});

test("正例：搭建 + 明确要定时发 / 提醒：先搭，搭完按用户说的再建（不丢掉用户的要求）", () => {
  for (const [s, tool] of [
    ["建一个盯 ROAS 的场景，每天 9 点把结果发给我", "create_automation"],
    ["搭一个投放场景本体，ROAS 低于 1 就提醒我", "create_rule"],
  ] as const) {
    assert.equal(explicitBuildKind(s), "ontology", s);
    const p = plan(s);
    assert.equal(p.build, true, s);
    assert.match(p.automation!, /^（补充）/, s);
    assert.match(p.automation!, new RegExp(`搭完.*${tool}`), s);
  }
});

test("不把「场景」的别的说法当搭建：问场景里的数、做场景分析", () => {
  for (const s of ["618 场景里 ROAS 最高的活动", "做一个场景分析，看看大促哪天最好", "这个场景的花费是多少"]) assert.notEqual(explicitBuildKind(s), "ontology", s);
});

test("提示词与技能写明：没要求不主动建自动化 / 规则", () => {
  const kumi = readFileSync(new URL("../server/engine/kumi.ts", import.meta.url), "utf8");
  assert.match(kumi, /用户没要求定时或提醒时不要主动建自动化/);
  const skill = readFileSync(new URL("../server/engine/builtin-skills/ontology-builder/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /需要的话可以让它每天自动检查/);
});
