/** 成员（spec §12.5、基线 §6）：列表与「邀请成员」表单的纯函数。不做修改已有成员的角色（spec §12.5）。
 * 添加成员 = 生成一次性邀请链接：受邀人自己设密码（新账号）或用该邮箱登录后接受（已有账号），安全审查 C1。 */
import type { AssetKind } from "../../../../shared/types";
import { ASSET_KIND_LABEL } from "@/app/assetRoute";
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

/** 移出成员前的交接情况（GET /members/:id/handover）：名下资产按类型计数（含回收站）、他创建的有效 API Key、他的资产里正在运行的会话 */
export type Handover = { assets: Record<string, number>; total: number; personalMemories: number; transferable: number; apiKeys: number; running: number };

/** 资产按类型列出，多的在前：「页面：3」 */
export function handoverAssetLines(h: Handover): string[] {
  return Object.entries(h.assets)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind, n]) => t("{kind}：{n}", { kind: ASSET_KIND_LABEL[kind as AssetKind] ?? kind, n }));
}

/** 能接收资产的人：本空间成员中，除了被移出的人，且不是查看者（服务端 assertSuccessor 同一规则） */
export const successorOptions = (members: Member[], removingId: string) => members.filter((m) => m.id !== removingId && m.role !== "viewer");

/** 名下有资产时必须选接收人；统计没拿到时不能确认 */
/** 只有要交接的资产（个人 Agent 记忆之外的）才需要接收人 */
export const canConfirmRemoval = (h: Handover | null, transferTo: string) => !!h && (h.transferable === 0 || !!transferTo);

/** 移出成功的提示：转了多少、吊销了多少 Key */
export function removeSuccessText(r: { transferred: number; revokedKeys: number }, recipient: string): string {
  if (r.transferred > 0 && r.revokedKeys > 0)
    return t("已移除成员：{n} 个资产已转给 {name}，{k} 个 API Key 已吊销", { n: r.transferred, name: recipient, k: r.revokedKeys });
  if (r.transferred > 0) return t("已移除成员：{n} 个资产已转给 {name}", { n: r.transferred, name: recipient });
  if (r.revokedKeys > 0) return t("已移除成员：{k} 个 API Key 已吊销", { k: r.revokedKeys });
  return t("已移除成员");
}
