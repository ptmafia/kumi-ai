import { AlertTriangle, CircleX, Loader } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import type { Step, TurnItem } from "./types";

export type RunCounts = { running: number; failed: number; awaiting: number };

/** 这次运行的步骤里有几个在跑、几个失败（含子 Agent 的步骤）；awaiting 是等你处理的确认与提问数 */
export function runStatusCounts(steps: Pick<Step, "status" | "children">[], awaiting: number): RunCounts {
  let running = 0;
  let failed = 0;
  const walk = (list: Pick<Step, "status" | "children">[]) => {
    for (const s of list) {
      if (s.status === "running") running++;
      else if (s.status === "error") failed++;
      walk(s.children ?? []);
    }
  };
  walk(steps);
  return { running, failed, awaiting };
}

/** 最后一轮的全部步骤（运行中的就是这一轮） */
export function lastTurnSteps(turns: { items: TurnItem[] }[]): Step[] {
  const last = turns.at(-1);
  return (last?.items ?? []).flatMap((i) => (i.type === "steps" ? i.steps : []));
}

/** 滚到第一个 / 最后一个符合条件的元素（视野中间） */
function jump(root: HTMLElement | null, selector: string, last = false) {
  const all = root?.querySelectorAll<HTMLElement>(selector);
  const el = all?.length ? all[last ? all.length - 1 : 0] : null;
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
}

/**
 * 输入框上方的运行状态条（docs/superpowers/specs/2026-10-08-composer-design.md §2）：运行中显示「N 个步骤运行中 · N 个失败 · N 项等你处理」，
 * 每一段点了滚到对应位置（步骤行的 data-step-status、确认卡片的 data-approval）。没有运行时不显示。
 */
export function RunStatusLine({ running, counts, scrollRoot }: { running: boolean; counts: RunCounts; scrollRoot: HTMLElement | null }) {
  if (!running && !counts.awaiting) return null;
  const parts = [
    counts.running > 0 && {
      key: "running",
      text: t("{n} 个步骤运行中", { n: counts.running }),
      icon: <Loader className="size-3.5 animate-spin [animation-duration:2s]" />,
      cls: "text-ink-2",
      go: () => jump(scrollRoot, '[data-step-status="running"]', true),
    },
    counts.failed > 0 && {
      key: "failed",
      text: t("{n} 个失败", { n: counts.failed }),
      icon: <CircleX className="size-3.5" />,
      cls: "text-err-fg",
      go: () => jump(scrollRoot, '[data-step-status="error"]'),
    },
    counts.awaiting > 0 && {
      key: "awaiting",
      // 待处理的确认与提问一起算（交互卡片 §15：文案统一为「N 项等你处理」），点了滚到最早的一项
      text: t("{n} 项等你处理", { n: counts.awaiting }),
      icon: <AlertTriangle className="size-3.5" />,
      cls: "text-warn-fg",
      go: () => jump(scrollRoot, "[data-approval],[data-question]"),
    },
  ].filter((x): x is Exclude<typeof x, false> => !!x);
  return (
    <div role="status" data-run-status className="mb-2 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 rounded-md bg-surface-2 px-2 py-1 text-caption">
      {parts.length === 0 ? (
        <span className="inline-flex items-center gap-1.5 px-1 text-ink-3">
          <Loader className="size-3.5 animate-spin [animation-duration:2s]" />
          {t("Agent 运行中…")}
        </span>
      ) : (
        parts.map((p, i) => (
          <span key={p.key} className="inline-flex items-center gap-1">
            {i > 0 && <span aria-hidden className="text-ink-4">·</span>}
            <button
              type="button"
              onClick={p.go}
              title={t("跳到对应位置")}
              className={cn("inline-flex items-center gap-1 rounded-sm px-1 py-0.5 outline-none hover:bg-hover focus-visible:shadow-focus", p.cls)}
            >
              {p.icon}
              {p.text}
            </button>
          </span>
        ))
      )}
    </div>
  );
}
