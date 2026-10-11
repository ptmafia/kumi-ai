// 概览「绑定到 Agent」就地完成（M2-9 验收）：选择框列出能绑定的 Agent（排除内置构建助手、没有编辑权限的、已绑满 5 个本体的），
// 勾选后用现有的保存接口把本体加进 Agent 配置；也可以「新建一个用这套本体回答的 Agent」——默认名称、指令、头像、开场问题，
// 走现有的 Agent 新建接口（newAgentDraft → toSavePayload → POST /resources）。
import test from "node:test";
import assert from "node:assert/strict";
import { newOntologyAgentPayload, ontologyBindOptions, ontologyBindPayload } from "../src/features/ontology/bindModel.ts";
import { readFileSync } from "node:fs";
import type { AgentConfig, Resource } from "../shared/types.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8")) as OntologyDef;

const agent = (id: string, o: Partial<AgentConfig> = {}, permission = "manage"): Resource =>
  ({ id, kind: "agent", name: `A${id}`, permission, data: { prompt: "x", providerId: "p1", ...o } }) as unknown as Resource;
const provider = { id: "p1", kind: "provider", name: "模型", permission: "manage", data: { protocol: "openai", model: "m" } } as unknown as Resource;

test("能绑定的 Agent：排除内置构建助手；已绑定的勾着不能改；没有编辑权限、已绑满 5 个本体的写原因", () => {
  const list = ontologyBindOptions(
    [
      agent("a"),
      agent("b", { ontology: { ids: ["onto_1"], actions: [] } }),
      agent("c", {}, "view"),
      agent("d", { ontology: { ids: ["o1", "o2", "o3", "o4", "o5"], actions: [] } }),
      agent("builder"),
      provider,
    ],
    "onto_1",
    ["builder"],
  );
  assert.deepEqual(
    list.map((x) => [x.id, x.bound, x.selectable, x.reason ?? ""]),
    [
      ["a", false, true, ""],
      ["b", true, false, "已绑定"],
      ["c", false, false, "没有编辑权限"],
      ["d", false, false, "已绑定 5 个本体，达到上限"],
    ],
  );
});

test("绑定：把本体加进 Agent 配置（动作不动）；已绑定时不用改", () => {
  const latest = agent("a", { ontology: { ids: ["other"], actions: ["other.x"] } }) as Resource<AgentConfig>;
  assert.deepEqual(ontologyBindPayload(latest, "onto_1")?.data.ontology, { ids: ["other", "onto_1"], actions: ["other.x"] });
  assert.equal(ontologyBindPayload(agent("b", { ontology: { ids: ["onto_1"], actions: [] } }) as Resource<AgentConfig>, "onto_1"), null);
  assert.deepEqual(ontologyBindPayload(agent("c") as Resource<AgentConfig>, "onto_1")?.data.ontology, { ids: ["onto_1"], actions: [] });
});

test("新建一个用这套本体回答的 Agent：默认名称、指令、图标头像、开场问题，绑定这个本体，用工作空间的默认模型，开交互卡片", () => {
  const p = newOntologyAgentPayload({ resources: [provider], defaultProviderId: "p1", ontologyId: "onto_1", def: dtc, questions: ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购怎么样？", "a", "b", "c"], taken: [] });
  assert.equal(p.name, "营销数据助手");
  assert.equal(p.data.providerId, "p1");
  assert.deepEqual(p.data.ontology, { ids: ["onto_1"], actions: [] });
  assert.deepEqual(p.data.avatar, { type: "icon", value: "chart-column" });
  assert.equal(p.data.interactiveUi, true);
  assert.match(p.data.prompt, /本体/);
  assert.match(String(p.data.description), /口径/);
  assert.deepEqual(p.data.starters, ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购怎么样？", "a", "b"]);
  // 名字被占用时加序号
  assert.equal(newOntologyAgentPayload({ resources: [provider], defaultProviderId: "p1", ontologyId: "onto_1", def: dtc, questions: [], taken: ["营销数据助手"] }).name, "营销数据助手 2");
  // 选择框里改过名字时用改过的（走查 8：新建时不能改名）
  assert.equal(newOntologyAgentPayload({ resources: [provider], defaultProviderId: "p1", ontologyId: "onto_1", def: dtc, questions: [], taken: [], name: "  达人投放助手 " }).name, "达人投放助手");
  // 从零搭建的本体：说明、指令按本体内容写，没有 ROAS、双 11
  const scratch: OntologyDef = { ...dtc, types: [{ name: "influencer", title: "达人", kind: "entity", origin: "native", primaryKey: ["_auto"], titleProperty: "name", properties: [], storage: "native" } as never], links: [], metrics: [], measures: [], constraints: [], actions: [], guidance: [] };
  const sp = newOntologyAgentPayload({ resources: [provider], defaultProviderId: "p1", ontologyId: "onto_1", def: scratch, questions: ["哪个达人粉丝最多？"], taken: [] });
  assert.doesNotMatch(sp.data.prompt + String(sp.data.description), /ROAS|双 11|订单/);
  assert.match(sp.data.prompt, /达人/);
  assert.deepEqual(sp.data.starters, ["哪个达人粉丝最多？"]);
});

test("推荐规则（P1 N7）：第一次绑定时补进开场问题（有空位、没有重复）；新建的 Agent 前 3 道问题 + 第一条推荐规则；用得上才给", async () => {
  const { ruleStartersFor, RULE_STARTERS } = await import("../shared/ontology/rules.ts");
  const { withRuleStarters } = await import("../src/features/ontology/bindModel.ts");
  const { readFileSync } = await import("node:fs");
  const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8"));
  assert.deepEqual(ruleStartersFor(dtc), [RULE_STARTERS.roas, RULE_STARTERS.budget, RULE_STARTERS.ungrouped]);
  assert.deepEqual(ruleStartersFor({ types: [], metrics: [], links: [] }), []);
  const rules = ["ROAS 连续 3 天低于 1.5 时提醒负责人", "营销活动预算花掉 80% 时提醒负责人", "出现没归组的新广告活动时提醒我"];
  assert.deepEqual(withRuleStarters(["q1", "q2"], rules), ["q1", "q2", rules[0], rules[1]]);
  assert.deepEqual(withRuleStarters(["q1", "q2", "q3", "q4"], rules), ["q1", "q2", "q3", "q4"], "满 4 条不补");
  assert.deepEqual(withRuleStarters([rules[0]], rules), [rules[0], rules[1], rules[2]], "已经有的不重复");
  const latest = agent("a", { starters: ["问 1"] }) as Resource<AgentConfig>;
  assert.deepEqual(ontologyBindPayload(latest, "onto_1", rules)?.data.starters, ["问 1", ...rules]);
  const p = newOntologyAgentPayload({ resources: [provider], defaultProviderId: "p1", ontologyId: "onto_1", def: dtc, questions: ["a", "b", "c", "d"], ruleStarters: rules, taken: [] });
  assert.deepEqual(p.data.starters, ["a", "b", "c", rules[0]]);
});
