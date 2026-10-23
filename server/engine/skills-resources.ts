// 技能与提示词模板 → harness 原生 resources（spec §4 Phase 3）。
//
// 之前系统提示词里的技能目录是手写 JSON（`[{"name":…,"description":…}]`），显式调用技能
// 也没有入口。harness 自带：
//   - `formatSkillsForSystemPrompt(skills)`：agentskills.io 约定的 <available_skills> 目录；
//   - `AgentHarnessOptions.resources.skills / promptTemplates`：`lane.skill(name)` 与
//     `lane.promptFromTemplate(name, args)` 按名字查这里；
//   - `formatSkillInvocation` / `formatPromptTemplateInvocation`：harness 内部生成调用文本。
// 本文件只负责把 Kumi 的资源变成这两种形状。技能正文仍来自 data/skills 下的文件
// （server/skills.ts 的 skillFile），filePath 是给模型看的虚拟位置——Kumi 没有把技能
// 目录暴露成真实文件系统，模型读全文走 load_skill / read_skill_file 两个工具
// （Phase 9 接入沙箱 ExecutionEnv 后，filePath 会换成沙箱里的真实路径）。
import { type PromptTemplate, type Skill } from "./agent-types.ts";
import type { Context } from "../store";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";
import { declaredEnvOf } from "../../shared/skill-env.ts";

/** 模型可见的技能位置。与 read_skill_file 的 path 参数（技能根目录相对路径）对应。 */
export function skillLocation(name: string): string {
  return `skills/${name}/SKILL.md`;
}

// i18n-ignore：给模型看的技能目录框架文字
/** 读技能全文的方式（没有沙箱：load_skill / read_skill_file） */
export const SKILL_LOAD_HINT = "读取技能全文请调用 load_skill(name)；技能包内引用文件请调用 read_skill_file(name, path)。";
/** 技能已同步进沙箱时的读取方式 */
export const SANDBOX_SKILL_HINT = "技能文件已同步到沙箱里上面列出的位置：读取全文或技能包内的引用文件请直接用 read 工具（也可以照旧用 load_skill / read_skill_file）。";
/**
 * 技能目录的标题与框架文字。harness 自带的 formatSkillsForSystemPrompt 框架文字是英文的；目录本身仍是 agentskills.io 的
 * <available_skills> 格式，框架文字用 Kumi 自己的（与 Agent 指令、运行约束同为中文）。回复语言不看它：系统提示词最前面的
 * 回复语言规则（server/engine/language-reminder.ts）写明说明文字的语言不决定回复语言，不再按猜测的用户语言换掉这一段。
 */
export const SKILL_DIRECTORY_FRAME = "## 可用技能\n下面这些技能是做特定任务的详细说明。任务和某个技能的描述对得上时，先读它的全文再做。技能文件里的相对路径按技能目录（SKILL.md 所在的目录）解析。";

const escapeXml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** 系统提示词里的技能目录（中文框架）。没有可见技能时为空串 */
export function formatSkillDirectory(skills: Skill[], sandbox: boolean): string {
  const visible = skills.filter((x) => !x.disableModelInvocation);
  if (!visible.length) return "";
  const rows = visible.map((x) => `  <skill>\n    <name>${escapeXml(x.name)}</name>\n    <description>${escapeXml(x.description)}</description>\n    <location>${escapeXml(x.filePath)}</location>\n  </skill>`);
  return `\n${SKILL_DIRECTORY_FRAME}\n\n<available_skills>\n${rows.join("\n")}\n</available_skills>\n${sandbox ? SANDBOX_SKILL_HINT : SKILL_LOAD_HINT}\n`;
}

// i18n-ignore：给模型看的说明
/**
 * 声明了环境变量的技能（shared/skill-env.ts）：目录里的描述后面补一句怎么执行——变量只在 run_skill_script 执行时注入，
 * bash 里读不到（真实模型复测：开着沙箱工具时模型会用 bash 跑脚本、查 env，再告诉用户「Key 读不到」）。
 */
export function skillEnvHint(names: readonly string[]): string {
  return `这个技能的脚本要用环境变量 ${names.join("、")}：只有用 run_skill_script 执行脚本时平台才把它们交给脚本（没设置时界面会请用户填写），bash 里读不到——不要用 bash 执行它的脚本或查这些变量，也不要让用户把值发在对话里。`;
}

/** 只有元数据的 Skill（content 为空）：系统提示词目录只需要 name/description/location。 */
export function skillMetadata(skill: Resource<SkillConfig>): Skill {
  const env = declaredEnvOf(skill);
  return {
    name: skill.name,
    description: env.length ? `${skill.data.description}（${skillEnvHint(env)}）` : skill.data.description,
    content: "",
    filePath: skillLocation(skill.name),
  };
}

/** 带正文的 Skill：供 harness resources 用（lane.skill() 会把 content 注入为用户消息）。 */
export async function skillResourcesFor(
  _ctx: Context,
  skills: Resource<SkillConfig>[],
): Promise<Skill[]> {
  // 正文直接取资源里的 body（importSkill 解包时已存好），不再读磁盘：技能资源本身就是
  // 权威来源，也让只有元数据没有文件的测试夹具能用。
  return skills.map((s) => ({ ...skillMetadata(s), content: s.data.body ?? "" }));
}

export function promptTemplatesFor(cfg: Partial<AgentConfig> | undefined): PromptTemplate[] {
  return (cfg?.promptTemplates ?? [])
    .filter((t) => t && typeof t.name === "string" && t.name.trim() && typeof t.content === "string" && t.content.trim())
    .map((t) => ({
      name: t.name.trim(),
      ...(t.description ? { description: t.description } : {}),
      content: t.content,
    }));
}
