import { Lock, Puzzle, Sparkles, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import type { LpEditor } from "./useLpEditor";

/** 编辑器顶栏下的一行说明：别处改过（给「重新载入」）、AI 正在改、只能查看、页面里有找不到的组件 */
export function EditorBanner({ ed, onOriginal, hasTest }: { ed: LpEditor; onOriginal?: () => void; /** 这一页有没结束的 A/B 测试（AI 在改时说明不能切换版本） */ hasTest?: boolean }) {
  // 换版本没载入成功：画布上还是上一份、保持锁住，给「重试」（也可以在顶栏切回去）
  if (ed.switchFailed)
    return (
      <div role="alert" data-editor-banner="switch-failed" className="flex shrink-0 items-center gap-2 border-b border-warn-border bg-warn-surface px-4 py-2 text-caption text-warn-fg">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{ed.variant ? t("版本 B 没打开，画布上还是原版，先不能改。可以重试，或在顶栏切回原版。") : t("原版没打开，画布上还是版本 B，先不能改。可以重试，或在顶栏切回版本 B。")}</span>
        <Button size="sm" variant="secondary" onClick={ed.retrySwitch} data-editor-retry-switch>
          {t("重试")}
        </Button>
      </div>
    );
  // 版本 B：服务端说原版的共用部分（字体、主题、SEO、代码标签）刚被改过，交来的外壳对不上——重新载入版本 B 接着改
  if (ed.draft.status === "conflict" && ed.variant && ed.sharedRejected)
    return (
      <div role="alert" data-editor-banner="variant-shared" className="flex shrink-0 items-center gap-2 border-b border-warn-border bg-warn-surface px-4 py-2 text-caption text-warn-fg">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t("原版的共用部分（字体、主题、SEO、代码标签）刚被改过，版本 B 这一步没存上。重新载入版本 B 后接着改；共用部分请在原版里改。")}</span>
        {onOriginal && (
          <Button size="sm" variant="ghost" onClick={onOriginal}>
            {t("切到原版")}
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={() => void ed.reload()}>
          {t("重新载入")}
        </Button>
      </div>
    );
  if (ed.draft.status === "conflict")
    return (
      <div role="alert" data-editor-banner="conflict" className="flex shrink-0 items-center gap-2 border-b border-warn-border bg-warn-surface px-4 py-2 text-caption text-warn-fg">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t("这个落地页在别处改过了（另一个窗口、别人或 AI）。重新载入后接着改；这里没存的改动会丢掉。")}</span>
        <Button size="sm" variant="secondary" onClick={() => void ed.reload()}>
          {t("重新载入")}
        </Button>
      </div>
    );
  if (ed.aiRunning)
    return (
      <div role="status" data-editor-banner="ai" className="flex shrink-0 items-center gap-2 border-b border-divider bg-surface-2 px-4 py-2 text-caption text-ink-2">
        <Sparkles aria-hidden className="size-4 shrink-0 text-accent-ink" />
        <span className="min-w-0 flex-1">
          {t("AI 正在改这个页面，改完之前只能看。改动当场出现在画布上，⌘Z 能撤回；要停下在右边点停止。")}
          {hasTest && <span className="ml-1">{t("改完之前也不能切换原版 / 版本 B。")}</span>}
        </span>
      </div>
    );
  if (!ed.canEdit && ed.record)
    return (
      <div role="status" data-editor-banner="readonly" className="flex shrink-0 items-center gap-2 border-b border-divider bg-surface-2 px-4 py-2 text-caption text-ink-2">
        <Lock aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t("你只能查看这个落地页；要改请找它的所有者或工作空间所有者。")}</span>
      </div>
    );
  if (ed.missingComponents.length)
    return (
      <div role="status" data-editor-banner="missing" className="flex shrink-0 items-center gap-2 border-b border-divider bg-surface-2 px-4 py-2 text-caption text-ink-2">
        <Puzzle aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t("页面里有 {n} 个组件找不到了（被删除或没有分享给你），画布上显示为占位，发布前要换掉。", { n: ed.missingComponents.length })}</span>
      </div>
    );
  return null;
}
