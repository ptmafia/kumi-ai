// 目录闭包表的维护（docs/superpowers/specs/2026-10-07-asset-governance-design.md §1）。
// 每个资产到自己（depth 0）与每一级上级目录各一行：权限继承、子树查询、防成环都靠它，不再逐级向上查。
// 所有改 parentId 的地方都必须经过 moveSubtree()，否则闭包表与 parentId 不一致。调用方负责外层事务。
import { In, IsNull } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { AssetPaths, Assets, Workspaces } from "../db/entities.ts";
import { fail } from "../store";

const CHUNK = 500;
const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

/**
 * 目录结构锁：同一工作空间里改目录结构的操作（在目录里新建、移动、回收、恢复、彻底删除）串行执行，锁工作空间行，
 * 事务结束时释放。sqlite 本身串行写，不需要。必须在事务里调用。
 */
export async function lockTree(workspaceId: string): Promise<void> {
  if (getDataSource().options.type !== "better-sqlite3")
    await repo(Workspaces).createQueryBuilder("w").setLock("pessimistic_write").where("w.id = :id", { id: workspaceId }).getOne();
}

/** 新资产：自身一行 + 父目录的每个祖先（含父目录自身）各一行 */
export async function insertPaths(id: string, parentId: string | null): Promise<void> {
  const rows = [{ ancestorId: id, assetId: id, depth: 0 }];
  if (parentId) {
    const up = await repo(AssetPaths).find({ where: { assetId: parentId }, select: { ancestorId: true, depth: true } });
    for (const a of up) rows.push({ ancestorId: a.ancestorId, assetId: id, depth: a.depth + 1 });
  }
  for (const c of chunks(rows)) await repo(AssetPaths).insert(c);
}

/** 这个资产及它下面的全部内容（含自身），按深度从浅到深 */
export async function subtree(id: string): Promise<{ assetId: string; depth: number }[]> {
  const rows = await repo(AssetPaths).find({ where: { ancestorId: id }, select: { assetId: true, depth: true }, order: { depth: "ASC" } });
  return rows.map((r) => ({ assetId: r.assetId, depth: r.depth }));
}

/** folderId 是不是 of 自身或在 of 下面 */
export async function isWithin(folderId: string, of: string): Promise<boolean> {
  return repo(AssetPaths).existsBy({ ancestorId: of, assetId: folderId });
}

/**
 * 移动（含移回根目录）：子树与旧祖先之间的行删掉，子树与新祖先的笛卡尔积补上，最后改 parentId。
 * 同一工作空间的移动串行执行（锁工作空间行）：并发的「A 移进 B」「B 移进 A」不会各自通过成环检查后造出环。
 */
export async function moveSubtree(workspaceId: string, id: string, newParentId: string | null): Promise<void> {
  await lockTree(workspaceId);
  // 锁内复查目标目录还在（锁外检查之后可能被并发移进回收站：内容落进去会随目录被保留期清理）
  if (newParentId && !(await repo(Assets).findOne({ where: { id: newParentId, workspaceId, kind: "folder", deletedAt: IsNull() }, select: { id: true } }))) fail(404, "目标目录不存在或已删除");
  if (newParentId && (await isWithin(newParentId, id))) fail(400, "不能把目录移到它自己里面");
  const nodes = await subtree(id);
  const nodeIds = nodes.map((n) => n.assetId);
  const oldAncestors = (await repo(AssetPaths).find({ where: { assetId: id }, select: { ancestorId: true, depth: true } })).filter((r) => r.depth > 0).map((r) => r.ancestorId);
  for (const anc of chunks(oldAncestors)) for (const n of chunks(nodeIds)) await repo(AssetPaths).delete({ ancestorId: In(anc), assetId: In(n) });
  if (newParentId) {
    const up = await repo(AssetPaths).find({ where: { assetId: newParentId }, select: { ancestorId: true, depth: true } });
    const rows = up.flatMap((a) => nodes.map((n) => ({ ancestorId: a.ancestorId, assetId: n.assetId, depth: a.depth + 1 + n.depth })));
    for (const c of chunks(rows)) await repo(AssetPaths).insert(c);
  }
  await repo(Assets).update({ id, workspaceId }, { parentId: newParentId });
}

/** 彻底删除的资产：它们作为祖先、作为后代的行都删掉 */
export async function deletePaths(ids: string[]): Promise<void> {
  for (const c of chunks(ids)) {
    await repo(AssetPaths).delete({ assetId: In(c) });
    await repo(AssetPaths).delete({ ancestorId: In(c) });
  }
}
