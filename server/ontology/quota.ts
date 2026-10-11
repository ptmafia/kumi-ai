// 本体对象的配额（设计 §1.7.4；计划 M1-5）：按工作空间计，所有类型共享 onto_objects / onto_links。
// 软删的行在被保留期任务彻底删除前仍占配额。默认值上线定价时再按套餐定（docs/LAUNCH-CHECKLIST.md）。
import { ApiError } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { repo } from "../db/data-source.ts";
import { OntoLinks, OntoObjects } from "../db/entities.ts";

export const maxObjects = () => Math.max(1, Number(process.env.ONTOLOGY_MAX_OBJECTS) || 2_000_000);
export const maxLinks = () => Math.max(1, Number(process.env.ONTOLOGY_MAX_LINKS) || 4_000_000);
/** 单个对象 value（JSON）的上限 */
export const VALUE_MAX_BYTES = 16 * 1024;

/** value → JSON 文本；超过 16 KB → 413 value_too_large */
export function valueText(value: Record<string, unknown>): string {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > VALUE_MAX_BYTES) throw new ApiError(413, msg("一个对象的数据不能超过 {kb} KB"), { params: { kb: VALUE_MAX_BYTES / 1024 }, code: "value_too_large" });
  return text;
}

export async function checkObjectQuota(workspaceId: string, add = 1): Promise<void> {
  const n = await repo(OntoObjects).count({ where: { workspaceId } });
  if (n + add > maxObjects()) throw new ApiError(413, msg("本体对象数达到上限（{max} 个）"), { params: { max: maxObjects() }, code: "quota_exceeded" });
}

export async function checkLinkQuota(workspaceId: string, add = 1): Promise<void> {
  const n = await repo(OntoLinks).count({ where: { workspaceId } });
  if (n + add > maxLinks()) throw new ApiError(413, msg("本体关系数达到上限（{max} 条）"), { params: { max: maxLinks() }, code: "quota_exceeded" });
}
