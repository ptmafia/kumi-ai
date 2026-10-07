import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** 应用图标：发布时内联的 data URL；没有就用名字首字。 */
export function AppIcon({ name, iconUrl, className }: { name: string; iconUrl?: string; className?: string }) {
  if (iconUrl && iconUrl.startsWith("data:image/"))
    return <img src={iconUrl} alt="" aria-hidden className={cn("size-4 shrink-0 rounded-xs object-cover", className)} />;
  return (
    <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center rounded-xs bg-ink text-micro font-semibold leading-none text-surface", className)}>
      {Array.from(name.trim())[0] ?? t("应")}
    </span>
  );
}
