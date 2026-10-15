// 会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md）：被点名的 Agent（下称 Y）在会话的 main lane 上
// 以自己的配置跑一次顶层运行。这里只放点名特有的三件事，其余全是 harness 每次运行本来就做的对齐（wiring.ts）：
//   1. 能不能点名（§3.3）：发送人看得到、已发布（或发送人能编辑它）、不是原搭建 Agent、会话是普通会话、不在运行中；
//   2. 会话的「参与者」：主 Agent + 会话里回答过的 Agent（runs.agentId）+ 这次的——会话级 harness 的模型目录与
//      configHash 覆盖整个集合，X / Y 交替时不重建（§4.1）；
//   3. compaction 阈值取参与者里最小的上下文窗口（§4.1；A0 结论见设计文档「实现记录」）。
import { type CompactionSettings } from "./agent-types.ts";
import { IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Runs, Workspaces, type SessionRow } from "../db/entities.ts";
import { ApiError, fail, resource, type Context } from "../store";
import { compactionSettingsFor, modelFor } from "../runtime";
import { sessionKind } from "../../shared/session-kind";
import { hiddenAgentIdsOf } from "../../shared/assistant.ts";
import type { AgentConfig, Resource } from "../../shared/types";

/** demo 模型的上下文窗口（harness.ts registerDemoProvider 同值） */
const DEMO_CONTEXT_WINDOW = 128000;

/** 工作空间的原搭建 Agent（应用 / 集成 / 原本体搭建 Agent）：不能被点名 */
export async function builderAgentIds(workspaceId: string): Promise<Set<string>> {
  const w = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  // 原搭建 Agent与主助手 Kumi 都不能被点名（Kumi 是会话的主 Agent，不是被点名的那一个）
  return new Set(hiddenAgentIdsOf(w?.settings));
}

/**
 * 发送人能不能在这个会话里点名 agentId（§3.3）。sender 是发送人本人的权限（不是运行内部的 trusted）。
 * 返回 Y 的资源；不满足时 404 agent_unavailable / 403 agent_draft / 409 mention_not_allowed。
 */
export async function assertMentionable(sender: Context, session: Pick<SessionRow, "id" | "kind" | "activeRun" | "agentId">, agentId: string): Promise<Resource<AgentConfig>> {
  if (sessionKind(session) !== "conversation") fail(409, "这个会话里不能请其他 Agent 回答", undefined, { code: "mention_not_allowed" });
  if (session.activeRun) fail(409, "当前运行结束后再请其他 Agent 回答", undefined, { code: "mention_not_allowed" });
  let agent: Resource<AgentConfig>;
  try {
    agent = (await resource({ ...sender, trusted: false }, agentId, "agent")) as Resource<AgentConfig>;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) fail(404, "你没有使用这个 Agent 的权限，或它已被删除", undefined, { code: "agent_unavailable" });
    throw e;
  }
  if (agent!.data?.status !== "ready" && agent!.permission !== "edit" && agent!.permission !== "manage")
    fail(403, "「{name}」还是草稿，发布后才能请它回答", { name: agent!.name }, { code: "agent_draft" });
  if ((await builderAgentIds(sender.workspaceId)).has(agentId)) fail(409, "「{name}」不能在会话里点名回答", { name: agent!.name }, { code: "mention_not_allowed" });
  return agent!;
}

/** 会话里回答过的 Agent（顶层运行的 runs.agentId，去重），按第一次回答的先后 */
export async function answeredAgentIds(workspaceId: string, sessionId: string): Promise<string[]> {
  const rows = await repo(Runs).find({
    where: { workspaceId, sessionId, lane: IsNull() },
    select: { id: true, agentId: true, createdAt: true },
    order: { createdAt: "ASC" },
  });
  return [...new Set(rows.map((r) => r.agentId).filter((x): x is string => !!x))];
}

/**
 * 会话的参与者：主 Agent（第一个）+ 回答过的 + 这次的，去重。读不到的（删了、配置坏了）跳过——它们的历史仍在会话里，
 * 只是模型目录里不再需要它们的模型。ctx 用运行内部的 trusted（与加载 Agent 配置的其他读取一致）。
 */
export async function sessionParticipants(ctx: Context, sessionId: string, mainAgentId: string, current: Resource<AgentConfig>): Promise<Resource<AgentConfig>[]> {
  const out: Resource<AgentConfig>[] = [];
  const ids = [mainAgentId, ...(await answeredAgentIds(ctx.workspaceId, sessionId))];
  for (const id of ids) {
    if (out.some((a) => a.id === id)) continue;
    if (id === current.id) {
      out.push(current);
      continue;
    }
    try {
      out.push((await resource(ctx, id, "agent")) as Resource<AgentConfig>);
    } catch {
      /* 读不到就不进模型目录 */
    }
  }
  if (!out.some((a) => a.id === current.id)) out.push(current);
  return out;
}

/** 一个 Agent 的模型上下文窗口（与 harness 的模型目录同一份算法：modelFor） */
export async function agentContextWindow(ctx: Context, agent: Resource<AgentConfig>): Promise<number> {
  // Kumi 行上不写死连接（稳定性反馈 I8）：按设置现算
  const { isKumi, kumiModelFor } = await import("./kumi");
  const cfg = isKumi(agent) ? { ...agent.data, ...(await kumiModelFor(ctx.workspaceId, agent.data).catch(() => ({}))) } : agent.data;
  if (cfg.providerId === "demo") return DEMO_CONTEXT_WINDOW;
  try {
    const provider = await resource(ctx, cfg.providerId, "provider");
    return Number(modelFor(provider, cfg.model, cfg.maxTokens).contextWindow) || DEMO_CONTEXT_WINDOW;
  } catch {
    return DEMO_CONTEXT_WINDOW;
  }
}

/**
 * 这次运行的 compaction 设置（A0 结论 3）：harness 的阈值判断是 `上下文 > 当前 lane 模型的 contextWindow − reserveTokens`，
 * 而 compaction 设置是 harness 级的（接受操作时快照）。要让「上下文窗口最小的参与者」接手时也放得下，阈值统一取
 * 「最小窗口 − 按它自己（窗口、输出上限）算的预留」：当前窗口更大时把差额加进 reserveTokens；保留的近期原文也按最小窗口算。
 * 只有一个参与者时就是原来的 compactionSettingsFor(contextWindow, maxTokens)。
 */
export function compactionForRun(currentWindow: number, floor: { window: number; maxTokens: number }): CompactionSettings {
  const window = Math.max(1, Math.min(currentWindow, floor.window));
  const base = compactionSettingsFor(window, floor.maxTokens);
  return { ...base, reserveTokens: Math.round(base.reserveTokens + Math.max(0, currentWindow - window)) };
}

/** 参与者里上下文窗口最小的那个（窗口一样时取输出上限大的，预留更保守） */
export async function contextFloor(ctx: Context, agents: Resource<AgentConfig>[]): Promise<{ window: number; maxTokens: number }> {
  let floor = { window: Number.POSITIVE_INFINITY, maxTokens: 0 };
  for (const a of agents) {
    const window = await agentContextWindow(ctx, a);
    const maxTokens = Number(a.data.maxTokens) || 0;
    if (window < floor.window || (window === floor.window && maxTokens > floor.maxTokens)) floor = { window, maxTokens };
  }
  return Number.isFinite(floor.window) ? floor : { window: DEMO_CONTEXT_WINDOW, maxTokens: 0 };
}

/** 系统提示词里的点名一节（§3.1）：mentioned = 这次是被点名的；mainHasMentions = 主 Agent 的会话里点名过别人 */
export type MentionPrompt = { role: "mentioned"; mainAgentName: string } | { role: "main" };
