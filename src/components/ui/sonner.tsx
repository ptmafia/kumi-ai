import * as React from "react";
import { Toaster as Sonner, toast, type ToasterProps } from "sonner";

export { toast };

/**
 * 提示统一在右下角，同屏最多 3 条（spec §14.2）。颜色通过 sonner 的 CSS 变量接入 tokens。
 * richColors：成功/失败/警告/信息各用状态色的底和字（旧外壳的 Toaster 就开着它），
 * 失败提示不能和成功提示一样是白底黑字。
 */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      visibleToasts={3}
      richColors
      style={
        {
          "--normal-bg": "var(--surface)",
          "--normal-text": "var(--ink)",
          "--normal-border": "var(--border-soft)",
          "--success-bg": "var(--ok-bg)",
          "--success-text": "var(--ok-fg)",
          "--success-border": "var(--ok-bg)",
          "--error-bg": "var(--err-bg)",
          "--error-text": "var(--err-fg)",
          "--error-border": "var(--err-border)",
          "--warning-bg": "var(--warn-bg)",
          "--warning-text": "var(--warn-fg)",
          "--warning-border": "var(--warn-border)",
          "--info-bg": "var(--info-bg)",
          "--info-text": "var(--info-fg)",
          "--info-border": "var(--info-bg)",
          "--border-radius": "14px",
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { toast: "text-ui shadow-pop", description: "text-ink-3" } }}
      {...props}
    />
  );
}
