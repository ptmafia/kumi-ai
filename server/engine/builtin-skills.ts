// 平台内置技能：源文件在 server/engine/builtin-skills/<name>/，由 scripts/gen-builtin-skills.mjs 内嵌进
// builtin-skills.generated.ts。
//   - skill-creator：Agent 开启「能创建技能」（skillCreator）时提供；
//   - app-creator：Agent 开启「能做应用」（appCreator，一并开着沙箱）、工作空间配好执行环境、且平台与工作空间都开了应用发布时提供
//     （应用即扩展，spec 2026-10-06 §5；2026-10-09 起由 appCreator 决定，不再是「有沙箱就带」）；
//   - integration-creator：Agent 开启「能接入新系统」（integrationCreator）时提供（spec 2026-10-07-integrations §4）；
//   - ontology-builder：Agent 开启「本体构建」（ontologyCreator）时提供（计划 2026-10-10-ontology-p0 M2-4）；
//   - mcp-creator：开启「接入 MCP」（mcpCreator，Kumi 的接入 MCP 搭建模式）时提供；
//   - agent-creator：开启「新建 Agent」（agentCreator，Kumi 的新建 Agent 搭建模式）时提供。
//   规则本身在 shared/builtin-skills.ts（前端编辑页、输入框 `/` 用同一份）。
// 哪个 Agent 在什么条件下带哪些内置技能，只由 builtinSkillsFor / builtinSkillAllowed 决定（运行接线、子 Agent、
// 系统提示词、load_skill 授权四处共用）。
//
// 不落库（走查 2026-10-15 P3-6：原来运行开始前往工作空间写一份同名技能资源，第一次「新建 Agent」后技能页就多出 agent-creator）：
// 运行时直接用构建时内嵌的一份（server/skills.ts builtinSkillConfig / skillFile，id 是 builtin:<名字>），复用现有技能的全部
// 机制——load_skill / read_skill_file / 同步进沙箱 / run_skill_script 都经 skillFile 读文件。升级前装进工作空间的旧副本由
// builtin-skills-cleanup.ts 在启动时清掉。
import { BUILTIN_SKILL_FILES } from "./builtin-skills.generated";
import { BUILTIN_SKILL_ID_PREFIX, builtinSkillConfig } from "../skills";
import { builtinNamesFor as sharedBuiltinNames, type BuiltinEnv } from "../../shared/builtin-skills.ts";
import type { Context } from "../store";
import { platformSandbox } from "./sandbox";
import { publishSettingsFor } from "./cloudflare-publish";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";
import type { ModuleEditorFlag } from "../../shared/modules/registry.ts";

// 名字、分组与「哪个开关带哪些内置技能」在 shared/builtin-skills.ts（前端编辑页与输入框 `/` 用同一份）
import { isBuiltinSkillRecord } from "../../shared/builtin-skills.ts";
export { SKILL_CREATOR_NAME, APP_CREATOR_NAME, INTEGRATION_CREATOR_NAME, ONTOLOGY_BUILDER_NAME, MCP_CREATOR_NAME, AGENT_CREATOR_NAME, INTERACTIVE_SKILL_NAMES } from "../../shared/builtin-skills.ts";
export { BUILTIN_SKILL_ID_PREFIX } from "../skills";
export const BUILTIN_SKILLS: Record<string, Record<string, string>> = BUILTIN_SKILL_FILES;

/** 是不是平台内置技能：名字在内置清单里且由系统提供（shared/builtin-skills.ts isBuiltinSkillRecord，前后端同一个判定） */
export function isBuiltinSkill(s: Pick<Resource, "name" | "data"> | undefined): boolean {
  return !!s && s.name in BUILTIN_SKILLS && isBuiltinSkillRecord(s);
}

/** 这个工作空间运行时用的内置技能（只在内存里，不写数据库）。没有这个内置技能返回 undefined */
export function builtinSkill(ctx: Pick<Context, "workspaceId">, name: string): Resource<SkillConfig> | undefined {
  const data = builtinSkillConfig(name);
  if (!data) return undefined;
  return { id: BUILTIN_SKILL_ID_PREFIX + name, workspaceId: ctx.workspaceId, kind: "skill", name, data, hasSecret: false, createdAt: 0, updatedAt: 0, permission: "view" };
}

/** 决定带哪些内置技能的 Agent 开关 */
type BuiltinFlags = Pick<AgentConfig, "skillCreator" | "sandboxTools"> & Partial<Pick<AgentConfig, "appCreator" | "integrationCreator" | "ontologyCreator" | "mcpCreator" | "agentCreator" | "interactiveUi" | ModuleEditorFlag>> & {
    /** 企划搭建时按目标企划挂的类型 / 品味技能（运行时写进有效配置、不存，server/plans/skills.ts） */
    planSkills?: readonly string[];
    /** 落地页搭建的目标是站内触达的创意（运行时写进有效配置、不存，server/engine/target-skills.ts） */
    onsiteCreative?: boolean;
  };

/** 工作空间条件（执行环境、应用发布）。只有「能做应用」开着时才查——其余内置技能不看它。 */
export async function builtinEnvFor(ctx: Context): Promise<BuiltinEnv> {
  return { sandbox: !!platformSandbox(), publish: !!(await publishSettingsFor(ctx)) };
}

export async function builtinNamesFor(ctx: Context, cfg: BuiltinFlags): Promise<string[]> {
  return sharedBuiltinNames(cfg, cfg.appCreator === true && cfg.sandboxTools === true ? await builtinEnvFor(ctx) : { sandbox: false, publish: false });
}

/** 这个 Agent 本次运行带哪些内置技能（内存里的一份，不查也不写数据库）。解析失败的跳过，不让运行失败。 */
export async function builtinSkillsFor(ctx: Context, cfg: BuiltinFlags): Promise<Resource<SkillConfig>[]> {
  const out: Resource<SkillConfig>[] = [];
  for (const name of await builtinNamesFor(ctx, cfg)) {
    try {
      const s = builtinSkill(ctx, name);
      if (s) out.push(s);
    } catch (e) {
      console.warn(`[builtin-skills] 内置技能 ${name} 解析失败，本次不带它：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  return out;
}

/** load_skill / read_skill_file 的授权：没绑定在 skillIds 里的内置技能，在提供条件满足时放行。 */
export async function builtinSkillAllowed(ctx: Context, cfg: BuiltinFlags, skill: Pick<Resource, "name" | "data">): Promise<boolean> {
  return isBuiltinSkill(skill) && (await builtinNamesFor(ctx, cfg)).includes(skill.name);
}
