// 技能与提示词模板 → harness 原生 resources（spec §4 Phase 3）。
//
// 之前系统提示词里的技能目录是手写 JSON（`[{"name":…,"description":…}]`），显式调用技能
// 也没有入口。harness 自带：
//   - `formatSkillsForSystemPrompt(skills)`：agentskills.io 约定的 <available_skills> 目录；
//   - `AgentHarnessOptions.resources.skills / promptTemplates`：`lane.skill(name)` 与
//     `lane.promptFromTemplate(name, args)` 按名字查这里；
//   - `formatSkillInvocation` / `formatPromptTemplateInvocation`：harness 内部生成调用文本。
// 本文件只负责把 Studio 的资源变成这两种形状。技能正文仍来自 data/skills 下的文件
// （server/skills.ts 的 skillFile），filePath 是给模型看的虚拟位置——Studio 没有把技能
// 目录暴露成真实文件系统，模型读全文走 load_skill / read_skill_file 两个工具
// （Phase 9 接入沙箱 ExecutionEnv 后，filePath 会换成沙箱里的真实路径）。
import type { PromptTemplate, Skill } from "@earendil-works/pi-agent-core";
import { skillFile } from "../skills";
import type { Context } from "../store";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";

/** 模型可见的技能位置。与 read_skill_file 的 path 参数（技能根目录相对路径）对应。 */
export function skillLocation(name: string): string {
  return `skills/${name}/SKILL.md`;
}

export const SKILL_LOAD_HINT =
  "读取技能全文请调用 load_skill(name)；技能包内引用文件请调用 read_skill_file(name, path)。";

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
  ctx: Context,
  skills: Resource<SkillConfig>[],
): Promise<Skill[]> {
  const out: Skill[] = [];
  for (const s of skills) {
    const content = (await skillFile(ctx, s.id, "SKILL.md")).bytes.toString("utf8");
    out.push({ ...skillMetadata(s), content });
  }
  return out;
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
