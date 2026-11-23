/**
 * 官方模块的修订记录（module_revisions，设计 §5、§6.2）：每笔改动（AI 的 module_edit / module_undo、编辑器的自动保存）一行，每个资产留最近 50 条。
 *
 * 一行的快照（存在对象存储里，表里是 snapshotSha）是**这笔改动之前**的整份草稿（adapter.snapshot），rev 是这笔改动之后的修订号——撤回某一笔 = 把草稿换回它的 snapshot，
 * 前提是现在的修订号还等于它的 rev（之后没人再改过）。编辑器的手动保存记 source = "user"，同样存改之前的草稿。
 * 修订标签写来源与依据（例如「区块数据建议：…（依据：…）」），origin 记它来自哪条建议（采用与撤回同一个）。
 */
import { In, LessThan, MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { ModuleRevisions, type ModuleRevisionRow } from "../db/entities.ts";
import { now, type Context } from "../store";
import { getBlobText, putBlob } from "../blobs/store.ts";

export const REVISIONS_KEPT = 50;
/** 撤回那一笔的标签前缀（「撤回：加一题」）：撤回过的不再撤回 */
export const UNDO_LABEL_PREFIX = "撤回：";

export type RevisionInput = {
  assetId: string;
  rev: number;
  label: string;
  source: "user" | "ai";
  snapshot: string;
  sessionId?: string | null;
  /** 回到第 N 笔之前写出的这一笔（撤回 / 重做） */
  restoredFrom?: number | null;
  /** 从哪条建议来的（区块数据建议：采用那一笔与撤回它的那一笔记同一个，shared/landing-pages/block-suggestions.ts suggestionOrigin） */
  origin?: string | null;
};

export async function recordRevision(ctx: Context, r: RevisionInput): Promise<void> {
  // 快照（整份草稿）存对象存储，表里只留 sha 与大小
  const snap = await putBlob(ctx.workspaceId, r.snapshot);
  await repo(ModuleRevisions).insert({
    assetId: r.assetId,
    rev: r.rev,
    workspaceId: ctx.workspaceId,
    label: r.label.slice(0, 200),
    source: r.source,
    snapshotSha: snap.sha,
    snapshotSize: snap.size,
    sessionId: r.sessionId ?? null,
    createdAt: now(),
    ...(r.restoredFrom ? { restoredFrom: r.restoredFrom } : {}),
    ...(r.origin ? { origin: r.origin.slice(0, 160) } : {}),
  });
  // 只留最近 REVISIONS_KEPT 条：第 50 新那条之前的删掉
  const keep = await repo(ModuleRevisions).find({ where: { workspaceId: ctx.workspaceId, assetId: r.assetId }, select: { rev: true }, order: { rev: "DESC" }, skip: REVISIONS_KEPT - 1, take: 1 });
  if (keep.length) await repo(ModuleRevisions).delete({ workspaceId: ctx.workspaceId, assetId: r.assetId, rev: LessThan(keep[0].rev) });
}

/** 这个会话对这份资产最近一笔 AI 修订（含撤回那一笔）；没有时 null */
export async function lastAiRevision(assetId: string, sessionId: string): Promise<ModuleRevisionRow | null> {
  return repo(ModuleRevisions).findOne({ where: { assetId, sessionId, source: "ai" }, order: { rev: "DESC" } });
}

/** 某个修订号之后的修订（按修订号升序） */
export async function revisionsAfter(workspaceId: string, assetId: string, rev: number): Promise<ModuleRevisionRow[]> {
  return repo(ModuleRevisions).find({ where: { workspaceId, assetId, rev: MoreThan(rev) }, order: { rev: "ASC" } });
}

/** 一条修订的快照正文（对象存储里，按 sha 有缓存） */
export const revisionSnapshot = (r: Pick<ModuleRevisionRow, "workspaceId" | "snapshotSha">): Promise<string> => getBlobText(r.workspaceId, r.snapshotSha);

/** 某份资产上记着这些来源的修订（按修订号升序）：建议卡按它判断每条建议「已采用 / 已撤回」 */
export async function revisionsByOrigin(workspaceId: string, assetId: string, origins: string[]): Promise<ModuleRevisionRow[]> {
  if (!origins.length) return [];
  return repo(ModuleRevisions).find({ where: { workspaceId, assetId, origin: In(origins) }, order: { rev: "ASC" } });
}

export const isUndoRevision = (r: Pick<ModuleRevisionRow, "label">) => r.label.startsWith(UNDO_LABEL_PREFIX);
