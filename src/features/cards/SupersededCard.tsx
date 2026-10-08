import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/**
 * 被同一轮后面核对通过的卡片取代的降级卡片（数字没找到出处、模型改用 $ref 重新展示了一次）：默认收起成一行，
 * 点开看原来的卡片。不删除——审计要看得到模型最初展示了什么。
 */
export function SupersededCard({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-superseded className="flex min-w-0 flex-col gap-1.5">
      <Button variant="ghost" size="sm" className="max-w-full min-w-0 self-start text-ink-3" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown /> : <ChevronRight />}
        <span className="min-w-0 truncate" title={title}>
          {t("「{title}」已被下面的卡片取代", { title })}
        </span>
      </Button>
      {open && children}
    </div>
  );
}
