// 应用自己的数据（spec 2026-10-06 §2.3；资产模型 2026-10-07：应用的持久化存储 = 一张「数据表」资产）。
// 每个 (应用, 工作空间, 用户) 一张表：个人数据表归这个用户、默认私有；userId 为空串是空间共享表，全体成员可编辑。
// 表在第一次写入时建成资产（出现在资产库里，可以分享、删除）；行在 table_rows。
// 值是 JSON；单值 ≤ 256 KB，每个 (应用, 空间) 所有表合计 ≤ APP_DATA_MAX_BYTES（默认 20 MB）。
import { In } from "typeorm";
import { isSerializationFailure, isUniqueViolation, repo } from "../../db/data-source.ts";
import { Assets, AssetTables, TableRows } from "../../db/entities.ts";
import { fail, now, transaction, type Context } from "../../store";
import { createAsset, workspaceOwner } from "../../assets/repo";
import { deletePaths } from "../../assets/paths";

const VALUE_MAX = 256 * 1024;
const totalMax = () => Math.max(1024, Number(process.env.APP_DATA_MAX_BYTES) || 20 * 1024 * 1024);
export const APP_DATA_KEY_MAX = 200;

/** 一张表的定位：应用、空间、用户（空串 = 共享表）；ctx 与应用名用于第一次写入时建表资产 */
export type Where = { appRef: string; workspaceId: string; userId: string; ctx?: Context; appName?: string };

function checkKey(key: string) {
  if (typeof key !== "string" || !key || key.length > APP_DATA_KEY_MAX) fail(400, "key 要是 1–{max} 个字符", { max: APP_DATA_KEY_MAX });
}

/** 这张表的明细 id（table_rows.tableId）；还没有就是 null */
async function tableIdOf(w: Where): Promise<string | null> {
  const t = await repo(AssetTables).findOne({ where: { workspaceId: w.workspaceId, appRef: w.appRef, userId: w.userId }, select: { id: true } });
  return t?.id ?? null;
}

/** 取表，没有就建（建成资产：个人表归这个用户、私有；共享表全体成员可编辑） */
async function ensureTable(w: Where): Promise<string> {
  const existing = await tableIdOf(w);
  if (existing) return existing;
  if (!w.ctx) fail(500, "应用数据暂时不可用，请稍后重试");
  const shared = w.userId === "";
  try {
    const a = await createAsset(
      { ...w.ctx!, system: true },
      "table",
      `${w.appName || "应用"} · ${shared ? "共享数据" : "我的数据"}`,
      { appRef: w.appRef, scope: shared ? "shared" : "user", userId: w.userId },
      // 共享表归工作空间所有者（不是第一个写入的成员——否则那个人能删掉、私有化所有人的共享数据）
      { ownerId: shared ? await workspaceOwner(w.workspaceId) : w.userId },
    );
    return a.locatorId!;
  } catch (e) {
    // 并发首写：唯一约束 (workspaceId, appRef, userId) 让后到的失败，读回先建好的那张
    if (isUniqueViolation(e)) {
      const again = await tableIdOf(w);
      if (again) return again;
    }
    throw e;
  }
}

/** 这个应用在本空间所有数据表的明细 id（配额按应用 + 空间合计） */
async function appTableIds(w: Where): Promise<string[]> {
  const rows = await repo(AssetTables).find({ where: { workspaceId: w.workspaceId, appRef: w.appRef }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** 数据表资产的冗余字段：行数与大小 */
async function refreshTableSummary(tableId: string) {
  const agg = await repo(TableRows).createQueryBuilder("r").select("COUNT(*)", "n").addSelect("COALESCE(SUM(r.size), 0)", "bytes").where("r.tableId = :t", { t: tableId }).getRawOne<{ n: string | number; bytes: string | number }>();
  const asset = await repo(Assets).findOne({ where: { locatorId: tableId, kind: "table" }, select: { id: true, summary: true } });
  if (!asset) return;
  let summary: Record<string, unknown> = {};
  try {
    summary = JSON.parse(asset.summary || "{}");
  } catch {
    /* 坏数据当空 */
  }
  await repo(Assets).update({ id: asset.id }, { summary: JSON.stringify({ ...summary, rows: Number(agg?.n ?? 0) }), size: Number(agg?.bytes ?? 0), updatedAt: now() });
}

export async function dataGet(w: Where, key: string): Promise<unknown> {
  checkKey(key);
  const t = await tableIdOf(w);
  if (!t) return null;
  const row = await repo(TableRows).findOneBy({ tableId: t, key });
  return row ? JSON.parse(row.value) : null;
}

export async function dataSet(w: Where, key: string, value: unknown): Promise<void> {
  checkKey(key);
  if (value === undefined) fail(400, "value 不能为空；删除请用 delete");
  const text = JSON.stringify(value);
  const size = Buffer.byteLength(text);
  const limit = totalMax();
  if (size > Math.min(VALUE_MAX, limit)) fail(413, "单个值不能超过 {kb} KB", { kb: Math.round(Math.min(VALUE_MAX, limit) / 1024) });
  const tableId = await ensureTable(w);
  // 配额用 SUM 在库里算（不把全部行读进来）；整段放进事务：sqlite 下串行，pg/mysql 下并发最多超出「并发数 × 单值上限」。
  // 同一个 key 并发首写会撞主键：pg 的事务里一条语句失败整个事务就作废，所以撞了就整段重来（再来一次走更新）。
  const write = () =>
    transaction(async () => {
      const ids = await appTableIds(w);
      const row = await repo(TableRows)
        .createQueryBuilder("d")
        .select("COALESCE(SUM(d.size), 0)", "total")
        .where("d.tableId IN (:...ids) AND NOT (d.tableId = :t AND d.key = :key)", { ids, t: tableId, key })
        .getRawOne<{ total: string | number }>();
      if (Number(row?.total ?? 0) + size > limit) fail(413, "应用数据总量超过上限（{mb} MB）", { mb: Math.round(limit / 1024 / 1024) || 1 });
      const updated = await repo(TableRows).update({ tableId, key }, { value: text, size, updatedAt: now() });
      if (!updated.affected) await repo(TableRows).insert({ tableId, key, value: text, size, updatedAt: now() });
    });
  // mysql 下并发首写还会因间隙锁死锁（实测 ER_LOCK_DEADLOCK），pg 可能序列化失败：都按数据库的建议重试事务
  for (let attempt = 0; ; attempt++) {
    try {
      await write();
      break;
    } catch (e) {
      if (attempt >= 4 || !(isUniqueViolation(e) || isSerializationFailure(e))) throw e;
      await new Promise((r) => setTimeout(r, 10 * 2 ** attempt + Math.random() * 10));
    }
  }
  await refreshTableSummary(tableId).catch(() => undefined);
}

export async function dataList(w: Where, prefix = ""): Promise<{ key: string; size: number }[]> {
  const t = await tableIdOf(w);
  if (!t) return [];
  const rows = await repo(TableRows).find({ where: { tableId: t }, select: { tableId: true, key: true, size: true }, order: { key: "ASC" } });
  return rows.filter((r) => r.key.startsWith(prefix)).map((r) => ({ key: r.key, size: r.size }));
}

export async function dataDelete(w: Where, key: string): Promise<void> {
  checkKey(key);
  const t = await tableIdOf(w);
  if (!t) return;
  await repo(TableRows).delete({ tableId: t, key });
  await refreshTableSummary(t).catch(() => undefined);
}

/** 一张数据表的行（资产库里查看用；调用方先检查过资产权限） */
export async function tableRows(tableId: string, o: { offset?: number; limit?: number } = {}) {
  const rows = await repo(TableRows).find({ where: { tableId }, order: { key: "ASC" }, skip: o.offset ?? 0, take: Math.min(o.limit ?? 100, 500) });
  return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value), size: r.size, updatedAt: r.updatedAt }));
}

/** 删除应用时清掉它在本空间的全部数据表（行 + 资产） */
export async function dropAppTables(workspaceId: string, appRef: string): Promise<void> {
  const tables = await repo(AssetTables).find({ where: { workspaceId, appRef }, select: { id: true } });
  if (!tables.length) return;
  const ids = tables.map((t) => t.id);
  await repo(TableRows).delete({ tableId: In(ids) });
  const assetIds = (await repo(Assets).find({ where: { workspaceId, kind: "table", locatorId: In(ids) }, select: { id: true } })).map((a) => a.id);
  await repo(Assets).delete({ workspaceId, kind: "table", locatorId: In(ids) });
  await deletePaths(assetIds);
  await repo(AssetTables).delete({ id: In(ids) });
}
