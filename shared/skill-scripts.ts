/**
 * 技能包里哪些文件算「脚本」（run_skill_script 能执行、技能列表标「含脚本」）：包内任意位置、这几种扩展名
 * （server/engine/sandbox.ts 按扩展名选解释器）。scripts/ 是惯例但不是要求——像 mii 这样由官方安装脚本装出来的技能，
 * 脚本和 SKILL.md 平铺在同一层，SKILL.md 也按「同目录」写用法。纯函数，前后端共用。
 */
export function isSkillScriptPath(path: string): boolean {
  return /\.(py|js|mjs|ts|sh)$/.test(path) && !path.startsWith("/") && !path.split("/").includes("..");
}
