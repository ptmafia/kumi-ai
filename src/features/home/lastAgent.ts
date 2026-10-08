import type { Resource } from "../../../shared/types";
import { readStorage, writeStorage } from "@/lib/storage";

const key = (ws: string) => `kumi-last-agent:${ws}`;
export const readLastAgent = (ws: string): string | null => readStorage(key(ws));
export const writeLastAgent = (ws: string, id: string) => writeStorage(key(ws), id);

/** 首页默认选中的 Agent（spec §6）：?agent= 参数 → 上次用过的（按工作空间记）→ 第一个"就绪"的 → 第一个。 */
export function pickAgent(agents: Resource[], opts: { routeAgentId?: string; lastAgentId?: string | null }): Resource | undefined {
  const byId = (id?: string | null) => (id ? agents.find((x) => x.id === id) : undefined);
  return byId(opts.routeAgentId) ?? byId(opts.lastAgentId) ?? agents.find((x) => (x.data as { status?: string })?.status === "ready") ?? agents[0];
}
