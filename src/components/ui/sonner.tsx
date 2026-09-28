import * as React from "react";
import { Toaster as Sonner, toast, type ToasterProps } from "sonner";

export { toast };

/** 提示统一在右下角，同屏最多 3 条（spec §14.2）。颜色通过 sonner 的 CSS 变量接入 tokens。 */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      visibleToasts={3}
      style={
        {
          "--normal-bg": "var(--surface)",
          "--normal-text": "var(--ink)",
          "--normal-border": "var(--border-soft)",
          "--border-radius": "14px",
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { toast: "text-ui shadow-pop", description: "text-ink-3" } }}
      {...props}
    />
  );
}
