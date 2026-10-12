// 平台管理员（超级管理员）：能看到「账号菜单 → 平台管理」（商店管理、订阅 / 价目），不管在工作空间里是什么角色。
// 由环境变量指定，两项取并集（改环境变量要重启服务）：
//   PLATFORM_ADMIN_USER_IDS  逗号分隔的用户 ID（「账号菜单 → 账号设置」里能看到），立即生效；
//   PLATFORM_ADMIN_EMAILS    逗号分隔的邮箱，不区分大小写——只对邮箱已验证（users.emailVerifiedAt 有值）的账号生效。
// 不按未验证的邮箱认人（审查 I1）：Kumi 允许开放注册、所有者能用任意邮箱建成员，按邮箱认人会被抢注冒充。
// 名单里的人点开验证邮件（server/email-verify.ts）后，下一次检查就是平台管理员——每次现查，不用重启。API Key 永远不是平台管理员。
import { repo } from "./db/data-source.ts";
import { Users } from "./db/entities.ts";

const list = (v: string | undefined, lower = false) =>
  new Set(
    String(v ?? "")
      .split(",")
      .map((e) => (lower ? e.trim().toLowerCase() : e.trim()))
      .filter(Boolean),
  );

export async function isPlatformAdmin(userId: string): Promise<boolean> {
  if (!userId) return false;
  if (list(process.env.PLATFORM_ADMIN_USER_IDS).has(userId)) return true;
  const emails = list(process.env.PLATFORM_ADMIN_EMAILS, true);
  if (!emails.size) return false;
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true } });
  return !!u && u.emailVerifiedAt != null && emails.has(String(u.email).trim().toLowerCase());
}

/**
 * 账号设置里显示的平台管理员身份来源：via = 按用户 ID / 按已验证的邮箱；pendingEmail = 邮箱在名单里但还没验证（提示「验证邮箱后成为平台管理员」）。
 * 不是也不在名单里 → null（账号设置不显示这一行）。
 */
export async function platformAdminStatus(userId: string): Promise<{ via: "userId" | "email" | null; pendingEmail: boolean } | null> {
  if (!userId) return null;
  if (list(process.env.PLATFORM_ADMIN_USER_IDS).has(userId)) return { via: "userId", pendingEmail: false };
  const emails = list(process.env.PLATFORM_ADMIN_EMAILS, true);
  if (!emails.size) return null;
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true } });
  if (!u || !emails.has(String(u.email).trim().toLowerCase())) return null;
  return u.emailVerifiedAt != null ? { via: "email", pendingEmail: false } : { via: null, pendingEmail: true };
}

/** 计费的平台管理接口（订阅、价目、确认到账、登记线下账单）统一用这个：API Key 一律 403（计划 §C 第 5 条；商店的原文案不动） */
export async function requirePlatformAdminFor(ctx: { userId: string; apiKeyId?: string }): Promise<void> {
  const { fail } = await import("./store.ts");
  if (ctx.apiKeyId || !(await isPlatformAdmin(ctx.userId))) fail(403, "只有平台管理员可以操作");
}
