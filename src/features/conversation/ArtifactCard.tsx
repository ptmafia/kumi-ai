import { Button } from "@/components/ui/button";
import { formatKB } from "@/lib/format";
import { cn } from "@/lib/utils";

/** 会话里的资产卡片（spec §7.5）。缩略图是占位，不渲染 iframe。正在查看时用墨色描边，不用强调色。 */
export function ArtifactCard({
  title,
  bytes,
  saved,
  active = false,
  onOpen,
}: {
  title: string;
  bytes: number;
  saved: boolean;
  active?: boolean;
  onOpen: () => void;
}) {
  return (
    <div className={cn("flex max-w-md items-center gap-3 rounded-lg border bg-surface px-3 py-2.5", active ? "border-ink" : "border-border-soft")}>
      <span aria-hidden className="flex h-10 w-13 shrink-0 flex-col overflow-hidden rounded-sm border border-border-strong bg-surface-2">
        <span className="h-2.5 bg-selected" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-3">
          HTML 页面 · {formatKB(bytes)} · {active ? "正在查看" : saved ? "已保存到资产库" : "未保存"}
        </p>
      </div>
      <Button variant="secondary" size="sm" onClick={onOpen}>
        打开
      </Button>
    </div>
  );
}
