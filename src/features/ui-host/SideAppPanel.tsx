import { useEffect, useRef, useState } from "react";
import { ExternalLink, Minimize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { go } from "@/app/useRoute";
import { isImeComposing } from "@/lib/ime";
import { t } from "@/lib/i18n";
import { AppView, appUnavailableText, type AppViewHandle } from "./AppView";
import { appInfo } from "./appInfo";
import type { SideAppView } from "./AppViewEnv";
import type { AppDetail } from "../../../shared/types";

/**
 * 右侧分栏里的应用工具界面（交互卡片 §5.5，view side）：会话里的卡片先 teardown 再卸载，这里新建实例、重推参数与结果；
 * 收起时反过来（先 teardown 这里，再回到卡片）。业务状态应该在应用数据里，宿主不搬运界面内部状态。Esc 收起。
 */
export function SideAppPanel({ view, onClose }: { view: SideAppView; onClose: () => void }) {
  const [app, setApp] = useState<AppDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<AppViewHandle>(null);
  const close = async () => {
    await ref.current?.teardown().catch(() => {});
    onClose();
  };
  useEffect(() => {
    let alive = true;
    appInfo(view.details.appRef).then(
      (a) => alive && setApp(a),
      (e) => alive && setError(appUnavailableText(e)),
    );
    return () => {
      alive = false;
    };
  }, [view.details.appRef]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !isImeComposing(e)) void close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <aside aria-label={t("应用界面：{name}", { name: view.title })} data-app-side={view.stepId} className="flex h-full min-w-0 flex-col border-l border-border-soft bg-surface">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-divider px-3">
        <h2 className="m-0 min-w-0 flex-1 truncate text-ui font-semibold text-ink">
          {view.title}
          <span className="ml-1.5 font-normal text-ink-3">· {view.details.tool}</span>
        </h2>
        <Button variant="ghost" size="icon-sm" aria-label={t("在应用页打开")} title={t("在应用页打开")} onClick={() => go({ name: "app", ref: view.details.appRef as `res:${string}` })}>
          <ExternalLink />
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void close()}>
          <Minimize2 />
          {t("收回到会话")}
        </Button>
      </header>
      <div className="relative min-h-0 flex-1">
        {error ? (
          <p className="m-0 p-6 text-ui text-ink-3">{error}</p>
        ) : !app ? (
          <div className="flex size-full items-center justify-center gap-2 text-caption text-ink-3">
            <Spinner aria-hidden />
            {t("正在加载…")}
          </div>
        ) : (
          <AppView ref={ref} app={app} details={view.details} args={view.args} stepId={view.stepId} view="side" title={view.title} onRequestMode={(m) => m === "inline" && void close()} />
        )}
      </div>
    </aside>
  );
}
