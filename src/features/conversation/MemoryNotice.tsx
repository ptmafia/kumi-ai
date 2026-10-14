import { useEffect, useState } from "react";
import { BookmarkCheck } from "lucide-react";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";

/** 「已更新记忆」的说法（纯函数，可测） */
export function memoryNoticeText(count: number): string {
  return count === 1 ? t("已更新记忆（1 条）") : t("已更新记忆（{n} 条）", { n: count });
}

/** 一行安静的提示（可静态渲染测试）：图标 + 已更新记忆 + 管理 */
export function MemoryNoticeLine({ count, onManage }: { count: number; onManage: () => void }) {
  return (
    // 独立的小条（有底色和边框）：输入框上方紧挨着被裁掉的消息内容，没有底色时看起来像压在表格表头上（走查 s6）
    <div role="status" data-memory-notice className="mt-2 mb-2 flex justify-center">
      <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 rounded-full border border-border-soft bg-surface px-3 py-1 text-caption text-ink-3">
        <BookmarkCheck aria-hidden className="size-3.5 shrink-0" />
        <span>{memoryNoticeText(count)}</span>
        <span aria-hidden>·</span>
        <button type="button" className="relative hit-area rounded-xs underline-offset-2 outline-none hover:text-ink hover:underline focus-visible:shadow-focus" onClick={onManage}>
          {t("管理记忆")}
        </button>
      </span>
    </div>
  );
}

/**
 * 会话里「已更新记忆」（docs/superpowers/specs/2026-10-12-personal-memory-design.md §6）：后台整理改了关于你的记忆后，
 * 你下次打开这段对话时在输入框上方安静地提示一次（看到就算看过，服务端清掉）；点「管理记忆」去「个性化」。只有对话的主人有。
 */
export function MemoryNotice({ sessionId }: { sessionId: string }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    setCount(0);
    api<{ notice: { count: number } | null }>(`/me/memory/notice?sessionId=${encodeURIComponent(sessionId)}`)
      .then((r) => {
        if (!alive || !r.notice?.count) return;
        setCount(r.notice.count);
        void post("/me/memory/notice/dismiss", { sessionId }).catch(() => {});
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [sessionId]);
  if (!count) return null;
  return <MemoryNoticeLine count={count} onManage={() => go({ name: "settings", tab: "personalization" })} />;
}
