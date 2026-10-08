import { useId } from "react";
import { SquarePen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { canEdit, type Role } from "./permissions";
import { go } from "./useRoute";

/**
 * 「新会话」入口（侧栏按钮、收起后的图标栏、窄屏顶栏共用）。查看者不能发起会话：按钮保留可见（看得出有这个功能、
 * 只是自己没有权限），但标成不可用，悬停 / 聚焦时说明原因。不用原生 disabled——禁用的按钮收不到悬停和焦点，
 * 原因就没处显示；用 aria-disabled + 拦下点击，读屏也能读到原因。
 */
export function NewConversationButton({ role, variant, side = "right" }: { role: Role; variant: "sidebar" | "icon"; side?: "right" | "bottom" }) {
  const blocked = !canEdit(role);
  const reason = t("你是查看者，无法发起会话");
  const label = t("新会话");
  const reasonId = useId();
  const button = (
    <Button
      variant={variant === "sidebar" ? "secondary" : "ghost"}
      size={variant === "sidebar" ? "default" : "icon-sm"}
      aria-label={variant === "icon" ? label : undefined}
      aria-disabled={blocked || undefined}
      aria-describedby={blocked ? reasonId : undefined}
      className={cn(variant === "sidebar" && "mb-0.5 w-full justify-start gap-2 px-2.5", blocked && "cursor-not-allowed opacity-60", blocked && (variant === "sidebar" ? "hover:bg-surface" : "hover:bg-transparent hover:text-ink-2"))}
      onClick={(e) => {
        if (blocked) return e.preventDefault();
        go({ name: "home" });
      }}
    >
      <SquarePen />
      {variant === "sidebar" && label}
    </Button>
  );
  const hiddenReason = blocked && (
    <span id={reasonId} hidden>
      {reason}
    </span>
  );
  if (!blocked && variant === "sidebar") return button;
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side={side}>{blocked ? reason : label}</TooltipContent>
      </Tooltip>
      {hiddenReason}
    </>
  );
}
