import type { BodyProps } from "./props";
import { StatusPill, type Tone } from "@/components/StatusPill";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

const SEVERITY: Record<string, { tone: Tone; label: () => string }> = {
  high: { tone: "err", label: () => t("severity::高") },
  medium: { tone: "warn", label: () => t("severity::中") },
  low: { tone: "neutral", label: () => t("severity::低") },
};

/** 清单：逐条「采纳 / 忽略」（随按钮发给 Agent）；只读时只列出来。 */
export function ChecklistBody({ card, state, setState, readOnly }: BodyProps<"checklist">) {
  const decided = state.decisions ?? {};
  const counts = Object.values(decided);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {!readOnly && counts.length > 0 && (
        <p className="m-0 text-caption text-ink-3">
          {t("已采纳 {a} 条、忽略 {b} 条", { a: counts.filter((x) => x === "accept").length, b: counts.filter((x) => x === "ignore").length })}
        </p>
      )}
      <ul className="m-0 flex list-none flex-col p-0">
        {card.data.items.map((i) => {
          const sev = i.severity ? SEVERITY[i.severity] : null;
          const d = decided[i.id];
          return (
            <li key={i.id} className={cn("flex flex-wrap items-start gap-x-3 gap-y-1.5 border-b border-divider py-2 last:border-b-0", d === "ignore" && "opacity-60")}>
              <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
                <span className="flex min-w-0 items-start gap-2">
                  {sev && (
                    <StatusPill tone={sev.tone} icon={null} className="mt-0.5 shrink-0">
                      {sev.label()}
                    </StatusPill>
                  )}
                  <span className={cn("min-w-0 break-words text-ui text-ink", d === "ignore" && "line-through")}>{i.text}</span>
                </span>
                {i.detail && <span className="break-words text-caption text-ink-3">{i.detail}</span>}
              </div>
              {!readOnly && (
                <Segmented
                  aria-label={t("处理「{name}」", { name: i.text.slice(0, 40) })}
                  value={(d ?? "") as "accept" | "ignore"}
                  onChange={(v) => setState((s) => ({ ...s, decisions: { ...s.decisions, [i.id]: v } }))}
                  options={[
                    { value: "accept", label: t("采纳") },
                    { value: "ignore", label: t("忽略") },
                  ]}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
