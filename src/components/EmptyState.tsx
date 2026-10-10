import type { ReactNode } from "react";
import { Inbox, type LucideIcon } from "lucide-react";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

/** 空状态统一写法：衬线标题 + 一句说明 + 至多一个动作（spec §14.2）。 */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  compact = false,
  className,
}: {
  icon?: LucideIcon;
  /** 一般是一句文案；夹着用户写的名字时可以传节点（名字包 data-user-content） */
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <Empty className={cn(compact && "gap-3 py-6", className)}>
      <EmptyHeader>
        {!compact && (
          <EmptyMedia>
            <Icon aria-hidden />
          </EmptyMedia>
        )}
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
