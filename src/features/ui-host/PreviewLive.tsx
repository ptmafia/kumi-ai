import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CirclePause, RotateCcw } from "lucide-react";
import { post } from "@/api";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";

/** POST /apps/preview/status 的结果（server/engine/apps/preview-app.ts previewStatus） */
export type PreviewStatus = { alive: true } | { alive: false; reason: "recycled" | "stopped" | "unavailable" };
/** 心跳间隔：服务端每次心跳给执行环境续期（回收时长 10 分钟），每分钟一次足够让它在预览开着时一直醒着 */
export const PREVIEW_HEARTBEAT_MS = 60_000;

/** POST /apps/preview/restore 的结果（server/engine/apps/preview-source.ts restorePreviewSource） */
export type PreviewRestore = { restored: true; files: number } | { restored: false; reason: "present" | "no_snapshot" | "snapshot_missing" };

/**
 * 「重新打开预览」时发给 Kumi 的话：源码已从快照还原时明确说不要重写（2026-10-15 稳定性 P1-2：回收后 Kumi 凭记忆重写了源码），
 * 否则照旧请它重启服务、项目不在了再准备。
 */
export function reopenPreviewMessage(restored: boolean): string {
  return restored
    ? t("预览打不开了：执行环境已被回收，项目源码已从打开预览时存的快照恢复到原目录。请直接重新启动预览服务并打开预览，不要重写代码。")
    : t("预览打不开了：请重新启动预览服务（项目不在了就重新准备好），然后再打开预览。");
}

/**
 * 预览暂停时 Kumi 自己的说明页（走查 s4c：执行环境被回收后 iframe 只剩浏览器错误页、还露出供应商域名）。纯展示。
 * onReopen：请 Kumi 重新启动预览（在会话里发一条消息）；没有时（这一轮还在跑、或没有发消息的权限）只给「重新检查」。
 */
export function PreviewPaused({
  reason,
  onReopen,
  onRecheck,
  reopened = false,
  checking = false,
  reopening = false,
}: {
  reason: "recycled" | "stopped" | "unavailable";
  onReopen?: () => void;
  onRecheck: () => void;
  reopened?: boolean;
  checking?: boolean;
  /** 正在从快照恢复项目（点了「重新打开预览」、还没发给 Kumi） */
  reopening?: boolean;
}) {
  const body =
    reason === "unavailable"
      ? t("执行环境暂时连不上，稍后重新检查。")
      : !onReopen
        ? reason === "recycled"
          ? t("执行环境已被回收（运行时长有上限）。等 Kumi 这一轮做完，在会话里请它重新启动预览。")
          : t("预览服务停了。等 Kumi 这一轮做完，在会话里请它重新启动预览。")
        : reason === "recycled"
          ? t("执行环境已被回收（运行时长有上限），预览的项目要恢复。点「重新打开预览」，Kumi 会恢复项目并重新打开。")
          : t("预览服务停了。点「重新打开预览」，Kumi 会重新启动服务并打开。");
  return (
    <div role="status" className="flex size-full flex-col items-center justify-center gap-3 bg-canvas p-6 text-center">
      <CirclePause aria-hidden className="size-6 text-ink-3" />
      <p className="m-0 text-ui font-medium text-ink">{reason === "unavailable" ? t("预览暂时打不开") : t("预览已暂停")}</p>
      <p className="m-0 max-w-sm text-caption text-ink-3">{reopened ? t("已请 Kumi 重新启动预览，好了以后会话里会出现新的预览卡片。") : body}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {reason !== "unavailable" && onReopen && !reopened && (
          <Button size="sm" onClick={onReopen} disabled={reopening} aria-busy={reopening || undefined}>
            {reopening ? <Spinner label={t("正在恢复项目…")} className="size-3.5" /> : <RotateCcw />}
            {t("重新打开预览")}
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={checking} onClick={onRecheck}>
          {checking && <Spinner label={t("正在检查…")} className="size-3.5" />}
          {t("重新检查")}
        </Button>
      </div>
    </div>
  );
}

/**
 * 预览的保活与状态（server previewStatus）：先查一次再挂预览，打开期间每分钟心跳一次（页面在后台时暂停，回到前台立即查）。
 * 预览没了就换成 PreviewPaused；查不了（不是发起人、网络抖动）时照常显示预览，不误报。
 */
export function PreviewLive({ handle, onReopen, children }: { handle: string; onReopen?: (restored: boolean) => void; children: ReactNode }) {
  const [status, setStatus] = useState<PreviewStatus | "checking" | "unknown">("checking");
  const [checking, setChecking] = useState(false);
  const [reopened, setReopened] = useState(false);
  const [reopening, setReopening] = useState(false);
  const live = useRef(true);
  const check = useCallback(async () => {
    setChecking(true);
    try {
      const s = await post<PreviewStatus>("/apps/preview/status", { handle });
      if (live.current) setStatus(s);
    } catch {
      if (live.current) setStatus((cur) => (cur === "checking" ? "unknown" : cur));
    } finally {
      if (live.current) setChecking(false);
    }
  }, [handle]);
  useEffect(() => {
    live.current = true;
    setStatus("checking");
    setReopened(false);
    setReopening(false);
    void check();
    const timer = setInterval(() => document.visibilityState === "visible" && void check(), PREVIEW_HEARTBEAT_MS);
    const onVisible = () => document.visibilityState === "visible" && void check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live.current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [check]);
  if (status === "checking")
    return (
      <p role="status" className="m-0 flex items-center gap-2 p-6 text-ui text-ink-3">
        <Spinner label={t("正在连接预览…")} className="size-4" />
        {t("正在连接预览…")}
      </p>
    );
  if (status !== "unknown" && !status.alive)
    return (
      <PreviewPaused
        reason={status.reason}
        reopened={reopened}
        checking={checking}
        reopening={reopening}
        onRecheck={() => void check()}
        onReopen={
          onReopen
            ? async () => {
                // 先从 preview_app 存的源码快照恢复项目（执行环境回收后磁盘是空的），再请 Kumi 重启；恢复不了照旧请它重启
                setReopening(true);
                let restored = false;
                if (status.reason === "recycled") {
                  restored = await post<PreviewRestore>("/apps/preview/restore", { handle }).then(
                    (r) => r.restored,
                    () => false,
                  );
                }
                if (!live.current) return;
                setReopening(false);
                onReopen(restored);
                setReopened(true);
              }
            : undefined
        }
      />
    );
  return <>{children}</>;
}
