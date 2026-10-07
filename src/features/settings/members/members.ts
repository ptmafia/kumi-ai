/** 成员（spec §12.5、基线 §6）：列表与「邀请成员」表单的纯函数。不做修改已有成员的角色（spec §12.5）。
 * 添加成员 = 生成一次性邀请链接：受邀人自己设密码（新账号）或用该邮箱登录后接受（已有账号），安全审查 C1。 */
import { t } from "@/lib/i18n";

export type Member = { id: string; name: string; email: string; role: "owner" | "editor" | "viewer" };
export type PendingInvite = { id: string; email: string; role: "editor" | "viewer"; createdAt: number; expiresAt: number };
export type MemberDraft = { email: string; role: "editor" | "viewer" };
export type MemberErrors = Partial<Record<keyof MemberDraft, string>>;
export const EMPTY_MEMBER: MemberDraft = { email: "", role: "editor" };

export function validateMember(d: MemberDraft): MemberErrors {
  const e: MemberErrors = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) e.email = t("请输入有效的邮箱");
  return e;
}

/** 可以移除的成员：不是所有者，也不是自己（服务端不允许移除自己，删所有者会被静默跳过，m3-facts §6.1）。 */
export const canRemoveMember = (m: Member, selfId: string) => m.role !== "owner" && m.id !== selfId;
