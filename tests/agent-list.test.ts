import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  copyName,
  copyPayload,
  deleteAgentDescription,
  deleteBlockedReason,
  filterAgents,
  recentRunCount,
  recentRunsText,
  subAgentParents,
} from "../src/features/agents/listModel.ts";
import { AgentStatusPill } from "../src/features/agents/AgentStatusPill.tsx";
import { STATUS_LABEL } from "../src/features/agents/model.ts";

const agent = (id: string, name: string, data: any = {}) => ({ id, kind: "agent", name, data: { prompt: "p", ...data } }) as any;
const a1 = agent("agent_1", "落地页诊断助手", { status: "ready", description: "分析转化漏斗", skillIds: ["skill_1"], toolIds: ["tool_1", "tool_2"] });
const a2 = agent("agent_2", "周报生成器", { description: "每周汇总 Landing 数据", memoryEnabled: false });
const a3 = agent("agent_3", "投放执行员", { status: "ready", providerId: "prov_1", mcpIds: ["mcp_1", "mcp_2"], memoryEnabled: false });
const parent = agent("agent_4", "总控", { subAgentIds: ["agent_3"], memoryEnabled: false });
const agents = [a1, a2, a3, parent];
const DAY = 86400000;

test("filterAgents：最近更新的在前；按名称或描述搜索，不区分大小写、忽略首尾空白；名称命中在描述命中之前、支持拼音", async () => {
  const { loadPinyin } = await import("../shared/match.ts");
  await loadPinyin();
  assert.deepEqual(filterAgents(agents, " landing ").map((a) => a.id), ["agent_2"]);
  assert.deepEqual(filterAgents(agents, "转化").map((a) => a.id), ["agent_1"]);
  const mk = (id: string, name: string, o: any) => ({ ...agent(id, name, { description: o.description ?? "" }), updatedAt: o.updatedAt });
  const list = [mk("x1", "周报助手", { updatedAt: 3 }), mk("x2", "安全审查", { updatedAt: 9, description: "也写周报" }), mk("x3", "客服", { updatedAt: 5 })];
  assert.deepEqual(filterAgents(list, "").map((a) => a.id), ["x2", "x3", "x1"]);
  assert.deepEqual(filterAgents(list, "周报").map((a) => a.id), ["x1", "x2"], "名称命中在前");
  assert.deepEqual(filterAgents(list, "kefu").map((a) => a.id), ["x3"]);
});

test("subAgentParents：把这个 Agent 当作子 Agent 的其他 Agent", () => {
  assert.deepEqual(subAgentParents("agent_3", agents).map((a) => a.name), ["总控"]);
  assert.deepEqual(subAgentParents("agent_1", agents), []);
});

test("recentRunCount：读服务端算好的近 7 天运行次数（不再按 bootstrap 里最近 100 条运行估算）", () => {
  const counts = { agent_1: 2, agent_2: 1 };
  assert.equal(recentRunCount("agent_1", counts), 2);
  assert.equal(recentRunCount("agent_9", counts), 0);
  assert.equal(recentRunsText(2), "近 7 天 2 次运行");
  assert.equal(recentRunsText(0), "近 7 天未运行");
});

test("copyPayload：名称加「 副本」且不超过 80 字，状态改为草稿，去掉已删除的引用，清空免审批白名单（裁定 M2-22）", () => {
  assert.equal(copyName("周报生成器"), "周报生成器 副本");
  assert.equal(copyName("名".repeat(80)).length, 80);
  const p = copyPayload(
    agent("agent_1", "A", { status: "ready", skillIds: ["skill_1", "skill_gone"], autoApprove: ["tool_x"] }),
    [{ id: "skill_1", kind: "skill" }] as any,
  );
  assert.equal(p.kind, "agent");
  assert.equal(p.name, "A 副本");
  assert.equal(p.data.status, "draft");
  assert.deepEqual(p.data.skillIds, ["skill_1"]);
  assert.deepEqual(p.data.autoApprove, []);
});

test("删除：有会话正在运行时禁用并说明原因；被当作子 Agent 时追加一句（裁定 M2-15）", () => {
  const sessions = [
    { id: "s1", agentId: "agent_1", activeRun: "run_1" },
    { id: "s2", agentId: "agent_2", activeRun: null },
  ] as any;
  assert.equal(deleteBlockedReason("agent_1", sessions), "这个 Agent 有会话正在运行，请先停止运行");
  assert.equal(deleteBlockedReason("agent_2", sessions), null);
  assert.equal(deleteAgentDescription([]), "它的专属记忆和全部会话也会被删除，无法撤销。");
  assert.equal(
    deleteAgentDescription(["总控"]),
    "它的专属记忆和全部会话也会被删除，无法撤销。它还是「总控」的子 Agent，删除后那边保存时会自动去掉这个绑定。",
  );
  assert.equal(
    deleteAgentDescription(["总控", "周报"]),
    "它的专属记忆和全部会话也会被删除，无法撤销。它还是「总控」「周报」的子 Agent，删除后那边保存时会自动去掉这个绑定。",
  );
});

test("AgentStatusPill（终审 Minor 6）：已发布 / 草稿的写法与版本差异、页头共用 STATUS_LABEL", () => {
  assert.match(renderToStaticMarkup(h(AgentStatusPill, { status: "ready" })), new RegExp(`>${STATUS_LABEL.ready}<`));
  assert.match(renderToStaticMarkup(h(AgentStatusPill, { status: "draft" })), new RegExp(`${STATUS_LABEL.draft}</span>`));
});
