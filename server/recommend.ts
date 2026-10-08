// 首页 Agent 选择器的「最近用过」「团队常用」与默认推荐（走查 K-20、规模化审查第 5 节）。
// 只数正常会话：调试会话、评估会话、应用发起的会话不算（shared/session-kind.ts）；构建助手不推荐（它们有自己的入口）。
// - 团队推荐 / 团队常用：最近 30 天里开过会话的人数最多的 Agent（人数相同比会话数，再相同取最近用过的）；
//   「团队常用」只列已发布的（草稿只有能编辑的人看得到，放在选择器最后的「我的草稿」）。
// - 最近用过：调用者本人最近 30 天发起过会话的 Agent，新的在前、去重。
// 只返回调用者看得到的 Agent；用的是聚合数（谁都看不到别人的会话内容）。
import { In, IsNull, MoreThan } from "typeorm";
import { repo } from "./db/data-source.ts";
import { Assets, Sessions } from "./db/entities.ts";
import { sessionKind } from "../shared/session-kind.ts";

const WINDOW_MS = 30 * 24 * 3600_000;
const MAX_SESSIONS = 2000;
export const PICK_LIMIT = 5;

export type AgentPicks = { recommendedAgentId: string | null; popularAgentIds: string[]; recentAgentIds: string[] };

/**
 * candidates：调用者看得到的 Agent（id → 是否已发布）；exclude：构建助手；userId：调用者（API Key 没有本人，最近用过为空）。
 */
export async function agentPicks(workspaceId: string, userId: string, candidates: Map<string, { ready: boolean }>, exclude: Set<string>): Promise<AgentPicks> {
  const none: AgentPicks = { recommendedAgentId: null, popularAgentIds: [], recentAgentIds: [] };
  if (!candidates.size) return none;
  const rows = await repo(Sessions).find({
    where: { workspaceId, updatedAt: MoreThan(Date.now() - WINDOW_MS), appRef: IsNull() },
    select: { id: true, agentId: true, name: true, updatedAt: true },
    order: { updatedAt: "DESC", id: "ASC" },
    take: MAX_SESSIONS,
  });
  const counted = rows.filter((s) => candidates.has(s.agentId) && !exclude.has(s.agentId) && sessionKind(s) === "chat");
  if (!counted.length) return none;
  const owners = new Map<string, string>();
  for (let i = 0; i < counted.length; i += 500) {
    const chunk = counted.slice(i, i + 500).map((s) => s.id);
    for (const a of await repo(Assets).find({ where: { workspaceId, id: In(chunk), deletedAt: IsNull() }, select: { id: true, ownerId: true } })) owners.set(a.id, a.ownerId);
  }
  type Stat = { users: Set<string>; sessions: number; order: number };
  const stats = new Map<string, Stat>();
  const recent: string[] = [];
  counted.forEach((s, order) => {
    const owner = owners.get(s.id);
    if (!owner) return;
    const st = stats.get(s.agentId) ?? { users: new Set<string>(), sessions: 0, order };
    st.users.add(owner);
    st.sessions++;
    stats.set(s.agentId, st);
    if (userId && owner === userId && !recent.includes(s.agentId) && recent.length < PICK_LIMIT) recent.push(s.agentId);
  });
  const ranked = [...stats].sort(([, a], [, b]) => b.users.size - a.users.size || b.sessions - a.sessions || a.order - b.order).map(([id]) => id);
  return {
    recommendedAgentId: ranked[0] ?? null,
    popularAgentIds: ranked.filter((id) => candidates.get(id)?.ready).slice(0, PICK_LIMIT),
    recentAgentIds: recent,
  };
}

