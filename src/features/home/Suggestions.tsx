import { ArrowLeftRight, CircleHelp, MessageSquareText, Network, Upload, Zap } from "lucide-react";
import { t } from "@/lib/i18n";
import type { SuggestionView } from "./homeModel";

const ICONS: Record<SuggestionView["icon"], typeof Network> = {
  ontology: Network,
  session: MessageSquareText,
  rule: Zap,
  upload: Upload,
  connect: ArrowLeftRight,
  about: CircleHelp,
};

/**
 * 首页「试试」（设计 §4.1，效果图 01 / 02）：至多 4 条，两列；有来源的第二行写来源（接着最近的会话 / 你建的自动规则…）；按本体出的问题不写「本体 · X」。
 * personalized：按已有本体和最近的事生成时标题写「试试 · 按你的数据和最近在做的事」。
 */
export function Suggestions({ items, personalized, onPick }: { items: SuggestionView[]; personalized: boolean; onPick: (s: SuggestionView) => void }) {
  if (!items.length) return null;
  return (
    <section data-home-suggestions aria-label={t("试试")} className="flex flex-col gap-2">
      <h2 className="m-0 px-1 text-caption font-normal text-ink-3">{personalized ? t("试试 · 按你的数据和最近在做的事") : t("试试")}</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-2">
        {items.map((s) => {
          const Icon = ICONS[s.icon];
          return (
            <button
              key={s.key}
              type="button"
              data-suggestion={s.icon}
              title={s.text}
              onClick={() => onPick(s)}
              className="flex min-w-0 flex-col gap-1 rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
            >
              <span className="line-clamp-2 text-ui text-ink">{s.text}</span>
              {s.source && (
                <span className="flex min-w-0 items-center gap-1 text-caption text-ink-3">
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  <span className="min-w-0 truncate">{s.source}</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
