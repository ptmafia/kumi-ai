import { UserRoundCog } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** 还没改、但在改别人的：改了要做的事才会换 */
export const runAsIfText = (kind: "automation" | "rule") =>
  kind === "automation" ? t("改了每次做什么或结果发给谁的话，保存后将改为以你的身份运行，原创建者会收到通知") : t("改了条件、提醒谁或分析的话，保存后将改为以你的身份运行，原创建者会收到通知");

/**
 * 运行身份提醒（安全修复：编辑别人的自动化 / 自动规则时，执行改用改的人的身份，服务端强制）：确认卡、本体抽屉里改数字前都写这一句。
 * when：switches = 这次确认一定会换；editing = 在改，改了要做的事才会换。
 */
export function RunAsNotice({ fromName, mode, kind, className }: { fromName: string; mode: "switches" | "editing"; kind: "automation" | "rule"; className?: string }) {
  return (
    <p role="note" data-run-as-notice={mode} className={cn("m-0 flex items-start gap-1.5 rounded-md border border-warn-border bg-warn-surface px-2.5 py-1.5 text-caption break-words text-warn-fg", className)}>
      <UserRoundCog aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {mode === "switches" ? t("保存后将改为以你的身份运行，原创建者会收到通知") : runAsIfText(kind)}
        {fromName && <span className="text-ink-3">{t("（现在以「{name}」的身份运行）", { name: fromName })}</span>}
      </span>
    </p>
  );
}
