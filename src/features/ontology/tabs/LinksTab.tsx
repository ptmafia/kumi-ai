import { Waypoints } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import type { OntologyDef } from "../../../../shared/ontology/types.ts";
import { BASIS_LABEL, CARDINALITY_LABEL, type DiffMarks } from "../model";
import { Code, MarkPill } from "../parts";

/**
 * 关系页签（设计 §5.1 第 3 条）。M1-9 先给表格视图（读屏与窄屏也用它）；M1-10 加关系图与「图 / 表」切换。
 */
export function LinksTab({ def, marks, typeTitle }: { def: OntologyDef; marks: DiffMarks; typeTitle: (name: string) => string }) {
  if (!def.links.length)
    return <EmptyState className="flex-none" icon={Waypoints} title={t("还没有关系")} description={t("关系说明对象类型之间怎么连，例如每日花费属于哪个广告活动、一个营销活动包含哪些广告活动。")} />;
  return (
    <ul aria-label={t("tab::关系")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
      {def.links.map((l) => (
        <li key={l.name} data-ontology-link={l.name} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
          <span className="flex flex-wrap items-center gap-2 text-ui text-ink">
            <span data-user-content className="font-medium">
              {typeTitle(l.from)}
            </span>
            <span data-user-content className="text-ink-3">
              {l.title} →
            </span>
            <span data-user-content className="font-medium">
              {typeTitle(l.to)}
            </span>
            <MarkPill mark={marks.links.get(l.name)} />
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3">
            <Code>{l.name}</Code>
            <StatusPill tone="neutral" icon={null}>
              {CARDINALITY_LABEL[l.cardinality] ?? l.cardinality}
            </StatusPill>
            <StatusPill tone="neutral" icon={null}>
              {BASIS_LABEL[l.basis] ?? l.basis}
            </StatusPill>
            {l.required && <span>{t("必填")}</span>}
            <span data-user-content>{t("反向：{title}", { title: l.inverseTitle })}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
