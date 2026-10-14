import { forwardRef, useEffect, useState } from "react";
import { ExternalLink, RotateCcw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { isPreviewUrl } from "./PreviewFrame";

/**
 * 应用的运行窗口（spec 2026-10-06 §3）。应用发布在 Cloudflare 的另一个域名上，与 Kumi 不同源：
 * allow-same-origin 只让应用访问它自己的源（localStorage、自己的接口），碰不到 Kumi 的 Cookie 与页面；
 * 也只有保留应用自己的源，宿主桥才能按 event.origin 认出消息来自哪个应用。只接受 https 地址。
 * 设计规范规则 5：iframe 只出现在 AssetFrame（allow-scripts）与这里（固定的 APP_FRAME_SANDBOX）。
 */
export const APP_FRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads";

/**
 * 只接受 https，且不能与 Kumi 同源（allow-scripts + allow-same-origin + 同源 = 沙箱失效）。
 * 本机开发时外部 MCP 界面的沙箱代理在 http://<h>.<域>.localhost（浏览器把 *.localhost 当安全上下文）也接受。
 */
export function isAppFrameUrl(url: string, hostOrigin = typeof location !== "undefined" ? location.origin : ""): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || (u.protocol === "http:" && u.hostname.endsWith(".localhost"))) && u.origin !== hostOrigin;
  } catch {
    return false;
  }
}

const isCrossOrigin = (url: string) => {
  try {
    return new URL(url).origin !== location.origin;
  } catch {
    return false;
  }
};

/** 加载等这么久还没完成，就当打不开（K-40） */
const LOAD_TIMEOUT_MS = 20_000;
const PROBE_TIMEOUT_MS = 10_000;

/**
 * 应用地址连不连得上（K-40）：跨源 iframe 加载失败时浏览器不报错、只显示破图标，所以先用 no-cors 请求探一次——
 * 网络错误（域名解析不了、连不上）或超时就是 failed。拿到任何响应（哪怕是不透明的）都算 ok。
 */
export async function probeApp(url: string, fetcher: (url: string, init: RequestInit) => Promise<unknown> = (u, i) => fetch(u, i), timeoutMs = PROBE_TIMEOUT_MS): Promise<"ok" | "failed"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fetcher(url, { mode: "no-cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    return "ok";
  } catch {
    return "failed";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 应用打不开时 Kumi 自己的状态：说明 + 重试 + 新窗口打开 */
export function AppFrameError({ url, onRetry }: { url: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex size-full flex-col items-center justify-center gap-3 bg-canvas p-6 text-center">
      <Unplug aria-hidden className="size-6 text-ink-3" />
      <p className="m-0 text-ui font-medium text-ink">{t("应用暂时打不开")}</p>
      <p className="m-0 max-w-sm text-caption text-ink-3">{t("可能是网络问题，或应用刚发布还没生效。可以重试，或在新窗口里打开看看。")}</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={onRetry}>
          <RotateCcw />
          {t("重试")}
        </Button>
        <Button size="sm" variant="secondary" asChild>
          <a href={url} target="_blank" rel="noopener noreferrer">
            <ExternalLink />
            {t("新窗口打开")}
          </a>
        </Button>
      </div>
    </div>
  );
}

/**
 * preview：发布前的预览（执行环境的预览地址，src/features/ui-host/PreviewAppView.tsx）——按平台可信主机名单（isPreviewUrl）判断，
 * 本地执行器的 http://127.0.0.1:<端口> 也接受；同样不能与 Kumi 同源。
 */
export const AppFrame = forwardRef<HTMLIFrameElement, { url: string; title: string; preview?: boolean }>(function AppFrame({ url, title, preview }, ref) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const valid = preview ? isPreviewUrl(url) && isCrossOrigin(url) : isAppFrameUrl(url);
  // K-40：先探一次地址，再给 iframe 一个加载时限；任何一步失败都换成 Kumi 自己的错误状态
  useEffect(() => {
    if (!valid) return;
    let live = true;
    setState("loading");
    void probeApp(url).then((r) => live && r === "failed" && setState("failed"));
    const timer = setTimeout(() => live && setState((s) => (s === "loading" ? "failed" : s)), LOAD_TIMEOUT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [url, attempt, valid]);
  if (!valid) return <p className="m-0 p-6 text-ui text-ink-3">{t("应用地址不可用。")}</p>;
  if (state === "failed") return <AppFrameError url={url} onRetry={() => setAttempt((n) => n + 1)} />;
  return (
    <iframe
      key={attempt}
      ref={ref}
      src={url}
      title={title}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
      referrerPolicy="no-referrer"
      allow="clipboard-write"
      onLoad={() => setState("ok")}
      className="size-full border-0 bg-canvas"
    />
  );
});
