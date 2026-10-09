import { cn } from "@/lib/utils";
import { agentToneClass } from "@/components/AgentAvatar";
import { avatarInitial } from "../../../shared/agent-avatar.ts";
import { appIconTone } from "../../../shared/app-icon.ts";
import { t } from "@/lib/i18n";

/**
 * 应用图标：发布时内联的 data URL；没有（或用的是模板的占位图标）就画「名字首字 + 底色」——
 * 与 Agent 默认头像同一套规则，底色按名字确定（shared/app-icon.ts），同一个应用在各处颜色一致。
 */
export function AppIcon({ name, iconUrl, className }: { name: string; iconUrl?: string; className?: string }) {
  if (iconUrl && iconUrl.startsWith("data:image/"))
    return <img src={iconUrl} alt="" aria-hidden className={cn("size-4 shrink-0 rounded-xs object-cover", className)} />;
  return (
    <span
      aria-hidden
      data-app-icon="initial"
      className={cn("flex size-4 shrink-0 select-none items-center justify-center rounded-xs text-micro font-semibold leading-none", agentToneClass(appIconTone(name)), className)}
    >
      {avatarInitial(name) || t("应")}
    </span>
  );
}
