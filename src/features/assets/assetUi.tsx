// 资产相关的小组件：对话框正文里的名字芯片、公开范围标记、移到回收站后带「撤销」的提示。
import { Globe } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { exposureOf, type LibraryItem } from "./library";

/**
 * 对话框正文里的资产名（日文评审 #12）：标题用固定短句，名字放在这里——单行、超长截断，悬停看全名。
 */
export function NameChip({ name, className }: { name: string; className?: string }) {
  return (
    <span title={name} className={cn("mb-2 block w-fit max-w-full truncate rounded-md bg-surface-2 px-2 py-0.5 text-ui font-medium text-ink", className)}>
      {name}
    </span>
  );
}

/** 公开范围（日文评审 #4）：有公开链接时地球图标 + 警示色 */
export function ExposureLabel({ item, className }: { item: Pick<LibraryItem, "visibility" | "exposure" | "grants">; className?: string }) {
  const e = exposureOf(item);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1", e.tone === "warn" && "text-warn-fg", className)} title={e.label}>
      {e.tone === "warn" && <Globe aria-hidden className="size-3.5 shrink-0" />}
      <span className="truncate">{e.label}</span>
    </span>
  );
}

/** 「撤销」按钮在提示上停留的时间 */
export const UNDO_MS = 8000;

/**
 * 移到回收站之后的提示（日文评审 #14）：第二行是名字，带「撤销」（8 秒），点了就从回收站恢复。
 */
export function toastTrashed(item: { id: string; name: string }, onRestored?: () => void | Promise<void>, note?: string) {
  toast.success(t("已移到回收站"), {
    description: (
      <>
        <span className="line-clamp-1 break-all">{item.name}</span>
        {note && <span className="block">{note}</span>}
      </>
    ),
    duration: UNDO_MS,
    action: {
      label: t("undo::撤销"),
      onClick: () => {
        void post(`/assets/${item.id}/restore`).then(
          async () => {
            toast.success(t("已恢复"), { description: <span className="line-clamp-1 break-all">{item.name}</span> });
            await onRestored?.();
          },
          (e) => toast.error(t("恢复失败：{error}", { error: (e as Error).message })),
        );
      },
    },
  });
}
