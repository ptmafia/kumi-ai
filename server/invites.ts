// 成员邀请（生产加固 2026-10-07，安全审查 C1）。
//
// 以前「添加成员」= 用所有者填的邮箱 + 初始密码建账号，邮箱已存在就静默复用那个账号。没有邮箱验证时，
// 攻击者可以先用别人的邮箱注册（或在自己的空间里「添加」它），之后任何空间邀请这个邮箱，攻击者的账号就直接进去了。
// 现在只能发一次性邀请链接：token 只存哈希、绑定邮箱与角色、7 天过期、用过即作废；
//   - 这个邮箱还没有账号：受邀人打开链接自己设姓名与密码，建号并加入；
//   - 已有账号：必须先以这个邮箱登录，再接受。
// 不发邮件：所有者把链接复制给对方（或接入邮件服务后由它发送）。
import { randomBytes } from "node:crypto";
import { In, IsNull } from "typeorm";
import { z } from "zod";
import { isUniqueViolation, repo } from "./db/data-source.ts";
import { Invites, Memberships, Users, Workspaces, type InviteRow } from "./db/entities.ts";
import { audit, fail, hashPassword, id, now, requireOwner, sha, transaction, type Context } from "./store";
import { checkEditorSeat, checkMemberSlot } from "./billing/limits.ts";

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
const emailSchema = z.string().trim().email().max(200).transform((s) => s.toLowerCase());
const roleSchema = z.enum(["editor", "member", "viewer"]);

export type PendingInvite = Pick<InviteRow, "id" | "email" | "role" | "createdAt" | "expiresAt" | "invitedBy">;
const pub = (r: InviteRow): PendingInvite => ({ id: r.id, email: r.email, role: r.role, createdAt: r.createdAt, expiresAt: r.expiresAt, invitedBy: r.invitedBy });

export async function createInvite(
  ctx: Context,
  input: { email: string; role: string },
  o: { ttlMs?: number; reissuedFrom?: string } = {},
): Promise<{ token: string; invite: PendingInvite }> {
  requireOwner(ctx);
  // 参数不对给 400 人话（稳定性反馈 M7：以前 schema.parse 抛 ZodError，冒成 500「服务出错了」）
  const body = (input && typeof input === "object" ? input : {}) as { email?: unknown; role?: unknown };
  const parsedEmail = emailSchema.safeParse(body.email);
  if (!parsedEmail.success) fail(400, "邮箱格式不对，请检查后再试");
  if (body.role === "owner") fail(400, "不能邀请为所有者：每个工作空间只有一位所有者。请选编辑者、成员或查看者");
  const parsedRole = roleSchema.safeParse(body.role);
  if (!parsedRole.success) fail(400, "请选择角色：编辑者、成员或查看者");
  const email = parsedEmail.data!;
  const role = parsedRole.data!;
  const existing = await repo(Users).findOne({ where: { email }, select: { id: true } });
  if (existing && (await repo(Memberships).existsBy({ workspaceId: ctx.workspaceId, userId: existing.id }))) fail(409, "这个用户已经是成员");
  // 套餐（计费 B4，设计 6.4）：邀请编辑者占一个编辑者席位，邀请成员 / 查看者占一个成员名额；同一邮箱的旧邀请会作废，不重复算
  await checkSeatFor(ctx.workspaceId, role, email);
  const token = randomBytes(24).toString("base64url");
  const row: InviteRow = {
    id: id("inv"),
    workspaceId: ctx.workspaceId,
    email,
    role,
    tokenHash: sha(token),
    invitedBy: ctx.userId,
    createdAt: now(),
    expiresAt: now() + (o.ttlMs ?? INVITE_TTL_MS),
    acceptedAt: null,
    acceptedBy: null,
    revokedAt: null,
  };
  await transaction(async () => {
    // 同一邮箱只保留最新的一条有效邀请
    await repo(Invites).update({ workspaceId: ctx.workspaceId, email, acceptedAt: IsNull(), revokedAt: IsNull() }, { revokedAt: now() });
    await repo(Invites).insert(row);
  });
  if (o.reissuedFrom) await audit(ctx, "member.invite.reissue", row.id, { email, role, previous: o.reissuedFrom });
  else await audit(ctx, "member.invite", row.id, { email, role });
  return { token, invite: pub(row) };
}

/**
 * 重新生成邀请链接（对方说链接丢了、过期了）：旧链接立即作废，按同一邮箱与角色发一条新的、重新计 7 天。
 * 已接受、已撤销的邀请不能再生成（撤销了就重新邀请）。
 */
export async function reissueInvite(ctx: Context, inviteId: string, o: { ttlMs?: number } = {}): Promise<{ token: string; invite: PendingInvite }> {
  requireOwner(ctx);
  const old = await repo(Invites).findOneBy({ id: inviteId, workspaceId: ctx.workspaceId });
  if (!old || old.acceptedAt || old.revokedAt) fail(404, "邀请不存在、已被接受或已撤销");
  // createInvite 会在同一事务里作废这个邮箱的其他待接受邀请（包括这一条）
  return createInvite(ctx, { email: old!.email, role: old!.role }, { ...o, reissuedFrom: old!.id });
}

export async function listInvites(ctx: Context): Promise<PendingInvite[]> {
  requireOwner(ctx);
  const rows = await repo(Invites).find({ where: { workspaceId: ctx.workspaceId, acceptedAt: IsNull(), revokedAt: IsNull() }, order: { createdAt: "DESC" } });
  // 过期的也列出来（界面标「已过期」并提供「重新生成链接」）；过期 30 天后由保留期清理删除
  return rows.map(pub);
}

export async function revokeInvite(ctx: Context, inviteId: string): Promise<void> {
  requireOwner(ctx);
  await repo(Invites).update({ id: inviteId, workspaceId: ctx.workspaceId, acceptedAt: IsNull() }, { revokedAt: now() });
  await audit(ctx, "member.invite.revoke", inviteId, {});
}

async function usable(token: string): Promise<InviteRow> {
  if (typeof token !== "string" || token.length < 16 || token.length > 100) fail(404, "邀请链接无效");
  const row = await repo(Invites).findOneBy({ tokenHash: sha(token) });
  if (!row) fail(404, "邀请链接无效");
  if (row!.acceptedAt || row!.revokedAt) fail(410, "这个邀请链接已经用过或被撤销，请向工作空间所有者重新索取");
  if (row!.expiresAt <= now()) fail(410, "这个邀请链接已过期，请向工作空间所有者重新索取");
  return row!;
}

/** 打开邀请链接时展示的信息（不需要登录；不含任何密钥）。 */
export async function inviteInfo(token: string) {
  const row = await usable(token);
  const ws = await repo(Workspaces).findOne({ where: { id: row.workspaceId }, select: { id: true, name: true } });
  const inviter = await repo(Users).findOne({ where: { id: row.invitedBy }, select: { id: true, name: true } });
  return {
    workspaceName: ws?.name ?? "",
    inviterName: inviter?.name ?? "",
    email: row.email,
    role: row.role,
    expiresAt: row.expiresAt,
    accountExists: await repo(Users).existsBy({ email: row.email }),
  };
}

/**
 * 接受邀请。已登录（userId）：账号邮箱必须与邀请一致。未登录：只有这个邮箱还没有账号时才能用 name + password 建号；
 * 已有账号的要先登录。返回加入的用户（未登录建号的调用方负责设置登录 Cookie）。
 */
export async function acceptInvite(
  token: string,
  input: { userId?: string; name?: string; password?: string; locale?: string },
): Promise<{ userId: string; workspaceId: string; created: boolean }> {
  const row = await usable(token);
  let userId: string;
  let created = false;
  let password = "";
  let name = "";
  if (input.userId) {
    const u = await repo(Users).findOne({ where: { id: input.userId }, select: { id: true, email: true } });
    if (!u) fail(401, "请先登录");
    if (u!.email.toLowerCase() !== row.email) fail(403, "这个邀请发给 {email}，请用这个邮箱的账号登录后接受", { email: row.email });
    userId = u!.id;
  } else {
    if (await repo(Users).existsBy({ email: row.email })) fail(409, "{email} 已有账号，请先登录这个账号再接受邀请", { email: row.email });
    const data = z.object({ name: z.string().trim().min(1).max(60), password: z.string().min(10).max(128) }).safeParse(input);
    if (!data.success) fail(400, "请填写姓名（1–60 个字）和密码（至少 10 个字符）");
    // scrypt 是同步计算，放在事务外
    password = hashPassword(data.data!.password);
    name = data.data!.name;
    userId = id("usr");
    created = true;
  }
  // 邀请之后可能降级了：接受前按当前套餐再查一次席位 / 成员名额（这条邀请本身不重复算）
  if (!(await repo(Memberships).existsBy({ workspaceId: row.workspaceId, userId }))) await checkSeatFor(row.workspaceId, row.role, row.email);
  // 建号、占用邀请、加成员在同一个事务里：并发撤销 / 并发接受时不会留下没有成员关系的孤儿账号（终审 M22）
  await transaction(async () => {
    if (created) {
      try {
        await repo(Users).insert({ id: userId, email: row.email, name, password, createdAt: now(), locale: input.locale ?? null });
      } catch (e) {
        if (isUniqueViolation(e)) fail(409, "{email} 已有账号，请先登录这个账号再接受邀请", { email: row.email });
        throw e;
      }
    }
    // 条件更新占用这条邀请：并发接受只有一个成功
    const used = await repo(Invites).update({ id: row.id, acceptedAt: IsNull(), revokedAt: IsNull() }, { acceptedAt: now(), acceptedBy: userId });
    if (!used.affected) fail(410, "这个邀请链接已经用过或被撤销，请向工作空间所有者重新索取");
    const already = await repo(Memberships).findOneBy({ workspaceId: row.workspaceId, userId });
    if (!already) await repo(Memberships).insert({ workspaceId: row.workspaceId, userId, role: row.role });
  });
  await audit({ workspaceId: row.workspaceId, userId, role: row.role as Context["role"] }, "member.join", userId, { inviteId: row.id, role: row.role });
  return { userId, workspaceId: row.workspaceId, created };
}

/** 加一个这个角色的人之前的套餐检查：编辑者看席位，成员 / 查看者看成员上限（计费 B4） */
async function checkSeatFor(workspaceId: string, role: string, email: string): Promise<void> {
  if (role === "editor") await checkEditorSeat(workspaceId, { exceptEmail: email });
  else await checkMemberSlot(workspaceId, { exceptEmail: email });
}

/** 撤销某个空间里发给这些邮箱的待接受邀请（成员被移除等场景用）。 */
export async function revokeInvitesFor(workspaceId: string, emails: string[]): Promise<void> {
  if (!emails.length) return;
  await repo(Invites).update({ workspaceId, email: In(emails), acceptedAt: IsNull(), revokedAt: IsNull() }, { revokedAt: now() });
}
