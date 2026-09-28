import test from "node:test";
import assert from "node:assert/strict";
import { agentModelLabel, agentCapabilities, isDemoAgent } from "../src/app/agentInfo.ts";
import { sessionStats, sessionTitle } from "../src/features/conversation/stats.ts";

const provider = { id: "p1", kind: "provider", name: "团队默认模型", data: { model: "gpt-5" } } as any;
const agent = (data: any) => ({ id: "a", kind: "agent", name: "A", data }) as any;

test("agentModelLabel：演示模式、Agent 覆盖模型名、沿用连接的默认模型、都没有时", () => {
  assert.equal(agentModelLabel(agent({ providerId: "demo" }), [provider]), "演示模型");
  assert.equal(agentModelLabel(agent({ providerId: "p1", model: "gpt-5-mini" }), [provider]), "gpt-5-mini");
  assert.equal(agentModelLabel(agent({ providerId: "p1", model: "" }), [provider]), "gpt-5");
  assert.equal(agentModelLabel(agent({ providerId: "gone", model: "" }), [provider]), "模型未配置");
});

test("agentCapabilities 与 isDemoAgent（老数据缺字段按 0 处理）", () => {
  assert.deepEqual(agentCapabilities(agent({ skillIds: ["s"], toolIds: ["t1", "t2"] })), { skills: 1, tools: 2, mcps: 0 });
  assert.equal(isDemoAgent(agent({ providerId: "demo" })), true);
});

test("sessionStats：累计轮数与工具调用；只有存在真实模型运行时才统计 token", () => {
  const runs = [
    { turns: 3, toolCalls: 2, inputTokens: 0, outputTokens: 0, mode: "demo" },
    { turns: 1, toolCalls: 0, inputTokens: 100, outputTokens: 20, mode: "live" },
  ] as any;
  assert.deepEqual(sessionStats(runs), { turns: 4, toolCalls: 2, tokens: 120 });
  assert.deepEqual(sessionStats([runs[0]]), { turns: 3, toolCalls: 2, tokens: null });
});

test("sessionTitle：以 bootstrap 里的会话为准（侧栏改名、自动命名后会话页跟着变）", () => {
  assert.equal(sessionTitle({ name: "新名字" } as any, { name: "旧名字" } as any), "新名字");
  assert.equal(sessionTitle(undefined, { name: "旧名字" } as any), "旧名字");
  assert.equal(sessionTitle(undefined, undefined), "会话");
});
