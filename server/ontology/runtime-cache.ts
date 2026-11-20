/**
 * 已发布定义的缓存（计划 M1-4）：按 (工作空间, 本体, v) 缓存 onto_versions 里的定义。已发布版本不可变，所以不用失效；
 * 最近用过的留下（LRU，最多 RUNTIME_CACHE_MAX 个）。运行时（M1-6 loadRuntime）、Agent 摘要（M1-7）读已发布定义都走这里。
 */
import { getBlobText } from "../blobs/store.ts";
import { repo } from "../db/data-source.ts";
import { AssetOntologies, Assets, OntoVersions } from "../db/entities.ts";
import type { OntologyDef } from "../../shared/ontology/types.ts";
import type { OntologyLabels } from "../../shared/ontology/name-labels.ts";
import { parseStoredDef } from "../../shared/ontology/upgrade.ts";

export const RUNTIME_CACHE_MAX = 64;

/** labels：这一版的多语言叫法（发布后在后台生成，server/ontology/name-labels.ts；还没有是 null） */
export type PublishedVersion = { ontologyId: string; v: number; def: OntologyDef; definitionHash: string; publishedAt: number; labels: OntologyLabels | null };

const parseLabels = (s: string | null | undefined): OntologyLabels | null => {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as OntologyLabels;
    return v && typeof v === "object" && v.items ? v : null;
  } catch {
    return null;
  }
};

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
  // 定义在对象存储里（迁移 1758000080900）：按 sha 读，进程内两层缓存（这里按版本、对象存储层按 sha）
  const entry: PublishedVersion = { ontologyId, v, def: parseStoredDef(await getBlobText(workspaceId, row.definitionSha)), definitionHash: row.definitionHash, publishedAt: Number(row.publishedAt), labels: parseLabels(row.labels) };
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

/** 叫法生成好了：更新缓存里的那一版（定义不变，只补叫法） */
export function setCachedLabels(workspaceId: string, ontologyId: string, v: number, labels: OntologyLabels): void {
  const hit = cache.get(keyOf(workspaceId, ontologyId, v));
  if (hit) hit.labels = labels;
}

/** 测试用 */
export function clearRuntimeCache(): void {
  cache.clear();
}
export const runtimeCacheSize = () => cache.size;
