import { MoreHorizontal, ShieldAlert } from "lucide-react";
import type { AppDetail } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { AppIcon } from "./AppIcon";
import { t } from "@/lib/i18n";

export type PendingApproval = { actionId: string; name: string };
export type AppMenuAction = "settings" | "versions" | "sharing" | "address" | "template" | "list" | "uninstall";

/**
 * 应用栏 ⋯ 菜单的条目（纯函数，便于测试）。基本信息、谁能用、权限、版本都在应用设置页（#/apps/<ref>/settings）里，
 * 菜单直接跳到对应的一块：「应用设置与权限」#permissions、「版本历史」#versions、「分享与可见范围」#sharing（作者）。
 * 平台管理员多「上架到应用商店」。商店应用没有版本与分享。
 */
export function appMenuActions(detail: AppDetail, canList: boolean): { action: AppMenuAction; label: string }[] {
  const ws = detail.source === "workspace";
  return [
    { action: "settings" as const, label: t("应用设置与权限") },
    ...(ws && detail.mine ? [{ action: "sharing" as const, label: t("分享与可见范围") }] : []),
    // 版本历史：空间应用都能看，能编辑的人可以回到旧版本；存为团队模板要能编辑且有源码（docs/superpowers/specs/2026-10-07-app-creation-design.md §2.4、§5）
    ...(ws ? [{ action: "versions" as const, label: t("版本历史") }] : []),
    ...(ws && detail.canEdit && detail.address ? [{ action: "address" as const, label: t("访问地址…") }] : []),
    ...(ws && detail.canEdit && detail.hasSource ? [{ action: "template" as const, label: t("存为团队模板…") }] : []),
    ...(canList ? [{ action: "list" as const, label: t("上架到应用商店") }] : []),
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
  onUninstall,
  isPlatformAdmin = false,
  onListInStore,
  onOpenSettings,
  onSaveTemplate,
  onIterate,
  onAddress,
}: {
  detail: AppDetail;
  approvals: PendingApproval[];
  onDecide: (actionId: string, approved: boolean) => void;
  onTogglePin: (pinned: boolean) => void;
  onUninstall: () => void;
  isPlatformAdmin?: boolean;
  /** 平台管理员把空间应用上架到商店 */
  onListInStore?: () => void;
  /** 去应用设置页的某一块（#permissions / #versions / #sharing） */
  onOpenSettings: (section: "permissions" | "versions" | "sharing") => void;
  onSaveTemplate?: () => void;
  /** 能编辑的空间应用：继续迭代（应用栏上的主要动作） */
  onIterate?: () => void;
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
                  {
                    settings: () => onOpenSettings("permissions"),
                    sharing: () => onOpenSettings("sharing"),
                    versions: () => onOpenSettings("versions"),
                    address: onAddress,
                    template: onSaveTemplate,
                    list: onListInStore,
                    uninstall: onUninstall,
                  }[m.action] ?? (() => {})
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
