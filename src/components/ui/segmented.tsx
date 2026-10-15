import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** 两到四个选项的分段切换（预览/代码、进行中/已归档）。选中态用纸色加文字加重，不用彩色。 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
  "aria-label"?: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="inline-flex shrink-0 rounded-md bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "relative hit-area rounded-xs px-2.5 py-0.5 text-caption text-ink-3 outline-none transition-colors duration-fast hover:text-ink focus-visible:shadow-focus",
            value === o.value && "bg-surface font-medium text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
