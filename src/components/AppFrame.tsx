import { forwardRef } from "react";
import { t } from "@/lib/i18n";

/**
 * 应用的运行窗口（spec 2026-10-06 §3）。应用发布在 Cloudflare 的另一个域名上，与 Studio 不同源：
 * allow-same-origin 只让应用访问它自己的源（localStorage、自己的接口），碰不到 Studio 的 Cookie 与页面；
 * 也只有保留应用自己的源，宿主桥才能按 event.origin 认出消息来自哪个应用。只接受 https 地址。
 * 设计规范规则 5：iframe 只出现在 AssetFrame（allow-scripts）与这里（固定的 APP_FRAME_SANDBOX）。
 */
export const APP_FRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads";

/** 只接受 https，且不能与 Studio 同源（allow-scripts + allow-same-origin + 同源 = 沙箱失效） */
export function isAppFrameUrl(url: string, studioOrigin = typeof location !== "undefined" ? location.origin : ""): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.origin !== studioOrigin;
  } catch {
    return false;
  }
}

export const AppFrame = forwardRef<HTMLIFrameElement, { url: string; title: string }>(function AppFrame({ url, title }, ref) {
  if (!isAppFrameUrl(url)) return <p className="m-0 p-6 text-ui text-ink-3">{t("应用地址不可用。")}</p>;
  return (
    <iframe
      ref={ref}
      src={url}
      title={title}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
      referrerPolicy="no-referrer"
      allow="clipboard-write"
      className="size-full border-0 bg-canvas"
    />
  );
});
