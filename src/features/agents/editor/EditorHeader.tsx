import { ArrowLeft, Copy, History, MoreHorizontal, Share2, Trash2 } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { AgentStatusPill } from "../list/AgentCard";
import { STATUS_LABEL } from "../model";

/**
 * 编辑器页头（spec §9.1）：返回、头像、衬线名称、可点击切换的状态、上次保存、历史版本、保存（墨色）、⋯（复制、删除）。
 * 查看者：没有保存和 ⋯，状态只读（spec §9.7）。不用 Tooltip：要在 node 里做渲染测试。
 * 「保存」禁用时，原因在「上次保存」旁边写成看得见的小字（M3 全局约束：禁用原因不只放在 title 里）；
 * 外层 span 的 title 只作兜底：按钮带 disabled:pointer-events-none，悬停不到它自己的 title（spec §14.1 规则 2）。
 */
export function EditorHeader(p: {
  name: string;
  color: string;
  status: "draft" | "ready";
  isNew: boolean;
  canEdit: boolean;
  savedAt: number | null;
  saving: boolean;
  saveDisabledReason: string | null;
  onBack: () => void;
  onToggleStatus: () => void;
  onSave: () => void;
  onHistory?: () => void;
  onCopy?: () => void;
  /** 有未保存的更改时是"复制已保存的配置"（裁定 M2-23） */
  copyLabel: string;
  onDelete?: () => void;
  deleteBlockedReason?: string | null;
  /** 有管理权限时给：分享（可见性与指定成员） */
  onShare?: () => void;
}) {
  const current = STATUS_LABEL[p.status];
  const next = STATUS_LABEL[p.status === "ready" ? "draft" : "ready"];
  return (
    <header aria-label={t("编辑器页头")} className="flex h-14 shrink-0 items-center gap-2.5 border-b border-divider px-5">
      <Button variant="ghost" size="icon-sm" aria-label={t("返回 Agent 列表")} onClick={p.onBack}>
        <ArrowLeft />
      </Button>
      <AgentAvatar color={p.color} size="sm" />
      <h1 className="m-0 min-w-0 truncate font-serif text-title-sm font-semibold text-ink">{p.name}</h1>
      {p.canEdit ? (
        <button
          type="button"
          onClick={p.onToggleStatus}
          aria-label={t("状态：{current}，点击切换为{next}", { current, next })}
          title={t("点击切换为{next}，保存后生效", { next })}
          className="shrink-0 rounded-full outline-none focus-visible:shadow-focus"
        >
          <AgentStatusPill status={p.status} />
        </button>
      ) : (
        <AgentStatusPill status={p.status} />
      )}
      <span className="shrink-0 whitespace-nowrap text-caption text-ink-3">{p.savedAt ? t("上次保存 {time}", { time: formatTime(p.savedAt) }) : t("尚未保存")}</span>
      {/* 英文 / 日文的原因更长：可以截断（悬停看全文），收缩得比名称快，不把名称挤没 */}
      {p.canEdit && p.saveDisabledReason && (
        <span className="min-w-0 shrink-4 truncate text-caption text-ink-3" title={p.saveDisabledReason}>
          {p.saveDisabledReason}
        </span>
      )}
      <span className="ml-auto" />
      {p.onHistory && (
        <Button variant="ghost" size="sm" onClick={p.onHistory}>
          <History />
          {t("历史版本")}
        </Button>
      )}
      {p.onShare && (
        <Button variant="ghost" size="sm" onClick={p.onShare}>
          <Share2 />
          {t("分享")}
        </Button>
      )}
      {p.canEdit && (
        <span title={p.saveDisabledReason ?? undefined} className="inline-flex">
          <Button size="sm" onClick={p.onSave} disabled={p.saving || !!p.saveDisabledReason}>
            {p.saving && <Spinner label={t("保存中")} />}
            {t("保存")}
          </Button>
        </span>
      )}
      {p.canEdit && (p.onCopy || p.onDelete) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("Agent 操作")}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {p.onCopy && (
              <DropdownMenuItem onSelect={p.onCopy}>
                <Copy />
                {p.copyLabel}
              </DropdownMenuItem>
            )}
            {p.onDelete && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={!!p.deleteBlockedReason} onSelect={p.onDelete}>
                  <Trash2 />
                  <span className="flex flex-col">
                    <span>{t("删除…")}</span>
                    {p.deleteBlockedReason && <span className="text-caption text-ink-3">{p.deleteBlockedReason}</span>}
                  </span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </header>
  );
}
