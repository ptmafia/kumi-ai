// S 按需同步的存储层（docs/superpowers/specs/2026-10-25-s-design.md §2）：同步下来的来源记录存成本体对象。
// - onto_objects，origin = "sync"，ontologyId = 定义这个类型的本体（公共本体）；_oid 与实时取数同一算法（shared/ontology/ids.ts），
//   手动关联、负责人、分组规则照样对得上；
// - 只存业务字段：个人信息属性（pii 不是 none）不存；唯一槽不写（来源才是事实，不拒绝来源的数据）；
// - 同值跳过（valueHash 没变不加版本、不改 updatedAt，只刷新 syncedAt），改了 version + 1；不写 onto_object_versions（来源才是历史的主人）；
// - 一条记录占一个本体对象，受套餐的本体对象上限（server/ontology/quota.ts）限制：写到上限为止，返回 quota；
// - 读：按时间属性的槽位在 SQL 里先放宽一天筛（时区），调用方再按时区精确筛（指标计算本来就按时区过滤）。
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoObjects } from "../db/entities.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import { addDays, inRange, localDate, type DateRange } from "../../shared/ontology/time.ts";
import type { ObjectTypeDef } from "../../shared/ontology/types.ts";
import { scanRaw } from "../engine/tables/query.ts";
import { objectSlots, valueHash } from "./normalize.ts";
import { maxObjects } from "./quota.ts";
import { objectTarget } from "./target.ts";

export const SYNC_ORIGIN = "sync";
/** 一次写多少条（一批一个 IN 查询） */
const BATCH = 200;
/** 一次最多读这么多条（同指标计算的 stored 上限） */
export const SYNC_READ_MAX = 200_000;

const isPii = (p: { pii?: string }) => !!p.pii && p.pii !== "none";

/** 一条来源记录 → 存的值（只有生效的、非个人信息、有值的属性；键按属性定义顺序） */
export function syncedValue(t: Pick<ObjectTypeDef, "properties">, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of t.properties) {
    if (p.retired || isPii(p)) continue;
    const v = row[p.name];
    if (v !== undefined && v !== null && v !== "") out[p.name] = v;
  }
  return out;
}

export type UpsertResult = { written: number; unchanged: number; skipped: number; quota?: true };

/**
 * 写一批同步记录（幂等：同主键覆盖）。at = 这次同步的时刻（syncedAt）。
 * 容量：新增的条数超过剩余额度时只写到上限，返回 quota: true（已有记录的更新不受影响）。
 */
export async function upsertSynced(ws: string, ontologyId: string, t: ObjectTypeDef, rows: Record<string, unknown>[], o: { at: number; source?: string; signal?: AbortSignal }): Promise<UpsertResult> {
  const out: UpsertResult = { written: 0, unchanged: 0, skipped: 0 };
  const items: { id: string; key: string; value: Record<string, unknown>; hash: string }[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const value = syncedValue(t, r);
    const key = keyOf(t, { ...r, ...value });
    if (key === null) {
      out.skipped++;
      continue;
    }
    const id = objectId(ws, t.name, key);
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ id, key, value, hash: valueHash(value) });
  }
  let room: number | null = null;
  for (let i = 0; i < items.length; i += BATCH) {
    // 任务被中止（超时、停机）：不再接着写（下次从同一段重来，写入是幂等的）
    o.signal?.throwIfAborted();
    const batch = items.slice(i, i + BATCH);
    const existing = new Map((await repo(OntoObjects).find({ where: { workspaceId: ws, id: In(batch.map((x) => x.id)) }, select: { id: true, valueHash: true, version: true, deletedAt: true, createdAt: true } })).map((x) => [x.id, x]));
    const fresh = batch.filter((x) => !existing.has(x.id));
    if (fresh.length) {
      if (room === null) room = Math.max(0, (await maxObjects(ws)) - (await repo(OntoObjects).count({ where: { workspaceId: ws } })));
      if (fresh.length > room) out.quota = true;
    }
    let allowNew: number = room ?? 0;
    for (const x of batch) {
      const prev = existing.get(x.id);
      const slots = { ...objectSlots(t, x.value), u1: null, u2: null };
      const sources = JSON.stringify([{ source: o.source ?? "sync", fetchedAt: o.at }]);
      if (prev && prev.valueHash === x.hash && (prev.deletedAt === null || prev.deletedAt === undefined)) {
        out.unchanged++;
        await repo(OntoObjects).update({ id: x.id }, { syncedAt: o.at });
        continue;
      }
      if (!prev) {
        if (allowNew <= 0) continue;
        allowNew--;
        await repo(OntoObjects).insert({
          id: x.id,
          workspaceId: ws,
          ontologyId,
          type: t.name,
          key: x.key,
          value: JSON.stringify(x.value),
          sealed: null,
          valueHash: x.hash,
          origin: SYNC_ORIGIN,
          sources,
          version: 1,
          createdAt: o.at,
          updatedAt: o.at,
          sourceUpdatedAt: null,
          syncedAt: o.at,
          createdBy: "system",
          updatedBy: "system",
          deletedAt: null,
          deletedReason: null,
          expiresAt: null,
          ...slots,
        });
      } else {
        await repo(OntoObjects).update(
          { id: x.id },
          { value: JSON.stringify(x.value), valueHash: x.hash, version: Number(prev.version) + 1, updatedAt: o.at, syncedAt: o.at, sources, deletedAt: null, deletedReason: null, ...slots },
        );
      }
      out.written++;
    }
    if (room !== null) room = allowNew;
  }
  return out;
}

/** 同步数据的查询目标（与团队维护的类型同一个 onto_objects 目标；同步的记录不写唯一槽，唯一属性按 value 里的值查） */
export const syncedTarget = (ws: string, t: ObjectTypeDef) => objectTarget(ws, { ...t, properties: t.properties.map((p) => (p.slot?.startsWith("u") ? { ...p, slot: undefined } : p)) });

/**
 * 读同步的记录（给引擎算，不给模型）：range 给了时按时间属性下推（两边放宽一天）再按 tz 精确筛；where 同 stored 查询的写法。
 * 返回的行带 _oid 等系统字段；个人信息属性本来就没存（读出来是 null）。
 */
export async function readSynced(ws: string, t: ObjectTypeDef, o: { range?: DateRange; tz: string; where?: Record<string, unknown>; max?: number }): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const where: Record<string, unknown> = { ...(o.where ?? {}) };
  const tp = t.timeProperty;
  if (o.range && tp && where[tp] === undefined) {
    const datetime = t.properties.find((p) => p.name === tp)?.type === "datetime";
    where[tp] = { gte: addDays(o.range.from, -1), lte: datetime ? `${addDays(o.range.to, 1)}T23:59:59.999Z` : addDays(o.range.to, 1) };
  }
  const max = o.max ?? SYNC_READ_MAX;
  const rows: Record<string, unknown>[] = [];
  let truncated = false;
  for await (const r of scanRaw(syncedTarget(ws, t), { where }, max + 1)) {
    if (o.range && tp) {
      const day = localDate((r as Record<string, unknown>)[tp], o.tz);
      if (!day || !inRange(day, o.range)) continue;
    }
    if (rows.length >= max) {
      truncated = true;
      break;
    }
    rows.push(r as Record<string, unknown>);
  }
  return { rows, truncated };
}

export async function countSynced(ws: string, type: string): Promise<number> {
  return repo(OntoObjects).count({ where: { workspaceId: ws, type, origin: SYNC_ORIGIN } });
}

/** 删掉一个类型的全部同步数据（停止同步时；直接删，不进回收站——来源里还有） */
export async function deleteSynced(ws: string, type: string): Promise<number> {
  const r = await repo(OntoObjects).delete({ workspaceId: ws, type, origin: SYNC_ORIGIN });
  return r.affected ?? 0;
}
