import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";

/**
 * 卡片还在生成（show_card 的步骤在跑）时的占位（docs/ui-patterns.md「运行中与等待」）：与 CardView 同一个外壳，
 * 标题先写出来，正文是按卡片类型预估高度的静态骨架（在动的只有署名后面的状态行）；卡片出来后在同一位置换成真的，下面的内容不被推开。
 */
const BODY_HEIGHT: Record<string, number> = {
  kpi: 112,
  table: 232,
  chart: 264,
  compare: 296,
  checklist: 232,
  timeline: 184,
  diff: 152,
  meta_ad: 420,
  google_ad: 232,
  email: 360,
  channel_post: 320,
};
const DEFAULT_HEIGHT = 200;

export function cardPlaceholderHeight(type: unknown): number {
  return (typeof type === "string" && BODY_HEIGHT[type]) || DEFAULT_HEIGHT;
}

export function CardPlaceholder({ stepId, args }: { stepId: string; args: Record<string, unknown> }) {
  const title = typeof args.title === "string" && args.title.trim() ? args.title : t("正在生成卡片…");
  return (
    <section data-step-id={stepId} data-card-placeholder={typeof args.type === "string" ? args.type : ""} aria-busy="true" aria-label={title} className="flex w-full min-w-0 flex-col rounded-lg border border-border-soft bg-surface">
      <header className="flex items-start gap-2 px-4 pt-3">
        <h3 className="m-0 min-w-0 flex-1 text-ui font-semibold break-words text-ink-3">{title}</h3>
      </header>
      <div className="min-w-0 px-4 py-3">
        <Skeleton className="w-full animate-none" style={{ height: cardPlaceholderHeight(args.type) }} />
      </div>
    </section>
  );
}
