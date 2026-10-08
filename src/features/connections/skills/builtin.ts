/**
 * 平台内置技能在界面上的样子（走查 K-21）。纯函数，node 测试直接加载。
 * - 显示名与说明按界面语言（源文案在这里，en / ja 在字典里）；SKILL.md 的 name / description 是给模型看的，
 *   中文、带工具名，不拿来给人看。标识（skill-creator…）只在技能详情里出现。
 * - 内置技能由 Agent 的开关提供（「允许创建技能」「允许创建系统集成」、沙箱工具 + 应用发布），不在技能勾选列表里；
 *   已经勾上的（老配置）仍列出来，好取消。
 * 判断与服务端 server/engine/builtin-skills.ts 的 isBuiltinSkill 一致：名字是内置的，且 frontmatter.metadata.builtin = "true"
 * （用户自己上传的同名技能不算）。
 */
import type { Resource } from "../../../../shared/types";
import { msg } from "../../../../shared/i18n/index.ts";
import { t } from "@/lib/i18n";

export const BUILTIN_SKILL_TEXT: Record<string, { name: string; description: string }> = {
  "skill-creator": {
    name: msg("技能构建"),
    description: msg("把一套做法整理成技能包（说明、脚本、参考资料），保存到工作空间。Agent 打开「允许创建技能」后自动带上。"),
  },
  "app-creator": {
    name: msg("应用构建"),
    description: msg("在沙箱里开发并发布 Kumi 应用。Agent 打开「沙箱工具」、且工作空间配好执行服务与应用发布后自动带上。"),
  },
  "integration-creator": {
    name: msg("集成构建"),
    description: msg("查平台文档，起草接入外部平台的系统集成。Agent 打开「允许创建系统集成」后自动带上。"),
  },
  // 交互卡片的五个内置技能：Agent 的「交互卡片」开着（默认）时自动带上
  "kumi-cards": { name: msg("交互卡片"), description: msg("什么时候用哪种卡片、卡片里的数字怎么引用、什么时候用表单向你提问。") },
  "marketing-dashboard": { name: msg("营销看板"), description: msg("投放复盘、渠道分析、周报日报怎么组织：指标、趋势、明细与异常。") },
  "channel-preview": { name: msg("渠道预览"), description: msg("在 Meta、Google Ads、邮件上发布前怎么预览、怎么让你确认，各渠道的字数与审核规则。") },
  "creative-review": { name: msg("创意评审"), description: msg("多版文案怎么让你挑、什么时候请同事评审、评审意见回来后怎么改。") },
  "campaign-brief": { name: msg("活动 brief"), description: msg("信息不全时用一张表单问齐目标、预算、时间、人群和渠道，再写 brief。") },
};

type SkillLike = Pick<Resource, "name" | "data">;

export const isBuiltinSkill = (s: SkillLike | undefined): boolean =>
  !!s && s.name in BUILTIN_SKILL_TEXT && (s.data as { frontmatter?: { metadata?: { builtin?: string } } })?.frontmatter?.metadata?.builtin === "true";

export const skillDisplayName = (s: SkillLike): string => (isBuiltinSkill(s) ? t(BUILTIN_SKILL_TEXT[s.name].name) : s.name);
export const skillDescription = (s: SkillLike): string =>
  isBuiltinSkill(s) ? t(BUILTIN_SKILL_TEXT[s.name].description) : String((s.data as { description?: string })?.description ?? "");
/** 斜杠菜单里服务端给的内置技能（只有名字和 SKILL.md 的原文说明）：按名字换成本地化说明 */
export const builtinCommandDescription = (name: string, fallback: string): string => (BUILTIN_SKILL_TEXT[name] ? t(BUILTIN_SKILL_TEXT[name].description) : fallback);

/** 资产库列表里的名字：内置技能（列表摘要 summary.builtin）显示本地化名字，其余原样 */
export const assetDisplayName = (item: { kind: string; name: string; summary?: Record<string, unknown> }): string =>
  item.kind === "skill" && item.summary?.builtin === true && BUILTIN_SKILL_TEXT[item.name] ? t(BUILTIN_SKILL_TEXT[item.name].name) : item.name;

/** Agent 编辑页「能力 → 技能」可勾选的：去掉内置技能（已勾上的保留） */
export function bindableSkills<T extends Resource>(skills: T[], selected: string[]): T[] {
  return skills.filter((s) => s.kind === "skill" && (!isBuiltinSkill(s) || selected.includes(s.id)));
}
