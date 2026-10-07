import { ArrowUpRight, FlaskConical, RotateCcw } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/**
 * 调试栏头（spec §9.3，mockup 06 选项 B）："调试 · 使用已保存的配置 · 在会话中打开 · ↺ 重新开始"。
 * 单独成文件、不依赖 @/api，才能在 node 里做渲染测试（tests/agent-debug.test.ts）。
 * - savedDuringRun：调试运行中保存过配置，这次运行仍用旧配置跑完（裁定 M2-10）；
 * - canOpen：有对话记录、且不在运行中时才给「在会话中打开」；
 * - canRestart：有调试会话、且不在新建会话中时才给「重新开始」，否则不显示（修复 F2，与 canOpen 一样）；
 * - running：运行中「重新开始」禁用，并在旁边写明原因（裁定 M2-18）。
 * 修复 F1：原因不截断，"调试"标题也不换行。1280 宽、侧栏展开时调试栏只有约 490px，最长的两种栏头（"配置已更新…" +
 * 禁用原因 + 重新开始，或 + 在会话中打开 + 重新开始）要放得下，所以间距用 gap-1.5 / px-3，右侧按钮成一组、不留空的占位元素。
 */
export function DebugHeader(p: {
  savedDuringRun: boolean;
  running: boolean;
  canOpen: boolean;
  canRestart: boolean;
  onOpen: () => void;
  onRestart: () => void;
}) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border-soft px-3">
      <FlaskConical aria-hidden className="size-4 shrink-0 text-ink-3" />
      <h2 className="m-0 shrink-0 text-ui font-semibold whitespace-nowrap text-ink">{t("调试")}</h2>
      {p.savedDuringRun ? (
        <StatusPill tone="warn" className="whitespace-nowrap">
          {t("配置已更新，下一条消息起生效")}
        </StatusPill>
      ) : (
        <StatusPill tone="neutral" icon={null} className="whitespace-nowrap">
          {t("使用已保存的配置")}
        </StatusPill>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {p.canOpen && (
          <Button variant="ghost" size="sm" onClick={p.onOpen}>
            {t("在会话中打开")}
            <ArrowUpRight />
          </Button>
        )}
        {p.canRestart && p.running && <span className="text-caption whitespace-nowrap text-ink-3">{t("运行中不能重新开始")}</span>}
        {p.canRestart && (
          <Button variant="ghost" size="sm" disabled={p.running} onClick={p.onRestart}>
            <RotateCcw />
            {t("重新开始")}
          </Button>
        )}
      </div>
    </header>
  );
}
