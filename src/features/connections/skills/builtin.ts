/**
 * 平台内置技能在界面上的样子（走查 K-21）。纯函数，node 测试直接加载。
 * - 显示名与说明按界面语言（源文案在这里，en / ja 在字典里）；SKILL.md 的 name / description 是给模型看的，
 *   中文、带工具名，不拿来给人看。标识（skill-creator…）只在技能详情里出现。
 * - 内置技能由 Agent 的开关提供（「允许创建技能」「允许创建系统集成」、沙箱工具 + 应用发布、交互卡片）。编辑页「添加能力」里
 *   单独有一组「内置技能」，勾选框是开关的视图（shared/builtin-skills.ts，2026-10-09 取代 K-21「不在勾选列表里」）；
 *   普通技能列表里不列内置技能的资源，已经勾进 skillIds 的（老配置）仍列出来，好取消。
 * 判断与服务端同一个（shared/builtin-skills.ts isBuiltinSkillRecord）：名字在内置清单里，且 frontmatter.metadata.builtin = "true"
 * （导入时这个标记会被剥掉，也不能导入内置技能名）。
 */
import type { Resource } from "../../../../shared/types";
import { skillTitle, skillTitleFromBody } from "../../../../shared/skill-title.ts";
import { isBuiltinSkillRecord } from "../../../../shared/builtin-skills.ts";
import { BUILTIN_GROUPS, builtinGroupOf, builtinLockReason, builtinNamesFor, type BuiltinEnv, type BuiltinFlags, type BuiltinGroupId } from "../../../../shared/builtin-skills.ts";
import { msg } from "../../../../shared/i18n/index.ts";
import { t } from "@/lib/i18n";

/**
 * 内置技能的名字与说明（UX 审查 #12）：名字与「+」菜单、页面按钮同一组动词（新建本体 / 接入数据 / 新建应用 / 新建技能 / 接入 MCP），
 * 说明末尾写「X 时 Kumi 自动用」——不再写已经删掉的 Agent 开关（「Agent 开启「本体构建」后自动带上」），不中英混写。
 */
export const BUILTIN_SKILL_TEXT: Record<string, { name: string; description: string }> = {
  "skill-creator": {
    name: msg("skill-title::新建技能"),
    description: msg("把一套做法整理成技能包（说明、脚本、参考资料），保存到工作空间。新建技能时 Kumi 自动用。"),
  },
  "app-creator": {
    name: msg("skill-title::新建应用"),
    description: msg("按需求做成 Kumi 应用并发布。新建应用时 Kumi 自动用。"),
  },
  "integration-creator": {
    name: msg("skill-title::接入数据"),
    description: msg("查平台文档，起草接入外部平台的系统集成。接入数据时 Kumi 自动用。"),
  },
  "mcp-creator": {
    name: msg("skill-title::接入 MCP"),
    description: msg("找到 MCP 服务地址、建连接、授权并选好启用的工具。接入 MCP 时 Kumi 自动用。"),
  },
  "agent-creator": {
    name: msg("skill-title::新建 Agent"),
    description: msg("问清用途，起草名称、指令、能力和确认方式，确认后保存成团队能 @ 的 Agent。新建 Agent 时 Kumi 自动用。"),
  },
  "ontology-builder": {
    name: msg("skill-title::新建本体"),
    description: msg("按营销起步模板和你接入的平台搭建本体：盘点数据来源、取样核对、定口径、写基准问题。新建本体时 Kumi 自动用。"),
  },
  // 交互卡片的五个内置技能：Kumi 在会话里展示数据、提问时自动用
  "kumi-cards": { name: msg("交互卡片"), description: msg("什么时候用哪种卡片、卡片里的数字怎么引用、什么时候用表单向你提问。") },
  "marketing-dashboard": { name: msg("营销看板"), description: msg("投放复盘、渠道分析、周报日报怎么组织：指标、趋势、明细与异常。") },
  "channel-preview": { name: msg("渠道预览"), description: msg("在 Meta、Google Ads、邮件上发布前怎么预览、怎么让你确认，各渠道的字数与审核规则。") },
  "creative-review": { name: msg("创意评审"), description: msg("多版文案怎么让你挑、什么时候请同事评审、评审意见回来后怎么改。") },
  "campaign-brief": { name: msg("活动简报"), description: msg("信息不全时用一张表单问齐目标、预算、时间、人群和渠道，再写简报。") },
};

type SkillLike = Pick<Resource, "name" | "data">;

export const isBuiltinSkill = (s: SkillLike | undefined): boolean => !!s && s.name in BUILTIN_SKILL_TEXT && isBuiltinSkillRecord(s);

/**
 * 技能显示名：内置技能用本地化名字，其余用 SKILL.md 的一级标题，不露标识（一致性审查附录 A-9）。
 * 列表拿的是摘要（服务端已取好 title、不带正文），详情抽屉拿的是全文（带正文、没有 title）：全文就从正文现取，两处同一个名字。
 */
export const skillDisplayName = (s: SkillLike): string => {
  if (isBuiltinSkill(s)) return t(BUILTIN_SKILL_TEXT[s.name].name);
  const d = s.data as { title?: unknown; body?: unknown } | undefined;
  return skillTitle({ name: s.name, title: d?.title ?? skillTitleFromBody(d?.body) });
};
export const skillDescription = (s: SkillLike): string =>
  isBuiltinSkill(s) ? t(BUILTIN_SKILL_TEXT[s.name].description) : String((s.data as { description?: string })?.description ?? "");
/** 斜杠菜单里服务端给的内置技能（只有名字和 SKILL.md 的原文说明）：按名字换成本地化说明 */
export const builtinCommandDescription = (name: string, fallback: string): string => (BUILTIN_SKILL_TEXT[name] ? t(BUILTIN_SKILL_TEXT[name].description) : fallback);

/** 资产库列表里的名字：内置技能（列表摘要 summary.builtin）显示本地化名字，其余原样 */
export const assetDisplayName = (item: { kind: string; name: string; summary?: Record<string, unknown> }): string =>
  item.kind !== "skill" ? item.name : item.summary?.builtin === true && BUILTIN_SKILL_TEXT[item.name] ? t(BUILTIN_SKILL_TEXT[item.name].name) : skillTitle({ name: item.name, title: item.summary?.title });

/** Agent 编辑页「能力 → 技能」可勾选的：去掉内置技能（已勾上的保留） */
export function bindableSkills<T extends Resource>(skills: T[], selected: string[]): T[] {
  return skills.filter((s) => s.kind === "skill" && (!isBuiltinSkill(s) || selected.includes(s.id)));
}

/**
 * 编辑页「内置技能」一行（一组一个开关）：名字、说明、联动的开关。
 * providedBy：名字和开关不同名时（交互卡片技能 ↔ 交互卡片），「已添加」里写明它随哪个开关提供，不让两者看着像两样东西（r7 走查）
 */
export const BUILTIN_GROUP_TEXT: Record<BuiltinGroupId, { name: string; description: string; linked: string; providedBy?: string }> = {
  // Agent 编辑页里一组一个开关：名字跟开关同名（「技能构建」…），与技能页的显示名分开
  skillCreator: { name: msg("技能构建"), description: msg("把一套做法整理成技能包（说明、脚本、参考资料），保存到工作空间。"), linked: msg("与「高级 · 权限」里的同名开关一起开关") },
  appCreator: { name: msg("应用构建"), description: msg("按需求做成 Kumi 应用并发布。"), linked: msg("与「高级 · 权限」里的同名开关一起开关") },
  integrationCreator: { name: msg("集成构建"), description: msg("查平台文档，起草接入外部平台的系统集成。"), linked: msg("与「高级 · 权限」里的同名开关一起开关") },
  ontologyCreator: { name: msg("本体构建"), description: msg("盘点数据来源、取样核对数字，搭建和完善本体。"), linked: msg("与「高级 · 权限」里的同名开关一起开关") },
  interactiveUi: { name: msg("交互卡片技能"), description: msg("交互卡片、营销看板、渠道预览、创意评审、活动简报五个技能，教 Agent 什么时候用哪种卡片。"), linked: msg("就是「内置能力」里的「交互卡片」，五个技能一起开关"), providedBy: msg("随「交互卡片」提供") },
};

/** 内置技能的显示名（按名字；不是内置技能时原样） */
export const builtinSkillName = (name: string): string => (BUILTIN_SKILL_TEXT[name] ? t(BUILTIN_SKILL_TEXT[name].name) : name);

/** 一个 Agent 的内置技能在 `/` 里：可用的（按开关提供）与没开启的（灰着放在最后，写明怎么开启） */
export function builtinCommandsOf(cfg: BuiltinFlags, env: BuiltinEnv): { available: { name: string; description: string }[]; locked: { name: string; description: string; cannot: string; reason: string; need: "agent" | "workspace" }[] } {
  const on = new Set(builtinNamesFor(cfg, env));
  const describe = (name: string) => t(BUILTIN_SKILL_TEXT[name]?.description ?? "");
  const available = [...on].map((name) => ({ name, description: describe(name) }));
  const locked = BUILTIN_GROUPS.flatMap((g) => g.skills)
    .filter((name) => !on.has(name))
    .map((name) => {
      const why = builtinLockReason(cfg, builtinGroupOf(name)!.id, env)!;
      return { name, description: describe(name), cannot: t(why.cannot), reason: t(why.reason), need: why.need };
    });
  return { available, locked };
}
