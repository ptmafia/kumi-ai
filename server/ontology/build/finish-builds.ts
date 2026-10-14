/**
 * 发布收尾退出搭建模式（单一主助手设计 §3.3「退出条件：发布成功后的收尾」；计划 S2-2）：
 * 本体发布成功后，工作空间里还在搭这套本体的 Kumi 会话退出搭建模式（outcome published、步数记满 5/5），页头变成「本体已发布 · 5/5」。
 * 哪些会话算「在搭这套本体」：
 *   - 会话标记的 target.id 就是它（update_build_progress / start_build 带上的）；
 *   - 标记还没有 target.id 的：这套本体草稿的构建进度里记过这个会话（build.sessions / build.sessionId / 场景的 createdInSession），
 *     即这次发布的内容是在这个会话里搭的。
 * 发布在搭建中途（从零搭建先发布长出来的类型、再导入数据接着定指标）不算收尾：这个会话自己记的进度还没到第 5 大步（检查并发布），
 * 或这个会话从文件长出的类型还没导入时不退出。
 * 会话正在跑时同步给这次运行（syncRunBuild：搭建工具与提示下一次请求就撤掉）。失败只记日志，不影响发布。
 */
import { repo } from "../../db/data-source.ts";
import { Sessions } from "../../db/entities.ts";
import type { Context } from "../../store";
import { parseSessionBuild } from "../../../shared/assistant.ts";
import { endBuild, syncRunBuild } from "../../engine/build-modes.ts";
import type { SessionBuild } from "../../../shared/types.ts";
import { buildStateOf, phaseOf, BUILD_PHASE_TOTAL } from "../../../shared/ontology/build/progress.ts";

/** 草稿构建进度里记过的会话（这套本体是在这些会话里搭的） */
export function buildSessionsOf(draftBuild: unknown): Set<string> {
  const out = new Set<string>();
  if (!draftBuild || typeof draftBuild !== "object") return out;
  const b = draftBuild as { sessions?: unknown; sessionId?: unknown; createdInSession?: unknown };
  if (b.sessions && typeof b.sessions === "object") for (const k of Object.keys(b.sessions)) out.add(k);
  if (typeof b.sessionId === "string") out.add(b.sessionId);
  if (typeof b.createdInSession === "string") out.add(b.createdInSession);
  return out;
}

/** 这个会话标记是不是在搭这套本体（纯函数） */
export function isBuildingOntology(build: SessionBuild | null, sessionId: string, ontologyId: string, builtIn: Set<string>): boolean {
  if (!build?.active || build.kind !== "ontology") return false;
  if (build.target?.id) return build.target.id === ontologyId;
  return builtIn.has(sessionId);
}

/**
 * 这个会话还在搭建中途：自己记的进度没到第 5 大步，或者从文件长出的类型还没导入数据（发布正是为了导入）。
 * 都没有时 false（当作收尾）。
 */
export function midBuild(draftBuild: unknown, sessionId: string): boolean {
  const b = (draftBuild ?? {}) as { sessions?: Record<string, unknown>; scratch?: { imports?: unknown } };
  const own = buildStateOf(b.sessions?.[sessionId]);
  if (own && phaseOf(own.step, own.path) < BUILD_PHASE_TOTAL) return true;
  const imports = Array.isArray(b.scratch?.imports) ? (b.scratch!.imports as { sessionId?: unknown; importedAt?: unknown }[]) : [];
  return imports.some((x) => x && x.sessionId === sessionId && !x.importedAt);
}

/**
 * 发布成功后调用：退出在搭这套本体的会话，并在这些会话里接上「已发布，现在就可以问」卡（从本体页发布时会话里也看得到，效果图 05）。
 * quietSession：在这个会话里发布的（publish_ontology 的结果就是那张卡），不再另外写说明。返回退出的会话 id。
 */
export async function finishOntologyBuilds(ctx: Context, ontologyId: string, draftBuild: unknown, o: { quietSession?: string } = {}): Promise<string[]> {
  const rows = (await repo(Sessions)
    .createQueryBuilder("s")
    .select(["s.id", "s.build", "s.activeRun"])
    .where("s.workspaceId = :ws", { ws: ctx.workspaceId })
    .andWhere("s.build IS NOT NULL")
    .andWhere("s.build LIKE :active", { active: '%"active":true%' })
    .getMany()) as unknown as { id: string; build: string | null; activeRun: string | null }[];
  const builtIn = buildSessionsOf(draftBuild);
  const done: string[] = [];
  for (const r of rows) {
    if (!isBuildingOntology(parseSessionBuild(r.build), r.id, ontologyId, builtIn) || midBuild(draftBuild, r.id)) continue;
    const next = await endBuild(ctx, r.id, "published", r.activeRun ?? undefined);
    if (r.activeRun) await syncRunBuild(r.activeRun, next);
    done.push(r.id);
    if (r.id !== o.quietSession) {
      const { publishedCardData, appendPublishedNote } = await import("./published.ts");
      const data = await publishedCardData(ctx, ontologyId, { name: next?.target?.name }).catch(() => null);
      if (data) await appendPublishedNote(ctx, r.id, data);
    }
  }
  return done;
}
