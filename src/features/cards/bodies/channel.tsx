import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import type { ChannelWarning } from "../../../../shared/cards/types";
import { warningText } from "../warnings";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** 超出渠道建议值的字段：内容原样显示，外面加提示色的虚线下划线与说明（悬停可见、读屏可读） */
export function Warned({ w, children, className }: { w?: ChannelWarning; children: ReactNode; className?: string }) {
  if (!w) return <span className={className}>{children}</span>;
  const text = warningText(w);
  return (
    <span className={cn("underline decoration-warn-fg decoration-dashed underline-offset-4", className)} title={text}>
      {children}
      <span className="sr-only">{t("（{text}）", { text })}</span>
    </span>
  );
}

export function WarnIcon({ w }: { w?: ChannelWarning }) {
  if (!w) return null;
  return <AlertTriangle aria-label={warningText(w)} className="inline size-3.5 shrink-0 align-[-2px] text-warn-fg" />;
}

/** 平台预览的外框：手机宽 360、桌面宽 500，都不超过容器 */
export function DeviceFrame({ device, children }: { device: "desktop" | "mobile"; children: ReactNode }) {
  return <div className={cn("mx-auto w-full min-w-0 overflow-hidden rounded-md border border-border-soft bg-surface", device === "mobile" ? "max-w-[360px]" : "max-w-[500px]")}>{children}</div>;
}
