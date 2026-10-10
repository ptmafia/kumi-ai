/** 成员（spec §12.5、基线 §6）：列表、「邀请成员」表单、改角色与转让所有者（K-15）的纯函数。
 * 添加成员 = 生成一次性邀请链接：受邀人自己设密码（新账号）或用该邮箱登录后接受（已有账号），安全审查 C1。 */
import type { AssetKind } from "../../../../shared/types";
import { ASSET_KIND_LABEL } from "@/app/assetRoute";
import { ROLE_LABEL } from "@/app/permissions";
import { locale, t } from "@/lib/i18n";
import { compareNames, searchItems } from "../../../../shared/match.ts";

export type Member = { id: string; name: string; email: string; role: "owner" | "editor" | "member" | "viewer" };
export type PendingInvite = { id: string; email: string; role: "editor" | "member" | "viewer"; createdAt: number; expiresAt: number };
export type MemberDraft = { email: string; role: "editor" | "member" | "viewer" };
export type MemberErrors = Partial<Record<keyof MemberDraft, string>>;
export const EMPTY_MEMBER: MemberDraft = { email: "", role: "editor" };

export function validateMember(d: MemberDraft): MemberErrors {
  const e: MemberErrors = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) e.email = t("请输入有效的邮箱");
  return e;
}

/** 能改角色的成员：除了自己（自己的所有者身份用「转让」交出，服务端同一规则） */
export const canChangeRole = (m: Member, selfId: string) => m.id !== selfId;
/** 能接收所有者身份的成员：别人，且还不是所有者 */
export const canTransferTo = (m: Member, selfId: string) => m.id !== selfId && m.role !== "owner";
/** 转让前要输入工作空间名称：去掉首尾空格后一致 */
export const transferConfirmed = (input: string, workspaceName: string) => !!workspaceName.trim() && input.trim() === workspaceName.trim();

/** 改角色的确认框：标题、影响说明、按钮；降级用危险色 */
export function roleChangeCopy(m: Member, to: Member["role"]): { title: string; description: string; confirmLabel: string; tone: "danger" | "primary" } {
  const role = ROLE_LABEL[to];
  const title = t("把「{name}」改为{role}？", { name: m.name, role });
  const confirmLabel = t("改为{role}", { role });
  if (to === "owner") return { title, confirmLabel, tone: "primary", description: t("对方可以管理成员、模型连接、API Key 和工作空间设置，也能查看操作审计。你仍是所有者，工作空间可以有多位所有者；要交出自己的所有者身份，用「转让所有者身份」。") };
  if (to === "viewer")
    return { title, confirmLabel, tone: "danger", description: t("对方只能查看分享给对方的内容，不能运行或修改；名下的资产保留。对方创建的 API Key 同步降为只读。") };
  if (to === "member")
    return {
      title,
      confirmLabel,
      tone: m.role === "viewer" ? "primary" : "danger",
      description:
        m.role === "viewer"
          ? t("对方可以使用团队的 Agent 和应用、保存自己的产出，但不能新建或修改 Agent、技能、连接等配置。")
          : t("对方可以使用团队的 Agent 和应用、保存自己的产出，但不能新建或修改 Agent、技能、连接等配置。对方创建的 API Key 同步降为可使用。"),
    };
  if (m.role === "owner") return { title, confirmLabel, tone: "danger", description: t("对方不能再管理成员、模型连接、API Key 和工作空间设置；构建与运行不受影响。") };
  return { title, confirmLabel, tone: "primary", description: t("对方可以构建 Agent、运行会话，创建和分享资产。") };
}

/** 可以移除的成员：不是所有者，也不是自己（服务端不允许移除自己，删所有者会被静默跳过，m3-facts §6.1）。 */
export const canRemoveMember = (m: Member, selfId: string) => m.role !== "owner" && m.id !== selfId;

/** 移出成员前的交接情况（GET /members/:id/handover）：名下资产按类型计数（含回收站）、他创建的有效 API Key、他的资产里正在运行的会话 */
export type Handover = { assets: Record<string, number>; total: number; personalMemories: number; conversations?: number; transferable: number; apiKeys: number; running: number };

/** 资产按类型列出，多的在前：「页面：3」 */
export function handoverAssetLines(h: Handover): string[] {
  return Object.entries(h.assets)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind, n]) => t("{kind}：{n}", { kind: ASSET_KIND_LABEL[kind as AssetKind] ?? kind, n }));
}

/** 能接收资产的人：本空间成员中，除了被移出的人，且是所有者或编辑者（服务端 assertSuccessor 同一规则） */
export const successorOptions = (members: Member[], removingId: string) => members.filter((m) => m.id !== removingId && (m.role === "owner" || m.role === "editor"));

/** 名下有资产时必须选接收人；统计没拿到时不能确认 */
/** 只有要交接的资产（个人 Agent 记忆之外的）才需要接收人 */
export const canConfirmRemoval = (h: Handover | null, transferTo: string) => !!h && (h.transferable === 0 || !!transferTo);

/** 移出成功的提示：转了多少、吊销了多少 Key */
export function removeSuccessText(r: { transferred: number; revokedKeys: number; archivedConversations?: number }, recipient: string): string {
  const core = removeCoreText(r, recipient);
  const n = r.archivedConversations ?? 0;
  if (!n) return core;
  return r.transferred > 0 || r.revokedKeys > 0 ? core + t("，{n} 个会话已归档", { n }) : t("已移除成员：{n} 个会话已归档", { n });
}
function removeCoreText(r: { transferred: number; revokedKeys: number }, recipient: string): string {
  if (r.transferred > 0 && r.revokedKeys > 0)
    return t("已移除成员：{n} 个资产已转给 {name}，{k} 个 API Key 已吊销", { n: r.transferred, name: recipient, k: r.revokedKeys });
  if (r.transferred > 0) return t("已移除成员：{n} 个资产已转给 {name}", { n: r.transferred, name: recipient });
  if (r.revokedKeys > 0) return t("已移除成员：{k} 个 API Key 已吊销", { k: r.revokedKeys });
  return t("已移除成员");
}

/** 成员页一次显示多少人：200 人以内全部显示，再多时分批「再显示」（docs/ui-lists.md） */
export const MEMBER_PAGE = 200;
export type RoleFilter = "all" | Member["role"];
const ROLE_ORDER: Member["role"][] = ["owner", "editor", "member", "viewer"];

/** 角色筛选：全部 + 有人的角色（带数量） */
export function memberRoleOptions(members: Pick<Member, "role">[]): { value: RoleFilter; label: string; count: number }[] {
  return [
    { value: "all" as RoleFilter, label: t("全部"), count: members.length },
    ...ROLE_ORDER.map((r) => ({ value: r as RoleFilter, label: ROLE_LABEL[r], count: members.filter((m) => m.role === r).length })).filter((o) => o.count > 0),
  ];
}

/** 成员列表：所有者在最前、其余按名字；按名字（含拼音）与邮箱搜；角色筛选 */
export function filterMembers<M extends Member>(members: M[], query: string, role: RoleFilter): M[] {
  const lang = locale();
  const sorted = members.filter((m) => role === "all" || m.role === role).sort((a, b) => Number(b.role === "owner") - Number(a.role === "owner") || compareNames(a.name || a.email, b.name || b.email, lang));
  return searchItems(sorted, query, (m) => ({ name: m.name, keywords: [m.email] }));
}

/** 待接受的邀请：和成员共用搜索与角色筛选；快过期（含已过期）的在前 */
export function filterInvites<I extends PendingInvite>(invites: I[], query: string, role: RoleFilter): I[] {
  const sorted = invites.filter((i) => role === "all" || i.role === role).sort((a, b) => a.expiresAt - b.expiresAt);
  return searchItems(sorted, query, (i) => ({ name: i.email }));
}

/** 页头的数量：「成员 81 · 待接受邀请 50」 */
export const membersCountText = (members: number, invites: number): string =>
  invites ? t("成员 {n} · 待接受邀请 {m}", { n: members, m: invites }) : t("成员 {n}", { n: members });
