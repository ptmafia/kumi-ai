import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  agentMetaLine,
  copyName,
  copyPayload,
  deleteAgentDescription,
  deleteBlockedReason,
  filterAgents,
  recentRunCount,
  recentRunsText,
  agentFilterCounts,
  subAgentParents,
} from "../src/features/agents/listModel.ts";
import { AgentCard, AgentStatusPill } from "../src/features/agents/list/AgentCard.tsx";
import { STATUS_LABEL } from "../src/features/agents/model.ts";

const agent = (id: string, name: string, data: any = {}) => ({ id, kind: "agent", name, data: { prompt: "p", ...data } }) as any;
const a1 = agent("agent_1", "落地页诊断助手", { status: "ready", description: "分析转化漏斗", skillIds: ["skill_1"], toolIds: ["tool_1", "tool_2"] });
const a2 = agent("agent_2", "周报生成器", { description: "每周汇总 Landing 数据", memoryEnabled: false });
const a3 = agent("agent_3", "投放执行员", { status: "ready", providerId: "prov_1", mcpIds: ["mcp_1", "mcp_2"], memoryEnabled: false });
const parent = agent("agent_4", "总控", { subAgentIds: ["agent_3"], memoryEnabled: false });
const provider = { id: "prov_1", kind: "provider", name: "团队默认模型", data: { model: "gpt-5" } } as any;
const agents = [a1, a2, a3, parent];
const DAY = 86400000;

test("filterAgents：按状态筛选；按名称或描述搜索，不区分大小写、忽略首尾空白", () => {
  const o = { me: "u1", sort: "updated" as const, lastUsed: new Map<string, number>() };
  assert.deepEqual(filterAgents(agents, { ...o, query: "", filter: "ready" }).map((a) => a.id).sort(), ["agent_1", "agent_3"]);
  assert.deepEqual(filterAgents(agents, { ...o, query: "", filter: "draft" }).map((a) => a.id).sort(), ["agent_2", "agent_4"]);
  assert.deepEqual(filterAgents(agents, { ...o, query: " landing ", filter: "all" }).map((a) => a.id), ["agent_2"]);
  assert.deepEqual(filterAgents(agents, { ...o, query: "转化", filter: "all" }).map((a) => a.id), ["agent_1"]);
});

test("filterAgents：全部 / 我的 / 共享给我；排序 最近更新（默认）/ 名称 / 最近使用；搜索时按匹配度排（名称命中在描述命中之前、支持拼音）", async () => {
  const { loadPinyin } = await import("../shared/match.ts");
  await loadPinyin();
  const mk = (id: string, name: string, o: any) => ({ ...agent(id, name, { status: o.status ?? "ready", description: o.description ?? "" }), ownerId: o.owner, updatedAt: o.updatedAt });
  const list = [mk("x1", "周报助手", { owner: "u1", updatedAt: 3 }), mk("x2", "安全审查", { owner: "u2", updatedAt: 9, description: "也写周报" }), mk("x3", "客服", { owner: "u1", updatedAt: 5, status: "draft" })];
  const base = { me: "u1", query: "", lastUsed: new Map([["x1", 100], ["x3", 50]]) };
  assert.deepEqual(filterAgents(list, { ...base, filter: "all", sort: "updated" }).map((a) => a.id), ["x2", "x3", "x1"]);
  assert.deepEqual(filterAgents(list, { ...base, filter: "all", sort: "name" }).map((a) => a.id), ["x2", "x3", "x1"].sort((a, b) => ({ x2: "安全审查", x3: "客服", x1: "周报助手" } as any)[a].localeCompare(({ x2: "安全审查", x3: "客服", x1: "周报助手" } as any)[b], "zh")));
  assert.deepEqual(filterAgents(list, { ...base, filter: "all", sort: "used" }).map((a) => a.id), ["x1", "x3", "x2"], "没用过的排在后面（再按更新时间）");
  assert.deepEqual(filterAgents(list, { ...base, filter: "mine", sort: "updated" }).map((a) => a.id), ["x3", "x1"]);
  assert.deepEqual(filterAgents(list, { ...base, filter: "shared", sort: "updated" }).map((a) => a.id), ["x2"]);
  assert.deepEqual(filterAgents(list, { ...base, query: "周报", filter: "all", sort: "updated" }).map((a) => a.id), ["x1", "x2"], "名称命中在前");
  assert.deepEqual(filterAgents(list, { ...base, query: "kefu", filter: "all", sort: "updated" }).map((a) => a.id), ["x3"]);
});

test("agentFilterCounts：全部 / 我的 / 共享给我 / 草稿 / 已发布（没有 status 的老数据算草稿）", () => {
  const list = [{ ...agents[0], ownerId: "u1" }, { ...agents[1], ownerId: "u2" }, { ...agents[2], ownerId: "u1" }, { ...agent("agent_5", "老数据", { status: undefined }), ownerId: "u2" }];
  assert.deepEqual(agentFilterCounts(list as any, "u1"), { all: 4, mine: 2, shared: 2, draft: 2, ready: 2 });
});

test("agentMetaLine：模型取值与基线 §2 一致，只列非零计数，开启记忆时写「记忆」，被引用时追加子 Agent 说明", () => {
  // 夹具里 a1、a2 故意没有 providerId（老数据）：先经 normalizeAgent 补成 demo，才是"演示模型"而不是"模型未配置"
  const all = [...agents, provider];
  assert.equal(agentMetaLine(a1, all), "演示模型 · 1 技能 · 2 工具 · 记忆");
  assert.equal(agentMetaLine(a2, all), "演示模型");
  assert.equal(agentMetaLine(a3, all), "gpt-5 · 2 MCP · 被 1 个 Agent 作为子 Agent");
  assert.deepEqual(subAgentParents("agent_3", agents).map((a) => a.name), ["总控"]);
});

test("recentRunCount：只算这个 Agent 的会话在近 7 天内的运行", () => {
  const now = 1000 * DAY;
  const sessions = [
    { id: "s1", agentId: "agent_1" },
    { id: "s2", agentId: "agent_2" },
  ] as any;
  const runs = [
    { sessionId: "s1", createdAt: now - 1000 },
    { sessionId: "s1", createdAt: now - 7 * DAY + 1 },
    { sessionId: "s1", createdAt: now - 7 * DAY - 1 },
    { sessionId: "s2", createdAt: now - 1000 },
  ] as any;
  assert.equal(recentRunCount("agent_1", sessions, runs, now), 2);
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

const card = (canEdit: boolean, a = a1) =>
  renderToStaticMarkup(
    h(AgentCard, {
      agent: a,
      meta: "演示模型 · 1 技能",
      runsText: "近 7 天未运行",
      canEdit,
      deleteBlockedReason: null,
      onStart() {},
      onOpen() {},
      onCopy() {},
      onDelete() {},
    }),
  );

test("AgentCard：可编辑的用户看到开始会话、编辑和 ⋯ 菜单；名称衬线，状态三重编码", () => {
  const html = card(true);
  assert.match(html, /开始会话/);
  assert.match(html, />编辑</);
  assert.match(html, /aria-label="Agent 操作 · 落地页诊断助手"/);
  assert.match(html, /font-serif/);
  assert.match(html, /已发布/);
  // 状态胶囊本身带图标（⋯ 按钮和头像也有 svg，所以要锁定在胶囊里）
  assert.match(html, /bg-ok-bg[^"]*"><svg[^>]*lucide-circle-check/);
});

test("AgentCard：查看者只看到「查看配置」，没有开始会话和 ⋯（spec §8、裁定 M2-13）", () => {
  const html = card(false);
  assert.match(html, /查看配置/);
  assert.doesNotMatch(html, /开始会话/);
  assert.doesNotMatch(html, /Agent 操作/);
});

test("AgentCard：没有描述时显示基线 §2 的兜底文案，草稿用中性色", () => {
  const html = card(true, agent("agent_9", "无描述"));
  assert.match(html, /为这个 Agent 配置职责、技能与工具。/);
  assert.match(html, /草稿/);
  assert.match(html, /bg-neutral-bg/);
});

test("AgentStatusPill（终审 Minor 6）：已发布 / 草稿的写法与版本差异、页头共用 STATUS_LABEL", () => {
  assert.match(renderToStaticMarkup(h(AgentStatusPill, { status: "ready" })), new RegExp(`>${STATUS_LABEL.ready}<`));
  assert.match(renderToStaticMarkup(h(AgentStatusPill, { status: "draft" })), new RegExp(`${STATUS_LABEL.draft}</span>`));
});
