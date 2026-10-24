import { SquarePen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { canRun, type Role } from "./permissions";
import { go } from "./useRoute";

/**
 * 「新会话」入口（侧栏按钮、收起后的图标栏、窄屏顶栏共用）。查看者不能发起会话：不显示（门槛 M11「没权限的不显示，不置灰」；
 * 之前是置灰 + 悬停说明，现在查看者的首页直接写「你是查看者，可以浏览会话和本体」）。
 */
export function NewConversationButton({ role, variant, side = "right", className }: { role: Role; variant: "sidebar" | "icon"; side?: "right" | "bottom"; className?: string }) {
  if (!canRun(role)) return null;
  const label = t("新会话");
  const button = (
    <Button
      variant={variant === "sidebar" ? "secondary" : "ghost"}
      size={variant === "sidebar" ? "default" : "icon-sm"}
      aria-label={variant === "icon" ? label : undefined}
      className={cn(variant === "sidebar" && "mb-0.5 w-full justify-start gap-2 px-2.5", className)}
      onClick={() => go({ name: "home" })}
    >
      <SquarePen />
      {variant === "sidebar" && label}
    </Button>
  );
  if (variant === "sidebar") return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}
