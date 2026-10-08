/**
 * Agent 发布前检查（前后端共用，源文案；显示时再翻译）。草稿 → 已发布会让别人能用它开始会话，
 * 所以发布是明确的操作（页头「发布」+ 确认），缺项时列出来、不能发布（docs/copy-style.md 第 1 节第 14 条）。
 */
import { msg } from "./i18n/index.ts";

export const PUBLISH_MISSING = {
  name: msg("名称为空"),
  prompt: msg("系统提示词为空"),
  model: msg("还没选模型：在「模型与运行」里选一个模型连接"),
  modelDeleted: msg("所选的模型连接已被删除：在「模型与运行」里重新选择"),
} as const;

export function publishMissing(name: string, data: { prompt?: string; providerId?: string } | undefined, providerIds: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (!name.trim()) out.push(PUBLISH_MISSING.name);
  if (!String(data?.prompt ?? "").trim()) out.push(PUBLISH_MISSING.prompt);
  const p = data?.providerId || "demo";
  if (p === "demo") out.push(PUBLISH_MISSING.model);
  else if (!providerIds.has(p)) out.push(PUBLISH_MISSING.modelDeleted);
  return out;
}
