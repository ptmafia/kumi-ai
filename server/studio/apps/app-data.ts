// 应用自己的键值数据（spec 2026-10-06 §2.3）：按 (appRef, 安装空间, 用户) 隔离，userId 为空串表示空间共享。
// 值是 JSON；单值 ≤ 256 KB，每个 (appRef, 空间) 总量 ≤ APP_DATA_MAX_BYTES（默认 20 MB）。
import { isSerializationFailure, isUniqueViolation, repo } from "../../db/data-source.ts";
import { AppData } from "../../db/entities.ts";
import { fail, now, transaction } from "../../store";

const VALUE_MAX = 256 * 1024;
const totalMax = () => Math.max(1024, Number(process.env.APP_DATA_MAX_BYTES) || 20 * 1024 * 1024);
export const APP_DATA_KEY_MAX = 200;

type Where = { appRef: string; workspaceId: string; userId: string };

function checkKey(key: string) {
  if (typeof key !== "string" || !key || key.length > APP_DATA_KEY_MAX) fail(400, `key 要是 1–${APP_DATA_KEY_MAX} 个字符`);
}

export async function dataGet(w: Where, key: string): Promise<unknown> {
  checkKey(key);
  const row = await repo(AppData).findOneBy({ ...w, key });
  return row ? JSON.parse(row.value) : null;
}

export async function dataSet(w: Where, key: string, value: unknown): Promise<void> {
  checkKey(key);
  if (value === undefined) fail(400, "value 不能为空；删除请用 delete");
  const text = JSON.stringify(value);
  const size = Buffer.byteLength(text);
  const limit = totalMax();
  if (size > Math.min(VALUE_MAX, limit)) fail(413, `单个值不能超过 ${Math.round(Math.min(VALUE_MAX, limit) / 1024)} KB`);
  // 配额用 SUM 在库里算（不把全部行读进来）；整段放进事务：sqlite 下串行，pg/mysql 下并发最多超出「并发数 × 单值上限」。
  // 同一个 key 并发首写会撞主键：pg 的事务里一条语句失败整个事务就作废，所以撞了就整段重来（再来一次走更新）。
  const write = () =>
    transaction(async () => {
      const row = await repo(AppData)
        .createQueryBuilder("d")
        .select("COALESCE(SUM(d.size), 0)", "total")
        .where("d.appRef = :appRef AND d.workspaceId = :ws AND NOT (d.userId = :uid AND d.key = :key)", { appRef: w.appRef, ws: w.workspaceId, uid: w.userId, key })
        .getRawOne<{ total: string | number }>();
      if (Number(row?.total ?? 0) + size > limit) fail(413, `应用数据总量超过上限（${Math.round(limit / 1024 / 1024) || 1} MB）`);
      const updated = await repo(AppData).update({ ...w, key }, { value: text, size, updatedAt: now() });
      if (!updated.affected) await repo(AppData).insert({ ...w, key, value: text, size, updatedAt: now() });
    });
  // mysql 下并发首写还会因间隙锁死锁（实测 ER_LOCK_DEADLOCK），pg 可能序列化失败：都按数据库的建议重试事务
  for (let attempt = 0; ; attempt++) {
    try {
      return await write();
    } catch (e) {
      if (attempt >= 4 || !(isUniqueViolation(e) || isSerializationFailure(e))) throw e;
      await new Promise((r) => setTimeout(r, 10 * 2 ** attempt + Math.random() * 10));
    }
  }
}

export async function dataList(w: Where, prefix = ""): Promise<{ key: string; size: number }[]> {
  const rows = await repo(AppData).find({ where: w, select: { appRef: true, workspaceId: true, userId: true, key: true, size: true }, order: { key: "ASC" } });
  return rows.filter((r) => r.key.startsWith(prefix)).map((r) => ({ key: r.key, size: r.size }));
}

export async function dataDelete(w: Where, key: string): Promise<void> {
  checkKey(key);
  await repo(AppData).delete({ ...w, key });
}
