import { ArrowLeftRight, CircleHelp, MessageSquareText, Network, Plus, Upload, Zap } from "lucide-react";
import { creatorOffReason } from "@/app/kumiCreators";
import { Button } from "@/components/ui/button";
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
 * 首页「试试」（设计 §4.1，效果图 01 / 02）：至多 4 条，两列；每条第二行写来源（本体 · X / 接着最近的会话 / 你建的自动规则…）。
 * personalized：按已有本体和最近的事生成时标题写「试试 · 按你的本体和最近在做的事」。
 */
export function Suggestions({ items, personalized, onPick }: { items: SuggestionView[]; personalized: boolean; onPick: (s: SuggestionView) => void }) {
  if (!items.length) return null;
  return (
    <section data-home-suggestions aria-label={t("试试")} className="flex flex-col gap-2">
      <h2 className="m-0 px-1 text-caption font-normal text-ink-3">{personalized ? t("试试 · 按你的本体和最近在做的事") : t("试试")}</h2>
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
              <span className="flex min-w-0 items-center gap-1 text-caption text-ink-3">
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">{s.source}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/**
 * 新用户（还没有已发布的本体）：「先让 Kumi 认识你的业务」卡（效果图 01）。两个按钮（openKumiBuild）把一句意图预填进输入框并记下搭建意图，
 * 发出后会话直接在搭建模式里，由 Kumi 一步步问。
 */
export function OnboardingCard({ onOntology, onConnect }: { onOntology: () => void; onConnect: () => void }) {
  return (
    <section data-home-onboarding aria-labelledby="home-onboarding-title" className="flex gap-3 rounded-xl border border-border-soft bg-surface px-4 py-4">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-2 text-ink-2" aria-hidden>
        <Network className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 id="home-onboarding-title" className="m-0 text-ui font-medium text-ink">
          {t("先让 Kumi 认识你的业务")}
        </h2>
        <p className="m-0 text-caption text-ink-2">{t("建一套本体：有哪些对象、指标怎么算。建好后 Kumi 按你的口径回答，每个数字都写明出处。")}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" disabled={!!creatorOffReason("ontology")} title={creatorOffReason("ontology")} onClick={onOntology}>
            <Plus />
            {t("新建本体")}
          </Button>
          <Button variant="ghost" size="sm" disabled={!!creatorOffReason("integration")} title={creatorOffReason("integration")} onClick={onConnect}>
            <ArrowLeftRight />
            {t("接入数据")}
          </Button>
        </div>
        <p className="m-0 mt-1 text-caption text-ink-3">{t("告诉 Kumi 你要分析什么，它会一步步问你。")}</p>
      </div>
    </section>
  );
}
