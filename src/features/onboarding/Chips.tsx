// 上手里的快捷回复（OnboardingNote、HatchCard、BirthCard 共用）。
import type { ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/**
 * 快捷回复：一组药丸按钮（与回答下面的「接着可以问」同一种样子）；primary = 推荐的那个（实心）。
 * 传 form（表单 id）时它就是那个表单的提交按钮：点它和在表单里回车走同一个 onSubmit，不再另给 onClick
 */
export function Chip({
  label,
  onClick,
  form,
  busy,
  disabled,
  primary,
  ghost,
  icon,
}: { label: string; busy?: boolean; disabled?: boolean; primary?: boolean; ghost?: boolean; icon?: ReactNode } & ({ onClick: () => void; form?: never } | { form: string; onClick?: never })) {
  return (
    <button
      type={form ? "submit" : "button"}
      form={form}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={onClick}
      className={cn(
        "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-left text-ui break-words outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-60",
        primary ? "border-ink bg-ink text-surface hover:bg-ink/90" : ghost ? "border-transparent bg-transparent text-ink-3 hover:bg-hover hover:text-ink" : "border-border-strong bg-surface text-ink hover:bg-hover",
      )}
    >
      {busy ? <Spinner aria-hidden className="size-3.5" /> : icon}
      <span>{label}</span>
    </button>
  );
}

export function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} data-onboarding-controls className="flex flex-wrap items-center gap-1.5">
      {children}
    </div>
  );
}

