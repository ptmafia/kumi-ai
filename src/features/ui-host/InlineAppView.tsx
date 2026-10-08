import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, ExternalLink, Maximize2, Minimize2, PanelRightOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AppView, appUnavailableText, type AppViewHandle } from "./AppView";
import { appInfo } from "./appInfo";
import { useAppViewEnv } from "./AppViewEnv";
import { clampInlineHeight, inlineSupported, MAX_LIVE_VIEWS, OFFSCREEN_UNLOAD_MS, pickEvictions, type AppUiDetails } from "./inline";
import type { AppDetail } from "../../../shared/types";

/** 活的内联视图（整个页面共享）：超过上限时卸载最久没进过视口的 */
const live = new Map<string, { lastSeen: number; visible: boolean; unload: () => void }>();
/** 卸载后保留的高度：回来时占位不跳 */
const lastHeight = new Map<string, number>();

const summaryOf = (d: AppUiDetails) => {
  const text = (d.result.content ?? []).find((c) => c.type === "text" && typeof c.text === "string")?.text as string | undefined;
  return (text ?? "").split(/(?<=[。！？.!?])\s*|\n/)[0]?.slice(0, 120) ?? "";
};

/**
 * 会话里的应用工具界面（交互卡片 §5.5）：卡片头部（应用图标、名称、工具、展开到侧边、在应用页打开）+ 内联的 AppView。
 *   - 懒创建：进入视口（上下各留一屏）才建 iframe；之前显示占位（上次的高度 + 应用名 + 加载中）；
 *   - 视口外卸载：离开视口超过一屏、持续 10 秒，先 teardown 再卸载，保留占位与高度；回来时重建并重推参数与结果；
 *   - 同时最多 4 个活的视图；同一应用同一工具只有最新的结果自动加载，之前的显示一行摘要和「在这里打开」；
 *   - 路径形式发布（所有应用共用一个源）不内联：显示文字结果和「在应用页打开」；
 *   - 在右侧分栏打开时，这里显示「已在右侧打开」。
 */
export function InlineAppView({ stepId, details, args, autoLoad }: { stepId: string; details: AppUiDetails; args: Record<string, unknown>; autoLoad: boolean }) {
  const env = useAppViewEnv();
  const wrap = useRef<HTMLElement>(null);
  const view = useRef<AppViewHandle>(null);
  const [app, setApp] = useState<AppDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activated, setActivated] = useState(autoLoad);
  const [visible, setVisible] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [height, setHeight] = useState(() => lastHeight.get(stepId) ?? details.height ?? 240);
  const inSide = env.sideStepId === stepId;
  const title = app?.name ?? t("应用");

  useEffect(() => {
    let alive = true;
    appInfo(details.appRef).then(
      (a) => alive && setApp(a),
      (e) => alive && setError(appUnavailableText(e)),
    );
    return () => {
      alive = false;
    };
  }, [details.appRef]);

  // 进出视口：上下各留一屏
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "100% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const supported = !!app && inlineSupported(app.url, location.origin) && app.available;
  const unload = useCallback(async () => {
    await view.current?.teardown().catch(() => {});
    setMounted(false);
  }, []);

  useEffect(() => {
    if (!supported || !activated || inSide) {
      if (mounted) void unload();
      return;
    }
    if (visible) {
      if (!mounted) setMounted(true);
      return;
    }
    if (!mounted) return;
    const timer = setTimeout(() => void unload(), OFFSCREEN_UNLOAD_MS);
    return () => clearTimeout(timer);
  }, [supported, activated, inSide, visible, mounted, unload]);

  // 实例上限
  useEffect(() => {
    if (!mounted) {
      live.delete(stepId);
      return;
    }
    live.set(stepId, { lastSeen: Date.now(), visible, unload: () => void unload() });
    for (const id of pickEvictions([...live].map(([id, v]) => ({ id, lastSeen: v.lastSeen, visible: v.visible })), MAX_LIVE_VIEWS)) live.get(id)?.unload();
  }, [mounted, visible, stepId, unload]);
  useEffect(() => () => void live.delete(stepId), [stepId]);

  const onHeight = useCallback(
    (h: number) => {
      const v = clampInlineHeight(h, window.innerHeight);
      lastHeight.set(stepId, v);
      setHeight(v);
    },
    [stepId],
  );
  const openSide = env.openSide && supported ? () => env.openSide!({ stepId, details, args, title }) : undefined;
  const summary = summaryOf(details);

  return (
    <section ref={wrap} aria-label={t("应用界面：{name}", { name: title })} data-app-view={stepId} className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border-soft bg-surface">
      <header className="flex items-center gap-2 border-b border-divider px-3 py-2">
        {app?.iconUrl ? <img src={app.iconUrl} alt="" className="size-5 shrink-0 rounded-xs" /> : <AppWindow aria-hidden className="size-4 shrink-0 text-ink-3" />}
        <span className="min-w-0 flex-1 truncate text-ui font-semibold text-ink" title={title}>
          {title}
          <span className="ml-1.5 font-normal text-ink-3">· {details.tool}</span>
        </span>
        {openSide && !inSide && (
          <Button variant="ghost" size="icon-sm" aria-label={t("展开到侧边")} title={t("展开到侧边")} onClick={openSide}>
            <Maximize2 />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label={t("在应用页打开")} title={t("在应用页打开")} onClick={() => go({ name: "app", ref: details.appRef as `res:${string}` })}>
          <ExternalLink />
        </Button>
      </header>
      {error ? (
        <Fallback summary={summary} note={error} />
      ) : !app ? (
        <Placeholder height={height} label={t("正在加载…")} />
      ) : !supported ? (
        <Fallback summary={summary} note={app.available ? t("会话里显示应用界面需要子域名形式发布，可以在应用页里打开。") : (app.unavailableReason ?? t("应用已不可用"))} />
      ) : inSide ? (
        <div className="flex items-center gap-2 px-3 py-3 text-caption text-ink-3">
          <PanelRightOpen aria-hidden className="size-4" />
          <span className="flex-1">{t("已在右侧打开")}</span>
          {env.closeSide && (
            <Button variant="ghost" size="sm" onClick={env.closeSide}>
              <Minimize2 />
              {t("收回到这里")}
            </Button>
          )}
        </div>
      ) : !activated ? (
        <div className="flex items-center gap-2 px-3 py-2.5">
          <p className="m-0 min-w-0 flex-1 truncate text-ui text-ink-2" title={summary}>
            {summary || t("之前的结果")}
          </p>
          <Button variant="secondary" size="sm" onClick={() => setActivated(true)}>
            {t("在这里打开")}
          </Button>
        </div>
      ) : (
        <div className={cn("relative w-full", details.prefersBorder === false && "border-t-0")} style={{ height }}>
          {mounted ? (
            <AppView ref={view} app={app} details={details} args={args} stepId={stepId} view="inline" title={title} onHeight={onHeight} onRequestMode={(m) => m === "side" && openSide?.()} />
          ) : (
            <Placeholder height={height} label={t("正在加载「{name}」…", { name: title })} />
          )}
        </div>
      )}
    </section>
  );
}

function Placeholder({ height, label }: { height: number; label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 text-caption text-ink-3" style={{ height }}>
      <Spinner aria-hidden />
      {label}
    </div>
  );
}

function Fallback({ summary, note }: { summary: string; note: string }) {
  return (
    <div className="flex flex-col gap-1 px-3 py-2.5">
      {summary && <p className="m-0 text-ui break-words text-ink">{summary}</p>}
      <p className="m-0 text-caption text-ink-3">{note}</p>
    </div>
  );
}
