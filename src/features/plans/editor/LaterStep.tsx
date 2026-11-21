import { LayoutList, PanelsTopLeft, Sparkles } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import type { Outline, PlanAct, Wireframe } from "../../../../shared/plans/schema.ts";
import { ACT_LABEL } from "../model";
import { usePlanEditor } from "./context";

/**
 * 第 2、3 幕（构成、线框）在本任务里的样子：看定稿（区块、诉求假设、线框块名）、让 AI 生成，候选照样在顶上审阅采用。
 * 看板、页面偏好、方法选择、线框画布在后续任务里换掉这一块（设计 §5.3 构成 / 线框）。
 */
export function LaterStep({ act, aiRunning, onAskAi }: { act: Exclude<PlanAct, "messaging">; aiRunning: boolean; onAskAi: (text: string, send: boolean) => void }) {
  const { record, editable } = usePlanEditor();
  const outline: Outline = record.draft.outline;
  const wf: Wireframe = record.draft.wireframe;
  const empty = act === "outline" ? !outline.sections.length : !wf.sections.length;
  if (empty)
    return aiRunning ? (
      <div className="flex flex-col gap-3" role="status" aria-label={t("AI 正在写{act}", { act: ACT_LABEL[act]() })}>
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    ) : (
      <EmptyState
        icon={act === "outline" ? LayoutList : PanelsTopLeft}
        title={act === "outline" ? t("还没有构成") : t("还没有线框")}
        description={act === "outline" ? t("AI 按采用过的诉求设计排出区块：每块的角色、要点和能直接用的文案。") : t("AI 按构成逐块画出低保真骨架，文案原样放进去。")}
        action={
          editable && (
            <Button onClick={() => onAskAi(act === "outline" ? t("按采用过的诉求设计写构成（交提案给我逐项审阅）") : t("按构成画线框（交提案给我逐块对照）"), true)} data-later-start={act}>
              <Sparkles />
              {act === "outline" ? t("让 AI 写构成") : t("让 AI 画线框")}
            </Button>
          )
        }
      />
    );
  if (act === "outline")
    return (
      <div className="flex flex-col gap-3" data-outline-preview>
        {outline.storyline && (
          <section className="rounded-lg border border-border-soft bg-surface p-4">
            <h3 className="m-0 text-caption font-medium text-ink-3">{t("诉求假设")}</h3>
            <p className="m-0 mt-1 text-ui whitespace-pre-wrap text-ink">{outline.storyline}</p>
          </section>
        )}
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {outline.sections.map((s, i) => (
            <li key={s.name} className="flex gap-3 rounded-lg border border-border-soft bg-surface p-3">
              <span className="text-ui font-semibold text-accent-ink tabular-nums">{String(i + 1).padStart(2, "0")}</span>
              <div className="min-w-0 flex-1">
                <p className="m-0 text-ui font-medium text-ink">{s.name}</p>
                <p className="m-0 text-caption text-ink-2">{s.copy.headline}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    );
  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" data-wireframe-preview>
      {wf.sections.map((s, i) => (
        <li key={s.name} className="rounded-lg border border-border-soft bg-surface p-3 text-ui text-ink">
          {String(i + 1).padStart(2, "0")} · {s.name}
        </li>
      ))}
    </ol>
  );
}
