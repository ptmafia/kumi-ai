import { ArrowUpRight, FlaskConical, RotateCcw } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";

/**
 * 调试栏头（spec §9.3，mockup 06 选项 B）："调试 · 使用已保存的配置 · 在会话中打开 · ↺ 重新开始"。
 * 单独成文件、不依赖 @/api，才能在 node 里做渲染测试（tests/agent-debug.test.ts）。
 * - savedDuringRun：调试运行中保存过配置，这次运行仍用旧配置跑完（裁定 M2-10）；
 * - running：运行中「重新开始」禁用，并在旁边写明原因（裁定 M2-18）；
 * - canOpen：有对话记录、且不在运行中时才给「在会话中打开」。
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
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border-soft px-3.5">
      <FlaskConical aria-hidden className="size-4 shrink-0 text-ink-3" />
      <h2 className="m-0 text-ui font-semibold text-ink">调试</h2>
      {p.savedDuringRun ? (
        <StatusPill tone="warn" className="whitespace-nowrap">
          配置已更新，下一条消息起生效
        </StatusPill>
      ) : (
        <StatusPill tone="neutral" icon={null} className="whitespace-nowrap">
          使用已保存的配置
        </StatusPill>
      )}
      <span className="ml-auto" />
      {p.canOpen && (
        <Button variant="ghost" size="sm" onClick={p.onOpen}>
          在会话中打开
          <ArrowUpRight />
        </Button>
      )}
      {p.running && <span className="min-w-0 truncate text-caption text-ink-4">运行中，停止后才能重新开始</span>}
      <Button variant="ghost" size="sm" disabled={!p.canRestart} onClick={p.onRestart}>
        <RotateCcw />
        重新开始
      </Button>
    </header>
  );
}
