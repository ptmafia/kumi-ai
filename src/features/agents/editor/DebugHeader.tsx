import { ArrowUpRight, FlaskConical, RotateCcw, X } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/**
 * 调试栏头（spec §9.3，mockup 06 选项 B）："调试 · 使用已保存的配置 · 在会话中打开 · ↺ 重新开始"。
 * 单独成文件、不依赖 @/api，才能在 node 里做渲染测试（tests/agent-debug.test.ts）。
 * - savedDuringRun：调试运行中保存过配置，这次运行仍用旧配置跑完（裁定 M2-10）；
 * - canOpen：有对话记录、且不在运行中时才给「在会话中打开」；
 * - canRestart：有调试会话、且不在新建会话中时才给「重新开始」，否则不显示（修复 F2，与 canOpen 一样）；
 * - running：运行中「重新开始」禁用，原因写在按钮的悬停提示里（裁定 M2-18）。
 * 调试栏只有约 470px，英文 / 日文的文案更长：状态标签可以收缩并截断（悬停看全文），"在会话中打开"只放图标（带无障碍名称），
 * "调试"标题不换行，右侧按钮成一组、不留空的占位元素。
 */
export function DebugHeader(p: {
  savedDuringRun: boolean;
  running: boolean;
  canOpen: boolean;
  canRestart: boolean;
  onOpen: () => void;
  onRestart: () => void;
  /** 窄屏：调试区是覆盖层，栏头右侧给「关闭」 */
  onClose?: () => void;
}) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border-soft px-3">
      <FlaskConical aria-hidden className="size-4 shrink-0 text-ink-3" />
      <h2 className="m-0 shrink-0 text-ui font-semibold whitespace-nowrap text-ink">{t("试用")}</h2>
      {p.savedDuringRun ? (
        <StatusPill tone="warn" className="min-w-0 shrink overflow-hidden" title={t("配置已更新，下一条消息起生效")}>
          <span className="truncate">{t("配置已更新，下一条消息起生效")}</span>
        </StatusPill>
      ) : (
        <StatusPill tone="neutral" icon={null} className="min-w-0 shrink overflow-hidden" title={t("使用已保存的配置")}>
          <span className="truncate">{t("使用已保存的配置")}</span>
        </StatusPill>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {p.canOpen && (
          <Button variant="ghost" size="icon-sm" onClick={p.onOpen} aria-label={t("在会话中打开")} title={t("在会话中打开")}>
            <ArrowUpRight />
          </Button>
        )}
        {p.canRestart && (
          // 禁用的按钮在部分浏览器里不触发悬停提示，所以原因同时挂在外层 span 上
          <span title={p.running ? t("运行中不能重新开始") : undefined}>
            <Button
              variant="ghost"
              size="sm"
              disabled={p.running}
              onClick={p.onRestart}
              title={p.running ? t("运行中不能重新开始") : undefined}
            >
              <RotateCcw />
              {t("重新开始")}
            </Button>
          </span>
        )}
        {p.onClose && (
          <Button variant="ghost" size="icon-sm" onClick={p.onClose} aria-label={t("关闭")} data-debug-close>
            <X />
          </Button>
        )}
      </div>
    </header>
  );
}
