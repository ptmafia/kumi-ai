import { ArrowUpRight } from "lucide-react";
import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { Section } from "@/features/forms/publish/ui";

/**
 * 「企划案信息」卡（概念 §5 第 23 条；照 Ptengine 落地页仪表盘的 PlanIntakeCard）：这页从企划做成时，在发布页显示来源企划的 01 前提信息摘要
 * （画像、商品、流量渠道、转化目标、核心价值主张）与「打开企划」。企划之后改过时说一句，可以回企划「更新已做的那页」；企划删了 / 看不到时如实说。
 * 不是从企划来的页面不显示。
 */
export function PlanSection({ record }: { record: LandingPageRecord }) {
  const plan = record.plan;
  if (!plan) return null;
  const s = plan.summary;
  const rows = s
    ? ([
        [t("画像"), s.personas.map((p) => [p.name, p.text].filter(Boolean).join(" — ")).join("\n")],
        [t("商品"), s.product],
        [t("流量渠道"), s.channel],
        [t("转化目标"), s.goal],
        [t("核心价值主张"), s.core],
      ] as const).filter(([, v]) => v)
    : [];
  return (
    <Section
      title={t("企划案信息")}
      description={plan.missing ? t("这页是从一份企划做成的，那份企划已删除或你看不到了。") : t("这页是从企划「{name}」做成的。页面的 AI 改文案、看数据时也会参考这些前提。", { name: plan.name })}
      actions={
        !plan.missing && (
          <Button variant="secondary" size="sm" onClick={() => go({ name: "planEdit", id: plan.planAssetId })} data-lp-plan-card-open>
            <ArrowUpRight />
            {t("打开企划")}
          </Button>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-2" data-lp-plan-card={plan.missing ? "missing" : plan.changed ? "changed" : "on"}>
        {plan.changed && !plan.missing && <p className="m-0 border-l-2 border-warn-fg pl-3 text-caption text-ink-2">{t("企划在做成页面之后又改过。要把改动带到这页，在企划里点「做成页面 → 更新已做的那页」（会写一笔可撤回的修订）。")}</p>}
        {rows.length > 0 ? (
          <dl className="m-0 grid min-w-0 grid-cols-[minmax(5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-caption text-ink-3">{k}</dt>
                <dd className="m-0 min-w-0 text-caption whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          !plan.missing && <p className="m-0 text-caption text-ink-3">{t("这份企划还没有前提信息。")}</p>
        )}
      </div>
    </Section>
  );
}
