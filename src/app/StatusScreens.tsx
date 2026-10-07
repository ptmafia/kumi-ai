import { useEffect, useRef } from "react";
import { Loader2, WifiOff } from "lucide-react";
import { createAutoRetry } from "@/lib/backoff";
import { Button } from "@/components/ui/button";
import { BrandMark } from "./Brand";
import { t } from "@/lib/i18n";

/** 启动中（spec §13）：品牌标记 +"正在打开 Pi Studio…"。转圈图标只做装饰，读屏只念一遍可见文字。 */
export function BootScreen() {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-canvas text-ink-3">
      <BrandMark className="size-9 text-heading" />
      <div role="status" className="flex items-center gap-2 text-ui">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        {t("正在打开 Pi Studio…")}
      </div>
    </div>
  );
}

export const OFFLINE_TEXT = {
  title: t("无法连接 Studio 服务"),
  hint: t("请检查网络，正在自动重试…"),
  retry: t("立即重试"),
} as const;

/**
 * 连接失败（spec §13，F7 改为 SaaS 文案）：居中卡片"无法连接 Studio 服务"，附原因。
 * 自动重试（退避，2 秒起、30 秒封顶），网络恢复（online）时立即重试；也可以点「立即重试」。
 * onRetry 要"安静地"重试（不切回启动页），否则每次重试都会卸载这个页面、退避计数从头来。
 */
export function OfflineScreen({ error, onRetry }: { error: string; onRetry: () => Promise<unknown> }) {
  const retryRef = useRef(onRetry);
  retryRef.current = onRetry;
  const auto = useRef<ReturnType<typeof createAutoRetry> | null>(null);
  useEffect(() => {
    const r = createAutoRetry(() => retryRef.current());
    auto.current = r;
    r.start();
    const onOnline = () => r.now();
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      r.stop();
    };
  }, []);
  return (
    <div className="flex h-dvh items-center justify-center bg-canvas p-6">
      <div className="flex w-[360px] flex-col items-center gap-3 rounded-lg border border-border-soft bg-surface p-6 text-center">
        <WifiOff className="size-6 text-ink-3" aria-hidden />
        <h1 className="m-0 font-serif text-title-sm font-semibold">{OFFLINE_TEXT.title}</h1>
        <p role="status" className="m-0 text-ui text-ink-3">
          {OFFLINE_TEXT.hint}
        </p>
        <p className="m-0 text-caption break-all text-ink-4">{error}</p>
        <Button onClick={() => auto.current?.now()}>{OFFLINE_TEXT.retry}</Button>
      </div>
    </div>
  );
}
