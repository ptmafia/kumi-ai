import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-col gap-3 px-8 pt-7 pb-4", className)}>
      <div className="flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="m-0 font-serif text-title font-semibold text-ink">{title}</h1>
          {description && <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
