import { ShieldAlert } from "lucide-react";
import type { AppDetail } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

export type PendingApproval = { actionId: string; name: string };
export type AppMenuAction = "permissions" | "versions" | "rename" | "address" | "template" | "share" | "list" | "manage" | "uninstall";

/**
 * 应用的管理操作（纯函数，便于测试）——原来应用栏 ⋯ 菜单的条目，现在在应用设置里（侧边栏应用菜单「应用设置与权限」）：作者多「分享…」（打开通用分享对话框，应用的可见性 / 授权即资产的）
 * 「管理（资产详情）」，平台管理员多「上架到应用商店」。商店应用不能分享。
 */
export function appMenuActions(detail: AppDetail, canList: boolean): { action: AppMenuAction; label: string }[] {
  const ws = detail.source === "workspace";
  return [
    { action: "permissions" as const, label: t("权限") },
    // 版本历史：空间应用都能看，能编辑的人可以回滚；存为团队模板要能编辑且有源码（docs/superpowers/specs/2026-10-07-app-creation-design.md §2.4、§5）
    ...(ws ? [{ action: "versions" as const, label: t("版本历史") }] : []),
    // 显示名与地址分开改（K-14）：能编辑的空间应用
    ...(ws && detail.canEdit ? [{ action: "rename" as const, label: t("重命名…") }] : []),
    ...(ws && detail.canEdit && detail.address ? [{ action: "address" as const, label: t("访问地址…") }] : []),
    ...(ws && detail.canEdit && detail.hasSource ? [{ action: "template" as const, label: t("存为团队模板…") }] : []),
    ...(detail.mine && detail.source === "workspace" ? [{ action: "share" as const, label: t("分享…") }] : []),
    ...(canList ? [{ action: "list" as const, label: t("上架到应用商店") }] : []),
    ...(detail.mine ? [{ action: "manage" as const, label: t("管理（资产详情）") }] : []),
    { action: "uninstall" as const, label: t("卸载") },
  ];
}

/**
 * 应用页上等你确认的操作（应用让 Agent 执行需要确认的动作）：应用页没有 Kumi 的外框条（docs/ui-patterns.md「应用页与侧边栏应用菜单」），
 * 只有在有待确认的操作时，应用上方才出现这一条，由使用者亲自允许或拒绝；处理完就消失。
 */
export function AppApprovalsBar({ approvals, onDecide }: { approvals: PendingApproval[]; onDecide: (actionId: string, approved: boolean) => void }) {
  if (!approvals.length) return null;
  return (
    <div data-slot="app-approvals" className="flex shrink-0 flex-col border-b border-divider">
      {approvals.map((a) => (
        <div key={a.actionId} role="alert" className="flex items-center gap-2 bg-warn-bg px-4 py-2 text-ui text-warn-fg border-t border-divider first:border-t-0">
          <ShieldAlert aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={t("应用让 Agent 执行「{name}」，等待你确认", { name: a.name })}>
            {t("应用让 Agent 执行「{name}」，等待你确认", { name: a.name })}
          </span>
          <Button size="sm" className="shrink-0" onClick={() => onDecide(a.actionId, true)}>
            {t("允许执行")}
          </Button>
          <Button size="sm" variant="ghost" className="shrink-0" onClick={() => onDecide(a.actionId, false)}>
            {t("拒绝")}
          </Button>
        </div>
      ))}
    </div>
  );
}
