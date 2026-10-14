import { MoreHorizontal, ShieldAlert } from "lucide-react";
import type { AppDetail } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { AppIcon } from "./AppIcon";
import { t } from "@/lib/i18n";

export type PendingApproval = { actionId: string; name: string };
export type AppMenuAction = "permissions" | "versions" | "rename" | "address" | "template" | "share" | "list" | "manage" | "uninstall";

/**
 * 应用栏 ⋯ 菜单的条目（纯函数，便于测试）：作者多「分享…」（打开通用分享对话框，应用的可见性 / 授权即资产的）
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
 * 应用页顶部的窄栏（spec 2026-10-06 §3 / §4.4）：名称与版本、固定到菜单、作者的分享开关、卸载；
 * 应用触发的 Agent 运行需要确认的操作在这里由用户亲自批准或拒绝。
 */
export function AppBarView({
  detail,
  approvals,
  onDecide,
  onTogglePin,
  onShare,
  onUninstall,
  isPlatformAdmin = false,
  onListInStore,
  onManage,
  onPermissions,
  onVersions,
  onSaveTemplate,
  onIterate,
  onRename,
  onAddress,
}: {
  detail: AppDetail;
  approvals: PendingApproval[];
  onDecide: (actionId: string, approved: boolean) => void;
  onTogglePin: (pinned: boolean) => void;
  /** 打开通用分享对话框 */
  onShare: () => void;
  onUninstall: () => void;
  isPlatformAdmin?: boolean;
  /** 平台管理员把空间应用上架到商店 */
  onListInStore?: () => void;
  /** 作者：去资产详情（嵌入代码、下线、删除） */
  onManage?: () => void;
  onPermissions?: () => void;
  onVersions?: () => void;
  onSaveTemplate?: () => void;
  /** 能编辑的空间应用：继续迭代（应用栏上的主要动作） */
  onIterate?: () => void;
  onRename?: () => void;
  onAddress?: () => void;
}) {
  const canList = isPlatformAdmin && detail.source === "workspace" && !!onListInStore;
  return (
    <div data-slot="page-bar" className="flex shrink-0 flex-col border-b border-divider bg-surface">
      <div className="flex h-11 items-center gap-2.5 px-4">
        <AppIcon name={detail.name} iconUrl={detail.iconUrl} className="size-5" />
        <span className="min-w-0 truncate text-ui font-semibold text-ink">{detail.name}</span>
        <span className="shrink-0 text-caption text-ink-3">v{detail.version}</span>
        {/* 窄屏（420）只留名字、版本与操作：来源 / 分享状态不挤成两行（走查 s4-weekly-420） */}
        {detail.source === "store" ? (
          <span className="hidden min-w-0 truncate text-caption text-ink-3 sm:inline">{t("来自应用商店 · {author}", { author: detail.ownerName || t("未知作者") })}</span>
        ) : (
          detail.mine && <span className="hidden shrink-0 text-caption whitespace-nowrap text-ink-3 sm:inline">{detail.visibility === "workspace" ? t("已分享到工作空间") : detail.visibility === "folder" ? t("跟随目录") : t("仅自己可见")}</span>
        )}
        <span className="flex-1" />
        {onIterate && (
          <Button size="sm" variant="secondary" className="shrink-0" onClick={onIterate}>
            {t("接着改")}
          </Button>
        )}
        <label className="flex shrink-0 items-center gap-2 text-caption whitespace-nowrap text-ink-3">
          <span className="hidden sm:inline">{t("固定到侧边栏")}</span>
          <Switch checked={detail.install.pinned} onCheckedChange={onTogglePin} aria-label={t("固定到侧边栏")} />
        </label>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("应用操作")}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {appMenuActions(detail, canList).map((m) => (
              <DropdownMenuItem
                key={m.action}
                onSelect={
                  { permissions: onPermissions, versions: onVersions, rename: onRename, address: onAddress, template: onSaveTemplate, share: onShare, list: onListInStore, manage: onManage, uninstall: onUninstall }[m.action] ?? (() => {})
                }
              >
                {m.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {approvals.map((a) => (
        <div key={a.actionId} role="alert" className="flex items-center gap-2 border-t border-divider bg-warn-bg px-4 py-2 text-ui text-warn-fg">
          <ShieldAlert className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {t("应用让 Agent 执行「{name}」，等待你确认", { name: a.name })}
          </span>
          <Button size="sm" onClick={() => onDecide(a.actionId, true)}>
            {t("允许执行")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onDecide(a.actionId, false)}>
            {t("拒绝")}
          </Button>
        </div>
      ))}
    </div>
  );
}
