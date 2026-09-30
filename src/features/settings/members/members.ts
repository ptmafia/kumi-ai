/** 成员（spec §12.5、基线 §6）：列表与"添加成员"表单的纯函数。不做修改已有成员的角色（spec §12.5）。 */
export type Member = { id: string; name: string; email: string; role: "owner" | "editor" | "viewer" };
export type MemberDraft = { name: string; email: string; password: string; role: "editor" | "viewer" };
export type MemberErrors = Partial<Record<keyof MemberDraft, string>>;
export const EMPTY_MEMBER: MemberDraft = { name: "", email: "", password: "", role: "editor" };

/** 与服务端 accountSchema 一致：姓名 1–60、邮箱、密码 10–128（邮箱已存在时仍然必填，但不会改原密码）。 */
export function validateMember(d: MemberDraft): MemberErrors {
  const e: MemberErrors = {};
  if (!d.name.trim()) e.name = "请输入姓名";
  else if (d.name.trim().length > 60) e.name = "姓名最多 60 个字";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) e.email = "请输入有效的邮箱";
  if (d.password.length < 10) e.password = "初始密码至少 10 个字符";
  else if (d.password.length > 128) e.password = "初始密码最多 128 个字符";
  return e;
}

/** 可以移除的成员：不是所有者，也不是自己（服务端不允许移除自己，删所有者会被静默跳过，m3-facts §6.1）。 */
export const canRemoveMember = (m: Member, selfId: string) => m.role !== "owner" && m.id !== selfId;
