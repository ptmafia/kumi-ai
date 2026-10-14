import { cn } from "@/lib/utils";

/**
 * 一行可换行的筛选胶囊（记忆按范围、资产按来源 Agent，spec §10.6、§11.1）。选项数量不定，所以不用 Segmented。
 * 选中态用纸色加文字加重（spec §4.1），不用强调色。
 */
export function FilterChips<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  "aria-label": string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex flex-wrap items-center gap-1.5">
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative hit-area inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-caption outline-none transition-colors duration-fast focus-visible:shadow-focus",
              on ? "border-selected bg-selected font-medium text-ink" : "border-border-strong bg-surface text-ink-2 hover:bg-hover",
            )}
          >
            {o.label}
            {o.count !== undefined && <span className="tabular-nums text-ink-3">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
