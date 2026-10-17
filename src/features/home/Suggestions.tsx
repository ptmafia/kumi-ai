import { ArrowLeftRight, CircleHelp, MessageSquareText, Network, Plus, Upload, Zap } from "lucide-react";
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

/**
 * 新用户（还没有已发布的本体、也还没接平台）：「接上平台，马上就能问」卡（先答后建，server/ontology/default-core.ts）。
 * 主按钮「接入数据」：在对话里让 Kumi 接平台，接好后按数据包的默认口径直接答，第一个数出现在首页；「定制本体」是原来的 5 步搭建入口。
 * 两个按钮（openKumiBuild）把一句意图预填进输入框并记下搭建意图，发出后会话直接在搭建模式里。
 */
export function OnboardingCard({ onOntology, onConnect }: { onOntology: () => void; onConnect: () => void }) {
  return (
    <section data-home-onboarding aria-labelledby="home-onboarding-title" className="flex gap-3 rounded-xl border border-border-soft bg-surface px-4 py-4">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-2 text-ink-2" aria-hidden>
        <Network className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 id="home-onboarding-title" className="m-0 text-ui font-medium text-ink">
          {t("接上平台，马上就能问")}
        </h2>
        <p className="m-0 text-caption text-ink-2">{t("接好 Meta、Shopify 或 Ptengine，Kumi 先按平台的默认口径回答，第一个数就出现在这里；要按你们自己的口径算，再定制本体。")}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onConnect}>
            <ArrowLeftRight />
            {t("接入数据")}
          </Button>
          <Button variant="ghost" size="sm" onClick={onOntology}>
            <Plus />
            {t("定制本体")}
          </Button>
        </div>
      </div>
    </section>
  );
}
