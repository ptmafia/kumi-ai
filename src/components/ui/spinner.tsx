import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/**
 * 转圈。单独出现时是 role=status、带读屏文字；放在按钮里、按钮文字已经写了「保存中…」时传 aria-hidden，只做装饰。
 */
export function Spinner({
  className,
  label = t("正在加载…"),
  ...props
}: React.ComponentProps<"svg"> & { label?: string }) {
  const decorative = props["aria-hidden"] === true || props["aria-hidden"] === "true";
  return <Loader2 {...(decorative ? {} : { role: "status", "aria-label": label })} className={cn("size-4 animate-spin", className)} {...props} />;
}
