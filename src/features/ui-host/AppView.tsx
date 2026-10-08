import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { put } from "@/api";
import { AppFrame } from "@/components/AppFrame";
import { localeTag, t } from "@/lib/i18n";
import { invokeApp } from "../apps/api";
import { createUiHost, type UiHost } from "./host";
import { uiToolCall } from "./calls";
import { useUiPrompts } from "./UiPrompts";
import { useAppViewEnv } from "./AppViewEnv";
import type { AppUiDetails } from "./inline";
import type { AppDetail } from "../../../shared/types";

export type AppViewHandle = { teardown(): Promise<void> };

/**
 * 应用工具的界面（交互卡片 §5.5）：会话里的卡片（view inline）或右侧分栏（view side）。AppFrame 同一个固定 sandbox，
 * src = 应用源 + ui.entry；握手完成后宿主推这次调用的参数与结果。界面发起的请求（§5.6）：
 *   tools/call → POST /api/ui/calls（带会话与步骤；写工具在 Kumi 里确认）；ui/message → 以当前用户身份发到会话；
 *   ui/update-model-context → PUT /api/ui/context；kumi/invoke → 应用能力；open-link → Kumi 确认后新窗口。
 * 卸载前由外面调 teardown()（通知界面存草稿，最多 0.5 秒）。
 */
export const AppView = forwardRef<
  AppViewHandle,
  {
    app: AppDetail;
    details: AppUiDetails;
    args: Record<string, unknown>;
    stepId: string;
    view: "inline" | "side";
    title: string;
    onHeight?: (h: number) => void;
    onRequestMode?: (mode: "inline" | "side") => void;
  }
>(function AppView({ app, details, args, stepId, view, title, onHeight, onRequestMode }, ref) {
  const env = useAppViewEnv();
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<UiHost | null>(null);
  const { prompts, confirmTool, confirmLink } = useUiPrompts();
  // 回调随渲染变化，宿主只建一次：经 ref 取最新的
  const latest = useRef({ env, onHeight, onRequestMode, confirmTool, confirmLink, args, details });
  latest.current = { env, onHeight, onRequestMode, confirmTool, confirmLink, args, details };
  useImperativeHandle(ref, () => ({ teardown: () => host.current?.teardown(500) ?? Promise.resolve() }), []);

  const url = new URL(details.entry.replace(/^\//, ""), app.url).toString();
  let origin = "";
  try {
    origin = new URL(app.url).origin;
  } catch {
    origin = "";
  }
  const scopesKey = app.install.grantedScopes.join(" ");
  useEffect(() => {
    if (!origin) return;
    const appRef = details.appRef;
    const h = createUiHost({
      win: window as unknown as Parameters<typeof createUiHost>[0]["win"],
      frameWindow: () => frame.current?.contentWindow,
      origin,
      view,
      context: () => ({ theme: "light", locale: localeTag(), containerDimensions: view === "inline" ? { maxHeight: 560, width: frame.current?.clientWidth ?? 0 } : { width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 } }),
      app: { appRef, appVersion: details.appVersion, scopes: scopesKey ? scopesKey.split(" ") : [] },
      handlers: {
        invoke: (capability, a, onChunk, signal) => invokeApp(appRef, capability, a, onChunk, signal),
        callTool: (name, a) => uiToolCall({ appRef, ...(latest.current.env.sessionId ? { sessionId: latest.current.env.sessionId } : {}), stepId }, name, a, latest.current.confirmTool),
        ...(latest.current.env.sendMessage && latest.current.env.canEdit
          ? {
              message: async (p) => {
                const text = p.content
                  .filter((c) => c.type === "text" && typeof c.text === "string")
                  .map((c) => c.text as string)
                  .join("\n")
                  .trim();
                if (!text) throw Object.assign(new Error(t("界面发来的消息是空的")), { status: 400 });
                await latest.current.env.sendMessage!({ appRef, stepId }, text);
              },
            }
          : {}),
        ...(latest.current.env.sessionId && latest.current.env.canEdit
          ? {
              updateModelContext: async (p) => {
                await put("/ui/context", { sessionId: latest.current.env.sessionId, stepId, appRef, ...p });
              },
            }
          : {}),
        openLink: async (link) => {
          let u: URL;
          try {
            u = new URL(link);
          } catch {
            throw Object.assign(new Error(t("链接地址不对")), { status: 400 });
          }
          if (u.protocol !== "https:" && u.protocol !== "http:") throw Object.assign(new Error(t("只能打开 http / https 链接")), { status: 400 });
          if (!(await latest.current.confirmLink(u.toString()))) throw Object.assign(new Error(t("你没有打开这个链接")), { status: 403, code: "rejected" });
          window.open(u.toString(), "_blank", "noopener,noreferrer");
        },
        ...(latest.current.onRequestMode
          ? {
              requestDisplayMode: async (mode) => {
                const want = mode === "inline" ? "inline" : "side";
                if (want !== view) latest.current.onRequestMode?.(want);
                return want === "inline" ? "inline" : "fullscreen";
              },
            }
          : {}),
        sizeChanged: (d) => {
          if (typeof d.height === "number") latest.current.onHeight?.(d.height);
        },
        onInitialized: () => {
          h.sendToolInput(latest.current.args);
          h.sendToolResult(latest.current.details.result);
        },
      },
    });
    host.current = h;
    return () => {
      h.dispose();
      host.current = null;
    };
  }, [origin, view, details.appRef, details.appVersion, stepId, scopesKey]);

  return (
    <>
      <AppFrame ref={frame} url={url} title={title} />
      {prompts}
    </>
  );
});

/** 应用信息取不到时的说明（未安装、已下线、没有权限） */
export function appUnavailableText(e: unknown): string {
  return t("这个应用现在打不开：{reason}", { reason: (e as Error)?.message ?? "" });
}
