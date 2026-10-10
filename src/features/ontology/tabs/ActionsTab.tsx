import { Zap } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import type { OntologyDef } from "../../../../shared/ontology/types.ts";
import { ACTION_OP_LABEL, type DiffMarks } from "../model";
import { Code, MarkPill } from "../parts";

/**
 * 动作页签（设计 §5.1 第 6 条）：名称、作用对象、做什么（新建 / 修改 / 关联…）、内部动作、前置条件、强制确认的条件。
 * P0 只有内部动作（改 Kumi 里人工维护的实例）；执行前是否先问人按 Agent 的确认方式，approval 写的条件命中时一定先问。
 */
export function ActionsTab({ def, marks, typeTitle }: { def: OntologyDef; marks: DiffMarks; typeTitle: (name: string) => string }) {
  if (!def.actions.length)
    return <EmptyState className="flex-none" icon={Zap} title={t("还没有动作")} description={t("动作让 Agent 能改人工维护的实例，例如新建营销活动、把广告活动关联进来；改之前检查约束。")} />;
  return (
    <ul aria-label={t("tab::动作")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
      {def.actions.map((a) => (
        <li key={a.name} data-ontology-action={a.name} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
          <span className="flex flex-wrap items-center gap-2">
            <span data-user-content className="min-w-0 text-ui font-medium text-ink">
              {a.title || a.name}
            </span>
            <StatusPill tone="neutral" icon={null}>
              {ACTION_OP_LABEL[a.op] ?? a.op}
            </StatusPill>
            <StatusPill tone="neutral" icon={null} title={t("改 Kumi 里人工维护的实例，不调用外部系统")}>
              {t("内部动作")}
            </StatusPill>
            <MarkPill mark={marks.actions.get(a.name)} />
          </span>
          <span className="text-caption text-ink-3">
            <Code>{a.name}</Code>
            {a.on && (
              <>
                {" · "}
                {t("作用于")} <span data-user-content>{typeTitle(a.on)}</span>
              </>
            )}
          </span>
          {a.description && (
            <span data-user-content className="text-caption text-ink-2">
              {a.description}
            </span>
          )}
          {!!a.preconditions?.length && (
            <span className="flex flex-wrap items-center gap-1 text-caption text-ink-3">
              {t("前置条件")}
              {a.preconditions.map((p) => (
                <Code key={p}>{p}</Code>
              ))}
            </span>
          )}
          {a.approval && (
            <span className="flex flex-wrap items-center gap-1 text-caption text-ink-3">
              {t("满足这个条件时先请你确认")}
              <Code>{a.approval.when}</Code>
              <span data-user-content>{a.approval.note}</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
