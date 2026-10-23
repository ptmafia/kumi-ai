// 技能的环境变量（feat/skill-env；声明与校验见 shared/skill-env.ts，边界见 docs/SANDBOX.md「沙箱里没有哪些凭据」）：
// - 存：skill_env_values，技能 × 变量名 × 范围一行，值用 store 的 encrypt 加密（与系统集成凭据同一把主密钥）。
//   工作空间共用的值（userId 空串）只有所有者能写 / 删，与系统集成的全空间凭据同一规则；个人的值成员以上自己写自己的。
// - 读：只回「有没有、谁、什么时候」，任何接口都不回值本身。
// - 用：只有 run_skill_script 执行声明了这些变量的技能的脚本时取值（skillEnvValues），个人的值优先于共用值。
//   系统集成是「每个人凭据的集成不回落全空间」——那里范围是集成定义定死的（OAuth 账号就是人的身份），同一个字段不会两边都有；
//   环境变量没有定义级的范围，同一个变量常见做法是团队一把、个人可换成自己的（GitHub 仓库级覆盖组织级、Vercel 同理），所以回落到共用值。
// - 同意：某人第一次让这个技能的脚本拿到一组变量时要确认一次（tools.ts 的 run_skill_script 走强制确认），确认后按
//   「技能内容摘要 + 变量名」记住；技能换了脚本或多了变量会再问。
import { In } from "typeorm";
import { repo } from "./db/data-source.ts";
import { SkillEnvConsents, SkillEnvValues, Users } from "./db/entities.ts";
import {
  decrypt,
  encrypt,
  fail,
  now,
  requireOwner,
  requireRun,
  resource,
  sha,
  transaction,
  type Context,
} from "./store";
import { invalidateWorkspaceSecrets } from "./redact";
import {
  declaredEnvOf,
  SKILL_ENV_MAX_VALUE,
  type SkillEnvScope,
  type SkillEnvStatus,
  type SkillEnvValueInfo,
} from "../shared/skill-env.ts";
import type { Resource, SkillConfig } from "../shared/types";

const WORKSPACE = "";
const rowUser = (ctx: Context, scope: SkillEnvScope) =>
  scope === "workspace" ? WORKSPACE : ctx.userId;

async function namesOf(ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  const rows = await repo(Users).find({
    where: { id: In(uniq) },
    select: { id: true, name: true },
  });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** 技能声明的每个变量：共用的值、调用者自己的值各自有没有（不含值） */
export async function skillEnvStatus(
  ctx: Context,
  skillId: string,
): Promise<SkillEnvStatus> {
  const skill = (await resource(
    ctx,
    skillId,
    "skill",
  )) as Resource<SkillConfig>;
  const names = declaredEnvOf(skill);
  const users = ctx.userId ? [WORKSPACE, ctx.userId] : [WORKSPACE];
  const rows = names.length
    ? await repo(SkillEnvValues).find({
        where: {
          skillId: skill.id,
          workspaceId: ctx.workspaceId,
          userId: In(users),
        },
        select: { name: true, userId: true, updatedBy: true, updatedAt: true },
      })
    : [];
  const who = await namesOf(rows.map((r) => r.updatedBy));
  const info = (
    r: (typeof rows)[number] | undefined,
  ): SkillEnvValueInfo | null =>
    r
      ? {
          updatedAt: r.updatedAt,
          updatedBy: { id: r.updatedBy, name: who.get(r.updatedBy) ?? "" },
        }
      : null;
  return {
    vars: names.map((name) => ({
      name,
      workspace: info(
        rows.find((r) => r.name === name && r.userId === WORKSPACE),
      ),
      user: ctx.userId
        ? info(rows.find((r) => r.name === name && r.userId === ctx.userId))
        : null,
    })),
    canEditWorkspace: ctx.role === "owner",
  };
}

function checkScope(ctx: Context, scope: SkillEnvScope) {
  if (scope === "workspace") requireOwner(ctx);
  else {
    requireRun(ctx);
    if (!ctx.userId) fail(400, "个人的值要登录后自己填写");
  }
}

async function declaredSkill(
  ctx: Context,
  skillId: string,
  name: string,
): Promise<Resource<SkillConfig>> {
  const skill = (await resource(
    ctx,
    skillId,
    "skill",
  )) as Resource<SkillConfig>;
  if (!declaredEnvOf(skill).includes(name))
    fail(400, "这个技能没有声明环境变量「{name}」", {
      name: name.slice(0, 80),
    });
  return skill;
}

/** 写入 / 替换一个值（整份替换，前后空白去掉）；返回新的状态（不含值） */
export async function setSkillEnv(
  ctx: Context,
  skillId: string,
  name: string,
  scope: SkillEnvScope,
  value: string,
): Promise<SkillEnvStatus> {
  const skill = await declaredSkill(ctx, skillId, name);
  checkScope(ctx, scope);
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) fail(400, "请填写环境变量的值");
  if (v.length > SKILL_ENV_MAX_VALUE || v.includes("\0"))
    fail(400, "环境变量的值最长 32000 个字符，不能含空字符");
  const userId = rowUser(ctx, scope);
  await transaction(async () => {
    await repo(SkillEnvValues).delete({
      skillId: skill.id,
      name,
      userId,
      workspaceId: ctx.workspaceId,
    });
    await repo(SkillEnvValues).insert({
      skillId: skill.id,
      name,
      userId,
      workspaceId: ctx.workspaceId,
      secret: encrypt(v),
      updatedBy: ctx.userId || "",
      updatedAt: now(),
    });
  });
  // 提交之后再让脱敏清单重载：脚本输出、运行记录里出现这个值时遮掉
  invalidateWorkspaceSecrets(ctx.workspaceId);
  return skillEnvStatus(ctx, skill.id);
}

/** 删除一个值 */
export async function clearSkillEnv(
  ctx: Context,
  skillId: string,
  name: string,
  scope: SkillEnvScope,
): Promise<SkillEnvStatus> {
  const skill = await declaredSkill(ctx, skillId, name);
  checkScope(ctx, scope);
  await repo(SkillEnvValues).delete({
    skillId: skill.id,
    name,
    userId: rowUser(ctx, scope),
    workspaceId: ctx.workspaceId,
  });
  return skillEnvStatus(ctx, skill.id);
}

/** 执行时这个人能用的值：只取技能声明的变量，个人的值优先于共用值；missing 是声明了但两边都没有的 */
export async function skillEnvValues(
  ctx: Context,
  skill: Resource<SkillConfig>,
): Promise<{
  names: string[];
  values: Record<string, string>;
  missing: string[];
}> {
  const names = declaredEnvOf(skill);
  if (!names.length) return { names, values: {}, missing: [] };
  const users = ctx.userId ? [WORKSPACE, ctx.userId] : [WORKSPACE];
  const rows = await repo(SkillEnvValues).find({
    where: {
      skillId: skill.id,
      workspaceId: ctx.workspaceId,
      userId: In(users),
      name: In(names),
    },
  });
  const values: Record<string, string> = {};
  for (const name of names) {
    const own = rows.find(
      (r) => r.name === name && r.userId === ctx.userId && ctx.userId,
    );
    const shared = rows.find((r) => r.name === name && r.userId === WORKSPACE);
    for (const r of [own, shared]) {
      if (!r) continue;
      try {
        const v = decrypt(r.secret);
        if (v) {
          values[name] = v;
          break;
        }
      } catch {
        // 解不开（主密钥换过）当没有：界面上照样显示已设置，执行时按缺这个变量提示重新填写
      }
    }
  }
  return { names, values, missing: names.filter((n) => !(n in values)) };
}

/** 「这个技能的脚本拿到这组变量」的同意记号：技能内容变了（换了脚本）或变量变了都算新的一组 */
export function envConsentKey(
  skill: Resource<SkillConfig>,
  names: string[],
): string {
  return sha(
    `${skill.data?.digest ?? ""}\0${[...names].sort().join(",")}`,
  ).slice(0, 40);
}

export async function hasEnvConsent(
  ctx: Context,
  skillId: string,
  key: string,
): Promise<boolean> {
  if (!ctx.userId) return false;
  const row = await repo(SkillEnvConsents).findOne({
    where: { skillId, userId: ctx.userId, workspaceId: ctx.workspaceId },
    select: { skillId: true, varsKey: true },
  });
  return row?.varsKey === key;
}

export async function recordEnvConsent(
  ctx: Context,
  skillId: string,
  key: string,
): Promise<void> {
  if (!ctx.userId) return;
  await transaction(async () => {
    await repo(SkillEnvConsents).delete({
      skillId,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    });
    await repo(SkillEnvConsents).insert({
      skillId,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
      varsKey: key,
      createdAt: now(),
    });
  });
}

/** 一个工作空间里全部环境变量的密文（脱敏清单用，server/redact.ts collectWorkspaceSecrets 解密） */
export async function skillEnvSecrets(workspaceId: string): Promise<string[]> {
  const rows = await repo(SkillEnvValues).find({
    where: { workspaceId },
    select: { skillId: true, name: true, userId: true, secret: true },
  });
  return rows.map((r) => r.secret).filter(Boolean);
}

/** 技能删除时一起删（server/assets/hooks.ts onPurge("skill")） */
export async function forgetSkillEnv(
  workspaceId: string,
  skillId: string,
): Promise<void> {
  await repo(SkillEnvValues).delete({ workspaceId, skillId });
  await repo(SkillEnvConsents).delete({ workspaceId, skillId });
}
