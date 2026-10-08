import type { Resource } from "../../../shared/types";
import { readStorage, writeStorage } from "@/lib/storage";

const key = (ws: string) => `kumi-last-agent:${ws}`;
export const readLastAgent = (ws: string): string | null => readStorage(key(ws));
export const writeLastAgent = (ws: string, id: string) => writeStorage(key(ws), id);

/**
 * 首页默认选中的 Agent（spec §6，走查 K-20）：?agent= 参数 → 上次用过的（按工作空间记）→ 团队推荐（bootstrap.recommendedAgentId：
 * 最近用的人最多的）→ 第一个用了真实模型的已发布 Agent → 第一个已发布的 → 第一个。
 * 内置构建助手（builderIds）有自己的入口，不当默认；只有路由点名、或者只剩它们时才选。
 */
export function pickAgent(
  agents: Resource[],
  opts: { routeAgentId?: string; lastAgentId?: string | null; recommendedAgentId?: string | null; builderIds?: string[] },
): Resource | undefined {
  const byId = (list: Resource[], id?: string | null) => (id ? list.find((x) => x.id === id) : undefined);
  const builders = new Set(opts.builderIds ?? []);
  const normal = agents.filter((x) => !builders.has(x.id));
  const data = (x: Resource) => (x.data ?? {}) as { status?: string; providerId?: string };
  const ready = normal.filter((x) => data(x).status === "ready");
  return (
    byId(agents, opts.routeAgentId) ??
    byId(normal, opts.lastAgentId) ??
    byId(normal, opts.recommendedAgentId) ??
    ready.find((x) => data(x).providerId && data(x).providerId !== "demo") ??
    ready[0] ??
    normal[0] ??
    agents[0]
  );
}

/** 内置构建助手的 Agent id（工作空间设置里记着） */
export const builderAgentIds = (settings: { appBuilder?: { agentId?: string }; integrationBuilder?: { agentId?: string } }): string[] =>
  [settings.appBuilder?.agentId, settings.integrationBuilder?.agentId].filter((x): x is string => !!x);
