import { AlertTriangle, CircleAlert, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

export function NoticeLine({ tone, text }: { tone: "info" | "warn"; text: string }) {
  if (tone === "info")
    return (
      <div
        role="note"
        className="flex items-center gap-3 text-caption text-ink-4 before:flex-1 before:border-t before:border-dashed before:border-border-strong after:flex-1 after:border-t after:border-dashed after:border-border-strong"
      >
        {text}
      </div>
    );
  return (
    <div role="note" className="flex items-start gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

export function RunErrorItem({ message, onRetry, retryLabel = "重试" }: { message: string; onRetry?: () => void; retryLabel?: string }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-md border border-err-border bg-err-surface px-3 py-2 text-ui text-err-fg">
      <CircleAlert className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{message}</span>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <RotateCcw />
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
