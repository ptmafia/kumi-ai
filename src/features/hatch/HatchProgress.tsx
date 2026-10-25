/**
 * 侧栏顶部的名字与成长进度（孵化你的 Kumi，所有者）：名字（= 工作空间名）下面一行四段细进度（界面、连接、本体、规则）与
 * 「孵化中 · 2 / 4」；全亮后「已孵化 · 日期」，7 天后不再出现（服务端 hatchView 决定）。点了回到「开始使用 Kumi」那段对话。
 * 刚亮的那一段短暂高亮（data-ui-new），本次会话里带一圈细框（data-fresh）。
 */
import { HATCH_CELLS, type HatchCell, type HatchCellState, type HatchView } from "../../../shared/hatch.ts";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { go } from "@/app/useRoute";
import { useIsNew } from "@/features/ui-config/live";
import { cellsAria, progressText } from "./model";

const SEG: Record<HatchCellState, string> = { lit: "bg-accent-ink", sample: "bg-accent-ink/45", waiting: "bg-border-strong" };

function Segment({ cell, state, fresh }: { cell: HatchCell; state: HatchCellState; fresh: boolean }) {
  const isNew = useIsNew(`hatch:${cell}`);
  return <span data-hatch-cell={cell} data-state={state} data-fresh={fresh ? "" : undefined} data-ui-new={isNew ? "" : undefined} className={cn("relative h-1 w-4 rounded-full", SEG[state], fresh && "outline outline-1 outline-offset-1 outline-accent-ink/50")} />;
}

export function HatchProgress({ view, fresh }: { view: HatchView; fresh: HatchCell[] }) {
  const progress = progressText(view);
  return (
    <button
      type="button"
      data-hatch-progress
      aria-label={t("hatch::{name}，{progress}。{cells}", { name: view.name, progress, cells: cellsAria(view.cells) })}
      onClick={() => go({ name: "chat", sessionId: view.sessionId })}
      className="mb-1.5 flex w-full min-w-0 flex-col gap-1 rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-fast ease-standard hover:bg-selected/60 focus-visible:shadow-focus"
    >
      <span className="w-full truncate text-ui font-semibold text-ink" title={view.name}>
        {view.name}
      </span>
      <span className="flex w-full min-w-0 items-center gap-2">
        <span aria-hidden className="flex shrink-0 items-center gap-1">
          {HATCH_CELLS.map((c) => (
            <Segment key={c} cell={c} state={view.cells[c]} fresh={fresh.includes(c)} />
          ))}
        </span>
        <span className="min-w-0 truncate text-micro text-ink-3">{progress}</span>
      </span>
    </button>
  );
}
