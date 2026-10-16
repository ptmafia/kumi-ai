/**
 * 底部「正在做」细条（静态稿 kumi-mockups/process-order.html，docs/ui-patterns.md「工作卡片」）：
 * 运行中、最后一段工作卡片里正在跑的那一步滚出了视野（往上翻看卡片、历史时）——输入框正上方贴一条细条：
 * 「● <在做什么> · <分步进度（复用 tool_progress 的说明）或这一步已用的时间> · 跳到这一步 ↓」，点一下滚到那一步、焦点落到那一行。
 * - 出现：最后一轮在运行，最后一段有一步在跑（workLayout.liveNow），而那一行（它所在的段收起时是这段的标题行）不在滚动区的视野里；
 * - 消失：回到能看到那一步的位置；这一步做完、两步之间、等你确认 / 回答、运行结束。
 * - 读屏：细条在的时候由它播取数进度（aria-live polite，只在「在做什么」变了时变：announceText，段数、秒数不算），
 *   工作卡片里那一步下面的播报同时停掉（WorkCard 的 LiveAnnounceContext），不重复；阶段变化照旧由 RunAnnouncer 播。
 * - 放在输入框上方、占自己的一行（不浮在滚动区上：不盖住卡片吸底的按钮栏）；「回到最新」在输入框底栏里，两者不重叠。
 *   窄处（< 420px）只留箭头，在做什么先截断（全文在悬停提示里）。
 * 不加新的动效：没有转圈，小点是静态的。
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowDown } from "lucide-react";
import { t } from "@/lib/i18n";
import { scrollMotion } from "@/lib/motion";
import { useNow } from "./RunStatus";
import { formatElapsed } from "./runActivity";
import { announceText, progressText } from "./toolProgress";
import { liveNow, type LiveNow } from "./workLayout";
import type { Turn } from "./types";

/** 正在跑的那一行在页面上的元素；它所在的段收起了（在 inert 的折叠区里）时是这段的标题行 */
function targetOf(root: HTMLElement | null, rowId: string): HTMLElement | null {
  if (!root) return null;
  const id = CSS.escape(rowId);
  const row = root.querySelector<HTMLElement>(`[data-work-row="${id}"], [data-work-step="${id}"]`);
  if (!row) return null;
  return row.closest("[inert]") ? (row.closest("[data-work-card]")?.querySelector<HTMLElement>("[data-work-toggle]") ?? null) : row;
}

/** 细条本身（看得见的一行 + 读屏的播报）。nowMs：固定当前时间（测试、截图用） */
export function LiveStrip({ now, since = null, onJump, nowMs }: { now: LiveNow; /** 这一步从什么时候开始（没有取数进度时写已用时间） */ since?: number | null; onJump: () => void; nowMs?: number }) {
  const ticking = useNow(nowMs === undefined, now.progress?.since ?? since ?? 0);
  const at = nowMs ?? ticking;
  const detail = now.progress ? progressText(now.progress, at) : since ? formatElapsed(Math.max(0, at - since)) : "";
  const text = detail ? `${now.label} · ${detail}` : now.label;
  return (
    <div data-live-strip-wrap className="@container mb-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      <button
        type="button"
        data-live-strip
        onClick={onJump}
        title={[text, t("跳到这一步")].join("\n")}
        aria-label={t("正在做：{what}。跳到这一步", { what: text })}
        className="relative hit-area flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-border-soft bg-surface px-3 text-left text-caption outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-ink-4" />
        <span className="min-w-0 flex-1 truncate tabular-nums text-ink-2">{text}</span>
        <span aria-hidden className="flex shrink-0 items-center gap-1 text-ink-3">
          <span className="hidden @min-[420px]:inline">{t("跳到这一步")}</span>
          <ArrowDown className="size-3.5" />
        </span>
      </button>
      <span data-live-strip-live className="sr-only" aria-live="polite" aria-atomic="true">
        {now.progress ? announceText(now.progress, at) : ""}
      </span>
    </div>
  );
}

/**
 * 会话页 / 调试窄栏用：算出正在做什么、看那一行在不在视野里，不在时显示细条。onShown：细条显不显示（会话页拿它决定工作卡片还播不播进度）。
 */
export function LiveStripSlot({ turns, scrollRoot, since, onShown }: { turns: readonly Turn[]; scrollRoot: HTMLElement | null; since?: number | null; onShown?: (shown: boolean) => void }) {
  const now = liveNow(turns);
  const rowId = now?.rowId ?? null;
  const [hidden, setHidden] = useState(false);
  // 这一行展开 / 收起（点击）后，要看的元素可能换成了段的标题行：点击后重新找
  const [clicks, setClicks] = useState(0);
  useEffect(() => {
    if (!scrollRoot) return;
    const on = () => requestAnimationFrame(() => setClicks((n) => n + 1));
    scrollRoot.addEventListener("click", on);
    return () => scrollRoot.removeEventListener("click", on);
  }, [scrollRoot]);
  useEffect(() => {
    if (!rowId || !scrollRoot || typeof IntersectionObserver === "undefined") return;
    const el = targetOf(scrollRoot, rowId);
    if (!el) return;
    const io = new IntersectionObserver((entries) => setHidden(entries.some((e) => !e.isIntersecting)), { root: scrollRoot, threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [rowId, scrollRoot, clicks]);
  const shown = !!now && hidden;
  useEffect(() => {
    onShown?.(shown);
  }, [shown, onShown]);
  useEffect(() => () => onShown?.(false), [onShown]);
  const jump = useCallback(() => {
    if (!rowId) return;
    const el = targetOf(scrollRoot, rowId);
    if (!el) return;
    el.scrollIntoView({ behavior: scrollMotion(), block: "center" });
    // 细条随即消失：焦点落到那一行（能展开的行是按钮），不丢到页面开头
    const focusable = el.matches("button") ? el : el.querySelector<HTMLElement>(":scope > button");
    (focusable ?? el.closest("[data-work-card]")?.querySelector<HTMLElement>("[data-work-toggle]"))?.focus({ preventScroll: true });
  }, [rowId, scrollRoot]);
  if (!shown || !now) return null;
  return <LiveStrip now={now} since={since} onJump={jump} />;
}
