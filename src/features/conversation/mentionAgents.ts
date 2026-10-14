/**
 * 会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md §2）：选择器「Agent」组的数据，纯函数（有单测）。
 * - 能点名哪些（与服务端 server/engine/mention.ts 同一套规则，选择器先过滤一遍）：能用它开始会话的（已发布，或草稿但我能编辑），
 *   不是原搭建 Agent，不是会话的主 Agent；
 * - 没输入查询词时：最近 @ 过的（本机）+ 团队常用（bootstrap.popularAgentIds），不够 5 个时按名字补齐；
 *   有查询词时：客户端匹配（拼音 / 假名 / 打分，shared/match.ts），最多 5 个。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import type { AgentAvatar as AvatarValue } from "../../../shared/agent-avatar.ts";
import { compareNames, searchItems } from "../../../shared/match";
import { canStartWith } from "@/features/agents/publish";
import type { MentionRef } from "../../../shared/mention";

export const AGENT_GROUP_LIMIT = 5;

type Agent = Resource<AgentConfig>;

/** 发送人能在这个会话里点名的 Agent */
export function mentionableAgents(resources: Resource[], o: { mainAgentId?: string; builderIds: readonly string[] }): Agent[] {
  const builders = new Set(o.builderIds);
  return (resources.filter((r) => r.kind === "agent") as Agent[]).filter((a) => a.id !== o.mainAgentId && !builders.has(a.id) && canStartWith(a));
}

/** 「Agent」组里列哪几个 */
export function agentGroup(agents: Agent[], o: { query: string; recentIds: readonly string[]; popularIds: readonly string[]; locale?: string; limit?: number }): Agent[] {
  const limit = o.limit ?? AGENT_GROUP_LIMIT;
  const q = o.query.trim();
  if (q) return searchItems(agents, q, (a) => ({ name: a.name, description: a.data?.description ?? "" })).slice(0, limit);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const out: Agent[] = [];
  const add = (a: Agent | undefined) => {
    if (a && out.length < limit && !out.includes(a)) out.push(a);
  };
  for (const id of o.recentIds) add(byId.get(id));
  for (const id of o.popularIds) add(byId.get(id));
  for (const a of [...agents].sort((x, y) => compareNames(x.name, y.name, o.locale))) add(a);
  return out;
}

// ---------------------------------------------------------------- 最近 @ 过的（本机，按工作空间）

const RECENT_MAX = 10;
const recentKey = (ws: string) => `kumi-recent-mentions:${ws}`;
type StorageIO = { read: (k: string) => string | null; write: (k: string, v: string) => void };

export function readRecentMentions(ws: string, io: StorageIO): string[] {
  try {
    const v = JSON.parse(io.read(recentKey(ws)) || "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberMention(ws: string, agentId: string, io: StorageIO): void {
  io.write(recentKey(ws), JSON.stringify([agentId, ...readRecentMentions(ws, io).filter((x) => x !== agentId)].slice(0, RECENT_MAX)));
}

/** 这次运行由谁回答（转录署名）：运行行里的 agentId / 名字（快照里的）→ 消息里的点名块 → 会话的主 Agent */
export function responderOf(o: {
  runAgent?: { agentId?: string; agentName?: string } | null;
  mention?: MentionRef | null;
  main?: Pick<Agent, "id" | "name" | "data">;
  find: (id: string) => Pick<Agent, "id" | "name" | "data"> | undefined;
}): { id: string; name: string; color?: string; avatar?: AvatarValue; kumi?: boolean; mentioned: boolean } | null {
  const id = o.runAgent?.agentId || o.mention?.id || o.main?.id;
  if (!id) return null;
  const live = o.find(id);
  const name = live?.name ?? o.runAgent?.agentName ?? (o.mention?.id === id ? o.mention.name : undefined) ?? (o.main?.id === id ? o.main.name : undefined);
  if (!name) return null;
  // kumi：主助手 Kumi 回答，署名画品牌标志（一致性审查附录 A-16）
  // 找不到这个 Agent（Kumi 不在可点名列表里）时按主助手判断：回答者就是主助手、且主助手是 Kumi
  const kumi = ((live ?? (o.main?.id === id ? o.main : undefined))?.data as { system?: string } | undefined)?.system === "kumi";
  return { id, name, ...(live?.data?.color ? { color: live.data.color } : {}), ...(live?.data?.avatar ? { avatar: live.data.avatar } : {}), ...(kumi ? { kumi } : {}), mentioned: !!o.main && id !== o.main.id };
}

/**
 * 输入框为空时按 ↑ 取回上一条（2026-10-09 方案 A：发送后点名自动改回主 Agent，↑ 连同点名一起取回）：
 * 最后一条用户消息的原文与它点名的 Agent；那个 Agent 现在不能点名了（删除、取消分享、改回草稿）就只取原文。
 */
export function recallLast(turns: readonly { user?: { text: string; mention?: MentionRef | null } | null }[], mentionable: readonly Pick<Agent, "id">[]): { text: string; mentionId: string | null } | null {
  const user = [...turns].reverse().find((t) => t.user?.text)?.user;
  if (!user) return null;
  const id = user.mention?.id;
  return { text: user.text, mentionId: id && mentionable.some((a) => a.id === id) ? id : null };
}
