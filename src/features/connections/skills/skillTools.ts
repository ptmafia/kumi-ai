/**
 * 工具并进技能（一致性审查附录 A-10）的纯函数：自定义工具附带在技能下（工具数据上的 skillId），内置工具单独成组。
 * 运行时工具仍按工具资源编译，所以：
 *   - Kumi：在「Kumi 助手」里关掉一个技能 = 一并关掉它附带的工具（disabled.tools）；打开时一并打开；
 *   - Agent：绑定 / 解绑技能 = 一并绑定 / 解绑它附带的工具（toolIds）。
 * node 测试直接加载。
 */
import type { Resource } from "../../../../shared/types";

type R = Pick<Resource, "id" | "kind" | "data">;

/** 技能附带的工具 */
export const toolsOfSkill = <T extends R>(resources: readonly T[], skillId: string): T[] => resources.filter((r) => r.kind === "tool" && r.data?.skillId === skillId);

/** 内置工具（指标计算器、当前时间、示例营销指标）：示例营销指标只在演示模式（还没有模型连接）时列出 */
export function builtinTools<T extends R>(resources: readonly T[], o: { demo: boolean }): T[] {
  return resources.filter((r) => r.kind === "tool" && r.data?.type === "builtin" && (o.demo || r.data?.builtin !== "metrics_demo"));
}

/** 没归到任何技能下的自定义工具（技能已删、迁移前新建的）：仍要能看到、能管理 */
export function looseTools<T extends R>(resources: readonly T[]): T[] {
  const skills = new Set(resources.filter((r) => r.kind === "skill").map((r) => r.id));
  return resources.filter((r) => r.kind === "tool" && r.data?.type !== "builtin" && !skills.has(String(r.data?.skillId ?? "")));
}

/** 一个列表里加上 / 去掉若干 id（保持原顺序，不重复） */
export function withIds(list: readonly string[], ids: readonly string[], on: boolean): string[] {
  if (!on) return list.filter((x) => !ids.includes(x));
  return [...list, ...ids.filter((x) => !list.includes(x))];
}

/** Kumi：技能开关带上附带的工具（off 列表里加 / 去掉这些工具） */
export function kumiSkillToggle(disabled: { skills: string[]; tools: string[] }, resources: readonly R[], skillId: string, on: boolean): { skills: string[]; tools: string[] } {
  const tools = toolsOfSkill(resources, skillId).map((t) => t.id);
  return { skills: withIds(disabled.skills, [skillId], !on), tools: withIds(disabled.tools, tools, !on) };
}

/** Agent：绑定技能时一并绑定附带的工具，解绑时一并解绑 */
export function agentSkillToggle(d: { skillIds: string[]; toolIds: string[] }, resources: readonly R[], skillId: string, on: boolean): { skillIds: string[]; toolIds: string[] } {
  const tools = toolsOfSkill(resources, skillId).map((t) => t.id);
  return { skillIds: withIds(d.skillIds, [skillId], on), toolIds: withIds(d.toolIds, tools, on) };
}
