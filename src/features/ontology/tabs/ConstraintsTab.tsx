import { ShieldCheck } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import type { OntologyDef } from "../../../../shared/ontology/types.ts";
import { SEVERITY_LABEL, type DiffMarks } from "../model";
import { Code, MarkPill, SectionHead } from "../parts";

/**
 * 约束页签（设计 §5.1 第 4 条）：分「约束」与「说明」两组。约束行：作用对象、一句话（违反时给用户看的话）、表达式（等宽）、
 * 严重程度（拒绝 / 提醒）。说明是写给 Agent 的口径提示（例如「日本市场金额是 JPY，不换算」），不做检查。
 */
export function ConstraintsTab({ def, marks, typeTitle }: { def: OntologyDef; marks: DiffMarks; typeTitle: (name: string) => string }) {
  if (!def.constraints.length && !def.guidance.length)
    return <EmptyState className="flex-none" icon={ShieldCheck} title={t("还没有约束和说明")} description={t("约束在写入实例时检查，例如「结束日期不能早于开始日期」；说明告诉 Agent 怎么理解数据，例如「日本市场的金额是 JPY，不换算」。")} />;
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <SectionHead title={t("约束")} description={t("写入实例时检查：「拒绝」级的会挡住写入，「提醒」级的只记下违反。")} />
        {def.constraints.length ? (
          <ul aria-label={t("约束")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
            {def.constraints.map((c) => (
              <li key={c.name} data-ontology-constraint={c.name} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span data-user-content className="min-w-0 text-ui font-medium text-ink">
                    {c.message}
                  </span>
                  <StatusPill tone={c.severity === "error" ? "err" : "warn"} icon={null}>
                    {SEVERITY_LABEL[c.severity]}
                  </StatusPill>
                  <MarkPill mark={marks.constraints.get(c.name)} />
                </span>
                <span className="text-caption text-ink-3">
                  {t("作用于")} <span data-user-content>{typeTitle(c.on)}</span> · <Code>{c.name}</Code>
                </span>
                <Code className="self-start">{c.check}</Code>
                {c.description && (
                  <span data-user-content className="text-caption text-ink-3">
                    {c.description}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("还没有约束。")}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <SectionHead title={t("说明")} description={t("写给 Agent 的口径提示，回答时照着理解数据，不做检查。")} />
        {def.guidance.length ? (
          <ul aria-label={t("说明")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
            {def.guidance.map((g) => (
              <li key={g.name} data-ontology-guidance={g.name} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span data-user-content className="min-w-0 text-ui text-ink">
                    {g.text}
                  </span>
                  <MarkPill mark={marks.guidance.get(g.name)} />
                </span>
                <span className="text-caption text-ink-3">
                  {g.on ? (
                    <>
                      {t("作用于")} <span data-user-content>{typeTitle(g.on)}</span>
                    </>
                  ) : (
                    t("整个本体")
                  )}{" "}
                  · <Code>{g.name}</Code>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("还没有说明。")}</p>
        )}
      </section>
    </div>
  );
}
