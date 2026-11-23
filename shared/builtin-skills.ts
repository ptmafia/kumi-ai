/**
 * 平台内置技能由 Agent 的开关提供——哪个开关带哪些内置技能、什么条件下可用，前后端只用这一份：
 * - 服务端 server/engine/builtin-skills.ts 的 builtinNamesFor（运行接线、子 Agent、系统提示词、load_skill 授权、斜杠命令预检）；
 * - 前端：编辑页「能力 · 添加能力」的「内置技能」组、「已添加」列表，首页与会话页输入框的 `/`。
 *
 * 一个来源（2026-10-09 裁定，取代走查 K-21「内置技能不在勾选列表里」）：**开关是真相，勾选框是它的视图**。
 * - 技能构建 skill-creator ↔ 「能创建技能」skillCreator
 * - 应用构建 app-creator ↔ 「能做应用」appCreator（打开时一并打开沙箱，shared/agent-sandbox.ts），且工作空间配好执行环境、
 *   平台与工作空间都开通了应用发布
 * - 集成构建 integration-creator ↔ 「能接入新系统」integrationCreator
 * - 本体构建 ontology-builder ↔ 「本体构建」ontologyCreator（本体搭建同时开着集成构建：缺平台数据在同一个对话里接）
 * - 新建 Agent agent-creator ↔ agentCreator：同上，只有 Kumi 的「新建 Agent」搭建模式会打开。
 * - 接入 MCP mcp-creator ↔ mcpCreator：只有 Kumi 的「接入 MCP」搭建模式会打开（Agent 没有这个开关），所以不在 BUILTIN_GROUPS 里
 *   （编辑页「内置技能」、`/` 里的「没开启」都不列它），只在 builtinNamesFor 里按开关带上（KUMI_BUILTIN_GROUPS）。
 * - 交互卡片的五个技能 ↔ 「交互卡片」interactiveUi（默认开）。五个是一组，不单独勾选：它们教的是卡片工具，
 *   卡片开着就都该在；单独排除要新增字段，而单独关掉一个没有实际用处（裁定记在 docs/ui-patterns.md）。
 * 纯函数，不依赖 React / 数据库（tests/builtin-skills-shared.test.ts）。
 */
import { msg } from "./i18n/index.ts";
import { setAppCreator } from "./agent-sandbox.ts";
import type { ModuleEditorFlag } from "./modules/registry.ts";

export const SKILL_CREATOR_NAME = "skill-creator";
export const APP_CREATOR_NAME = "app-creator";
export const INTEGRATION_CREATOR_NAME = "integration-creator";
export const ONTOLOGY_BUILDER_NAME = "ontology-builder";
export const MCP_CREATOR_NAME = "mcp-creator";
export const AGENT_CREATOR_NAME = "agent-creator";
/** 官方模块的搭建技能（docs/superpowers/specs/2026-11-18-official-modules-design.md §6.1）：表单 / 落地页搭建模式打开 */
export const FORM_DESIGNER_NAME = "form-designer";
export const LP_GENERATION_NAME = "lp-generation";
/** 照 Figma 还原落地页（与 lp-generation 一起，落地页搭建打开） */
export const LP_FIGMA_NAME = "lp-figma";
/** 按上线数据改落地页（区块数据 → 有证据的诊断 → 可撤回的改动；与 lp-generation 一起，落地页搭建打开） */
export const LP_ANALYSIS_NAME = "landing-page-analysis";
/**
 * 站内触达（弹窗 / 悬浮条）创意的做法：落地页搭建的目标是站内触达时（计划 2026-11-22-ptengine-native Task 27，server/engine/target-skills.ts 写 cfg.onsiteCreative），
 * 落地页这一组换成它（落地页的三份技能用不上，目录也不长）；平时不在目录里，按需加载。
 */
export const ONSITE_MESSAGING_NAME = "onsite-messaging";
/** 企划的三份内置技能（每一幕一份，设计 2026-11-19 §5.2；企划搭建模式打开）：总流程与诉求设计在 plan-messaging */
export const PLAN_SKILL_NAMES = ["plan-messaging", "plan-outline", "plan-wireframe"] as const;
/**
 * 企划按目标企划挂的技能（§5.4-8）：LP 类型技能按 lpType 只挂一个、品味技能按产物语言二选一。
 * 不是开关决定的：企划搭建时由 cfg.planSkills（运行时按搭建目标的企划算，server/plans/skills.ts）给出，只认这份名单里的。
 */
export const PLAN_VARIANT_SKILLS = ["lp-type-site", "lp-type-long-form", "lp-type-article", "lp-type-survey", "lp-type-catalog", "jp-page-taste", "web-de-slop"] as const;
/** 交互卡片的五个内置技能（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §4） */
export const INTERACTIVE_SKILL_NAMES = ["kumi-cards", "marketing-dashboard", "channel-preview", "creative-review", "campaign-brief"] as const;
/** 全部内置技能的名字，含只在 Kumi 搭建里出现的 mcp-creator（用户 / Agent 不能新建或导入同名技能，server/skills.ts） */
export const ALL_BUILTIN_SKILL_NAMES: readonly string[] = [SKILL_CREATOR_NAME, APP_CREATOR_NAME, INTEGRATION_CREATOR_NAME, MCP_CREATOR_NAME, AGENT_CREATOR_NAME, ONTOLOGY_BUILDER_NAME, ...INTERACTIVE_SKILL_NAMES, FORM_DESIGNER_NAME, LP_GENERATION_NAME, LP_FIGMA_NAME, LP_ANALYSIS_NAME, ...PLAN_SKILL_NAMES, ...PLAN_VARIANT_SKILLS, ONSITE_MESSAGING_NAME];
/**
 * 是不是平台内置技能（安全复审 M）：名字在内置清单里、且由系统安装（frontmatter.metadata.builtin = "true"）。
 * 只看 metadata 不够——导入的技能可以自己写这个标记（导入时会剥掉，server/skills.ts）。前后端、Kumi 有效配置都用这一个判定。
 */
export function isBuiltinSkillRecord(s: { name?: unknown; data?: unknown } | null | undefined): boolean {
  if (!s || typeof s.name !== "string" || !ALL_BUILTIN_SKILL_NAMES.includes(s.name)) return false;
  return (s.data as { frontmatter?: { metadata?: { builtin?: unknown } } } | undefined)?.frontmatter?.metadata?.builtin === "true";
}

/** 决定带哪些内置技能的 Agent 开关（缺省：交互卡片按开，其余按关） */
export type BuiltinFlags = { skillCreator?: boolean; appCreator?: boolean; sandboxTools?: boolean; integrationCreator?: boolean; ontologyCreator?: boolean; mcpCreator?: boolean; agentCreator?: boolean; interactiveUi?: boolean; planSkills?: readonly string[]; /** 落地页搭建的目标是站内触达的创意 */ onsiteCreative?: boolean } & Partial<Record<ModuleEditorFlag, boolean>>;
/** 工作空间条件：sandbox = 配好了执行环境；publish = 平台配好且本工作空间开通了应用发布 */
export type BuiltinEnv = { sandbox: boolean; publish: boolean };

/** 内置技能组：一组对应一个开关（编辑页「内置技能」一行、`/` 里未开启时的提示都按组） */
export type BuiltinGroupId = "skillCreator" | "appCreator" | "integrationCreator" | "ontologyCreator" | "interactiveUi";
export type BuiltinGroup = { id: BuiltinGroupId; skills: readonly string[] };
export const BUILTIN_GROUPS: readonly BuiltinGroup[] = [
  { id: "skillCreator", skills: [SKILL_CREATOR_NAME] },
  { id: "appCreator", skills: [APP_CREATOR_NAME] },
  { id: "integrationCreator", skills: [INTEGRATION_CREATOR_NAME] },
  { id: "ontologyCreator", skills: [ONTOLOGY_BUILDER_NAME] },
  { id: "interactiveUi", skills: INTERACTIVE_SKILL_NAMES },
];
export const BUILTIN_SKILL_NAMES: readonly string[] = BUILTIN_GROUPS.flatMap((g) => g.skills);
/**
 * 只有 Kumi 的搭建模式会打开的内置技能组（Agent 没有这些开关，界面上不列）：接入 MCP、新建 Agent、每个官方模块一组（开关是注册表的 editorFlag，
 * tests/plan-assets-foundation.test.ts 核对每个模块都有一组）。企划的三份技能每一幕一份；类型与品味技能按目标企划另挂（PLAN_VARIANT_SKILLS）。
 */
export const KUMI_BUILTIN_GROUPS: readonly { id: "mcpCreator" | "agentCreator" | ModuleEditorFlag; skills: readonly string[] }[] = [
  { id: "mcpCreator", skills: [MCP_CREATOR_NAME] },
  { id: "agentCreator", skills: [AGENT_CREATOR_NAME] },
  { id: "formEditor", skills: [FORM_DESIGNER_NAME] },
  { id: "landingPageEditor", skills: [LP_GENERATION_NAME, LP_FIGMA_NAME, LP_ANALYSIS_NAME] },
  { id: "planEditor", skills: PLAN_SKILL_NAMES },
];

export const builtinGroupOf = (name: string): BuiltinGroup | undefined => BUILTIN_GROUPS.find((g) => g.skills.includes(name));

/** 开关本身开着没有（交互卡片缺省为开；能做应用还要沙箱开着——保存时已按 clampApp 夹过，这里再兜一次） */
export function switchOn(cfg: BuiltinFlags, id: BuiltinGroupId): boolean {
  if (id === "interactiveUi") return cfg.interactiveUi !== false;
  if (id === "appCreator") return cfg.appCreator === true && cfg.sandboxTools === true;
  return cfg[id] === true;
}
/** 工作空间条件满足没有（只有能做应用有条件） */
export const groupReady = (id: BuiltinGroupId, env: BuiltinEnv): boolean => id !== "appCreator" || (env.sandbox && env.publish);
/** 这一组现在提供给 Agent 没有 = 开关开着且条件满足（勾选框显示的就是它） */
export const groupActive = (cfg: BuiltinFlags, id: BuiltinGroupId, env: BuiltinEnv): boolean => switchOn(cfg, id) && groupReady(id, env);

/** 这个 Agent 现在带哪些内置技能（顺序固定：技能构建、应用构建、集成构建、本体构建、交互卡片五个；Kumi 接入 MCP 时最后加 mcp-creator） */
export function builtinNamesFor(cfg: BuiltinFlags, env: BuiltinEnv): string[] {
  const variants = cfg.planEditor === true ? PLAN_VARIANT_SKILLS.filter((n) => cfg.planSkills?.includes(n)) : [];
  const kumi = KUMI_BUILTIN_GROUPS.filter((g) => cfg[g.id] === true).flatMap((g) => (g.id === "landingPageEditor" && cfg.onsiteCreative === true ? [ONSITE_MESSAGING_NAME] : g.skills));
  return [...BUILTIN_GROUPS.filter((g) => groupActive(cfg, g.id, env)).flatMap((g) => g.skills), ...kumi, ...variants];
}

/** 勾 / 取消一组内置技能 = 改它的开关（勾应用构建 = 打开能做应用，一并打开沙箱） */
export function setBuiltinGroup<T extends BuiltinFlags>(cfg: T, id: BuiltinGroupId, on: boolean): T {
  if (id === "appCreator") return setAppCreator({ ...cfg, sandboxTools: cfg.sandboxTools === true, appCreator: cfg.appCreator === true }, on);
  return { ...cfg, [id]: on };
}

/** 工作空间还差什么（能做应用的条件）：先执行环境，再应用发布；都有时 null。源文案，显示时 t() */
export function appWorkspaceGap(env: BuiltinEnv): { text: string; settings: "data" | "publish" } | null {
  // 执行服务由平台统一提供（工作空间只读，状态在「数据与存储」里）：没开通时只有平台管理员能处理
  if (!env.sandbox) return { text: BUILTIN_LOCK_TEXT.noSandbox, settings: "data" };
  if (!env.publish) return { text: BUILTIN_LOCK_TEXT.noPublish, settings: "publish" };
  return null;
}

/**
 * 没开启（或条件不满足）的内置技能，`/` 里为什么用不了。cannot：一句「这个 Agent 还不能 X」；reason：怎么才能用；
 * need：「去开启」要改的是 Agent 开关（agent）还是工作空间设置（workspace）。文案是源文案（msg），显示时 t()。
 */
export function builtinLockReason(cfg: BuiltinFlags, id: BuiltinGroupId, env: BuiltinEnv): { cannot: string; reason: string; need: "agent" | "workspace" } | null {
  if (groupActive(cfg, id, env)) return null;
  const cannot = BUILTIN_CANNOT_TEXT[id];
  const gap = id === "appCreator" ? appWorkspaceGap(env) : null;
  if (gap) return { cannot, reason: gap.text, need: "workspace" };
  return { cannot, reason: BUILTIN_LOCK_TEXT[id], need: "agent" };
}
export const BUILTIN_LOCK_TEXT = {
  skillCreator: msg("在 Agent 设置里开启「技能构建」后可用"),
  appCreator: msg("在 Agent 设置里开启「应用构建」后可用"),
  integrationCreator: msg("在 Agent 设置里开启「集成构建」后可用"),
  ontologyCreator: msg("在 Agent 设置里开启「本体构建」后可用"),
  interactiveUi: msg("在 Agent 设置里开启「交互卡片」后可用"),
  noSandbox: msg("平台还没有开通执行服务"),
  noPublish: msg("工作空间还没开通应用发布"),
} as const;
export const BUILTIN_CANNOT_TEXT: Record<BuiltinGroupId, string> = {
  skillCreator: msg("这个 Agent 还不能创建技能"),
  appCreator: msg("这个 Agent 还不能新建应用"),
  integrationCreator: msg("这个 Agent 还不能接入新系统"),
  ontologyCreator: msg("这个 Agent 还不能搭建本体"),
  interactiveUi: msg("这个 Agent 没有开启交互卡片"),
};

/** bootstrap 里的工作空间设置 → 条件（settings.sandboxReady、settings.publish 由服务端 workspaceData 给） */
export function builtinEnvOf(settings: { sandboxReady?: boolean; publish?: { available?: boolean; enabled?: boolean } } | undefined): BuiltinEnv {
  return { sandbox: settings?.sandboxReady === true, publish: settings?.publish?.available === true && settings.publish.enabled === true };
}
