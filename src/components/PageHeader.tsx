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
    // 窄屏（< 768px）内边距收窄；标题区至少 15rem，放不下时操作按钮换到下一行，而不是把标题挤成竖排（日文设计评审 #26）
    <header className={cn("flex flex-col gap-3 px-4 pt-5 pb-4 md:px-8 md:pt-7", className)}>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="min-w-0 flex-[1_1_15rem]">
          <h1 className="m-0 font-serif text-title font-semibold text-ink">{title}</h1>
          {description && <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>}
        </div>
        {actions && <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
