import { Copy, MoreHorizontal, PenLine, Trash2 } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentResource } from "../listModel";
import { t } from "@/lib/i18n";
import { STATUS_LABEL } from "../model";
import { canStartWith } from "../publish";

/** 已发布 / 草稿（三重编码）。编辑器页头也用它；文字取自 STATUS_LABEL。 */
export function AgentStatusPill({ status }: { status?: string }) {
  return status === "ready" ? (
    <StatusPill tone="ok">{STATUS_LABEL.ready}</StatusPill>
  ) : (
    <StatusPill tone="neutral" icon={PenLine}>
      {STATUS_LABEL.draft}
    </StatusPill>
  );
}

/** Agent 卡片（spec §8、mockup 06）：头像、衬线名称、状态、两行描述、元信息、开始对话 / 编辑、近 7 天运行。 */
export function AgentCard({
  agent,
  meta,
  runsText,
  runsTitle,
  canEdit,
  canStart = canEdit,
  deleteBlockedReason,
  onStart,
  onOpen,
  onCopy,
  onDelete,
}: {
  agent: AgentResource;
  meta: string;
  runsText: string;
  runsTitle?: string;
  canEdit: boolean;
  /** 能开始会话（成员也能，K-23）；默认同 canEdit */
  canStart?: boolean;
  deleteBlockedReason: string | null;
  onStart: () => void;
  onOpen: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  return (
    <article className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface p-3.5">
      <div className="flex items-center gap-2.5">
        <AgentAvatar color={agent.data?.color} size="md" />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          {/* 名字允许两行（日文评审 #33）：日文名称较长，一行常被截断；悬停看全名 */}
          <h3 className="m-0 line-clamp-2 w-full font-serif text-heading font-semibold break-words text-ink" title={agent.name}>
            {agent.name}
          </h3>
          <AgentStatusPill status={agent.data?.status} />
        </div>
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("Agent 操作 · {name}", { name: agent.name })}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={onCopy}>
                <Copy />
                {t("复制")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={!!deleteBlockedReason} onSelect={onDelete}>
                <Trash2 />
                <span className="flex flex-col">
                  <span>{t("删除…")}</span>
                  {deleteBlockedReason && <span className="text-caption text-ink-3">{deleteBlockedReason}</span>}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <p className="m-0 line-clamp-2 min-h-9 text-caption text-ink-2">{agent.data?.description || t("为这个 Agent 配置职责、技能与工具。")}</p>
      <p className="m-0 truncate text-micro text-ink-3" title={meta}>
        {meta}
      </p>
      <div className="mt-0.5 flex items-center gap-1.5 border-t border-divider pt-2.5">
        {/* 角色能开会话（成员也能，K-23）且这个 Agent 我能用：已发布，或草稿但我对它有编辑权限 */}
        {canStart && canStartWith(agent) && (
          <Button variant="secondary" size="sm" onClick={onStart}>
            {t("开始会话")}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onOpen}>
          {canEdit ? t("编辑") : t("查看配置")}
        </Button>
        {/* 英文 / 日文更长：截断（悬停看全文），不换行，卡片高度保持一致 */}
        <span className="ml-auto min-w-0 truncate text-micro text-ink-3" title={runsTitle ?? runsText}>
          {runsText}
        </span>
      </div>
    </article>
  );
}
