import { useLayoutEffect, useRef, useState } from "react";
import { Brain, Pencil, Trash2 } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { formatFullTime, formatListTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/**
 * 记忆卡片（spec §10.6）：卡片头的启用开关立即生效；正文超过 6 行时折叠，可以展开。
 * 是否超过 6 行用渲染后的实际高度判断（先按 6 行截断，scrollHeight 比 clientHeight 高就说明被截掉了）。
 * 查看者看不到开关和编辑、删除，改为显示"已启用 / 已停用"（spec §14.1 规则 1）。
 */
export function MemoryCard({
  name,
  content,
  enabled,
  scopeLabel,
  sourceLabel,
  updatedAt,
  canEdit,
  toggling,
  onToggle,
  onEdit,
  onDelete,
}: {
  name: string;
  content: string;
  enabled: boolean;
  scopeLabel: string;
  sourceLabel: string;
  updatedAt: number;
  canEdit: boolean;
  toggling: boolean;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const body = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && !expanded) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [content, expanded]);
  return (
    <article role="listitem" aria-label={name} className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4">
      <header className="flex items-center gap-2">
        <Brain className="size-4 shrink-0 text-ink-3" aria-hidden />
        <h3 className="m-0 min-w-0 flex-1 truncate text-ui font-semibold text-ink">{name}</h3>
        {canEdit ? (
          // 开关旁写当前状态，悬停写停用的后果（设置清晰度走查 C-19）
          <label className="flex shrink-0 items-center gap-1.5 text-caption text-ink-3" title={t("停用后，之后的会话不会用到这条记忆，可以随时重新启用")}>
            {enabled ? t("已启用") : t("已停用")}
            <Switch aria-label={t("启用 {name}", { name })} checked={enabled} disabled={toggling} onCheckedChange={onToggle} />
          </label>
        ) : (
          <StatusPill tone={enabled ? "ok" : "neutral"} icon={null}>
            {enabled ? t("已启用") : t("已停用")}
          </StatusPill>
        )}
      </header>
      <p ref={body} className={cn("m-0 text-ui break-words whitespace-pre-wrap text-ink-2", !expanded && "line-clamp-6")}>
        {content}
      </p>
      {(overflows || expanded) && (
        <Button variant="link" size="sm" className="self-start" onClick={() => setExpanded((v) => !v)}>
          {expanded ? t("收起") : t("展开全文")}
        </Button>
      )}
      <div className="flex flex-wrap gap-1.5">
        <StatusPill tone="neutral" icon={null}>
          {scopeLabel}
        </StatusPill>
        <StatusPill tone="neutral" icon={null}>
          {sourceLabel}
        </StatusPill>
      </div>
      {/* mt-auto：网格把同一行卡片拉成等高，底栏贴底才对齐（Task 14 遗留 1） */}
      <footer className="mt-auto flex items-center gap-1 border-t border-divider pt-2">
        <span className="flex-1 text-caption tabular-nums text-ink-3" title={formatFullTime(updatedAt)}>{formatListTime(updatedAt)}</span>
        {canEdit && (
          <>
            <Button size="icon-sm" variant="ghost" aria-label={t("编辑 {name}", { name })} onClick={onEdit}>
              <Pencil />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t("删除 {name}", { name })} onClick={onDelete}>
              <Trash2 />
            </Button>
          </>
        )}
      </footer>
    </article>
  );
}
