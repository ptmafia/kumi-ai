import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { danglingText, integrationTags, limitReason, mcpState, mcpToolsText, toggleId, toolTags } from "../src/features/agents/capabilities.ts";
import { AutoApproveList, CapabilityChoices } from "../src/features/agents/editor/CapabilitySections.tsx";
import { CapabilitiesTab } from "../src/features/agents/editor/CapabilitiesTab.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

const mcp = (data: any, hasSecret = false) => ({ id: "mcp_1", kind: "mcp", name: "ads-mcp", data, hasSecret }) as any;

test("toggleId：没选就加到末尾，选了就去掉", () => {
  assert.deepEqual(toggleId(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleId(["a", "b"], "a"), ["b"]);
});

test("limitReason：达到上限后，没勾选的项给出原因，已勾选的项不受影响（spec §9.2）", () => {
  const full = Array.from({ length: 5 }, (_, i) => `agent_${i}`);
  assert.equal(limitReason("subAgentIds", full, "agent_9"), "最多选 5 个子 Agent");
  assert.equal(limitReason("subAgentIds", full, "agent_0"), null);
  assert.equal(limitReason("mcpIds", ["m"], "x"), null);
  assert.equal(limitReason("skillIds", Array(30).fill("s"), "x"), "最多选 30 个技能");
  assert.equal(limitReason("mcpIds", Array(10).fill("m"), "x"), "最多选 10 个 MCP 服务");
});

test("mcpState：待授权 > 连接失败 > 待确认 > 已连接 > 未验证；待授权和连接失败都算当前不可用（与连接页共用 @/app/mcpStatus）", () => {
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "error" })), { tone: "warn", label: "待授权", unavailable: true });
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "error" }, true)), { tone: "err", label: "连接失败", unavailable: true });
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "unverified" }, true)), { tone: "warn", label: "待确认", unavailable: false });
  assert.deepEqual(mcpState(mcp({ auth: "bearer", status: "connected" })), { tone: "ok", label: "已连接", unavailable: false });
  assert.deepEqual(mcpState(mcp({ auth: "bearer", status: "unverified" })), { tone: "neutral", label: "未验证", unavailable: false });
  assert.equal(mcpToolsText(mcp({ tools: [{ name: "a" }, { name: "b" }], enabledTools: ["a"] })), "1 / 2 个工具已选");
  assert.equal(mcpToolsText(mcp({})), "0 / 0 个工具已选");
});

test("toolTags：类型标签、已停用、调用前确认", () => {
  assert.deepEqual(toolTags({ data: { type: "builtin", approval: true, enabled: false } } as any), { typeLabel: "内置工具", disabled: true, approval: true });
  assert.deepEqual(toolTags({ data: { type: "http", method: "GET", approval: false } } as any), { typeLabel: "GET API", disabled: false, approval: false });
});

test("danglingText：写明有几个已删除的引用、保存时会移除", () => {
  assert.equal(danglingText("subAgentIds", 1), "配置里还有 1 个已删除的子 Agent，保存时会自动移除。");
  assert.equal(danglingText("skillIds", 2), "配置里还有 2 个已删除的技能，保存时会自动移除。");
});

const data = {
  resources: [
    { id: "skill_1", kind: "skill", name: "landing-page-diagnosis", data: { version: "1.0", description: "诊断落地页", files: [{ path: "SKILL.md" }] } },
    { id: "tool_1", kind: "tool", name: "示例营销指标", data: { type: "builtin", approval: true, enabled: false, description: "演示指标" } },
    { id: "mcp_1", kind: "mcp", name: "ads-mcp", data: { auth: "bearer", status: "error", tools: [], enabledTools: [] }, hasSecret: true },
  ],
  sessions: [],
  runs: [],
} as any;
const form = (over: any = {}) =>
  ({
    draft: draftFromConfig("A", { prompt: "p", skillIds: ["skill_1"], toolIds: ["tool_1"], mcpIds: ["mcp_1"], ...over }),
    shown: {},
    set() {},
    touch() {},
  }) as any;

test("CapabilityChoices：Skill 显示版本和文件数；停用的工具标「已停用」但仍可勾选；勾了不可用的 MCP 给出提示", () => {
  const html = renderToStaticMarkup(h(CapabilityChoices, { form: form(), readOnly: false, data, agentId: "a" }));
  assert.match(html, /v1\.0/);
  assert.match(html, /1 个文件 · 按需加载/);
  assert.match(html, /已停用/);
  assert.match(html, /调用前确认/);
  assert.match(html, /连接失败/);
  assert.match(html, /这个服务当前不可用，Agent 运行时会调不到它/);
  const toolBox = html.match(/<button[^>]*aria-label="示例营销指标"[^>]*>/)?.[0] ?? "";
  assert.ok(toolBox, "找得到工具的勾选框");
  assert.doesNotMatch(toolBox, /\sdisabled=""/);
});

test("CapabilityChoices（查看者）：勾选框只读不禁用", () => {
  const html = renderToStaticMarkup(h(CapabilityChoices, { form: form(), readOnly: true, data, agentId: "a" }));
  const boxes = html.match(/<button[^>]*role="checkbox"[^>]*>/g) ?? [];
  assert.equal(boxes.length, 3 + 5, "3 个资源 + 内置技能 5 组（技能构建、应用构建、集成构建、本体构建、交互卡片技能）");
  for (const b of boxes) {
    assert.match(b, /aria-disabled="true"/);
    assert.doesNotMatch(b, /\sdisabled=""/);
  }
});

test("AutoApproveList：白名单显示可读名称和原始名，说明只能在审批卡上添加；查看者没有「恢复询问」", () => {
  const f = form({ autoApprove: ["tool_tool_1"] });
  const editor = renderToStaticMarkup(h(AutoApproveList, { form: f, readOnly: false, data, agentId: "a" }));
  assert.match(editor, /示例营销指标/);
  assert.match(editor, /tool_tool_1/);
  assert.match(editor, /恢复询问/);
  assert.match(editor, /在会话的确认卡上勾「以后自动执行」后出现在这里/);
  const viewer = renderToStaticMarkup(h(AutoApproveList, { form: f, readOnly: true, data, agentId: "a" }));
  assert.doesNotMatch(viewer, /恢复询问/);
});

test("integrationTags：草稿 / 已发布、动作数、认证方式（协议名不翻译）", () => {
  assert.deepEqual(integrationTags({ data: { status: "draft", actions: [{ name: "a" }], auth: { type: "oauth2" } } } as any), {
    draft: true,
    statusLabel: "草稿",
    actionsText: "1 个动作",
    authLabel: "OAuth 2.0",
  });
  assert.deepEqual(integrationTags({ data: { status: "ready", actions: [{ name: "a" }, { name: "b" }], auth: { type: "none" } } } as any), {
    draft: false,
    statusLabel: "已发布",
    actionsText: "2 个动作",
    authLabel: "无需认证",
  });
  assert.equal(integrationTags({ data: {} } as any).draft, true);
  assert.equal(limitReason("integrationIds", Array(10).fill("i"), "x"), "最多选 10 个系统集成");
});

test("CapabilityChoices：系统集成一组——名称、状态、动作数、认证方式，草稿标出「草稿，运行时不提供」，「管理」去连接与能力的系统集成页签", () => {
  const withInt = {
    ...data,
    resources: [
      ...data.resources,
      { id: "integration_1", kind: "integration", name: "Google Sheets", data: { status: "ready", description: "读写表格", actions: [{ name: "a" }, { name: "b" }], auth: { type: "oauth2" } } },
      { id: "integration_2", kind: "integration", name: "Notion 草稿", data: { status: "draft", description: "", actions: [], auth: { type: "bearer" } } },
    ],
  };
  const html = renderToStaticMarkup(h(CapabilityChoices, { form: form({ integrationIds: ["integration_2"] }), readOnly: false, data: withInt, agentId: "a" }));
  assert.match(html, /系统集成/);
  assert.match(html, /系统集成<\/h3><span[^>]*>已选 1 \/ 共 2<\/span><span[^>]*>最多 10 个</);
  assert.match(html, /Google Sheets/);
  assert.match(html, /读写表格/);
  assert.match(html, /2 个动作/);
  assert.match(html, /OAuth 2\.0/);
  assert.match(html, /Bearer Token/);
  assert.match(html, /已发布/);
  assert.equal(html.match(/草稿，运行时不提供/g)?.length, 1);
  assert.ok(html.match(/<button[^>]*aria-label="Notion 草稿"[^>]*>/), "草稿也能勾选");
  const empty = renderToStaticMarkup(h(CapabilityChoices, { form: form(), readOnly: false, data, agentId: "a" }));
  assert.match(empty, /还没有系统集成/);
});

test("CapabilitiesTab：已添加的能力一张列表（类型、状态、移除）；内置能力三个开关；子 Agent；查看者没有添加与移除", () => {
  const html = renderToStaticMarkup(h(CapabilitiesTab, { form: form(), readOnly: false, data, agentId: "a" }));
  assert.match(html, /data-capability-list/);
  assert.equal(html.match(/<li /g)?.length, 4, "技能、工具、MCP 各一行，加上默认开着的交互卡片技能（内置技能是开关的视图）");
  assert.match(html, /data-builtin-row="interactiveUi"/);
  assert.match(html, /aria-label="移除「交互卡片技能」"/);
  // r7 走查：「交互卡片技能」与开关「交互卡片」看着像两样东西——行里写明随哪个开关提供，开关说明也写上它带着这组技能
  assert.match(html, /内置技能 · 随「交互卡片」提供 · /);
  assert.match(html, /一并提供「交互卡片技能」/);
  assert.match(html, /已停用/);
  assert.match(html, /调用前确认/);
  assert.match(html, /aria-label="移除「示例营销指标」"/);
  assert.match(html, /添加能力/);
  for (const label of ["交互卡片", "保存到资产库", "记忆"]) assert.match(html, new RegExp(`aria-label="${label}"`));
  assert.match(html, /子 Agent/);
  const viewer = renderToStaticMarkup(h(CapabilitiesTab, { form: form(), readOnly: true, data, agentId: "a" }));
  assert.doesNotMatch(viewer, /添加能力|移除「/);
});

test("CapabilitiesTab：工具总数超过安全上限时写一行「工具较多，Kumi 会在需要时再加载 MCP 工具」，没有按钮；没超时不写", async () => {
  const { TOOL_SAFE_LIMIT, estimateAgentToolCount } = await import("../shared/mcp-tools.ts");
  const withTools = (n: number) => ({ ...data, resources: data.resources.map((r: any) => (r.id === "mcp_1" ? { ...r, data: { ...r.data, enabledTools: Array.from({ length: n }, (_, i) => `t${i}`) } } : r)) });
  const many = withTools(TOOL_SAFE_LIMIT);
  assert.ok(estimateAgentToolCount(form().draft, new Map(many.resources.map((r: any) => [r.id, r]))) > TOOL_SAFE_LIMIT);
  const html = renderToStaticMarkup(h(CapabilitiesTab, { form: form(), readOnly: false, data: many, agentId: "a" }));
  assert.match(html, /<p[^>]*data-many-tools[^>]*>工具较多，Kumi 会在需要时再加载 MCP 工具<\/p>/);
  const few = renderToStaticMarkup(h(CapabilitiesTab, { form: form(), readOnly: false, data: withTools(66), agentId: "a" }));
  assert.doesNotMatch(few, /data-many-tools/, "66 个工具（Mixpanel）不到上限");
  const noMcp = renderToStaticMarkup(h(CapabilitiesTab, { form: form({ mcpIds: [] }), readOnly: false, data: many, agentId: "a" }));
  assert.doesNotMatch(noMcp, /data-many-tools/, "没绑 MCP 不写");
});
