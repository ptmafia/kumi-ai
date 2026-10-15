import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Copy, History, MessageSquarePlus, MoreHorizontal, Rocket, Share2, Trash2, Undo2 } from "lucide-react";
import type { AgentAvatar as AgentAvatarValue } from "../../../../shared/agent-avatar.ts";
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
import { AgentStatusPill } from "../AgentStatusPill";

/**
 * 编辑器页头（spec §9.1）：返回、头像、衬线名称、状态、上次保存、开始会话、历史版本、保存（墨色）、⋯（复制、删除）。
 * 状态（草稿 / 已发布）只显示；草稿时主按钮是「发布」（保存降为次要），已发布时 ⋯ 菜单里「改回草稿」——
 * 都会先检查、再确认（统一规范：影响他人能否使用的状态切换用明确的操作 + 确认，不用切换控件 + 保存）。「开始会话」用已保存的配置开新会话。
 * 查看者：没有保存和 ⋯，状态只读（spec §9.7）。不用 Tooltip：要在 node 里做渲染测试。
 * 「保存」禁用时，原因在「上次保存」旁边写成看得见的小字（M3 全局约束：禁用原因不只放在 title 里）；
 * 外层 span 的 title 只作兜底：按钮带 disabled:pointer-events-none，悬停不到它自己的 title（spec §14.1 规则 2）。
 *
 * 按页头自己的宽度分三档（容器查询，界面扫描 I2：768 宽时页头溢出、右侧操作被挤出视口）：
 *   - 宽（≥ 64rem）：「开始会话 / 历史版本 / 分享」带文字，显示「上次保存」与禁用原因；
 *   - 中（40–64rem，768 宽的窗口）：这三个只留图标（悬停与读屏仍有名字），「上次保存」收进保存按钮的悬停提示；
 *   - 窄（< 40rem）：这三个收进 ⋯ 菜单。菜单在页头外面（弹层），容器查询管不到，用量到的宽度决定列不列这几项。
 */
/** 页头宽度的两个分界（与类名里的 @min-[40rem] / @min-[64rem] 一致） */
export const HEADER_TIERS = { menu: 640, labels: 1024 } as const;
export function headerTier(width: number): "narrow" | "medium" | "wide" {
  return width < HEADER_TIERS.menu ? "narrow" : width < HEADER_TIERS.labels ? "medium" : "wide";
}
export function EditorHeader(p: {
  name: string;
  color: string;
  avatar?: AgentAvatarValue;
  status: "draft" | "ready";
  isNew: boolean;
  canEdit: boolean;
  savedAt: number | null;
  saving: boolean;
  saveDisabledReason: string | null;
  onBack: () => void;
  onSave: () => void;
  /** 已保存的 Agent 才有：用已保存的配置开新会话（查看者不给） */
  onStart?: () => void;
  /** 有未保存的更改：「开始会话」写明用的是已保存的配置 */
  dirty?: boolean;
  /** 草稿时的「发布」（已保存、能编辑才给） */
  onPublish?: () => void;
  /** 已发布时 ⋯ 菜单里的「改回草稿」 */
  onUnpublish?: () => void;
  onHistory?: () => void;
  onCopy?: () => void;
  /** 有未保存的更改时是"复制已保存的配置"（裁定 M2-23） */
  copyLabel: string;
  onDelete?: () => void;
  deleteBlockedReason?: string | null;
  /** 有管理权限时给：分享（可见性与指定成员） */
  onShare?: () => void;
}) {
  const publishable = p.canEdit && !p.isNew && p.status === "draft" && !!p.onPublish;
  const unpublishable = p.canEdit && !p.isNew && p.status === "ready" && !!p.onUnpublish;
  // 窄屏（< 640px）放不下一排按钮：能编辑时「开始会话 / 历史版本 / 分享」收进 ⋯ 菜单，保存与发布留在页头（设计走查 C-01：
  // 以前 420px 宽时「发布」和 ⋯ 被挤出屏幕，点不到）
  const menu = p.canEdit && (p.onCopy || p.onDelete || unpublishable || p.onStart || p.onHistory || p.onShare);
  const wide = menu ? "hidden @min-[40rem]:inline-flex" : undefined;
  // 菜单里要不要列「开始会话 / 历史版本 / 分享」：按页头量到的宽度（没量到之前按窄的列，宁可多列不能少）
  const bar = useRef<HTMLDivElement>(null);
  const [tier, setTier] = useState<"narrow" | "medium" | "wide">("narrow");
  useEffect(() => {
    const el = bar.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setTier(headerTier(el.clientWidth)));
    ro.observe(el);
    setTier(headerTier(el.clientWidth));
    return () => ro.disconnect();
  }, []);
  const inMenu = tier === "narrow";
  const saved = p.savedAt ? t("上次保存 {time}", { time: formatTime(p.savedAt) }) : t("尚未保存");
  return (
    // 容器是外面这层：页头自己的内边距、间距也要跟着档位变（元素查询不到自己）；JS 量的也是这层的宽度，和容器查询同一个口径
    <div ref={bar} className="@container shrink-0">
    <header aria-label={t("编辑器页头")} data-slot="page-bar" className="flex h-14 items-center gap-1.5 border-b border-divider px-3 @min-[40rem]:gap-2.5 @min-[40rem]:px-5">
      <Button variant="ghost" size="icon-sm" aria-label={t("返回 Agent 列表")} onClick={p.onBack}>
        <ArrowLeft />
      </Button>
      <span className="hidden @min-[40rem]:contents">
        <AgentAvatar name={p.name} color={p.color} avatar={p.avatar} size="sm" />
      </span>
      {/* 窄屏也给名称留出可读的宽度：其余按钮不收缩，名称至少 5rem */}
      <h1 className="m-0 min-w-20 truncate font-serif text-title-sm font-semibold text-ink" title={p.name}>
        {p.name}
      </h1>
      <AgentStatusPill status={p.status} />
      {/* 中、窄两档只留名称、状态与操作：「上次保存」与禁用原因让位给名称（保存按钮的悬停提示里有） */}
      {/* 放不下时先截断它（悬停看全文），不把页头撑出横向滚动（英文的按钮文字长，1024 宽时差 50px） */}
      <span className="hidden min-w-0 shrink-2 truncate whitespace-nowrap text-caption text-ink-3 @min-[64rem]:inline" title={saved}>
        {saved}
      </span>
      {/* 英文 / 日文的原因更长：可以截断（悬停看全文），收缩得比名称快，不把名称挤没 */}
      {p.canEdit && p.saveDisabledReason && (
        <span className="hidden min-w-0 shrink-4 truncate text-caption text-ink-3 @min-[64rem]:inline" title={p.saveDisabledReason}>
          {p.saveDisabledReason}
        </span>
      )}
      <span className="ml-auto" />
      {p.onStart && (
        <Button variant="ghost" size="sm" className={wide} onClick={p.onStart} aria-label={t("开始会话")} title={p.dirty ? t("用已保存的配置开始会话") : t("开始会话")}>
          <MessageSquarePlus />
          <span className="hidden @min-[64rem]:inline">{t("开始会话")}</span>
        </Button>
      )}
      {p.onHistory && (
        <Button variant="ghost" size="sm" className={wide} onClick={p.onHistory} aria-label={t("历史版本")} title={t("历史版本")}>
          <History />
          <span className="hidden @min-[64rem]:inline">{t("历史版本")}</span>
        </Button>
      )}
      {p.onShare && (
        <Button variant="ghost" size="sm" className={wide} onClick={p.onShare} aria-label={t("分享")} title={t("分享")}>
          <Share2 />
          <span className="hidden @min-[64rem]:inline">{t("分享")}</span>
        </Button>
      )}
      {p.canEdit && (
        <span title={p.saveDisabledReason ?? (tier === "wide" ? undefined : saved)} className="inline-flex">
          <Button size="sm" variant={publishable ? "secondary" : "primary"} onClick={p.onSave} disabled={p.saving || !!p.saveDisabledReason}>
            {p.saving && <Spinner aria-hidden />}
            {p.saving ? t("保存中…") : t("保存")}
          </Button>
        </span>
      )}
      {publishable && (
        <Button size="sm" onClick={p.onPublish}>
          <Rocket />
          {t("发布")}
        </Button>
      )}
      {menu && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("Agent 操作")} className={p.onCopy || p.onDelete || unpublishable ? undefined : "@min-[40rem]:hidden"}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {p.onStart && inMenu && (
              <DropdownMenuItem onSelect={p.onStart}>
                <MessageSquarePlus />
                {t("开始会话")}
              </DropdownMenuItem>
            )}
            {p.onHistory && inMenu && (
              <DropdownMenuItem onSelect={p.onHistory}>
                <History />
                {t("历史版本")}
              </DropdownMenuItem>
            )}
            {p.onShare && inMenu && (
              <DropdownMenuItem onSelect={p.onShare}>
                <Share2 />
                {t("分享")}
              </DropdownMenuItem>
            )}
            {inMenu && (p.onStart || p.onHistory || p.onShare) && (unpublishable || p.onCopy || p.onDelete) && <DropdownMenuSeparator />}
            {unpublishable && (
              <DropdownMenuItem onSelect={p.onUnpublish}>
                <Undo2 />
                {t("改回草稿…")}
              </DropdownMenuItem>
            )}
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
    </div>
  );
}
