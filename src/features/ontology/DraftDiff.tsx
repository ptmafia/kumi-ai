import { useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ChangeOp, OntologyDef } from "../../../shared/ontology/types.ts";
import { changeSummary, groupChanges } from "./model";
import { MarkPill } from "./parts";

/** 每组先显示这么多条，其余收起（「再显示 N 条」） */
const FOLD = 8;

/**
 * 草稿差异（计划 M1-9）：一句话摘要 + 按页签分组的条目，每条带「新增 / 修改 / 删除」标记。
 * def 是改后的定义、before 是改前的（取标题用）。导入预览、概览页「未发布的修改」、发布确认框共用。
 */
export function DraftDiff({ changes, def, before, core = null, emptyText, hideSummary }: { changes: ChangeOp[]; def: OntologyDef | null; before: OntologyDef | null; /** 场景引用的公共本体（「引用公共类型」写标题） */ core?: OntologyDef | null; emptyText?: string; /** 上面已经写了摘要（发布确认框） */ hideSummary?: boolean }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!changes.length) return <p className="m-0 text-ui text-ink-3">{emptyText ?? t("没有改动")}</p>;
  const groups = groupChanges(changes, def, before, core);
  return (
    <div data-ontology-diff className="flex flex-col gap-3">
      {!hideSummary && <p className="m-0 text-ui text-ink-2">{changeSummary(changes)}</p>}
      {groups.map((g) => {
        const shown = open[g.section] ? g.items : g.items.slice(0, FOLD);
        return (
          <section key={g.section} aria-label={g.label} className="flex flex-col gap-1">
            <h3 className="m-0 text-caption font-medium text-ink-3">
              {g.label} <span className="tabular-nums">{g.items.length}</span>
            </h3>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {shown.map((x) => (
                <li key={x.id} data-mark={x.mark} data-diff-under={x.under || undefined} className={cn("flex min-w-0 items-center gap-2 text-ui text-ink", x.under && "pl-6 text-ink-2")}>
                  <MarkPill mark={x.mark} />
                  <span data-user-content className="min-w-0 truncate" title={x.label}>
                    {x.label}
                  </span>
                </li>
              ))}
            </ul>
            {g.items.length > FOLD && (
              <Button variant="link" size="sm" className="self-start" onClick={() => setOpen((o) => ({ ...o, [g.section]: !o[g.section] }))}>
                {open[g.section] ? t("收起") : t("再显示 {n} 条", { n: g.items.length - FOLD })}
              </Button>
            )}
          </section>
        );
      })}
    </div>
  );
}
