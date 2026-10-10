import { Sigma } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import { isMetricReuse, metricKey, type MetricDef, type OntologyDef } from "../../../../shared/ontology/types.ts";
import { PERSPECTIVE_LABEL, type DiffMarks } from "../model";
import { Code, MarkPill } from "../parts";

/**
 * 指标页签（设计 §5.1 第 5 条）。M1-9 先给列表：名称@版本、一句话口径、平台口径 / 我方口径、能不能算（看已发布定义）；
 * 场景页标「复用核心」。M1-10 加指标抽屉（口径的结构化展示、版本历史、试算）。
 */
export function MetricsTab({ def, published, marks }: { def: OntologyDef; published: OntologyDef | null; marks: DiffMarks }) {
  if (!def.metrics.length)
    return <EmptyState className="flex-none" icon={Sigma} title={t("还没有指标")} description={t("指标写清楚怎么算，例如 ROAS（平台口径）= 平台报告的转化价值 ÷ 花费。Agent 回答时用这里的口径，并在卡片里写明出处。")} />;
  const pub = (name: string) => published?.metrics.find((m) => metricKey(m) === name);
  return (
    <ul aria-label={t("tab::指标")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
      {def.metrics.map((m) => {
        const key = metricKey(m);
        if (isMetricReuse(m))
          return (
            <li key={key} data-ontology-metric={key} className="flex flex-wrap items-center gap-2 border-b border-divider px-4 py-3 text-ui last:border-b-0">
              <Code>{key}</Code>
              <StatusPill tone="neutral" icon={null}>
                {t("复用核心")}
              </StatusPill>
              <MarkPill mark={marks.metrics.get(key)} />
            </li>
          );
        const p = pub(key) as MetricDef | undefined;
        const avail = p && !isMetricReuse(p) ? p.availability : undefined;
        return (
          <li key={key} data-ontology-metric={key} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
            <span className="flex flex-wrap items-center gap-2">
              <span data-user-content className="min-w-0 text-ui font-medium text-ink">
                {m.title || key}
              </span>
              {p && !isMetricReuse(p) && p.version ? <span className="font-mono text-caption text-ink-3">v{p.version}</span> : null}
              <StatusPill tone="neutral" icon={null}>
                {PERSPECTIVE_LABEL[m.perspective] ?? m.perspective}
              </StatusPill>
              {m.overrides && (
                <StatusPill tone="info" icon={null}>
                  {t("场景口径")}
                </StatusPill>
              )}
              {avail && !avail.live && (
                <StatusPill tone="warn" title={avail.reason ? t(avail.reason) : undefined}>
                  {t("暂不可算")}
                </StatusPill>
              )}
              <MarkPill mark={marks.metrics.get(key)} />
            </span>
            <span data-user-content className="text-caption text-ink-2">
              {m.description}
            </span>
            <span className="text-caption text-ink-3">
              <Code>{key}</Code>
              {avail && !avail.live && avail.reason ? ` · ${t(avail.reason)}` : ""}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
