// 本体对象的保留期（设计 §1.7.3；计划 M1-5）：由 server/engine/retention.ts 的 runRetention 调用。
// - 软删 30 天的对象、expiresAt 到期的对象：连同它的关系（两个方向）、场景扩展值、版本历史、违反记录一起彻底删除；
// - 软删 30 天的关系、关掉 30 天的违反记录；
// - 隔离区（P1 同步用）7 天；
// - 改进建议（P1 E1）：open 且 90 天没再出现的、判过 / 撤销过且 90 天没再出现的删掉；asked（问题哈希）30 天没再出现的删掉
//   （补成题的 asked 行补题后再留 30 天：每周上限按它的 processedAt 数）。
// 每批 500 个；多实例同时跑也安全（删除幂等）。
import { In, LessThan, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoExtensions, OntoGaps, OntoLinks, OntoObjects, OntoObjectVersions, OntoQuarantine, OntoViolations } from "../db/entities.ts";
import { GAP_OPEN_TTL_DAYS, GAP_WINDOW_DAYS } from "../../shared/ontology/gaps.ts";
import { now as clock } from "../store";

const DAY = 86_400_000;
export const SOFT_DELETE_DAYS = 30;
export const QUARANTINE_DAYS = 7;

/** 彻底删除一批对象（同一工作空间）及其附属数据 */
async function purgeObjects(workspaceId: string, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  await repo(OntoLinks).delete({ workspaceId, fromId: In(ids) });
  await repo(OntoLinks).delete({ workspaceId, toId: In(ids) });
  await repo(OntoExtensions).delete({ workspaceId, objectId: In(ids) });
  await repo(OntoObjectVersions).delete({ workspaceId, objectId: In(ids) });
  await repo(OntoViolations).delete({ workspaceId, objectId: In(ids) });
  return (await repo(OntoObjects).delete({ workspaceId, id: In(ids) })).affected ?? ids.length;
}

export async function pruneOntology(o: { now?: number; batch?: number } = {}): Promise<number> {
  const t = o.now ?? clock();
  const batch = o.batch ?? 500;
  const cutoff = t - SOFT_DELETE_DAYS * DAY;
  let n = 0;
  for (const where of [{ deletedAt: LessThan(cutoff) }, { expiresAt: LessThan(t) }]) {
    for (;;) {
      const rows = await repo(OntoObjects).find({ where, select: { id: true, workspaceId: true }, take: batch, order: { id: "ASC" } });
      if (!rows.length) break;
      const byWs = new Map<string, string[]>();
      for (const r of rows) byWs.set(r.workspaceId, [...(byWs.get(r.workspaceId) ?? []), r.id]);
      for (const [ws, ids] of byWs) n += await purgeObjects(ws, ids);
      if (rows.length < batch) break;
    }
  }
  n += (await repo(OntoLinks).delete({ deletedAt: LessThan(cutoff) })).affected ?? 0;
  n += (await repo(OntoViolations).delete({ resolvedAt: LessThan(cutoff) })).affected ?? 0;
  n += (await repo(OntoQuarantine).delete({ createdAt: LessThan(t - QUARANTINE_DAYS * DAY) })).affected ?? 0;
  n += await pruneGaps(t);
  // 自动规则准备好、24 小时没人处理的动作（P1 N6）：标 expired，通知改成「已过期，没有执行」
  const { expirePreparedActions } = await import("./rule-respond.ts");
  n += await expirePreparedActions(t).catch(() => 0);
  return n;
}

/** 改进建议的保留期（P1 E1，计划 §A.9） */
export async function pruneGaps(t: number): Promise<number> {
  const gaps = repo(OntoGaps);
  let n = 0;
  n += (await gaps.delete({ kind: Not("asked"), status: In(["open", "dismissed"]), lastSeenAt: LessThan(t - GAP_OPEN_TTL_DAYS * DAY) })).affected ?? 0;
  n += (await gaps.delete({ kind: "asked", status: "open", lastSeenAt: LessThan(t - GAP_WINDOW_DAYS * DAY) })).affected ?? 0;
  n += (await gaps.delete({ kind: "asked", status: "applied", processedAt: LessThan(t - GAP_WINDOW_DAYS * DAY) })).affected ?? 0;
  return n;
}
