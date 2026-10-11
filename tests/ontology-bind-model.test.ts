// 概览「绑定到 Agent」就地完成（M2-9 验收）：选择框列出能绑定的 Agent（排除内置构建助手、没有编辑权限的、已绑满 5 个本体的），
// 勾选后用现有的保存接口把本体加进 Agent 配置；也可以「新建一个用这套本体回答的 Agent」——默认名称、指令、头像、开场问题，
// 走现有的 Agent 新建接口（newAgentDraft → toSavePayload → POST /resources）。
import test from "node:test";
import assert from "node:assert/strict";
import { newOntologyAgentPayload, ontologyBindOptions, ontologyBindPayload } from "../src/features/ontology/bindModel.ts";
import type { AgentConfig, Resource } from "../shared/types.ts";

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
  const p = newOntologyAgentPayload({ resources: [provider], defaultProviderId: "p1", ontologyId: "onto_1", questions: ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购怎么样？", "a", "b", "c"], taken: [] });
  assert.equal(p.name, "营销数据助手");
  assert.equal(p.data.providerId, "p1");
  assert.deepEqual(p.data.ontology, { ids: ["onto_1"], actions: [] });
  assert.deepEqual(p.data.avatar, { type: "icon", value: "chart-column" });
  assert.equal(p.data.interactiveUi, true);
  assert.match(p.data.prompt, /本体/);
  assert.match(String(p.data.description), /口径/);
  assert.deepEqual(p.data.starters, ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购怎么样？", "a", "b"]);
  // 名字被占用时加序号
  assert.equal(newOntologyAgentPayload({ resources: [provider], defaultProviderId: "p1", ontologyId: "onto_1", questions: [], taken: ["营销数据助手"] }).name, "营销数据助手 2");
});
