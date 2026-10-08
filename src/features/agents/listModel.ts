/** Agent 列表（spec §8）的纯函数：筛选、计数、元信息行、子 Agent 引用、近 7 天运行、复制与删除的文案。 */
import type { AgentConfig, Resource, Run, Session } from "../../../shared/types";
import { agentCapabilities, agentModelLabel } from "@/app/agentInfo";
import { locale, t } from "@/lib/i18n";
import { compareNames, searchItems } from "../../../shared/match.ts";
import { sessionKind } from "../../../shared/session-kind.ts";
import { LIMITS, normalizeAgent, stripDangling } from "./model";

export type AgentResource = Resource<AgentConfig>;
/** 列表筛选：全部 / 我的（我是所有者）/ 共享给我（别人的）/ 草稿 / 已发布 */
export type AgentFilter = "all" | "mine" | "shared" | "draft" | "ready";
/** 排序：最近更新（默认）/ 名称 / 最近使用 */
export type AgentSort = "updated" | "name" | "used";

const statusOf = (a: AgentResource): "ready" | "draft" => (a.data?.status === "ready" ? "ready" : "draft");
const inFilter = (a: AgentResource, f: AgentFilter, me: string) =>
  f === "all" || (f === "mine" ? a.ownerId === me : f === "shared" ? a.ownerId !== me : statusOf(a) === f);

/**
 * 筛选、排序、搜索（共用匹配函数：名称 > 拼音 > 描述）。搜索时按匹配度排，同分时按选定的排序。
 * lastUsed：Agent id → 最近一次会话活动的时间（没用过的排在「最近使用」的最后，再按更新时间）。
 */
export function filterAgents(agents: AgentResource[], o: { query: string; filter: AgentFilter; sort: AgentSort; me: string; lastUsed: Map<string, number> }): AgentResource[] {
  const lang = locale();
  const byUpdated = (a: AgentResource, b: AgentResource) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  const cmp =
    o.sort === "name"
      ? (a: AgentResource, b: AgentResource) => compareNames(a.name, b.name, lang)
      : o.sort === "used"
        ? (a: AgentResource, b: AgentResource) => (o.lastUsed.get(b.id) ?? -1) - (o.lastUsed.get(a.id) ?? -1) || byUpdated(a, b)
        : byUpdated;
  const sorted = agents.filter((a) => inFilter(a, o.filter, o.me)).sort(cmp);
  return searchItems(sorted, o.query, (a) => ({ name: a.name, description: a.data?.description }));
}

export function agentFilterCounts(agents: AgentResource[], me: string): Record<AgentFilter, number> {
  const count = (f: AgentFilter) => agents.filter((a) => inFilter(a, f, me)).length;
  return { all: agents.length, mine: count("mine"), shared: count("shared"), draft: count("draft"), ready: count("ready") };
}

/** 每个 Agent 最近一次会话活动的时间（bootstrap 里的会话，只算正常会话；「最近使用」排序用） */
export function agentLastUsed(sessions: Pick<Session, "agentId" | "updatedAt" | "name" | "appRef">[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sessions) if (sessionKind(s) === "chat" && (out.get(s.agentId) ?? 0) < s.updatedAt) out.set(s.agentId, s.updatedAt);
  return out;
}

/** 把这个 Agent 当作子 Agent 的其他 Agent（服务端删除时不检查这类引用，spec §21）。 */
export function subAgentParents(agentId: string, agents: AgentResource[]): AgentResource[] {
  return agents.filter((a) => a.id !== agentId && (a.data?.subAgentIds ?? []).includes(agentId));
}

/** 卡片元信息行（spec §8）："{模型} · N 技能 · N 工具 · N MCP · N 系统集成 · 记忆 · 被 N 个 Agent 作为子 Agent"，只列非零计数（裁定 M2-14）。 */
export function agentMetaLine(agent: AgentResource, resources: Resource[]): string {
  // 老数据兜底集中在 normalizeAgent：先补齐（例如缺 providerId 时补成 demo），再交给 M1 的 agentModelLabel（它的语义有 M1 的测试锁住，不改它）
  const a = { ...agent, data: normalizeAgent(agent.data) };
  const c = agentCapabilities(a);
  const parts = [agentModelLabel(a, resources)];
  if (c.skills) parts.push(c.skills === 1 ? t("1 技能") : t("{n} 技能", { n: c.skills }));
  if (c.tools) parts.push(c.tools === 1 ? t("1 工具") : t("{n} 工具", { n: c.tools }));
  if (c.mcps) parts.push(`${c.mcps} MCP`);
  if (c.integrations) parts.push(c.integrations === 1 ? t("1 系统集成") : t("{n} 系统集成", { n: c.integrations }));
  if (a.data.memoryEnabled) parts.push(t("记忆"));
  const used = subAgentParents(agent.id, resources.filter((r) => r.kind === "agent") as AgentResource[]).length;
  if (used) parts.push(used === 1 ? t("被 1 个 Agent 作为子 Agent") : t("被 {n} 个 Agent 作为子 Agent", { n: used }));
  return parts.join(" · ");
}

const WEEK = 7 * 86400000;
/** 近 7 天的运行次数。bootstrap 只带最近 100 条运行，会少算（spec §8，裁定 M2-20）。 */
export function recentRunCount(agentId: string, sessions: Session[], runs: Run[], now: number): number {
  const ids = new Set(sessions.filter((s) => s.agentId === agentId).map((s) => s.id));
  return runs.filter((r) => ids.has(r.sessionId) && r.createdAt >= now - WEEK).length;
}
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

/** 服务端对有运行中会话的 Agent 删除返回 409（m2-facts §3）：提前禁用并说明原因。 */
export function deleteBlockedReason(agentId: string, sessions: Session[]): string | null {
  return sessions.some((s) => s.agentId === agentId && s.activeRun) ? t("这个 Agent 有会话正在运行，请先停止运行") : null;
}

export function deleteAgentDescription(parentNames: string[]): string {
  if (!parentNames.length) return t("它的专属记忆和全部会话也会被删除，无法撤销。");
  // 名字之间：中文、日文是「A」「B」，英文是 "A", "B"（译文里外层引号已经写好）
  const names = parentNames.join(locale() === "en" ? '", "' : "」「");
  return t("它的专属记忆和全部会话也会被删除，无法撤销。它还是「{names}」的子 Agent，删除后那边保存时会自动去掉这个绑定。", { names });
}
