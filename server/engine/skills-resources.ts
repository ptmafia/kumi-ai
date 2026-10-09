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
import type { PromptTemplate, Skill } from "@earendil-works/pi-agent-core";
import type { Context } from "../store";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";

/** 模型可见的技能位置。与 read_skill_file 的 path 参数（技能根目录相对路径）对应。 */
export function skillLocation(name: string): string {
  return `skills/${name}/SKILL.md`;
}

type Lang = "zh" | "en" | "ja";
// i18n-ignore：给模型看的技能目录框架文字（每种语言用它自己写）
/** 读技能全文的方式（没有沙箱：load_skill / read_skill_file） */
export const SKILL_LOAD_HINTS: Record<Lang, string> = {
  zh: "读取技能全文请调用 load_skill(name)；技能包内引用文件请调用 read_skill_file(name, path)。",
  en: "To read a skill's full text, call load_skill(name); for a file inside the skill package, call read_skill_file(name, path).",
  ja: "スキルの全文は load_skill(name) で、スキルパッケージ内の参照ファイルは read_skill_file(name, path) で読んでください。",
};
export const SKILL_LOAD_HINT = SKILL_LOAD_HINTS.zh;
/** 技能已同步进沙箱时的读取方式 */
export const SANDBOX_SKILL_HINTS: Record<Lang, string> = {
  zh: "技能文件已同步到沙箱里上面列出的位置：读取全文或技能包内的引用文件请直接用 read 工具（也可以照旧用 load_skill / read_skill_file）。",
  en: "The skill files are synced into the sandbox at the locations listed above: read the full text or files inside the skill package with the read tool (load_skill / read_skill_file also work).",
  ja: "スキルのファイルはサンドボックス内の上記の場所に同期済みです。全文やスキルパッケージ内の参照ファイルは read ツールで直接読んでください（load_skill / read_skill_file も使えます）。",
};
/**
 * 技能目录的标题与框架文字。harness 自带的 formatSkillsForSystemPrompt 框架文字是英文的——第五轮真实模型走查里，中文用户的
 * 第一句回复跟着它成了英文。目录本身仍是 agentskills.io 的 <available_skills> 格式，只是框架文字用 Kumi 自己的、按用户语言换
 * （server/engine/language-reminder.ts 每次请求按用户语言把中文的这一段换掉）。
 */
export const SKILL_DIRECTORY_FRAME: Record<Lang, string> = {
  zh: "## 可用技能\n下面这些技能是做特定任务的详细说明。任务和某个技能的描述对得上时，先读它的全文再做。技能文件里的相对路径按技能目录（SKILL.md 所在的目录）解析。",
  en: "## Available skills\nThe skills below are detailed instructions for specific tasks. When the task matches a skill's description, read its full text first. Relative paths in a skill file are relative to the skill's directory (where its SKILL.md is).",
  ja: "## 使えるスキル\n以下のスキルは特定の作業の詳しい手順です。作業がスキルの説明に合うときは、先に全文を読んでください。スキルファイル内の相対パスはスキルのディレクトリ（SKILL.md のある場所）から解決します。",
};

const escapeXml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** 系统提示词里的技能目录（中文框架；按用户语言的替换见 localizeSkillDirectory）。没有可见技能时为空串 */
export function formatSkillDirectory(skills: Skill[], sandbox: boolean): string {
  const visible = skills.filter((x) => !x.disableModelInvocation);
  if (!visible.length) return "";
  const rows = visible.map((x) => `  <skill>\n    <name>${escapeXml(x.name)}</name>\n    <description>${escapeXml(x.description)}</description>\n    <location>${escapeXml(x.filePath)}</location>\n  </skill>`);
  return `\n${SKILL_DIRECTORY_FRAME.zh}\n\n<available_skills>\n${rows.join("\n")}\n</available_skills>\n${sandbox ? SANDBOX_SKILL_HINTS.zh : SKILL_LOAD_HINTS.zh}\n`;
}

/** 把系统提示词里中文的技能目录框架文字换成用户的语言（只换第一处：Agent 自己的指令写在前面，不会碰到） */
export function localizeSkillDirectory(prompt: string, lang: Lang): string {
  if (lang === "zh" || !prompt.includes(SKILL_DIRECTORY_FRAME.zh)) return prompt;
  return prompt
    .replace(SKILL_DIRECTORY_FRAME.zh, () => SKILL_DIRECTORY_FRAME[lang])
    .replace("</available_skills>\n" + SKILL_LOAD_HINTS.zh, () => "</available_skills>\n" + SKILL_LOAD_HINTS[lang])
    .replace("</available_skills>\n" + SANDBOX_SKILL_HINTS.zh, () => "</available_skills>\n" + SANDBOX_SKILL_HINTS[lang]);
}

/** 只有元数据的 Skill（content 为空）：系统提示词目录只需要 name/description/location。 */
export function skillMetadata(skill: Resource<SkillConfig>): Skill {
  return {
    name: skill.name,
    description: skill.data.description,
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
