/**
 * 输入框上方一行「上手还差 N 步：接上数据 · 接着做」：用户在上手中途直接打字问了别的，回答完以后轻提一次（设计：步骤留着、可续）。
 * 「接着做」把当前一步在会话最后再问一次；× 关掉后这段会话这次打开期间不再出现（不重复催）。
 */
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

export function OnboardingResume({ title, left, onResume, onDismiss, busy }: { title: string; left: number; onResume: () => void; onDismiss: () => void; busy?: boolean }) {
  return (
    <div data-onboarding-resume role="status" className="mb-2 flex min-w-0 items-center gap-2 rounded-lg border border-border-soft bg-surface px-3 py-1.5 text-caption text-ink-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base">
      <span className="min-w-0 flex-1 truncate">{left > 1 ? t("上手还差 {n} 步，下一步：{step}", { n: left, step: t(title) }) : t("上手还差最后一步：{step}", { step: t(title) })}</span>
      <Button size="sm" variant="secondary" disabled={busy} onClick={onResume}>
        {t("接着做")}
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={t("先不提醒")} onClick={onDismiss}>
        <X />
      </Button>
    </div>
  );
}
