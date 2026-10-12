// @ 选择器「交给 Agent 回答」组的「团队常用」（单一主助手计划 S1-3；规模化审查第 5 节）。
// 会话都属于 Kumi 以后，专用 Agent 主要靠 @ 回答：按**顶层运行实际回答的 Agent**（runs.agentId）算，只数真实会话
// （sessions.kind = conversation；调试、评估、应用发起、外部调用的不算）；原搭建 Agent与 Kumi 不列。
// 最近 30 天用过它的人数最多的在前（人数相同比运行次数，再相同取最近用过的），只列已发布的，≤5。
// 只返回调用者看得到的 Agent（candidates）；用的是聚合数（谁都看不到别人的会话内容）。
import { In, IsNull, MoreThan } from "typeorm";
import { repo } from "./db/data-source.ts";
import { Assets, Runs, Sessions } from "./db/entities.ts";

const WINDOW_MS = 30 * 24 * 3600_000;
const MAX_RUNS = 2000;
export const PICK_LIMIT = 5;

export type AgentPicks = { popularAgentIds: string[] };

/** candidates：调用者看得到的 Agent（id → 是否已发布）；exclude：原搭建 Agent与 Kumi */
export async function agentPicks(workspaceId: string, _userId: string, candidates: Map<string, { ready: boolean }>, exclude: Set<string>): Promise<AgentPicks> {
  const none: AgentPicks = { popularAgentIds: [] };
  if (!candidates.size) return none;
  const runs = await repo(Runs).find({
    where: { workspaceId, lane: IsNull(), createdAt: MoreThan(Date.now() - WINDOW_MS) },
    select: { id: true, agentId: true, sessionId: true, createdAt: true },
    order: { createdAt: "DESC", id: "ASC" },
    take: MAX_RUNS,
  });
  const counted = runs.filter((r) => r.agentId && candidates.get(r.agentId)?.ready && !exclude.has(r.agentId));
  if (!counted.length) return none;
  const sessionIds = [...new Set(counted.map((r) => r.sessionId))];
  const conversations = new Set<string>();
  const owners = new Map<string, string>();
  for (let i = 0; i < sessionIds.length; i += 500) {
    const chunk = sessionIds.slice(i, i + 500);
    for (const s of await repo(Sessions).find({ where: { workspaceId, id: In(chunk), kind: "conversation" }, select: { id: true } })) conversations.add(s.id);
    for (const a of await repo(Assets).find({ where: { workspaceId, id: In(chunk), deletedAt: IsNull() }, select: { id: true, ownerId: true } })) owners.set(a.id, a.ownerId);
  }
  type Stat = { users: Set<string>; runs: number; order: number };
  const stats = new Map<string, Stat>();
  counted.forEach((r, order) => {
    const owner = owners.get(r.sessionId);
    if (!owner || !conversations.has(r.sessionId)) return;
    const st = stats.get(r.agentId) ?? { users: new Set<string>(), runs: 0, order };
    st.users.add(owner);
    st.runs++;
    stats.set(r.agentId, st);
  });
  const ranked = [...stats].sort(([, a], [, b]) => b.users.size - a.users.size || b.runs - a.runs || a.order - b.order).map(([id]) => id);
  return { popularAgentIds: ranked.slice(0, PICK_LIMIT) };
}
