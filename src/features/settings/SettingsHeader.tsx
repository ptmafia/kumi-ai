import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/** 设置子页的页头：衬线标题（18px 档，mockup 06 的"模型连接"）、一句说明、右侧一个主操作。 */
export function SettingsHeader({ title, description, action }: { title: string; description: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-3 px-4 pt-6 pb-4 md:px-8">
      {/* 窄屏：说明占满一行，右侧的主操作换到下面，不把说明挤成一列窄条 */}
      <div className="min-w-60 flex-1">
        <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{title}</h1>
        <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>
      </div>
      {action}
    </div>
  );
}

/** 页面级的加载失败：原地显示 + 重试（spec §14.2）。 */
export function LoadError({ what, message, onRetry }: { what: string; message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="mx-4 md:mx-8 mb-4 flex items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
      <span className="min-w-0 flex-1">
        {t("{what}加载失败：{message}", { what, message })}
      </span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {t("重试")}
      </Button>
    </div>
  );
}
