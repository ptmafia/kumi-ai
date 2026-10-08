/** 邀请页（#/invite/<token>）的数据与下一步判断。服务端见 server/invites.ts。 */
export type InviteInfo = { workspaceName: string; inviterName: string; email: string; role: "editor" | "member" | "viewer"; expiresAt: number; accountExists: boolean };
export type InviteStep = "create" | "accept" | "login" | "switch";

/**
 * - create：这个邮箱还没有账号，受邀人填姓名与密码建号并加入；
 * - accept：已用受邀邮箱登录，点一下加入；
 * - login：已有账号但没登录，用受邀邮箱登录后加入；
 * - switch：当前登录的是别的账号，要先退出。
 */
export function inviteStep(info: Pick<InviteInfo, "email" | "accountExists">, me: { email: string } | null): InviteStep {
  if (me && me.email.toLowerCase() !== info.email.toLowerCase()) return "switch";
  if (me) return "accept";
  return info.accountExists ? "login" : "create";
}
