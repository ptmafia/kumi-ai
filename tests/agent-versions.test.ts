import test from "node:test";
import assert from "node:assert/strict";
import { describeMissing, diffAgent, draftFromVersion, missingReferences, versionSummary } from "../src/features/agents/versions.ts";
import { COLOR_OPTIONS, STATUS_LABEL } from "../src/features/agents/model.ts";
import { REASONING_OPTIONS } from "../src/features/agents/runtime.ts";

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
      ["模型连接", "演示模型", "团队默认模型"],
      ["工具", "示例营销指标", "（无）"],
      ["记忆", "关闭", "开启"],
      ["状态", "草稿", "已发布"],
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
  assert.equal(changes[1].before, "已删除的技能");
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
  assert.equal(describeMissing(m), "1 个技能、2 个工具、1 个子 Agent、1 个模型连接");
  assert.deepEqual(missingReferences({ prompt: "p", providerId: "prov_1", toolIds: ["tool_1"] }, resources), []);
});

test("draftFromVersion：去掉失效的列表引用；已删除的模型连接保留，交给校验提示重新选择，不悄悄换成演示模型", () => {
  const d = draftFromVersion({ name: "旧名字", data: { prompt: "p", skillIds: ["skill_1", "skill_gone"], providerId: "prov_gone", maxTurns: 8 } }, resources);
  assert.equal(d.name, "旧名字");
  assert.deepEqual(d.skillIds, ["skill_1"]);
  assert.equal(d.providerId, "prov_gone");
  assert.equal(d.maxTurns, "8");
});

test("diffAgent（终审 Minor 6）：免审批白名单显示可读名（与审批分区同一套 labeler）；颜色、推理档位、状态的写法取自表单选项与状态胶囊", () => {
  const tool = { id: "tool_0123456789abcdef", kind: "tool", name: "示例营销指标" } as any;
  const internal = "tool_" + tool.id.slice(-12);
  const changes = diffAgent(
    { name: "A", data: { prompt: "p", autoApprove: [internal], color: "violet", reasoningLevel: "xhigh", status: "ready" } },
    { name: "A", data: { prompt: "p", autoApprove: [], color: "teal", reasoningLevel: "off", status: "draft" } },
    [tool],
  );
  const row = (key: string) => changes.find((c) => c.key === key)!;
  const label = (opts: readonly { value: string; label: string }[], v: string) => opts.find((o) => o.value === v)!.label;
  assert.deepEqual([row("autoApprove").before, row("autoApprove").after], ["示例营销指标", "（无）"]);
  assert.deepEqual([row("color").before, row("color").after], [label(COLOR_OPTIONS, "violet"), label(COLOR_OPTIONS, "teal")]);
  assert.deepEqual([row("reasoningLevel").before, row("reasoningLevel").after], [label(REASONING_OPTIONS, "xhigh"), label(REASONING_OPTIONS, "off")]);
  assert.deepEqual([row("status").before, row("status").after], [STATUS_LABEL.ready, STATUS_LABEL.draft]);
  // 抽屉里传的是 useToolLabeler 的结果（MCP 工具名要异步算出来）
  const mcp = diffAgent({ name: "A", data: { prompt: "p", autoApprove: ["mcp_x"] } }, { name: "A", data: { prompt: "p" } }, [], () => ({
    kind: "mcp",
    kindLabel: "MCP",
    name: "增长数据 / query",
  }));
  assert.equal(mcp[0].before, "增长数据 / query");
});

test("diffAgent：代码执行、技能构建、集成构建、自动运行这些开关显示开启 / 关闭，不是 true / false", () => {
  const changes = diffAgent(
    { name: "A", data: { prompt: "p", sandboxTools: false, skillCreator: false, integrationCreator: false, soloMode: false } },
    { name: "A", data: { prompt: "p", sandboxTools: true, skillCreator: true, integrationCreator: true, soloMode: true } },
    resources,
  );
  assert.deepEqual(
    changes.map((c) => [c.key, c.label, c.before, c.after]),
    [
      ["soloMode", "自动运行", "关闭", "开启"],
      ["sandboxTools", "代码执行", "关闭", "开启"],
      ["skillCreator", "技能构建", "关闭", "开启"],
      ["integrationCreator", "集成构建", "关闭", "开启"],
    ],
  );
});

test("diffAgent：头像与底色进历史版本——默认 → 图片 → 表情 → 图标都写成人能看懂的样子", () => {
  const img = { type: "image", data: "data:image/webp;base64,AAAA", thumb: "data:image/webp;base64,BBBB" };
  const rows = (a: any, b: any) => diffAgent({ name: "A", data: { prompt: "p", ...a } }, { name: "A", data: { prompt: "p", ...b } }, resources).map((c) => [c.label, c.before, c.after]);
  assert.deepEqual(rows({}, { avatar: img }), [["头像", "默认", "图片"]]);
  assert.deepEqual(rows({ avatar: img }, { avatar: { type: "emoji", value: "📣" } }), [["头像", "图片", "📣"]]);
  assert.deepEqual(rows({ avatar: { type: "emoji", value: "📣" } }, { avatar: { type: "icon", value: "megaphone" }, color: "teal" }), [["头像", "📣", "图标"], ["底色", "蓝色", "青色"]]);
  assert.deepEqual(rows({ avatar: img }, { avatar: img }), []);
});

test("diffAgent（M1-7）：本体绑定显示本体名与动作数；已删除的本体写明；版本里引用了已删除的本体算缺失", () => {
  const res = [...resources, { id: "ontology_p", kind: "ontology", name: "大促复盘" }, { id: "ontology_c", kind: "ontology", name: "共享核心" }] as any[];
  const changes = diffAgent(
    { name: "A", data: { prompt: "p" } },
    { name: "A", data: { prompt: "p", ontology: { ids: ["ontology_p", "ontology_c"], actions: ["promo.tag"] } } },
    res,
  );
  assert.deepEqual(changes.map((c) => [c.label, c.before, c.after]), [["本体", "（无）", "大促复盘、共享核心 · 1 个动作"]]);
  const gone = diffAgent({ name: "A", data: { prompt: "p", ontology: { ids: ["ontology_x"], actions: [] } } }, { name: "A", data: { prompt: "p" } }, res);
  assert.equal(gone[0].before, "已删除的本体");
  const missing = missingReferences({ prompt: "p", ontology: { ids: ["ontology_x", "ontology_p"], actions: [] } } as any, res);
  assert.deepEqual(missing, [{ key: "ontology", id: "ontology_x" }]);
  assert.equal(describeMissing(missing), "1 个本体");
});
