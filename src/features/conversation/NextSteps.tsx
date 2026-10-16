/**
 * 回答下面的「顺手的下一步」（单指标问数的快速通道，shared/fast-answer.ts 的 fastNextSteps）：2–3 个按规则给出的问法，
 * 点一下就是一句普通消息（和输入框里发出去的一样）。只挂在最后一轮、运行结束之后；不能发消息时（查看者、已归档）不显示。
 * 文案在服务端按提问的语言写好（会话详情 runs[].fast / 运行事件 fast_answer），这里原样显示。
 */
import { CornerDownRight } from "lucide-react";
import type { FastNextStep } from "../../../shared/fast-answer";
import { t } from "@/lib/i18n";

export function NextSteps({ steps, onAsk }: { steps: readonly FastNextStep[]; onAsk: (text: string) => void }) {
  if (!steps.length) return null;
  return (
    <nav
      aria-label={t("接着可以问")}
      data-next-steps
      className="flex min-w-0 flex-wrap items-center gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard"
    >
      <CornerDownRight aria-hidden className="size-3.5 shrink-0 text-ink-4" />
      {steps.map((s) => (
        <button
          key={s.label}
          type="button"
          data-next-step={s.label}
          title={s.prompt}
          onClick={() => onAsk(s.prompt)}
          className="relative hit-area max-w-full rounded-full border border-border-strong bg-surface px-3 py-0.5 text-left text-ui break-words text-ink-2 outline-none transition-colors duration-fast ease-standard hover:bg-hover hover:text-ink focus-visible:shadow-focus"
        >
          <span data-user-content>{s.label}</span>
        </button>
      ))}
    </nav>
  );
}
