import { Languages } from "lucide-react";
import { applyLocale, locale, t } from "@/lib/i18n";
import { LOCALES, LOCALE_LABEL } from "../../../shared/i18n/index.ts";
import { cn } from "@/lib/utils";

/**
 * 登录前的界面语言切换（登录 / 初始化 / 邀请页右上角）：还没有账号，只记在本机并整页刷新；
 * 登录后账号上没存过语言时沿用这里的选择（个人菜单里再改会存到账号上）。每个语言名用它自己的语言写。
 */
export function LocaleSwitcher({ className }: { className?: string }) {
  const current = locale();
  return (
    <div role="group" aria-label={t("界面语言")} className={cn("flex items-center gap-1 text-caption text-ink-3", className)}>
      <Languages aria-hidden className="mr-0.5 size-3.5" />
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          aria-pressed={l === current}
          onClick={() => l !== current && applyLocale(l, { explicit: true })}
          className={cn(
            "relative hit-area rounded-md px-1.5 py-0.5 outline-none transition-colors duration-fast ease-standard hover:bg-hover hover:text-ink focus-visible:shadow-focus",
            l === current && "font-medium text-ink",
          )}
        >
          {LOCALE_LABEL[l]}
        </button>
      ))}
    </div>
  );
}
