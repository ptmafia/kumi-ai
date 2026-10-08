// 团队推荐的 Agent（走查 K-20）：新成员第一次进首页，默认选团队最近在用的 Agent，而不是列表里的第一个。
// 规则：最近 30 天里开过会话的人数最多的 Agent（人数相同比会话数，再相同取最近用过的）。只数正常会话：
// 调试会话（名称以「调试 · 」开头，各语言）、应用发起的会话不算；构建助手不推荐（它们有自己的入口）。
// 只返回调用者看得到的 Agent；用的是聚合数（谁都看不到别人的会话内容）。
import { In, IsNull, MoreThan } from "typeorm";
import { repo } from "./db/data-source.ts";
import { Assets, Sessions } from "./db/entities.ts";
import { LOCALES, msg, translate } from "../shared/i18n/index.ts";

const DEBUG_PREFIXES = LOCALES.map((l) => translate(l, msg("调试 · ")));
const WINDOW_MS = 30 * 24 * 3600_000;
const MAX_SESSIONS = 2000;

export async function recommendedAgentId(workspaceId: string, candidates: Set<string>, exclude: Set<string>): Promise<string | null> {
  if (!candidates.size) return null;
  const rows = await repo(Sessions).find({
    where: { workspaceId, updatedAt: MoreThan(Date.now() - WINDOW_MS), appRef: IsNull() },
    select: { id: true, agentId: true, name: true, updatedAt: true },
    order: { updatedAt: "DESC", id: "ASC" },
    take: MAX_SESSIONS,
  });
  const counted = rows.filter((s) => candidates.has(s.agentId) && !exclude.has(s.agentId) && !DEBUG_PREFIXES.some((p) => s.name.startsWith(p)));
  if (!counted.length) return null;
  const owners = new Map<string, string>();
  for (let i = 0; i < counted.length; i += 500) {
    const chunk = counted.slice(i, i + 500).map((s) => s.id);
    for (const a of await repo(Assets).find({ where: { workspaceId, id: In(chunk), deletedAt: IsNull() }, select: { id: true, ownerId: true } })) owners.set(a.id, a.ownerId);
  }
  const stats = new Map<string, { users: Set<string>; sessions: number; order: number }>();
  counted.forEach((s, order) => {
    const owner = owners.get(s.id);
    if (!owner) return;
    const st = stats.get(s.agentId) ?? { users: new Set<string>(), sessions: 0, order };
    st.users.add(owner);
    st.sessions++;
    stats.set(s.agentId, st);
  });
  let best: [string, { users: Set<string>; sessions: number; order: number }] | null = null;
  for (const entry of stats) {
    const [, st] = entry;
    if (!best || st.users.size > best[1].users.size || (st.users.size === best[1].users.size && (st.sessions > best[1].sessions || (st.sessions === best[1].sessions && st.order < best[1].order)))) best = entry;
  }
  return best?.[0] ?? null;
}
