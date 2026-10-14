// 自动化意图与新建 Agent 的先后（shared/automation-intent.ts 的 automationHintPlan，server/engine/intent-hints.ts 用它）：
// 明确说「创建 / 新建 / 做一个 Agent / 智能体 / 助手」时以新建 Agent 为准——搭建的强提示照常给，自动化只补一句（按时间）或不给（按条件）；
// 没提 Agent 时「每天 9 点帮我盯…」「每周一 10 点把复盘发给我」照旧走自动化。中英日交叉用例（同一句里两类词都有）。
import test from "node:test";
import assert from "node:assert/strict";
const { explicitBuildKind, buildIntentHint } = await import("../server/engine/build-modes.ts");
const { automationHintPlan, automationIntent } = await import("../shared/automation-intent.ts");

const plan = (s: string) => automationHintPlan(s, { explicitBuild: explicitBuildKind(s), hasRuleTools: true });

test("同时说了新建 Agent 和定时 / 条件（中英日）：以新建 Agent 为准，自动化只补一句或不给", () => {
  const both: [string, "schedule" | "condition"][] = [
    ["帮我创建一个智能体，每天盯投放预算", "schedule"],
    ["新建一个助手，每周一 10 点把上周投放复盘发给我", "schedule"],
    ["做一个 Agent，ROAS 低于 1 就提醒我", "condition"],
    ["Create an agent that sends me a weekly ad recap every Monday at 10", "schedule"],
    ["Build an assistant that alerts me when ROAS drops below 1", "condition"],
    ["毎週月曜10時に先週の広告レポートを送るエージェントを作って", "schedule"],
    ["ROASが1を下回ったら知らせるアシスタントを作成して", "condition"],
  ];
  for (const [s, kind] of both) {
    assert.equal(explicitBuildKind(s), "agent", `新建 Agent：${s}`);
    assert.equal(automationIntent(s), kind, `也像自动化：${s}`);
    const p = plan(s);
    assert.equal(p.build, true, `给搭建的强提示：${s}`);
    assert.match(buildIntentHint(s, { role: "owner" })!, /kind: "agent"/, s);
    if (kind === "schedule") {
      assert.match(p.automation!, /^（补充）/, s);
      assert.match(p.automation!, /先按上面进入新建 Agent 的搭建/, s);
      assert.doesNotMatch(p.automation!, /第一步就调用 create_automation/, s);
    } else assert.equal(p.automation, null, s);
  }
});

test("没提 Agent：照旧走自动化（不给搭建提示）；都不是：只看搭建", () => {
  for (const s of ["每天 9 点帮我盯 Meta，ROAS 低于 1 就提醒我", "每周一 10 点把上周投放复盘发给我", "Every Monday at 10, send me last week's ad review", "毎週月曜 10 時に先週の広告の振り返りを送って", "ROASが1を下回ったら知らせて", "Alert me when ROAS drops below 1"]) {
    assert.notEqual(explicitBuildKind(s), "agent", s);
    const p = plan(s);
    assert.equal(p.build, false, s);
    assert.match(p.automation!, /第一步就调用 create_(automation|rule)/, s);
  }
  for (const s of ["创建 Agent", "上周 ROAS 最差的 3 个活动", "自动化是什么"]) assert.deepEqual(plan(s), { automation: null, build: true }, s);
});
