/** Agent 列表（「连接与能力 → Agent」页签）的纯函数：搜索、子 Agent 引用、近 7 天运行、复制与删除的文案。 */
import type { AgentConfig, Resource, Session } from "../../../shared/types";
import { locale, t } from "@/lib/i18n";
import { searchItems } from "../../../shared/match.ts";
import { LIMITS, normalizeAgent, stripDangling } from "./model";

export type AgentResource = Resource<AgentConfig>;

/** 最近更新的在前；有搜索词时按匹配度排（共用匹配函数：名称 > 拼音 > 描述），同分时仍按更新时间。 */
export function filterAgents(agents: AgentResource[], query: string): AgentResource[] {
  const sorted = [...agents].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return searchItems(sorted, query, (a) => ({ name: a.name, description: a.data?.description }));
}

/** 把这个 Agent 当作子 Agent 的其他 Agent（服务端删除时不检查这类引用，spec §21）。 */
export function subAgentParents(agentId: string, agents: AgentResource[]): AgentResource[] {
  return agents.filter((a) => a.id !== agentId && (a.data?.subAgentIds ?? []).includes(agentId));
}

/** 近 7 天的运行次数：服务端按自己看得到的会话聚合好（bootstrap.agentRuns7d，规模化审查 S-81） */
export const recentRunCount = (agentId: string, counts: Record<string, number>): number => counts[agentId] ?? 0;
export const recentRunsText = (n: number): string => (!n ? t("近 7 天未运行") : n === 1 ? t("近 7 天 1 次运行") : t("近 7 天 {n} 次运行", { n }));

export const copyName = (name: string): string => {
  const suffix = t(" 副本");
  return name.slice(0, LIMITS.name - suffix.length) + suffix;
};

/**
 * 复制（spec §8）：前端 POST /resources 新建一份草稿。已删除的引用顺手去掉，否则服务端会 404（裁定 M2-3）；
 * 免审批白名单清空——新 Agent 的白名单只能从会话的审批卡上添加（spec §9.2、§17 第 13 条，裁定 M2-22）。
 */
export function copyPayload(agent: AgentResource, resources: Resource[]): { kind: "agent"; name: string; data: AgentConfig } {
  return {
    kind: "agent",
    name: copyName(agent.name),
    data: stripDangling({ ...normalizeAgent(agent.data), status: "draft" as const, autoApprove: [] }, resources),
  };
}

/** 服务端对有运行中会话的 Agent 删除返回 409（m2-facts §3）：提前禁用并说明原因。sessions = 运行中的会话（bootstrap.activeSessions） */
export function deleteBlockedReason(agentId: string, sessions: Pick<Session, "agentId" | "activeRun">[]): string | null {
  return sessions.some((s) => s.agentId === agentId && s.activeRun) ? t("这个 Agent 有会话正在运行，请先停止运行") : null;
}

export function deleteAgentDescription(parentNames: string[]): string {
  if (!parentNames.length) return t("它的专属记忆和全部会话也会被删除，无法撤销。");
  // 名字之间：中文、日文是「A」「B」，英文是 "A", "B"（译文里外层引号已经写好）
  const names = parentNames.join(locale() === "en" ? '", "' : "」「");
  return t("它的专属记忆和全部会话也会被删除，无法撤销。它还是「{names}」的子 Agent，删除后那边保存时会自动去掉这个绑定。", { names });
}
