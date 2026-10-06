// 平台内置技能（目前只有 skill-creator）：源文件在 server/studio/builtin-skills/<name>/，由
// scripts/gen-builtin-skills.mjs 内嵌进 builtin-skills.generated.ts。
//
// 安装方式：Agent 开启「允许创建技能」（skillCreator）时，运行开始前确保工作空间里有一份同名技能资源
// （frontmatter.metadata.builtin = "true"）。复用现有技能的全部机制——load_skill / read_skill_file /
// 同步进沙箱 / run_skill_script——不需要为内置技能另写一套读取路径。内置文件有更新时（digest 变了）
// 自动覆盖成新版本。工作空间里已有用户自己上传的同名技能时不覆盖，返回 undefined。
import { BUILTIN_SKILL_FILES } from "./builtin-skills.generated";
import { saveSkillFiles } from "../skills";
import { resources, sha, type Context } from "../store";
import type { Resource, SkillConfig } from "../../shared/types";

export const SKILL_CREATOR_NAME = "skill-creator";
export const BUILTIN_SKILLS: Record<string, Record<string, string>> = BUILTIN_SKILL_FILES;

export function isBuiltinSkill(s: Pick<Resource, "name" | "data"> | undefined): boolean {
  return !!s && s.name in BUILTIN_SKILLS && (s.data as SkillConfig)?.frontmatter?.metadata?.builtin === "true";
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

const installing = new Map<string, Promise<Resource<SkillConfig> | undefined>>();

/** 确保工作空间里装着这份内置技能（同一工作空间并发调用只装一次）。 */
export async function ensureBuiltinSkill(ctx: Context, name: string): Promise<Resource<SkillConfig> | undefined> {
  const files = BUILTIN_SKILLS[name];
  if (!files) return undefined;
  const key = `${ctx.workspaceId}\0${name}`;
  const inflight = installing.get(key);
  if (inflight) return inflight;
  const p = (async () => {
    const existing = (await resources(ctx, "skill")).find((s) => s.name === name) as Resource<SkillConfig> | undefined;
    if (existing && !isBuiltinSkill(existing)) return undefined;
    if (existing && existing.data.digest === digestOf(files)) return existing;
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
