import { AlertTriangle, ArrowDown } from "lucide-react";
import { t } from "@/lib/i18n";

/**
 * composer 上方的"有 N 个操作等你确认"提示条（spec §7.4）：审批卡滚出视野时显示，点击把第一张审批卡
 * （ApprovalCard 的 [data-approval]）滚到视野中间。会话页和 M2 编辑器的调试窄栏共用（裁定 M2-X1）。
 * 无状态：什么时候显示（能处理审批、有待审批、卡片不在视野内）由调用方判断；scrollRoot 是审批卡所在的滚动容器。
 */
export function ApprovalBanner({ count, scrollRoot }: { count: number; scrollRoot: HTMLElement | null }) {
  return (
    <button
      type="button"
      onClick={() => scrollRoot?.querySelector("[data-approval]")?.scrollIntoView({ behavior: "smooth", block: "center" })}
      className="mb-2 flex w-full items-center gap-2 rounded-md bg-warn-bg px-3 py-1.5 text-left text-caption text-warn-fg"
    >
      <AlertTriangle className="size-3.5" />
      {count === 1 ? t("有 1 个操作等你确认") : t("有 {count} 个操作等你确认", { count })}
      <ArrowDown className="ml-auto size-3.5" />
    </button>
  );
}
