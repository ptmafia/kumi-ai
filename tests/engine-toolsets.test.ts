import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("toolsets");
after(async () => {
  await teardownTestDb();
});
const { id, addResource } = await import("../server/store");
const { reachableSubAgents, compileSubToolsets, mergeTools } = await import("../server/engine/toolsets");
const { compileAllTools, toolNeedsApproval } = await import("../server/engine/tools");
const { runModelFor } = await import("../server/engine/durable/kumi-run");
import type { Context } from "../server/store";
import type { AgentConfig, Resource } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

const workspaceId = "ws_toolsets";
await seedWorkspace({ workspaceId, userId: "u_ts", name: "Toolsets" });
const ctx: Context = { workspaceId, userId: "u_ts", role: "owner" };

async function makeTool(builtin: "current_time" | "calculator") {
  return (await addResource(ctx, "tool", "内置 " + builtin + " " + id("run"), {
    description: "fixture", type: "builtin", builtin, url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true,
  }));
}
async function makeAgent(name: string, overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = {
    description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
    memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: false, maxTurns: 4, maxTokens: 1024, timeoutSeconds: 60,
    approvalTimeoutSeconds: 30, autoApprove: [], subAgentIds: [], reasoningLevel: "off", temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
    ...overrides,
  };
  return (await addResource(ctx, "agent", name, cfg)) as Resource<AgentConfig>;
}
function tcFor(agent: Resource<AgentConfig>, sessionId = "s_toolsets"): ToolContext {
  return { ctx, agentId: agent.id, runId: id("run"), sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
}

test("reachableSubAgents：A→B→C 按 subAgentIds 递归、去重、不含自己；深度不超过 MAX_AGENT_DEPTH-1", async () => {
  const c = await makeAgent("C");
  const b = await makeAgent("B", { subAgentIds: [c.id] });
  const d = await makeAgent("D", { subAgentIds: [c.id] });
  const a = await makeAgent("A", { subAgentIds: [b.id, d.id, "agent_gone"] });
  const reach = await reachableSubAgents(ctx, a);
  assert.deepEqual(reach.map((x) => x.name).sort(), ["B", "C", "D"]);
  // 深度上限：A→B→C→E，E 在第 3 层（chain 长度会到 4），不可达
  const e = await makeAgent("E");
  const c2 = await makeAgent("C2", { subAgentIds: [e.id] });
  const b2 = await makeAgent("B2", { subAgentIds: [c2.id] });
  const a2 = await makeAgent("A2", { subAgentIds: [b2.id] });
  assert.deepEqual((await reachableSubAgents(ctx, a2)).map((x) => x.name).sort(), ["B2", "C2"]);
});

test("compileSubToolsets：每个可达子 Agent 一份模板 tc 与工具集，子 Agent 自己的工具登记在子 tc 的审批策略里", async () => {
  const childTool = await makeTool("calculator");
  const child = await makeAgent("算术子 Agent", { toolIds: [childTool.id] });
  const parent = await makeAgent("父", { subAgentIds: [child.id] });
  const rootTc = tcFor(parent);
  const subs = await compileSubToolsets(rootTc);
  assert.equal(subs.size, 1);
  const sub = subs.get(child.id)!;
  assert.equal(sub.agent.id, child.id);
  assert.equal(sub.tc.agentId, child.id);
  assert.equal(sub.tc.sessionId, rootTc.sessionId);
  const toolName = "tool_" + childTool.id.slice(-12);
  assert.ok(sub.tools.some((t) => t.name === toolName), "子 Agent 的内置工具应被编译");
  assert.equal(await toolNeedsApproval(sub.tc, toolName), false, "approval:false 的工具在子 tc 里登记为免审批");
  assert.equal(sub.tc.labels.has(toolName), true);
});

test("mergeTools：按名字去重，父 Agent 的定义优先；子 Agent 独有的工具并入", async () => {
  const shared = await makeTool("current_time");
  const childOnly = await makeTool("calculator");
  const child = await makeAgent("子", { toolIds: [shared.id, childOnly.id] });
  const parent = await makeAgent("父2", { toolIds: [shared.id], subAgentIds: [child.id] });
  const rootTc = tcFor(parent);
  const parentTools = await compileAllTools(rootTc);
  const subs = await compileSubToolsets(rootTc);
  const merged = mergeTools(parentTools, subs);
  const names = merged.map((t) => t.name);
  assert.equal(new Set(names).size, names.length, "无重名");
  assert.ok(names.includes("tool_" + shared.id.slice(-12)));
  assert.ok(names.includes("tool_" + childOnly.id.slice(-12)));
  const sharedName = "tool_" + shared.id.slice(-12);
  assert.equal(merged.find((t) => t.name === sharedName), parentTools.find((t) => t.name === sharedName), "同名取父的定义");
});

test("runModelFor：子 Agent 的模型在工作空间模型目录里就地登记——真实连接另配模型名的子 Agent、演示子 Agent 都解析得到（委派时子 conversation 用得上）", async () => {
  const provider = await addResource(ctx, "provider", "真实连接", {
    protocol: "openai", baseUrl: "http://127.0.0.1:9/v1", model: "real-model", contextWindow: 16000, inputCost: 0, outputCost: 0,
    cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0,
  }, "k");
  // 演示父的运行先解析自己的模型（只有演示 provider），再解析真实子 Agent 的：连接上另配的模型名要补登记
  const demoParent = await makeAgent("demo 父");
  const p1 = await runModelFor(ctx, demoParent.data);
  assert.ok(p1.wm.models.getProvider(p1.model.provider), "演示模型已登记");
  const realChild = await makeAgent("真实子", { providerId: provider.id, model: "child-model-x" });
  const c1 = await runModelFor(ctx, realChild.data);
  assert.deepEqual(c1.model, { provider: provider.id, modelId: "child-model-x" });
  assert.ok(c1.wm.models.getProvider(provider.id)?.getModels().some((m) => m.id === "child-model-x"), "子 Agent 另配的模型名登记进了目录");
  // 真实父 + 演示子
  const realParent = await makeAgent("真实父", { providerId: provider.id });
  const p2 = await runModelFor(ctx, realParent.data);
  assert.deepEqual(p2.model, { provider: provider.id, modelId: "real-model" });
  const demoChild = await makeAgent("demo 子");
  const c2 = await runModelFor(ctx, demoChild.data);
  assert.deepEqual(c2.model, p1.model, "演示子 Agent 用演示模型");
  assert.ok(c2.wm.models.getProvider(c2.model.provider));
});
