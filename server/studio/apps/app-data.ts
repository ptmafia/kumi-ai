// 应用自己的键值数据（spec 2026-10-06 §2.3）：按 (appRef, 安装空间, 用户) 隔离，userId 为空串表示空间共享。
// 值是 JSON；单值 ≤ 256 KB，每个 (appRef, 空间) 总量 ≤ APP_DATA_MAX_BYTES（默认 20 MB）。
import { repo } from "../../db/data-source.ts";
import { AppData } from "../../db/entities.ts";
import { fail, now } from "../../store";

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
  const rows = await repo(AppData).find({ where: { appRef: w.appRef, workspaceId: w.workspaceId }, select: { appRef: true, workspaceId: true, userId: true, key: true, size: true } });
  const used = rows.reduce((n, r) => n + (r.userId === w.userId && r.key === key ? 0 : r.size), 0);
  if (used + size > limit) fail(413, `应用数据总量超过上限（${Math.round(limit / 1024 / 1024) || 1} MB）`);
  const existing = rows.some((r) => r.userId === w.userId && r.key === key);
  if (existing) await repo(AppData).update({ ...w, key }, { value: text, size, updatedAt: now() });
  else await repo(AppData).insert({ ...w, key, value: text, size, updatedAt: now() });
}

export async function dataList(w: Where, prefix = ""): Promise<{ key: string; size: number }[]> {
  const rows = await repo(AppData).find({ where: w, select: { appRef: true, workspaceId: true, userId: true, key: true, size: true }, order: { key: "ASC" } });
  return rows.filter((r) => r.key.startsWith(prefix)).map((r) => ({ key: r.key, size: r.size }));
}

export async function dataDelete(w: Where, key: string): Promise<void> {
  checkKey(key);
  await repo(AppData).delete({ ...w, key });
}
