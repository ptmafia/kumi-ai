// 平台内置技能：源文件在 server/engine/builtin-skills/<name>/，由 scripts/gen-builtin-skills.mjs 内嵌进
// builtin-skills.generated.ts。
//   - skill-creator：Agent 开启「允许创建技能」（skillCreator）时提供；
//   - app-creator：Agent 有沙箱工具、且平台与工作空间都开了应用发布时提供（应用即扩展，spec 2026-10-06 §5）；
//   - integration-creator：Agent 开启「允许创建系统集成」（integrationCreator）时提供（spec 2026-10-07-integrations §4）。
// 哪个 Agent 在什么条件下带哪些内置技能，只由 builtinSkillsFor / builtinSkillAllowed 决定（运行接线、子 Agent、
// 系统提示词、load_skill 授权四处共用）。
//
// 安装方式：运行开始前确保工作空间里有一份同名技能资源
// （frontmatter.metadata.builtin = "true"）。复用现有技能的全部机制——load_skill / read_skill_file /
// 同步进沙箱 / run_skill_script——不需要为内置技能另写一套读取路径。内置文件有更新时（digest 变了）
// 自动覆盖成新版本。工作空间里已有用户自己上传的同名技能时不覆盖，返回 undefined。
import { BUILTIN_SKILL_FILES } from "./builtin-skills.generated";
import { parseSkill, saveSkillFiles } from "../skills";
import { resources, sha, type Context } from "../store";
import { sandboxSettingsFor } from "./sandbox";
import { publishSettingsFor } from "./cloudflare-publish";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";

export const SKILL_CREATOR_NAME = "skill-creator";
export const APP_CREATOR_NAME = "app-creator";
export const INTEGRATION_CREATOR_NAME = "integration-creator";
/** 交互卡片的五个内置技能（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §4）：Agent 的「交互卡片」开着（默认）时提供 */
export const INTERACTIVE_SKILL_NAMES = ["kumi-cards", "marketing-dashboard", "channel-preview", "creative-review", "campaign-brief"] as const;
export const BUILTIN_SKILLS: Record<string, Record<string, string>> = BUILTIN_SKILL_FILES;

export function isBuiltinSkill(s: Pick<Resource, "name" | "data"> | undefined): boolean {
  return !!s && s.name in BUILTIN_SKILLS && (s.data as SkillConfig)?.frontmatter?.metadata?.builtin === "true";
}

function digestOf(files: Record<string, string>): string {
  return sha(
    Buffer.concat(
      Object.keys(files)
        .sort()
        .flatMap((p) => [Buffer.from(p), Buffer.from(files[p])]),
    ),
  );
}

const installing = new Map<string, Promise<Resource<SkillConfig> | undefined>>();

/** 确保工作空间里装着这份内置技能（同一工作空间并发调用只装一次）。 */
export async function ensureBuiltinSkill(ctx: Context, name: string): Promise<Resource<SkillConfig> | undefined> {
  const files = BUILTIN_SKILLS[name];
  if (!files) return undefined;
  const key = `${ctx.workspaceId}\0${name}`;
  const inflight = installing.get(key);
  if (inflight) return inflight;
  const p = (async () => {
    const existing = (await resources(ctx, "skill")).find((s) => s.name === name) as Resource<SkillConfig> | undefined;
    if (existing && !isBuiltinSkill(existing)) return undefined;
    if (existing && existing.data.digest === digestOf(files)) return existing;
    const bytes: Record<string, Uint8Array> = {};
    for (const [path, content] of Object.entries(files)) bytes[path] = Buffer.from(content, "utf8");
    // 内置技能由系统安装：用工作空间所有者身份写资源（运行者可能只是编辑者，安装不该因此失败）
    const { resource } = await saveSkillFiles({ ...ctx, role: "owner" }, bytes, { replace: true, allowReserved: true });
    return resource as Resource<SkillConfig>;
  })();
  installing.set(key, p);
  try {
    return await p;
  } finally {
    installing.delete(key);
  }
}

/** 决定带哪些内置技能的 Agent 开关 */
type BuiltinFlags = Pick<AgentConfig, "skillCreator" | "sandboxTools"> & Partial<Pick<AgentConfig, "integrationCreator" | "interactiveUi">>;

/** app-creator 的提供条件：Agent 有沙箱工具，工作空间配了沙箱，平台与工作空间都开了应用发布。 */
async function appCreatorAvailable(ctx: Context, cfg: Pick<AgentConfig, "sandboxTools">): Promise<boolean> {
  return cfg.sandboxTools === true && !!(await sandboxSettingsFor(ctx)) && !!(await publishSettingsFor(ctx));
}

export async function builtinNamesFor(ctx: Context, cfg: BuiltinFlags): Promise<string[]> {
  const names: string[] = [];
  if (cfg.skillCreator === true) names.push(SKILL_CREATOR_NAME);
  if (await appCreatorAvailable(ctx, cfg)) names.push(APP_CREATOR_NAME);
  if (cfg.integrationCreator === true) names.push(INTEGRATION_CREATOR_NAME);
  if (cfg.interactiveUi !== false) names.push(...INTERACTIVE_SKILL_NAMES);
  return names;
}

/** 这个 Agent 本次运行带哪些内置技能（已确保装进工作空间）。安装失败的跳过，不让运行失败。 */
export async function builtinSkillsFor(ctx: Context, cfg: BuiltinFlags): Promise<Resource<SkillConfig>[]> {
  const out: Resource<SkillConfig>[] = [];
  for (const name of await builtinNamesFor(ctx, cfg)) {
    try {
      const s = await ensureBuiltinSkill(ctx, name);
      if (s) out.push(s);
    } catch (e) {
      console.warn(`[builtin-skills] 安装内置技能 ${name} 失败，本次不带它：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  return out;
}

/** 输入框斜杠菜单用：这个 Agent 现在能用的内置技能（只读，不安装；运行时再由 builtinSkillsFor 装好）。 */
export async function builtinSkillCommands(ctx: Context, cfg: BuiltinFlags): Promise<{ name: string; description: string }[]> {
  return (await builtinNamesFor(ctx, cfg)).map((name) => ({ name, description: String(parseSkill(BUILTIN_SKILLS[name]["SKILL.md"]).frontmatter.description ?? "") }));
}

/** load_skill / read_skill_file 的授权：没绑定在 skillIds 里的内置技能，在提供条件满足时放行。 */
export async function builtinSkillAllowed(ctx: Context, cfg: BuiltinFlags, skill: Pick<Resource, "name" | "data">): Promise<boolean> {
  return isBuiltinSkill(skill) && (await builtinNamesFor(ctx, cfg)).includes(skill.name);
}
