/**
 * 按搭建目标给有效配置补上的运行时开关（不存，运行开始、进入搭建、module_create 定下目标时各算一次）：
 * - 企划搭建：按目标企划挂的类型 / 品味技能（server/plans/skills.ts withPlanSkills → cfg.planSkills）；
 * - 落地页搭建的目标是站内触达的创意（计划 2026-11-22-ptengine-native Task 27）：cfg.onsiteCreative = true，
 *   落地页这一组技能换成 onsite-messaging（shared/builtin-skills.ts builtinNamesFor），按资产 id 的类型前缀判断，不查库。
 */
import type { Context } from "../store";
import type { AgentConfig, SessionBuild } from "../../shared/types.ts";
import { isOnsiteAssetId } from "../../shared/modules/registry.ts";
import { withPlanSkills } from "../plans/skills.ts";

let onsiteMode = true;
/** 测试 / 小对照用：关掉「站内触达目标换做法与技能」（基线 = 按落地页搭建的做法与技能） */
export function _setOnsiteModeForTests(on: boolean): void {
  onsiteMode = on;
}
/** 这个搭建的目标是站内触达的创意（落地页模块的另一种文档）：做法、技能、工具都按站内触达 */
export const isOnsiteBuild = (b: Pick<SessionBuild, "kind" | "target"> | null | undefined): boolean => onsiteMode && b?.kind === "landing_page" && isOnsiteAssetId(b.target?.id);

export async function withTargetSkills<T extends Pick<AgentConfig, "planEditor" | "landingPageEditor">>(ctx: Context, cfg: T, build: SessionBuild | null | undefined): Promise<T & { planSkills?: string[]; onsiteCreative?: boolean }> {
  const out = (await withPlanSkills(ctx, cfg, build)) as T & { planSkills?: string[]; onsiteCreative?: boolean };
  const onsite = cfg.landingPageEditor === true && !!build?.active && isOnsiteBuild(build);
  if (onsite) return { ...out, onsiteCreative: true };
  return out.onsiteCreative ? { ...out, onsiteCreative: undefined } : out;
}
