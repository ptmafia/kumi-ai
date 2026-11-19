import { Monitor, Smartphone } from "lucide-react";
import type { FrameBarSlotContext, FrameSpec } from "@ptengine/lp-editor";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * 帧栏（uiSlots.frameBar，每帧顶上一条）：设备、像素宽度、当前缩放；焦点帧加粗并带「正在改」——不只靠颜色区分（只能查看时不写「正在改」）。
 * 点帧栏切焦点帧由包处理（选区不动）。
 */
export function FrameBar({ frame, ctx, zoom, readOnly }: { frame: FrameSpec; ctx: FrameBarSlotContext; zoom: number; readOnly: boolean }) {
  const pc = frame.device === "pc";
  const Icon = pc ? Monitor : Smartphone;
  // 帧栏和帧一样宽（包把超出的裁掉）：窄时只留要紧的
  const room = frame.width * zoom;
  return (
    <div
      data-lp-frame-bar={frame.device}
      aria-current={ctx.focused ? "true" : undefined}
      title={readOnly ? undefined : t("点这里在这一端改")}
      className={cn("flex h-6 items-center gap-1.5 pb-1 text-micro whitespace-nowrap", ctx.focused ? "text-ink" : "text-ink-3")}
    >
      <Icon aria-hidden className="size-3" />
      <span className={ctx.focused ? "font-semibold" : "font-medium"}>{pc ? "PC" : t("手机")}</span>
      {room >= 90 && <span className="tabular-nums">{frame.width}</span>}
      {room >= 150 && <span className="tabular-nums text-ink-3">· {Math.round(zoom * 100)}%</span>}
      {ctx.focused && !readOnly && room >= 200 && <span className="rounded-xs bg-surface-2 px-1 text-ink-2">{t("正在改")}</span>}
    </div>
  );
}
