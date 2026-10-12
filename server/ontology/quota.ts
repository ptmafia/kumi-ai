// 本体对象的配额（设计 §1.7.4；计划 M1-5）：按工作空间计，所有类型共享 onto_objects / onto_links。
// 软删的行在被保留期任务彻底删除前仍占配额。
// 按套餐（计费 B4，设计 5.3）：上限 = 套餐的 ontologyMaxObjects / ontologyMaxLinks 与环境变量取小。环境变量是「内部」套餐的值与全局上限：
// 上限来自套餐时到了 402 plan_required（升级对话框），来自环境变量时照旧 413 quota_exceeded。
import { ApiError } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { repo } from "../db/data-source.ts";
import { OntoLinks, OntoObjects } from "../db/entities.ts";
import { planLimitError, quotaOf } from "../billing/limits.ts";

/** 环境变量的上限（内部套餐的值、全局上限） */
const envMaxObjects = () => Math.max(1, Number(process.env.ONTOLOGY_MAX_OBJECTS) || 2_000_000);
const envMaxLinks = () => Math.max(1, Number(process.env.ONTOLOGY_MAX_LINKS) || 4_000_000);
/** 这个工作空间的本体对象上限（按套餐） */
export const maxObjects = async (workspaceId: string) => (await quotaOf(workspaceId, "ontologyMaxObjects", envMaxObjects())).limit;
/** 这个工作空间的本体关系上限（按套餐） */
export const maxLinks = async (workspaceId: string) => (await quotaOf(workspaceId, "ontologyMaxLinks", envMaxLinks())).limit;
/** 单个对象 value（JSON）的上限 */
export const VALUE_MAX_BYTES = 16 * 1024;

/** value → JSON 文本；超过 16 KB → 413 value_too_large */
export function valueText(value: Record<string, unknown>): string {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > VALUE_MAX_BYTES) throw new ApiError(413, msg("一个对象的数据不能超过 {kb} KB"), { params: { kb: VALUE_MAX_BYTES / 1024 }, code: "value_too_large" });
  return text;
}

export async function checkObjectQuota(workspaceId: string, add = 1): Promise<void> {
  const q = await quotaOf(workspaceId, "ontologyMaxObjects", envMaxObjects());
  const n = await repo(OntoObjects).count({ where: { workspaceId } });
  if (n + add <= q.limit) return;
  if (q.fromPlan) throw await planLimitError(workspaceId, "ontologyMaxObjects", { limit: q.limit, used: n });
  throw new ApiError(413, msg("本体对象数达到上限（{max} 个）"), { params: { max: q.limit }, code: "quota_exceeded" });
}

export async function checkLinkQuota(workspaceId: string, add = 1): Promise<void> {
  const q = await quotaOf(workspaceId, "ontologyMaxLinks", envMaxLinks());
  const n = await repo(OntoLinks).count({ where: { workspaceId } });
  if (n + add <= q.limit) return;
  if (q.fromPlan) throw await planLimitError(workspaceId, "ontologyMaxLinks", { limit: q.limit, used: n });
  throw new ApiError(413, msg("本体关系数达到上限（{max} 条）"), { params: { max: q.limit }, code: "quota_exceeded" });
}
