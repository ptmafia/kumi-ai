/**
 * 版本检查（F4）。构建时 vite.config.ts 把版本号注入 __APP_VERSION__，并在 dist/client/version.json 里写同一个值；
 * 服务端启动时读它，在每个 /api 响应上带 x-app-version。滚动发布后旧页面还开着时，响应头与本页面的构建不同，
 * 就提示一次"Studio 已更新"（不强制刷新：可能有没发出的草稿）。开发环境与 Node 测试里没有注入，值是 "dev"，不检查。
 */
import { t } from "./i18n";

declare const __APP_VERSION__: string | undefined;
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

export const UPDATE_TEXT = {
  message: t("Studio 已更新，刷新后使用新版本"),
  action: t("刷新"),
} as const;

/** 返回一个检查函数：每个响应调用一次，发现新版本时通知一次（之后不再打扰） */
export function createVersionWatcher(current: string, notify: (version: string) => void): (header: string | null) => void {
  let notified = false;
  return (header) => {
    if (notified || !header || current === "dev" || header === current) return;
    notified = true;
    notify(header);
  };
}
