import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/PageHeader";
import { t } from "@/lib/i18n";

/**
 * 设置子页的页头：衬线标题（18px 档，mockup 06 的"模型连接"）、一句说明随内容滚走；右侧主操作与搜索 / 筛选行（children）在吸顶工具条里。
 * 与 PageHeader 同一个组件（size="section"），见 docs/ui-patterns.md「页头与表头吸顶」。
 */
export function SettingsHeader({ title, description, action, children }: { title: string; description: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <PageHeader size="section" title={title} description={description} actions={action}>
      {children}
    </PageHeader>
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
