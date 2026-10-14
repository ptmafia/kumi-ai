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
// 安装方式：运行开始前确保工作空间里有一份同名技能资源
// （frontmatter.metadata.builtin = "true"）。复用现有技能的全部机制——load_skill / read_skill_file /
// 同步进沙箱 / run_skill_script——不需要为内置技能另写一套读取路径。内置文件有更新时（digest 变了）
// 自动覆盖成新版本。工作空间里已有用户自己上传的同名技能时不覆盖，返回 undefined。
import { BUILTIN_SKILL_FILES } from "./builtin-skills.generated";
import { saveSkillFiles } from "../skills";
import { builtinNamesFor as sharedBuiltinNames, type BuiltinEnv } from "../../shared/builtin-skills.ts";
import { resources, sha, type Context } from "../store";
import { platformSandbox } from "./sandbox";
import { publishSettingsFor } from "./cloudflare-publish";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";

// 名字、分组与「哪个开关带哪些内置技能」在 shared/builtin-skills.ts（前端编辑页与输入框 `/` 用同一份）
import { isBuiltinSkillRecord } from "../../shared/builtin-skills.ts";
export { SKILL_CREATOR_NAME, APP_CREATOR_NAME, INTEGRATION_CREATOR_NAME, ONTOLOGY_BUILDER_NAME, MCP_CREATOR_NAME, AGENT_CREATOR_NAME, INTERACTIVE_SKILL_NAMES } from "../../shared/builtin-skills.ts";
export const BUILTIN_SKILLS: Record<string, Record<string, string>> = BUILTIN_SKILL_FILES;

/** 是不是平台内置技能：名字在内置清单里且由系统安装（shared/builtin-skills.ts isBuiltinSkillRecord，前后端同一个判定） */
export function isBuiltinSkill(s: Pick<Resource, "name" | "data"> | undefined): boolean {
  return !!s && s.name in BUILTIN_SKILLS && isBuiltinSkillRecord(s);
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

/** 内置技能文件的摘要（构建时内嵌、进程内不变：按名字缓存，每次运行开始不再重算）；没有这个内置技能返回 undefined */
const digests = new Map<string, string>();
export function builtinDigest(name: string): string | undefined {
  const files = BUILTIN_SKILLS[name];
  if (!files) return undefined;
  let d = digests.get(name);
  if (!d) digests.set(name, (d = digestOf(files)));
  return d;
}

const installing = new Map<string, Promise<Resource<SkillConfig> | undefined>>();

/**
 * 确保工作空间里装着这份内置技能（同一工作空间并发调用只装一次）。known：调用方已经列出的工作空间技能（builtinSkillsFor 一次列好
 * 给每个技能用，N03：原来每个技能各列一次）；不给就自己列。
 */
export async function ensureBuiltinSkill(ctx: Context, name: string, known?: Resource[]): Promise<Resource<SkillConfig> | undefined> {
  const files = BUILTIN_SKILLS[name];
  if (!files) return undefined;
  const key = `${ctx.workspaceId}\0${name}`;
  const inflight = installing.get(key);
  if (inflight) return inflight;
  const p = (async () => {
    const existing = (known ?? (await resources(ctx, "skill"))).find((s) => s.name === name) as Resource<SkillConfig> | undefined;
    if (existing && !isBuiltinSkill(existing)) return undefined;
    if (existing && existing.data.digest === builtinDigest(name)) return existing;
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
type BuiltinFlags = Pick<AgentConfig, "skillCreator" | "sandboxTools"> & Partial<Pick<AgentConfig, "appCreator" | "integrationCreator" | "ontologyCreator" | "mcpCreator" | "agentCreator" | "interactiveUi">>;

/** 工作空间条件（执行环境、应用发布）。只有「能做应用」开着时才查——其余内置技能不看它。 */
export async function builtinEnvFor(ctx: Context): Promise<BuiltinEnv> {
  return { sandbox: !!platformSandbox(), publish: !!(await publishSettingsFor(ctx)) };
}

export async function builtinNamesFor(ctx: Context, cfg: BuiltinFlags): Promise<string[]> {
  return sharedBuiltinNames(cfg, cfg.appCreator === true && cfg.sandboxTools === true ? await builtinEnvFor(ctx) : { sandbox: false, publish: false });
}

/** 这个 Agent 本次运行带哪些内置技能（已确保装进工作空间）。安装失败的跳过，不让运行失败。 */
export async function builtinSkillsFor(ctx: Context, cfg: BuiltinFlags): Promise<Resource<SkillConfig>[]> {
  const out: Resource<SkillConfig>[] = [];
  const names = await builtinNamesFor(ctx, cfg);
  // 工作空间的技能只列一次，给每个内置技能判断（N03 热启动：原来每个技能各列一次）
  const known = names.length ? await resources(ctx, "skill") : [];
  for (const name of names) {
    try {
      const s = await ensureBuiltinSkill(ctx, name, known);
      if (s) out.push(s);
    } catch (e) {
      console.warn(`[builtin-skills] 安装内置技能 ${name} 失败，本次不带它：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  return out;
}

/** load_skill / read_skill_file 的授权：没绑定在 skillIds 里的内置技能，在提供条件满足时放行。 */
export async function builtinSkillAllowed(ctx: Context, cfg: BuiltinFlags, skill: Pick<Resource, "name" | "data">): Promise<boolean> {
  return isBuiltinSkill(skill) && (await builtinNamesFor(ctx, cfg)).includes(skill.name);
}
