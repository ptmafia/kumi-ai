import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Eye, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import type { SuggestionChange } from "../../../../../shared/landing-pages/block-suggestions.ts";
import { useSuggestionHost } from "./suggestionHost";
import { changeLine } from "./suggestionText";

/**
 * 「看改动」时浮在画布上方的对照条（静态稿 p2-03「正在看建议 1 的改动」）：画布上是改后的样子（不写草稿、编辑器锁住），
 * 当前这一处描边；条上逐处写「现在 → 改后」，‹ › / ← → 在改动处之间切换，「采用」一笔可撤回修订，「退出对照」/ Esc 回到原样。
 * 打开时焦点进条里（键盘直接能用），退出后焦点回到卡上的「看改动」。
 */
export function SuggestionPreviewBar() {
  const host = useSuggestionHost();
  const p = host?.preview ?? null;
  const bar = useRef<HTMLDivElement>(null);
  const [adopting, setAdopting] = useState(false);
  const opener = useRef<Element | null>(null);
  const key = p ? `${p.stepId}:${p.suggestion.key}` : null;
  useEffect(() => {
    if (!key) return;
    opener.current = document.activeElement;
    // 焦点放在「退出对照」（Esc 也行）：键盘用户进来先能安全离开，不会误按成采用
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>("[data-lp-preview-exit]")?.focus());
    return () => {
      const el = opener.current as HTMLElement | null;
      opener.current = null;
      if (el?.isConnected) requestAnimationFrame(() => el.focus());
    };
  }, [key]);
  // Esc 退出、← → 切换：画布外（编辑器锁着，画布里不响应编辑）与条里都认；输入框里不认
  useEffect(() => {
    if (!host || !p) return;
    const typing = (el: EventTarget | null) => el instanceof Element && !!el.closest("input, textarea, [contenteditable='true'], [data-composer-root], [role='dialog'], [role='menu']");
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        host.endPreview();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        host.stepPreview(e.key === "ArrowLeft" ? -1 : 1);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [host, p]);
  if (!host || !p) return null;
  const pts = p.suggestion.changes.filter((c) => !!c.id);
  const cur: SuggestionChange | undefined = pts[p.at];
  const removed = p.suggestion.changes.filter((c) => !c.id);
  return (
    <div
      ref={bar}
      role="region"
      aria-label={t("看改动")}
      data-lp-preview-bar={p.suggestion.key}
      className="absolute top-3 left-1/2 z-30 flex w-[min(640px,calc(100%-24px))] -translate-x-1/2 flex-col gap-2 rounded-lg border border-border-soft bg-raised px-3 py-2.5 shadow-pop"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Eye aria-hidden className="size-4 shrink-0 text-accent-ink" />
        <p className="m-0 min-w-0 flex-1 truncate text-ui font-medium text-ink" title={p.suggestion.title}>
          {t("正在看建议 {n} 的改动：{title}", { n: p.index + 1, title: p.suggestion.title })}
        </p>
        <span className="hidden shrink-0 text-micro text-ink-3 sm:inline">{t("画布只是预览，不写入草稿")}</span>
      </div>
      {cur && (
        <div className="flex min-w-0 items-start gap-2" aria-live="polite">
          {pts.length > 1 && (
            <div className="flex shrink-0 items-center">
              <Button size="icon-sm" variant="ghost" aria-label={t("上一处")} onClick={() => host.stepPreview(-1)}>
                <ChevronLeft />
              </Button>
              <span className="min-w-9 text-center text-caption text-ink-3 tabular-nums" data-lp-preview-pos>
                {p.at + 1}/{pts.length}
              </span>
              <Button size="icon-sm" variant="ghost" aria-label={t("下一处")} onClick={() => host.stepPreview(1)}>
                <ChevronRight />
              </Button>
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1">
            <p className="m-0 text-caption font-medium break-words text-ink-2">{changeLine(cur)}</p>
            {(cur.before || cur.after) && (
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-caption">
                {cur.before && (
                  <>
                    <dt className="text-ink-3">{t("现在")}</dt>
                    <dd data-user-content className="m-0 break-words text-ink-3 line-through decoration-ink-4">
                      {cur.before}
                    </dd>
                  </>
                )}
                {cur.after && (
                  <>
                    <dt className="text-ink-3">{t("改后")}</dt>
                    <dd data-user-content className="m-0 break-words text-ink">
                      {cur.after}
                    </dd>
                  </>
                )}
              </dl>
            )}
          </div>
        </div>
      )}
      {removed.length > 0 && <p className="m-0 text-caption text-ink-3">{t("另外删掉 {n} 处（画布上已不显示）", { n: removed.length })}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          data-lp-preview-adopt
          disabled={adopting}
          onClick={async () => {
            setAdopting(true);
            try {
              await host.adopt(p.stepId, p.details, p.suggestion.key);
            } finally {
              setAdopting(false);
            }
          }}
        >
          {adopting ? <Spinner className="size-3" /> : <Check />}
          {t("采用")}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => host.endPreview()} data-lp-preview-exit>
          <X />
          {t("退出对照")}
        </Button>
        <span className="text-micro text-ink-3">{pts.length > 1 ? t("Esc 退出 · ← → 切换改动处") : t("Esc 退出")}</span>
      </div>
    </div>
  );
}
