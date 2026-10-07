/**
 * 宿主桥（spec 2026-10-06 §4.1 / §4.2）：Studio 页面这一侧的应用 SDK 协议（与 studio-sdk.js 的 PROTOCOL 1 对应）。
 *
 * 只处理同时满足两条的消息：event.source 是当前 AppFrame 的 contentWindow，event.origin 是应用发布地址的源。
 * 握手（hello → welcome）之后才转发请求；请求交给 invoke（AppPage 里是 POST /api/apps/:ref/invoke），
 * 流式片段按 id 回传。approval_pending 片段额外交给宿主弹出确认——批准只能由用户在 Studio 里点，应用没有批准接口。
 */
// 相对路径：tests/apps-bridge-browser.test.ts 用 esbuild 单独打包这个文件，不认 @/ 别名
import { t } from "../../lib/i18n";

export const HOST_PROTOCOL = 1;

type MessageTarget = { postMessage(message: unknown, targetOrigin: string): void };
type MessageListener = (e: { data: unknown; origin: string; source: unknown }) => void;
export type HostBridgeOptions = {
  win: { addEventListener(type: "message", fn: MessageListener): void; removeEventListener(type: "message", fn: MessageListener): void };
  /** 当前 AppFrame 的 contentWindow（iframe 重载后会变，所以每次现取） */
  frameWindow: () => MessageTarget | null | undefined;
  appOrigin: string;
  welcome: { appRef: string; version: number };
  invoke(capability: string, args: unknown, onChunk: (chunk: unknown) => void, signal: AbortSignal): Promise<unknown>;
  onApproval?(chunk: { kind: "approval_pending"; actionId: string; name: string }): void;
};

export function createHostBridge(o: HostBridgeOptions): () => void {
  let greeted = false;
  const inflight = new Map<string, AbortController>();
  const reply = (msg: unknown) => o.frameWindow()?.postMessage(msg, o.appOrigin);

  const onMessage: MessageListener = (e) => {
    const frame = o.frameWindow();
    if (!frame || e.source !== frame || e.origin !== o.appOrigin) return;
    const m = e.data as { type?: string; id?: string; capability?: string; args?: unknown } | null;
    if (!m || typeof m !== "object") return;
    if (m.type === "studio:hello") {
      greeted = true;
      reply({ type: "studio:welcome", protocol: HOST_PROTOCOL, appRef: o.welcome.appRef, version: o.welcome.version });
      return;
    }
    if (m.type === "studio:cancel" && typeof m.id === "string") {
      inflight.get(m.id)?.abort();
      inflight.delete(m.id);
      return;
    }
    if (m.type !== "studio:request" || typeof m.id !== "string" || typeof m.capability !== "string") return;
    const id = m.id;
    if (!greeted) {
      reply({ type: "studio:response", id, ok: false, error: { status: 400, message: t("需要先调用 studio.ready() 完成握手") } });
      return;
    }
    const ac = new AbortController();
    inflight.set(id, ac);
    o.invoke(
      m.capability,
      m.args ?? {},
      (chunk) => {
        const c = chunk as { kind?: string };
        if (c?.kind === "approval_pending") o.onApproval?.(chunk as { kind: "approval_pending"; actionId: string; name: string });
        if (!ac.signal.aborted) reply({ type: "studio:chunk", id, chunk });
      },
      ac.signal,
    ).then(
      (value) => {
        inflight.delete(id);
        if (!ac.signal.aborted) reply({ type: "studio:response", id, ok: true, value });
      },
      (err: { status?: number; message?: string; code?: string }) => {
        inflight.delete(id);
        if (!ac.signal.aborted)
          reply({ type: "studio:response", id, ok: false, error: { status: err?.status ?? 500, message: err?.message ?? String(err), ...(err?.code ? { code: err.code } : {}) } });
      },
    );
  };

  o.win.addEventListener("message", onMessage);
  return () => {
    o.win.removeEventListener("message", onMessage);
    for (const ac of inflight.values()) ac.abort();
    inflight.clear();
  };
}
