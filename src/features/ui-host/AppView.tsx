import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { toast } from "sonner";
import { put } from "@/api";
import { AppFrame } from "@/components/AppFrame";
import { localeTag, t } from "@/lib/i18n";
import { onThemeChange, resolvedTheme } from "@/lib/theme";
import { invokeApp } from "../apps/api";
import { createUiHost, type UiHost, type UiHostHandlers } from "./host";
import { uiToolCall } from "./calls";
import { useUiPrompts } from "./UiPrompts";
import { useAppViewEnv } from "./AppViewEnv";
import type { UiViewDetails } from "./inline";
import type { ViewSource } from "./viewSource";

export type AppViewHandle = { teardown(): Promise<void> };

/**
 * 工具的界面（交互卡片 §5.5、§5.7）：会话里的卡片（view inline）或右侧分栏（view side）。AppFrame 同一个固定 sandbox；
 * Kumi 应用直接嵌应用页面，外部 MCP 服务嵌沙箱代理（双层 iframe）。握手完成后宿主推这次调用的参数与结果。界面发起的请求（§5.6）：
 *   tools/call → POST /api/ui/calls（带会话与步骤；写工具 / 没有 readOnlyHint 的在 Kumi 里确认）；
 *   ui/message → Kumi 应用以当前用户身份发到会话，外部 MCP 只填进输入框；ui/update-model-context → PUT /api/ui/context；
 *   kumi/invoke 只给 Kumi 应用；open-link 经 Kumi 确认后新窗口。卸载前由外面调 teardown()（通知界面存草稿，最多 0.5 秒）。
 */
export const AppView = forwardRef<
  AppViewHandle,
  {
    source: ViewSource;
    details: UiViewDetails;
    args: Record<string, unknown>;
    stepId: string;
    view: "inline" | "side";
    onHeight?: (h: number) => void;
    onRequestMode?: (mode: "inline" | "side") => void;
  }
>(function AppView({ source, details, args, stepId, view, onHeight, onRequestMode }, ref) {
  const env = useAppViewEnv();
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<UiHost | null>(null);
  const { prompts, confirmTool, confirmLink } = useUiPrompts();
  // 回调随渲染变化，宿主只建一次：经 ref 取最新的
  const latest = useRef({ env, onHeight, onRequestMode, confirmTool, confirmLink, args, details, source });
  latest.current = { env, onHeight, onRequestMode, confirmTool, confirmLink, args, details, source };
  useImperativeHandle(ref, () => ({ teardown: () => host.current?.teardown(500) ?? Promise.resolve() }), []);

  const scopesKey = source.app?.scopes.join(" ") ?? "";
  useEffect(() => {
    if (!source.origin) return;
    const L = () => latest.current;
    const target = source.target;
    const external = !source.app;
    const handlers: UiHostHandlers = {
      callTool: (name, a) => uiToolCall({ ...target, ...(L().env.sessionId ? { sessionId: L().env.sessionId } : {}), stepId }, name, a, L().confirmTool),
      openLink: async (link) => {
        let u: URL;
        try {
          u = new URL(link);
        } catch {
          throw Object.assign(new Error(t("链接地址不对")), { status: 400 });
        }
        if (u.protocol !== "https:" && u.protocol !== "http:") throw Object.assign(new Error(t("只能打开 http / https 链接")), { status: 400 });
        if (!(await L().confirmLink(u.toString()))) throw Object.assign(new Error(t("你没有打开这个链接")), { status: 403, code: "rejected" });
        window.open(u.toString(), "_blank", "noopener,noreferrer");
      },
      sizeChanged: (d) => {
        if (typeof d.height === "number") L().onHeight?.(d.height);
      },
      onInitialized: () => {
        h.sendToolInput(L().args);
        h.sendToolResult(L().details.result);
      },
    };
    // 系统集成的写动作：与 tools/call 同一张确认卡，使用者允许后才执行
    if (source.app) handlers.invoke = (capability, a, onChunk, signal) => invokeApp(source.app!.appRef, capability, a, onChunk, signal, L().confirmTool);
    const text = (p: { content: { type: string; text?: unknown }[] }) =>
      p.content
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text as string)
        .join("\n")
        .trim();
    if (external && L().env.fillComposer && L().env.canEdit)
      // 外部界面的 ui/message 不直接发：填进输入框，由用户看过后点发送
      handlers.message = async (p) => {
        const s = text(p);
        if (!s) throw Object.assign(new Error(t("界面发来的消息是空的")), { status: 400 });
        L().env.fillComposer!(s);
        toast.info(t("「{name}」把一段话放进了输入框，看过后再发送", { name: L().source.title }));
      };
    else if (!external && L().env.sendMessage && L().env.canEdit && source.app)
      handlers.message = async (p) => {
        const s = text(p);
        if (!s) throw Object.assign(new Error(t("界面发来的消息是空的")), { status: 400 });
        await L().env.sendMessage!({ appRef: source.app!.appRef, stepId }, s);
      };
    if (L().env.sessionId && L().env.canEdit)
      handlers.updateModelContext = async (p) => {
        await put("/ui/context", { sessionId: L().env.sessionId, stepId, ...target, ...p });
      };
    if (L().onRequestMode)
      handlers.requestDisplayMode = async (mode) => {
        const want = mode === "inline" ? "inline" : "side";
        if (want !== view) L().onRequestMode?.(want);
        return want === "inline" ? "inline" : "fullscreen";
      };
    const h = createUiHost({
      win: window as unknown as Parameters<typeof createUiHost>[0]["win"],
      frameWindow: () => frame.current?.contentWindow,
      origin: source.origin,
      view,
      context: () => ({ theme: resolvedTheme(), locale: localeTag(), containerDimensions: view === "inline" ? { maxHeight: 560, width: frame.current?.clientWidth ?? 0 } : { width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 } }),
      ...(source.app ? { app: { ...source.app, scopes: scopesKey ? scopesKey.split(" ") : [] } } : {}),
      ...(source.sandbox ? { sandbox: source.sandbox } : {}),
      handlers,
    });
    host.current = h;
    // Kumi 换了外观：告诉界面（模板跟随时会跟着换；外部 MCP 界面自己决定）
    const offTheme = onThemeChange((t) => h.setContext({ theme: t }));
    return () => {
      offTheme();
      h.dispose();
      host.current = null;
    };
  }, [source.origin, source.frameUrl, view, stepId, scopesKey]);

  return (
    <>
      <AppFrame ref={frame} url={source.frameUrl} title={source.title} />
      {prompts}
    </>
  );
});

/** 界面信息取不到时的说明（未安装、已下线、没有权限、资源已不在） */
export function appUnavailableText(e: unknown): string {
  return t("这个应用现在打不开：{reason}", { reason: (e as Error)?.message ?? "" });
}
