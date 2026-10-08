import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";

/** 右侧抽屉：新建、编辑、详情都用它（spec §10.3）。busy 期间不能关闭。底栏按钮位置见 docs/ui-patterns.md。 */
export function Drawer({
  open,
  onClose,
  eyebrow,
  title,
  description,
  children,
  footer,
  footerStart,
  width = 480,
  busy = false,
}: {
  open: boolean;
  onClose: () => void;
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** 底栏右侧：主要操作（次要 → 主要，主按钮在最右） */
  footer?: ReactNode;
  /** 底栏左侧：辅助操作（测试、让助手接着完善、删除） */
  footerStart?: ReactNode;
  width?: number;
  busy?: boolean;
}) {
  return (
    <Sheet open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <SheetContent
        side="right"
        style={{ width: `min(${width}px, 100vw)` }}
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <SheetHeader>
          {eyebrow && <p className="m-0 text-micro text-ink-3">{eyebrow}</p>}
          <SheetTitle>{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {(footer || footerStart) && <SheetFooter start={footerStart}>{footer}</SheetFooter>}
      </SheetContent>
    </Sheet>
  );
}
