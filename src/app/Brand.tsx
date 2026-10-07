import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-accent-ink font-brand text-caption text-ink-inverse", className)}
    >
      π
    </span>
  );
}
