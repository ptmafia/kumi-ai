import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

export type PendingApproval = { actionId: string; name: string };
/**
 * 应用页上等你确认的操作（应用让 Agent 执行需要确认的动作）：应用页没有 Kumi 的外框条（docs/ui-patterns.md「应用页与侧边栏应用菜单」），
 * 只有在有待确认的操作时，应用上方才出现这一条，由使用者亲自允许或拒绝；处理完就消失。
 */
export function AppApprovalsBar({ approvals, onDecide }: { approvals: PendingApproval[]; onDecide: (actionId: string, approved: boolean) => void }) {
  if (!approvals.length) return null;
  return (
    <div data-slot="app-approvals" className="flex shrink-0 flex-col border-b border-divider">
      {approvals.map((a) => (
        <div key={a.actionId} role="alert" className="flex items-center gap-2 bg-warn-bg px-4 py-2 text-ui text-warn-fg border-t border-divider first:border-t-0">
          <ShieldAlert aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={t("应用让 Agent 执行「{name}」，等待你确认", { name: a.name })}>
            {t("应用让 Agent 执行「{name}」，等待你确认", { name: a.name })}
          </span>
          <Button size="sm" className="shrink-0" onClick={() => onDecide(a.actionId, true)}>
            {t("允许执行")}
          </Button>
          <Button size="sm" variant="ghost" className="shrink-0" onClick={() => onDecide(a.actionId, false)}>
            {t("拒绝")}
          </Button>
        </div>
      ))}
    </div>
  );
}
