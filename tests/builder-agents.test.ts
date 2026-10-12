// 内置构建助手（应用构建助手、集成构建助手，按工作空间设置里记的 id 识别，与首页 builderAgentIds 同一个判断）：
// 不进「限定使用它的 Agent」和子 Agent 勾选；「让 Agent 用它」里单独分组为「内置助手」放最后。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

const agent = (id: string, name: string, extra: any = {}) => ({ id, kind: "agent", name, permission: "manage", data: { integrationIds: [], ...extra } }) as any;

test("「限定使用它的 Agent」不列内置构建助手", async () => {
  const { scopedAgents } = await import("../src/features/connections/integrations/scoped.ts");
  const all = [agent("a1", "写手", { integrationIds: ["integration_1"] }), agent("b1", "集成构建助手", { integrationIds: ["integration_1"] }), agent("b2", "应用构建助手")];
  assert.deepEqual(scopedAgents(all, "integration_1", ["b1", "b2"]).map((o) => o.id), ["a1"]);
});

test("「让 Agent 用它」：内置构建助手标为 builtin（单独分组放最后），默认是否勾选照旧", async () => {
  const { applyModelCandidates } = await import("../src/features/settings/providers/applyModel.ts");
  const list = applyModelCandidates([agent("b1", "集成构建助手"), agent("a1", "写手")], "p1", ["b1"]);
  assert.deepEqual(list.map((c) => [c.agent.id, c.checked, !!c.builtin]), [["b1", true, true], ["a1", true, false]]);
  // 对话框（Radix Dialog 走 portal，静态渲染不出内容）把 builtin 的条目放进 ChoiceList 的「内置助手」分组，分组排在最后见 choice-list.test.ts
});

test("Agent 编辑页的子 Agent：不列内置构建助手（已经勾上的仍列出来，好取消）；超过 8 个有搜索框", async () => {
  const { SubAgentChoices } = await import("../src/features/agents/editor/CapabilitySections.tsx");
  const { draftFromConfig } = await import("../src/features/agents/model.ts");
  const agents = Array.from({ length: 10 }, (_, i) => agent("a" + i, "专职 " + i));
  const data = { resources: [...agents, agent("b1", "应用构建助手"), agent("b2", "集成构建助手")], settings: { appBuilder: { agentId: "b1" }, integrationBuilder: { agentId: "b2" } }, sessions: [], runs: [] } as any;
  const form = (sub: string[]) => ({ draft: draftFromConfig("A", { prompt: "p", subAgentIds: sub }), shown: {}, set() {}, touch() {} }) as any;
  const html = renderToStaticMarkup(h(SubAgentChoices, { form: form([]), readOnly: false, data, agentId: "a0" }));
  assert.doesNotMatch(html, /构建助手/);
  assert.match(html, /type="search"/);
  assert.match(html, /已选 0 \/ 共 9/);
  const kept = renderToStaticMarkup(h(SubAgentChoices, { form: form(["b2"]), readOnly: false, data, agentId: "a0" }));
  assert.match(kept, /集成构建助手/);
  assert.doesNotMatch(kept, /应用构建助手/);
});

