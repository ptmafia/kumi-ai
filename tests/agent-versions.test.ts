import test from "node:test";
import assert from "node:assert/strict";
import { describeMissing, diffAgent, draftFromVersion, missingReferences, versionSummary } from "../src/features/agents/versions.ts";

const resources = [
  { id: "skill_1", kind: "skill", name: "landing-page-diagnosis" },
  { id: "tool_1", kind: "tool", name: "示例营销指标" },
  { id: "prov_1", kind: "provider", name: "团队默认模型" },
] as any[];

test("diffAgent：只列出变化的字段，按页面顺序；值换成人能看懂的写法（布尔、枚举、引用的资源名）", () => {
  const changes = diffAgent(
    { name: "旧名字", data: { prompt: "p", memoryEnabled: false, status: "draft", toolIds: ["tool_1"], providerId: "demo" } },
    { name: "新名字", data: { prompt: "p", memoryEnabled: true, status: "ready", toolIds: [], providerId: "prov_1" } },
    resources,
  );
  assert.deepEqual(
    changes.map((c) => [c.label, c.before, c.after]),
    [
      ["名称", "旧名字", "新名字"],
      ["工具", "示例营销指标", "（无）"],
      ["使用长期记忆", "关闭", "开启"],
      ["模型连接", "演示模型", "团队默认模型"],
      ["状态", "草稿", "就绪"],
    ],
  );
});

test("diffAgent：老版本缺字段时按默认值补齐再比较；长提示词截断并写出总字数；已删除的资源写明", () => {
  const changes = diffAgent(
    { name: "A", data: { prompt: "字".repeat(100), skillIds: ["skill_gone"] } },
    { name: "A", data: { prompt: "短", skillIds: [], artifactEnabled: true, starters: [] } },
    resources,
  );
  assert.deepEqual(changes.map((c) => c.key), ["prompt", "skillIds"]);
  assert.equal(changes[0].before, "字".repeat(80) + "…（共 100 字）");
  assert.equal(changes[1].before, "已删除的 Skill");
});

test("versionSummary：没有差异、不超过 3 项、超过 3 项", () => {
  const c = (label: string) => ({ key: "name", label, before: "", after: "" }) as any;
  assert.equal(versionSummary([]), "与当前配置相同");
  assert.equal(versionSummary([c("名称"), c("指令")]), "与当前相比：名称、指令不同");
  assert.equal(versionSummary([c("名称"), c("指令"), c("工具"), c("状态")]), "与当前相比：名称、指令、工具等 4 项不同");
});

test("missingReferences / describeMissing：列出版本里已经不存在的 Skill、工具、MCP、子 Agent 和模型连接（Review Focus 3）", () => {
  const m = missingReferences(
    { prompt: "p", skillIds: ["skill_1", "skill_gone"], toolIds: ["tool_gone", "tool_gone2"], subAgentIds: ["agent_gone"], providerId: "prov_gone" },
    resources,
  );
  assert.deepEqual(m, [
    { key: "skillIds", id: "skill_gone" },
    { key: "toolIds", id: "tool_gone" },
    { key: "toolIds", id: "tool_gone2" },
    { key: "subAgentIds", id: "agent_gone" },
    { key: "providerId", id: "prov_gone" },
  ]);
  assert.equal(describeMissing(m), "1 个 Skill、2 个工具、1 个子 Agent、1 个模型连接");
  assert.deepEqual(missingReferences({ prompt: "p", providerId: "prov_1", toolIds: ["tool_1"] }, resources), []);
});

test("draftFromVersion：去掉失效的列表引用；已删除的模型连接保留，交给校验提示重新选择，不悄悄换成演示模型", () => {
  const d = draftFromVersion({ name: "旧名字", data: { prompt: "p", skillIds: ["skill_1", "skill_gone"], providerId: "prov_gone", maxTurns: 8 } }, resources);
  assert.equal(d.name, "旧名字");
  assert.deepEqual(d.skillIds, ["skill_1"]);
  assert.equal(d.providerId, "prov_gone");
  assert.equal(d.maxTurns, "8");
});
