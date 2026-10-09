import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";

/**
 * 打开会话、消息还没取回时的骨架（docs/ui-patterns.md「运行中与等待」）：画成消息的样子——右边用户气泡，
 * 左边署名（头像 + 名字）与几行段落，与会话正文同宽同留白；内容到了原地换成真的，不换形。
 */
export function HistorySkeleton() {
  return (
    <div role="status" aria-label={t("正在加载会话…")} data-history-skeleton className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-6 py-6">
      {[0.42, 0.3].map((w, i) => (
        <div key={i} aria-hidden className="flex flex-col gap-3">
          <Skeleton className="ml-auto h-10 rounded-xl" style={{ width: `${w * 100}%` }} />
          <div className="flex items-center gap-2">
            <Skeleton className="size-5 rounded-full" />
            <Skeleton className="h-3 w-28" />
          </div>
          <div className="flex flex-col gap-2.5">
            <Skeleton className="h-3.5" style={{ width: i ? "85%" : "92%" }} />
            <Skeleton className="h-3.5" style={{ width: i ? "50%" : "78%" }} />
            {!i && <Skeleton className="h-3.5 w-3/5" />}
          </div>
        </div>
      ))}
    </div>
  );
}
