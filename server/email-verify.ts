// 邮箱验证（参照 Notion / Linear / Vercel 的通用做法）：
//   - 注册（含初始化、接受邀请建号）与改邮箱后，给这个邮箱发一封验证邮件；链接是 <KUMI_PUBLIC_URL>/#/verify-email/<id>.<密文>，
//     令牌放在 # 后面（不进访问日志、不会被邮件安全扫描预取时消费），24 小时有效，用过即作废；数据库只存密文的 sha256，比对用常量时间。
//   - 点开链接 → 前端 POST /api/auth/verify-email → 标记 users.emailVerifiedAt，跳回应用提示「邮箱已验证」。不需要登录：令牌本身就是凭据。
//   - 未验证不阻止使用；账号设置的邮箱旁显示「未验证 · 重新发送」。重新发送限频：1 分钟 1 次、24 小时最多 5 次（按表里的记录算，多实例一致）。
//   - 改邮箱后变回未验证；链接绑定发出时的邮箱，改过邮箱的旧链接作废。
//   - 没配发信（KUMI_MAIL_PROVIDER 未设置，或 SES 占位没真正发出）时，验证链接写进服务端日志（log.info，字段 to / url），本地开发从日志点开。
//   - PLATFORM_ADMIN_EMAILS 里的人验证后，isPlatformAdmin 下一次调用就是 true（每次按环境变量与数据库现查，不用重启）。
import { randomBytes, timingSafeEqual } from "node:crypto";
import { IsNull, MoreThan } from "typeorm";
import { z } from "zod";
import { repo, isUniqueViolation } from "./db/data-source.ts";
import { EmailVerifications, Memberships, Users } from "./db/entities.ts";
import { audit, fail, id, now, parse, sha, transaction } from "./store";
import { checkCurrentPassword } from "./auth.ts";
import { sendNoticeMail } from "./mail.ts";
import { log } from "./log";
import { LOCALES, msg, translate, type Locale } from "../shared/i18n/index.ts";

export const EMAIL_VERIFY_TTL_MS = 24 * 3600_000;
export const RESEND_MIN_INTERVAL_MS = 60_000;
export const RESEND_MAX_PER_DAY = 5;

const MAIL = {
  subject: msg("验证你的 Kumi 邮箱"),
  text: msg("你好 {name}：\n\n请打开下面的链接，确认 {email} 是你的邮箱：\n{url}\n\n链接 24 小时内有效，只能用一次。如果不是你本人操作，忽略这封邮件即可。\n\n— Kumi"),
};
const localeOf = (l: string | null | undefined): Locale => ((LOCALES as readonly string[]).includes(String(l)) ? (l as Locale) : "zh");
const emailSchema = z.string().trim().email().max(200).transform((s) => s.toLowerCase());

export const verificationUrl = (baseUrl: string, token: string) => `${baseUrl.replace(/\/+$/, "")}/#/verify-email/${token}`;

/** 生成一条验证链接并发出（作废这个账号之前没用过的链接）。返回是否真的发出了邮件；没发出时链接写进日志 */
async function issue(user: { id: string; email: string; name: string; locale?: string | null }, baseUrl: string): Promise<{ emailed: boolean }> {
  const secret = randomBytes(24).toString("base64url");
  const rowId = id("ev");
  const t = now();
  await transaction(async () => {
    await repo(EmailVerifications).update({ userId: user.id, usedAt: IsNull(), expiresAt: MoreThan(t) }, { expiresAt: t });
    await repo(EmailVerifications).insert({ id: rowId, userId: user.id, email: user.email, tokenHash: sha(secret), createdAt: t, expiresAt: t + EMAIL_VERIFY_TTL_MS, usedAt: null });
  });
  const url = verificationUrl(baseUrl, `${rowId}.${secret}`);
  const locale = localeOf(user.locale);
  const params = { name: user.name, email: user.email, url };
  const emailed = await sendNoticeMail({ to: user.email, subject: translate(locale, MAIL.subject), text: translate(locale, MAIL.text, params), locale });
  if (!emailed) log.info("没有配置发信，邮箱验证链接写在这里（本地开发直接打开；生产请配置 KUMI_MAIL_PROVIDER）", { userId: user.id, to: user.email, url });
  return { emailed };
}

async function userRow(userId: string) {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, email: true, name: true, locale: true, emailVerifiedAt: true } });
  if (!u) fail(401, "请先登录");
  return u!;
}

/** 注册 / 建号之后发第一封验证邮件。失败只记日志，不影响注册 */
export async function sendEmailVerification(userId: string, baseUrl: string): Promise<void> {
  try {
    const u = await userRow(userId);
    if (u.emailVerifiedAt != null) return;
    await issue(u, baseUrl);
  } catch (e) {
    log.warn("邮箱验证邮件没有发出（可以在账号设置里重新发送）", { userId, err: e });
  }
}

/** 账号设置里的「重新发送」：已验证 409；1 分钟内发过、24 小时内已发 5 次 429 */
export async function resendEmailVerification(userId: string, baseUrl: string): Promise<{ email: string; emailed: boolean }> {
  const u = await userRow(userId);
  if (u.emailVerifiedAt != null) fail(409, "邮箱已经验证过了");
  const t = now();
  const recent = await repo(EmailVerifications).find({ where: { userId, createdAt: MoreThan(t - 24 * 3600_000) }, select: { id: true, createdAt: true }, order: { createdAt: "DESC" } });
  if (recent[0] && t - recent[0].createdAt < RESEND_MIN_INTERVAL_MS) fail(429, "验证邮件刚发过，请 1 分钟后再试");
  if (recent.length >= RESEND_MAX_PER_DAY) fail(429, "今天发送验证邮件的次数已达上限，请明天再试");
  return { email: u.email, ...(await issue(u, baseUrl)) };
}

/** 标记已验证并在这个人所在的每个工作空间记一条审计（工作空间所有者在审计页能看到） */
async function markVerified(userId: string, email: string, via: "link" | "provider"): Promise<boolean> {
  const t = now();
  const r = await repo(Users).update({ id: userId, email, emailVerifiedAt: IsNull() }, { emailVerifiedAt: t });
  if (!r.affected) return false;
  const ms = await repo(Memberships).find({ where: { userId }, select: { workspaceId: true, userId: true, role: true } });
  for (const m of ms) await audit({ workspaceId: m.workspaceId, userId, role: m.role as "owner" }, "user.email.verified", userId, { email, via });
  return true;
}

/**
 * 点开验证链接（不需要登录）。令牌格式 <id>.<密文>：按 id 找行，密文的哈希用常量时间比对；
 * 无效 404，用过 / 过期 / 邮箱已改 410。占用令牌（usedAt）用条件更新，并发点两次只有一次成功。
 */
export async function verifyEmailToken(token: unknown): Promise<{ email: string }> {
  const raw = typeof token === "string" ? token : "";
  const dot = raw.indexOf(".");
  if (dot <= 0 || raw.length > 200) fail(404, "验证链接无效");
  const rowId = raw.slice(0, dot);
  const secret = raw.slice(dot + 1);
  const row = await repo(EmailVerifications).findOneBy({ id: rowId });
  const a = Buffer.from(sha(secret));
  const b = Buffer.from(row?.tokenHash ?? "0".repeat(64));
  const match = a.length === b.length && timingSafeEqual(a, b);
  if (!row || !match) fail(404, "验证链接无效");
  if (row!.usedAt != null) fail(410, "这个验证链接已经用过了");
  if (row!.expiresAt <= now()) fail(410, "验证链接已过期，请在账号设置里重新发送");
  return transaction(async () => {
    const used = await repo(EmailVerifications).update({ id: rowId, usedAt: IsNull() }, { usedAt: now() });
    if (!used.affected) fail(410, "这个验证链接已经用过了");
    const u = await repo(Users).findOne({ where: { id: row!.userId }, select: { id: true, email: true, emailVerifiedAt: true } });
    if (!u || u.email !== row!.email) fail(410, "邮箱已经改过，这个验证链接已失效");
    if (u!.emailVerifiedAt == null) await markVerified(u!.id, u!.email, "link");
    return { email: u!.email };
  });
}

/**
 * 改邮箱（账号设置）：核对当前密码；新邮箱被任何账号占用（不论是否已验证）都 409（users.email 唯一约束裁决）；
 * 改后变回未验证、作废旧链接、给新邮箱发验证邮件。登录会话保留。
 */
export async function changeEmail(userId: string, input: unknown, baseUrl: string): Promise<{ email: string; emailed: boolean }> {
  const b = parse(z.object({ email: emailSchema, password: z.string().min(1).max(128) }), input);
  await checkCurrentPassword(userId, b.password);
  const u = await userRow(userId);
  if (u.email === b.email) fail(400, "新邮箱和当前邮箱相同");
  await transaction(async () => {
    try {
      await repo(Users).update({ id: userId }, { email: b.email, emailVerifiedAt: null });
    } catch (e) {
      if (isUniqueViolation(e)) fail(409, "这个邮箱已注册");
      throw e;
    }
  });
  const ms = await repo(Memberships).find({ where: { userId }, select: { workspaceId: true, userId: true, role: true } });
  for (const m of ms) await audit({ workspaceId: m.workspaceId, userId, role: m.role as "owner" }, "user.email.change", userId, { from: u.email, to: b.email });
  const r = await issue({ ...u, email: b.email }, baseUrl);
  return { email: b.email, ...r };
}

/**
 * 第三方身份提供方（OIDC / OAuth 登录）声明的邮箱：只有 email_verified 明确为 true（部分提供方给字符串 "true"）、
 * 且与账号邮箱一致时，才直接视为已验证。Kumi 目前没有第三方登录（server/oauth.ts 是 MCP / 系统集成的授权，不是登录），
 * 接入 SSO 时在建号 / 登录回调里调用这个函数。
 */
export async function acceptProviderVerifiedEmail(userId: string, claims: { email?: unknown; email_verified?: unknown }): Promise<boolean> {
  if (claims.email_verified !== true && claims.email_verified !== "true") return false;
  const email = String(claims.email ?? "").trim().toLowerCase();
  if (!email) return false;
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true } });
  if (!u || u.email !== email) return false;
  if (u.emailVerifiedAt != null) return true;
  return markVerified(u.id, u.email, "provider");
}
