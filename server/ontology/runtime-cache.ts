/**
 * 已发布定义的缓存（计划 M1-4）：按 (工作空间, 本体, v) 缓存 onto_versions 里的定义。已发布版本不可变，所以不用失效；
 * 最近用过的留下（LRU，最多 RUNTIME_CACHE_MAX 个）。运行时（M1-6 loadRuntime）、Agent 摘要（M1-7）读已发布定义都走这里。
 */
import { repo } from "../db/data-source.ts";
import { AssetOntologies, Assets, OntoVersions } from "../db/entities.ts";
import type { OntologyDef } from "../../shared/ontology/types.ts";
import { parseStoredDef } from "../../shared/ontology/upgrade.ts";
import { parseStoredCandidateEn, type StoredCandidateEn } from "./candidate-en.ts";

export const RUNTIME_CACHE_MAX = 64;

/** candidateEn：这一版场景的候选英文写法（发布后在后台生成，server/ontology/candidate-en.ts；还没有是 null） */
export type PublishedVersion = { ontologyId: string; v: number; def: OntologyDef; definitionHash: string; publishedAt: number; candidateEn: StoredCandidateEn | null };

const cache = new Map<string, PublishedVersion>();
const keyOf = (workspaceId: string, ontologyId: string, v: number) => `${workspaceId}\n${ontologyId}\n${v}`;

/** 某个已发布版本（没有就是 null） */
export async function publishedVersion(workspaceId: string, ontologyId: string, v: number): Promise<PublishedVersion | null> {
  const k = keyOf(workspaceId, ontologyId, v);
  const hit = cache.get(k);
  if (hit) {
    cache.delete(k);
    cache.set(k, hit);
    return hit;
  }
  const row = await repo(OntoVersions).findOne({ where: { workspaceId, ontologyId, v } });
  if (!row) return null;
  const entry: PublishedVersion = { ontologyId, v, def: parseStoredDef(row.definition), definitionHash: row.definitionHash, publishedAt: Number(row.publishedAt), candidateEn: parseStoredCandidateEn(row.candidateEn) };
  cache.set(k, entry);
  while (cache.size > RUNTIME_CACHE_MAX) cache.delete(cache.keys().next().value!);
  return entry;
}

/** 本体当前的已发布版本（从没发布过、或已删除是 null）。只读版本号这一列，定义走缓存 */
export async function currentPublished(workspaceId: string, ontologyId: string): Promise<PublishedVersion | null> {
  const a = await repo(Assets).findOne({ where: { id: ontologyId, workspaceId, kind: "ontology" }, select: { id: true, locatorId: true, deletedAt: true } });
  if (!a?.locatorId || a.deletedAt) return null;
  const d = await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, v: true } });
  const v = Number(d?.v) || 0;
  return v > 0 ? publishedVersion(workspaceId, ontologyId, v) : null;
}

/** 候选英文写法生成好了：更新缓存里的那一版（定义不变） */
export function setCachedCandidateEn(workspaceId: string, ontologyId: string, v: number, en: StoredCandidateEn): void {
  const hit = cache.get(keyOf(workspaceId, ontologyId, v));
  if (hit) hit.candidateEn = en;
}

/** 测试用 */
export function clearRuntimeCache(): void {
  cache.clear();
}
export const runtimeCacheSize = () => cache.size;
