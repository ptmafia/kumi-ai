import { useRef, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { SquareSplitHorizontal } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { variantTabLabel } from "./model";

export type VariantView = "original" | "b";

/**
 * 编辑器顶栏的「原版 | 版本 B · 改了 N 处」（设计 §4.1，静态稿 p3-01）：页面级的 tablist——← → / Home / End 切换（焦点跟着走），
 * ⌥B 在编辑器里任何地方都能切（LandingPageEditorPage 挂）。只在这一页有没结束的 A/B 测试时出现；没有测试时顶栏不变。
 * 屏幕阅读器读「版本 B · 改了 3 处，已选中」。顶栏中间那一格（@container/abswitch）放得下时写全「版本 B · 改了 N 处」，放不下只写「版本 B」+ 数字角标。
 */
export function VariantSwitch({ view, changes, onChange, blocked }: { view: VariantView; changes: number | null; onChange: (v: VariantView) => void; /** 现在不能切的原因（AI 在改……）：两项 aria-disabled、悬停与读屏说原因，点了就地提示 */ blocked?: string | null }) {
  const tryChange = (v: VariantView) => {
    if (v === view) return;
    if (blocked) return void toast.info(blocked, { id: "abtest-switch-blocked" });
    onChange(v);
  };
  const refs = useRef<Record<VariantView, HTMLButtonElement | null>>({ original: null, b: null });
  const order: VariantView[] = ["original", "b"];
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = order.indexOf(view);
    const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? order[(i + 1) % 2] : e.key === "ArrowLeft" || e.key === "ArrowUp" ? order[(i + 1) % 2] : e.key === "Home" ? "original" : e.key === "End" ? "b" : null;
    if (!next) return;
    e.preventDefault();
    if (blocked && next !== view) return void toast.info(blocked, { id: "abtest-switch-blocked" });
    if (next !== view) onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div role="tablist" aria-label={t("A/B 测试的版本")} className="inline-flex shrink-0 items-center rounded-md border border-border-strong bg-surface p-0.5" data-abtest-switch={view}>
      <SquareSplitHorizontal aria-hidden className="mx-1 size-3.5 shrink-0 text-accent-ink" />
      {order.map((v) => (
        <button
          key={v}
          ref={(el) => void (refs.current[v] = el)}
          type="button"
          role="tab"
          aria-selected={view === v}
          aria-label={v === "b" ? variantTabLabel(changes) : t("原版")}
          tabIndex={view === v ? 0 : -1}
          aria-disabled={blocked && view !== v ? true : undefined}
          title={blocked && view !== v ? blocked : undefined}
          onClick={() => tryChange(v)}
          onKeyDown={onKey}
          data-abtest-tab={v}
          className={cn(
            "relative hit-area flex items-center gap-1 rounded-xs px-2 py-0.5 text-caption whitespace-nowrap text-ink-3 outline-none transition-colors duration-fast hover:text-ink focus-visible:shadow-focus",
            view === v && "bg-ink font-medium text-ink-inverse hover:text-ink-inverse",
            blocked && view !== v && "cursor-not-allowed opacity-50 hover:text-ink-3",
          )}
        >
          {v === "original" ? (
            t("原版")
          ) : (
            <>
              <span className="hidden @min-[15rem]/abswitch:inline">{variantTabLabel(changes)}</span>
              <span className="@min-[15rem]/abswitch:hidden">{t("版本 B")}</span>
              {changes !== null && changes > 0 && <span className="rounded-full bg-accent-soft px-1 text-micro text-accent-ink tabular-nums @min-[15rem]/abswitch:hidden">{changes}</span>}
            </>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * 正在编辑版本 B 时顶栏下的一行（静态稿 p3-01）：只改要测的块、两版共用的东西在原版里改、⌥B 切换。
 */
export function VariantBar({ onOriginal, note }: { onOriginal: () => void; /** 这一行后半句（站内触达的两版创意：只改文案、图片和按钮；弹窗设置与位置两版共用，Task 32） */ note?: string }) {
  return (
    <div role="status" data-abtest-bar className="flex shrink-0 items-center gap-2 border-b border-accent-ink/25 bg-accent-soft px-4 py-1.5 text-caption text-accent-ink">
      <SquareSplitHorizontal aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{t("正在编辑版本 B")}</span>
        {note ?? t("：只改要测的块，没改的块两版一样；SEO、代码标签、字体、主题两版共用，在原版里改。")}
      </span>
      <button type="button" onClick={onOriginal} className="relative hit-area shrink-0 rounded-xs text-caption text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:shadow-focus" data-abtest-bar-original>
        {t("回到原版")}
      </button>
      <span aria-hidden className="shrink-0 text-micro text-accent-ink/80">
        <kbd className="rounded-xs border border-accent-ink/25 px-1 font-sans">⌥B</kbd> {t("切换版本")}
      </span>
    </div>
  );
}
