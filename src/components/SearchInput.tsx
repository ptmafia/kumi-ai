import type * as React from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

export function SearchInput({
  value,
  onChange,
  placeholder = t("搜索"),
  className,
  autoFocus,
  "aria-label": ariaLabel,
  ...inputProps
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  "aria-label"?: string;
} & Pick<React.ComponentProps<"input">, "onKeyDown" | "role" | "aria-expanded" | "aria-controls" | "aria-activedescendant" | "aria-autocomplete">) {
  return (
    <div className={cn("relative", className)}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-4" />
      <Input
        type="search"
        value={value}
        autoFocus={autoFocus}
        aria-label={ariaLabel ?? placeholder}
        placeholder={placeholder}
        {...inputProps}
        onChange={(e) => onChange(e.target.value)}
        className="pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label={t("清空搜索")}
          onClick={() => onChange("")}
          className="hit-area absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:bg-hover"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
