/**
 * 接入收尾退出搭建模式（先答后建「需要啥很自然接通啥」）：集成发布了、而且连上了，就是这次接入做完了——
 * 还在接这个集成的 Kumi 会话（会话标记 kind = integration、target.id 就是它）退出搭建模式（outcome published），
 * 页头不再挂「正在接入 · 结束接入」、侧栏不再写「搭建中」。会话正在跑时同步给这次运行。失败只记日志。
 */
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { resource, type Context } from "../store";
import { parseSessionBuild } from "../../shared/assistant.ts";
import type { IntegrationConfig, Resource } from "../../shared/types.ts";

export async function finishIntegrationBuilds(ctx: Context, integrationId: string): Promise<string[]> {
  const r = (await resource(ctx, integrationId, "integration")) as Resource<IntegrationConfig>;
  if (r.data?.status !== "ready") return [];
  const { connectionOf } = await import("./credentials.ts");
  if (!(await connectionOf(ctx, r)).connected) return [];
  const rows = (await repo(Sessions)
    .createQueryBuilder("s")
    .select(["s.id", "s.build", "s.activeRun"])
    .where("s.workspaceId = :ws", { ws: ctx.workspaceId })
    .andWhere("s.build IS NOT NULL")
    .andWhere("s.build LIKE :active", { active: '%"active":true%' })
    .getMany()) as unknown as { id: string; build: string | null; activeRun: string | null }[];
  const { endBuild, syncRunBuild } = await import("../engine/build-modes.ts");
  const done: string[] = [];
  for (const row of rows) {
    const b = parseSessionBuild(row.build);
    if (!b?.active || b.kind !== "integration" || b.target?.id !== integrationId) continue;
    const next = await endBuild(ctx, row.id, "published", row.activeRun ?? undefined);
    if (row.activeRun) await syncRunBuild(row.activeRun, next);
    done.push(row.id);
  }
  return done;
}
