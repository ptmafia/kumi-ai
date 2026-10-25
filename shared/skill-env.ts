/**
 * 技能的环境变量（feat/skill-env）：技能在 SKILL.md 的 frontmatter 里声明脚本要用的环境变量名，值由人在技能详情「环境变量」里填，
 * 只在 run_skill_script 执行这个技能的脚本时注入（server/skill-env.ts、docs/SANDBOX.md「沙箱里没有哪些凭据」）。
 *
 * 写法（Agent Skills 规范里 metadata 的值都是字符串，所以是一个字符串，名字之间用逗号或空格分开）：
 *   metadata:
 *     env: "OPENAI_API_KEY, SERPAPI_KEY"
 * 前后端共用、纯函数。
 */

/** 变量名：大写字母、数字、下划线，不以数字开头 */
export const SKILL_ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
export const SKILL_ENV_MAX_VARS = 20;
export const SKILL_ENV_MAX_NAME = 64;
/** 一个值最长多少字符（服务账号 JSON 这类整段内容也放得下） */
export const SKILL_ENV_MAX_VALUE = 32_000;

/** 系统变量（解释器、加载器、Shell 自己要用的）与平台自己注入的 SKILL_NAME：技能不能声明，免得覆盖 */
export const RESERVED_ENV_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PWD",
  "OLDPWD",
  "SHLVL",
  "HOSTNAME",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LANGUAGE",
  "TZ",
  "IFS",
  "ENV",
  "MAIL",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONSTARTUP",
  "SKILL_NAME",
]);
export const RESERVED_ENV_PREFIXES = ["LD_", "DYLD_", "LC_", "BASH_"];

export function isReservedEnvName(name: string): boolean {
  return RESERVED_ENV_NAMES.has(name) || RESERVED_ENV_PREFIXES.some((p) => name.startsWith(p));
}

/** metadata.env 格式不对的原因（服务端 server/skills.ts 按它给出文案）：不是字符串、名字不合规、是系统变量、超过上限 */
export type DeclaredEnvError =
  | "not_string"
  | "bad_name"
  | "reserved"
  | "too_many";

/** metadata.env 解析出的变量名（去重、保持顺序）。格式不对时给 error 与出问题的名字；没有声明时 names 为空 */
export function parseDeclaredEnv(metadata: unknown): {
  names: string[];
  error?: DeclaredEnvError;
  name?: string;
} {
  const raw =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).env
      : undefined;
  if (raw === undefined || raw === null) return { names: [] };
  if (typeof raw !== "string") return { names: [], error: "not_string" };
  const names: string[] = [];
  for (const n of raw.split(/[\s,]+/).filter(Boolean)) {
    if (n.length > SKILL_ENV_MAX_NAME || !SKILL_ENV_NAME.test(n))
      return { names: [], error: "bad_name", name: n.slice(0, 80) };
    if (isReservedEnvName(n)) return { names: [], error: "reserved", name: n };
    if (!names.includes(n)) names.push(n);
  }
  if (names.length > SKILL_ENV_MAX_VARS)
    return { names: [], error: "too_many" };
  return { names };
}

/** 技能声明的环境变量名（已通过上传校验的技能；坏数据当没有声明） */
export function declaredEnvOf(
  skill: { data?: { frontmatter?: { metadata?: unknown } } } | null | undefined,
): string[] {
  const r = parseDeclaredEnv(skill?.data?.frontmatter?.metadata);
  return r.error ? [] : r.names;
}

/** 范围：workspace 工作空间共用（所有者填）；user 只给自己用。执行时个人的值优先 */
export type SkillEnvScope = "workspace" | "user";
/** 一个值的状态（永远不含值本身） */
export type SkillEnvValueInfo = {
  updatedAt: number;
  updatedBy: { id: string; name: string };
};
/** GET /skills/:id/env 的一项 */
export type SkillEnvVar = {
  name: string;
  workspace: SkillEnvValueInfo | null;
  user: SkillEnvValueInfo | null;
};
export type SkillEnvStatus = { vars: SkillEnvVar[]; canEditWorkspace: boolean };
