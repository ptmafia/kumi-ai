import { WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { BrandMark } from "./Brand";

export function BootScreen() {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-canvas text-ink-3">
      <BrandMark className="size-9 text-heading" />
      <div className="flex items-center gap-2 text-ui">
        <Spinner label="正在打开" />
        正在打开 Pi Studio…
      </div>
    </div>
  );
}

export function OfflineScreen({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="flex h-dvh items-center justify-center bg-canvas p-6">
      <div className="flex w-[360px] flex-col items-center gap-3 rounded-lg border border-border-soft bg-surface p-6 text-center">
        <WifiOff className="size-6 text-ink-3" aria-hidden />
        <h1 className="m-0 font-serif text-title-sm font-semibold">无法连接本地服务</h1>
        <p className="m-0 text-ui break-all text-ink-3">{error}</p>
        <Button onClick={onRetry}>重试</Button>
      </div>
    </div>
  );
}
