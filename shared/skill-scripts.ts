/**
 * 技能包里的脚本，按 Agent Skills 规范：可执行脚本放在 scripts/ 下（run_skill_script 只执行这里的、技能列表标「含脚本」）；
 * 扩展名是 server/engine/sandbox.ts 按扩展名选解释器的那几种。纯函数，前后端共用。
 */
export const SCRIPT_EXT = /\.(py|js|mjs|ts|sh)$/;
export const SPEC_DIRS = ["scripts/", "assets/", "references/"];
const safe = (path: string) => !path.startsWith("/") && !path.split("/").includes("..");

export function isSkillScriptPath(path: string): boolean {
  return path.startsWith("scripts/") && SCRIPT_EXT.test(path) && safe(path);
}

/**
 * 放错位置的脚本：脚本扩展名、却不在 scripts/ 下（像 mii 官方包那样与 SKILL.md 平铺）。
 * 规范里 assets/（模板、产出要用的文件）与 references/（文档）下的代码文件不是给执行的，不算。
 */
export function misplacedSkillScripts(paths: readonly string[]): string[] {
  return paths.filter((p) => SCRIPT_EXT.test(p) && safe(p) && !SPEC_DIRS.some((d) => p.startsWith(d)));
}
