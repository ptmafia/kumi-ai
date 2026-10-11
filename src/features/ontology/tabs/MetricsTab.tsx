import { useState } from "react";
import { ChevronRight, Sigma } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import { isMetricReuse, metricKey, type MetricDef, type MetricReuse, type OntologyDef } from "../../../../shared/ontology/types.ts";
import { coreMetricsInScope } from "../../../../shared/ontology/scope.ts";
import { MetricDrawer, type OpenedMetric } from "../MetricDrawer";
import { PERSPECTIVE_LABEL, type DiffMarks } from "../model";
import { metricDefOf } from "../metricsModel";
import { MarkPill, Say } from "../parts";
import { metricDataStatus, type StatusEnv } from "../dataStatus";
import { metricFormula, metricSources } from "../readable";
import { StatusBadge } from "./TypesTab";
import type { OntologyDetail, Person } from "../types";

/**
 * 指标页签（设计 §5.1 第 5 条，计划 M1-10）：列表（名称@版本、一句话口径、平台口径 / 自有口径、能不能算）；
 * 场景页标「复用公共本体」或「场景口径」。点一行打开指标抽屉：口径的结构化展示、版本历史、试算。
 */
export function MetricsTab({ detail, core, marks, people, env }: { detail: OntologyDetail; core: OntologyDef | null; marks: DiffMarks; people: Person[]; env: StatusEnv }) {
  const def = detail.data.draft;
  const published = detail.data.published;
  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const [opened, setOpened] = useState<OpenedMetric | null>(null);
  // 场景引用的公共本体类型上的指标：不用复用也能用（和运行时同一套范围），列出来（走查 11 X3：页签写「还没有指标」）
  const inherited = new Set(
    detail.data.layer === "scenario" ? [...coreMetricsInScope(def, core)].filter((n) => !def.metrics.some((m) => metricKey(m) === n)) : [],
  );
  const items: (MetricDef | MetricReuse)[] = [...def.metrics, ...[...inherited].map((n) => ({ reuse: n }))];
  const pub = (name: string): MetricDef | null => {
    if (inherited.has(name)) return (core?.metrics.find((m) => !isMetricReuse(m) && m.name === name) as MetricDef | undefined) ?? null;
    const p = published?.metrics.find((m) => metricKey(m) === name);
    if (!p) return null;
    return isMetricReuse(p) ? ((core?.metrics.find((m) => !isMetricReuse(m) && m.name === name) as MetricDef | undefined) ?? null) : p;
  };
  const open = (name: string) => {
    const found = metricDefOf(def, core, name) ?? (published ? metricDefOf(published, core, name) : null);
    if (!found) return;
    setOpened({
      name,
      def: found.def,
      reused: found.reused,
      published: pub(name),
      changed: marks.metrics.has(name),
    });
  };

  if (!items.length)
    return (
      <EmptyState
        className="flex-none"
        icon={Sigma}
        title={t("还没有指标")}
        description={
          detail.data.layer === "scenario"
            ? t("场景可以复用公共本体的指标（同一个口径），也可以声明自己的口径并写明理由。Agent 回答时用这里的口径，并在卡片里写明出处。")
            : t("指标写清楚怎么算，例如 ROAS（平台口径）= 平台报告的转化价值 ÷ 花费。Agent 回答时用这里的口径，并在卡片里写明出处。")
        }
      />
    );
  return (
    <>
      <ul aria-label={t("tab::指标")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
        {items.map((raw) => {
          const key = metricKey(raw);
          const reused = isMetricReuse(raw);
          const m = reused ? (core?.metrics.find((x) => !isMetricReuse(x) && x.name === key) as MetricDef | undefined) : raw;
          const p = pub(key);
          const avail = p?.availability;
          return (
            <li key={key} className="border-b border-divider last:border-b-0">
              <button
                type="button"
                data-ontology-metric={key}
                disabled={!m}
                onClick={() => open(key)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span data-user-content className="min-w-0 text-ui font-medium text-ink">
                      {m?.title || key}
                    </span>
                    {p?.version ? <span className="font-mono text-caption text-ink-3">v{p.version}</span> : null}
                    {m && (
                      <StatusPill tone="neutral" icon={null}>
                        {PERSPECTIVE_LABEL[m.perspective] ?? m.perspective}
                      </StatusPill>
                    )}
                    {reused && inherited.has(key) ? (
                      <StatusPill tone="neutral" icon={null} title={t("引用的类型上的公共本体指标，口径和公共本体一致")}>
                        {t("公共本体")}
                      </StatusPill>
                    ) : reused ? (
                      <StatusPill tone="neutral" icon={null} title={t("和公共本体同一个口径")}>
                        {t("复用公共本体")}
                      </StatusPill>
                    ) : null}
                    {!reused && detail.data.layer === "scenario" && (
                      <StatusPill tone="info" icon={null} title={m?.reason}>
                        {t("场景口径")}
                      </StatusPill>
                    )}
                    {m && <StatusBadge s={metricDataStatus(m, def, core, env, avail)} />}
                    {!p && published && (
                      <StatusPill tone="neutral" icon={null}>
                        {t("还没发布")}
                      </StatusPill>
                    )}
                    <MarkPill mark={marks.metrics.get(key)} />
                  </span>
                  {m?.description && (
                    <span data-user-content className="text-caption text-ink-2">
                      {m.description}
                    </span>
                  )}
                  {m ? (
                    <span className="text-caption text-ink-3">
                      <Say p={metricFormula(m, def, core)} />
                      {" · "}
                      <Say p={metricSources(m, def, core)} />
                    </span>
                  ) : (
                    <span className="text-caption text-ink-3">{t("公共本体里没有这个指标")}</span>
                  )}
                </span>
                {m && <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" />}
              </button>
            </li>
          );
        })}
      </ul>
      {opened && (
        <MetricDrawer key={opened.name} opened={opened} ontologyRef={ref} ontologyName={detail.name} def={def} core={core} people={people} onClose={() => setOpened(null)} onOpenMetric={open} />
      )}
    </>
  );
}
