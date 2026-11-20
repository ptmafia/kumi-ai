/**
 * 企划搭建按目标企划挂的技能（设计 2026-11-19 §5.4-8；照 mastra wireframe-designer wireframeSkills）：
 *   - LP 类型技能 lp-type-<类型> 只挂当前类型的那一个（类型之间互相矛盾：文章型禁止首屏 CTA，长页型要求首屏 CTA）；用户自己写的类型、other 不挂；
 *   - 品味技能按产物语言二选一：日文 jp-page-taste，其他 web-de-slop（两者的密度默认方向相反，不能同时挂）。
 * 写进这次运行的有效配置 cfg.planSkills（shared/builtin-skills.ts builtinNamesFor 只认 PLAN_VARIANT_SKILLS 里的），运行开始、进入搭建、
 * module_create 定下目标时各算一次；读不到企划（还没建、没权限）时不挂。
 */
import type { Context } from "../store";
import type { AgentConfig, SessionBuild } from "../../shared/types.ts";
import { lpTypeSkillOf, tasteSkillOf } from "../../shared/plans/schema.ts";

export async function planSkillsFor(ctx: Context, planId: string | null | undefined): Promise<string[]> {
  if (!planId) return [];
  try {
    const { loadPlan } = await import("./service.ts");
    const p = await loadPlan(ctx, planId, "view");
    const t = lpTypeSkillOf(p.draft.intake.lpType);
    return [...(t ? [t] : []), tasteSkillOf(p.draft.intake.language)];
  } catch {
    return [];
  }
}

/** 企划搭建时给有效配置补上 planSkills；不是企划搭建原样返回 */
export async function withPlanSkills<T extends Pick<AgentConfig, "planEditor">>(ctx: Context, cfg: T, build: SessionBuild | null | undefined): Promise<T & { planSkills?: string[] }> {
  const cur = cfg as T & { planSkills?: string[] };
  if (cfg.planEditor !== true || build?.kind !== "plan" || !build.active) return cur.planSkills ? { ...cur, planSkills: undefined } : cur;
  return { ...cur, planSkills: await planSkillsFor(ctx, build.target?.id) };
}
