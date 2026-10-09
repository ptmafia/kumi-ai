/**
 * MCP Apps 宿主（交互卡片 §5.1）：Kumi 页面这一侧，替换旧的 kumi:* 宿主桥。应用页、会话里的应用工具界面、外部 MCP 界面共用。
 *
 * - 只处理同时满足两条的消息：event.source 是当前 iframe 的 contentWindow，event.origin 是预期来源
 *   （Kumi 应用：应用发布地址的源；外部 MCP：沙箱代理的源）。
 * - JSON-RPC 结构用 zod 校验；未知方法、没给 handler 的方法 -32601；参数不对 -32602；握手前的请求 -32002；
 *   每个视图每分钟最多 120 个请求（与 APP_INVOKE_PER_MINUTE 一致），超出 -32003。
 * - 工具输入 / 结果在界面发来 ui/notifications/initialized 之后才推，之前的排队。
 * - kumi/invoke（扩展，只对 Kumi 应用）：流式能力用 kumi/notifications/chunk 推片段，结束时回响应；notifications/cancelled 中止。
 *
 * 有副作用的请求都交给 handler，由页面转到服务端执行并审计（§5.6）；这里只管协议。
 */
// 相对路径：tests/ui-host-browser.test.ts 用 esbuild 单独打包这个文件，不认 @/ 别名
import { KUMI_EXTENSION, PROTOCOL_VERSION, RPC, displayModeOf, envelope, params as paramSchemas, type CallToolResult, type DisplayMode, type HostContext, type UiView } from "./schema";

type MessageTarget = { postMessage(message: unknown, targetOrigin: string): void };
type MessageListener = (e: { data: unknown; origin: string; source: unknown }) => void;
type Params<M extends keyof typeof paramSchemas> = ReturnType<(typeof paramSchemas)[M]["parse"]>;

export type UiHostHandlers = {
  /** kumi/invoke：只在 app（Kumi 应用）时可用 */
  invoke?(capability: string, args: unknown, onChunk: (chunk: unknown) => void, signal: AbortSignal): Promise<unknown>;
  callTool?(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult>;
  readResource?(uri: string): Promise<unknown>;
  message?(p: Params<"ui/message">): Promise<void>;
  updateModelContext?(p: Params<"ui/update-model-context">): Promise<void>;
  openLink?(url: string): Promise<void>;
  /** 返回实际生效的模式 */
  requestDisplayMode?(mode: DisplayMode): Promise<DisplayMode>;
  sizeChanged?(d: { width?: number; height?: number }): void;
  log?(p: Params<"notifications/message">): void;
  onInitialized?(): void;
};

export type UiHostOptions = {
  win: { addEventListener(type: "message", fn: MessageListener): void; removeEventListener(type: "message", fn: MessageListener): void };
  /** 当前 iframe 的 contentWindow（iframe 重载后会变，所以每次现取） */
  frameWindow: () => MessageTarget | null | undefined;
  /** 预期来源：只接受这个源的消息，也只发给它 */
  origin: string;
  view: UiView;
  /** 主题、语言、尺寸（握手时取一次；之后变化用 setContext 推） */
  context: () => HostContext;
  /** Kumi 应用：声明 ai.kumi/app 扩展、允许 kumi/invoke；外部 MCP 界面不传 */
  app?: { appRef: string; appVersion: number; scopes: string[] };
  handlers: UiHostHandlers;
  /** 外部 MCP 界面（双层 iframe）：沙箱代理就绪后把界面 HTML 与 CSP 交给它，代理再建内层 iframe */
  sandbox?: { html: string; csp: string };
  hostVersion?: string;
  ratePerMinute?: number;
  now?: () => number;
};

export type UiHost = {
  sendToolInput(args: Record<string, unknown>): void;
  sendToolResult(result: CallToolResult): void;
  sendToolCancelled(reason?: string): void;
  setContext(patch: HostContext): void;
  /** 卸载前通知界面（ui/resource-teardown），等应答，最多 timeoutMs */
  teardown(timeoutMs?: number): Promise<void>;
  dispose(): void;
  readonly initialized: boolean;
};

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export function createUiHost(o: UiHostOptions): UiHost {
  const now = o.now ?? (() => Date.now());
  const limit = o.ratePerMinute ?? 120;
  const recent: number[] = [];
  const inflight = new Map<string, AbortController>();
  const waiting = new Map<string | number, (v: unknown) => void>();
  const queue: { method: string; params: unknown }[] = [];
  let handshaken = false;
  let initialized = false;
  let disposed = false;
  let seq = 0;
  // 被 notifications/cancelled 中止的请求不再回响应
  const cancelled = new Set<string>();
  const aborted = (rid: string | number) => cancelled.has(String(rid));

  const post = (msg: unknown) => {
    if (!disposed) o.frameWindow()?.postMessage(msg, o.origin);
  };
  const notify = (method: string, params: unknown) => {
    if (!initialized) return void queue.push({ method, params });
    post({ jsonrpc: "2.0", method, params });
  };

  const h = o.handlers;
  const capabilities = () => ({
    ...(h.openLink ? { openLinks: {} } : {}),
    ...(h.callTool ? { serverTools: {} } : {}),
    ...(h.readResource ? { serverResources: {} } : {}),
    logging: {},
    ...(h.message ? { message: { text: {} } } : {}),
    ...(h.updateModelContext ? { updateModelContext: { text: {}, structuredContent: {} } } : {}),
    ...(o.app ? { extensions: { [KUMI_EXTENSION]: { version: 2, appRef: o.app.appRef, appVersion: o.app.appVersion, scopes: o.app.scopes, view: o.view } } } : {}),
  });
  const available = (): DisplayMode[] => (o.view === "page" ? ["fullscreen"] : h.requestDisplayMode ? ["inline", "fullscreen"] : [displayModeOf(o.view)]);

  const handle = async (method: string, raw: unknown, requestId: string | number | undefined): Promise<unknown> => {
    const schema = (paramSchemas as Record<string, { safeParse(v: unknown): { success: boolean; data?: unknown; error?: { issues: { message: string }[] } } }>)[method];
    if (!schema) throw new RpcError(RPC.methodNotFound, `Method not found: ${method}`);
    const parsed = schema.safeParse(raw ?? {});
    if (!parsed.success) throw new RpcError(RPC.invalidParams, `Invalid params: ${parsed.error!.issues[0]?.message ?? ""}`);
    const p = parsed.data as never;
    const missing = () => new RpcError(RPC.methodNotFound, `Method not supported here: ${method}`);
    switch (method) {
      case "ui/initialize":
        handshaken = true;
        return {
          protocolVersion: PROTOCOL_VERSION,
          hostInfo: { name: "Kumi", version: o.hostVersion ?? "2" },
          hostCapabilities: capabilities(),
          hostContext: { platform: "web", ...o.context(), displayMode: displayModeOf(o.view), availableDisplayModes: available() },
        };
      case "ping":
        return {};
      case "tools/call": {
        if (!h.callTool) throw missing();
        const ac = track(requestId);
        try {
          return await h.callTool((p as Params<"tools/call">).name, ((p as Params<"tools/call">).arguments ?? {}) as Record<string, unknown>, ac.signal);
        } finally {
          untrack(requestId);
        }
      }
      case "resources/read":
        if (!h.readResource) throw missing();
        return h.readResource((p as Params<"resources/read">).uri);
      case "ui/message":
        if (!h.message) throw missing();
        await h.message(p);
        return {};
      case "ui/update-model-context":
        if (!h.updateModelContext) throw missing();
        await h.updateModelContext(p);
        return {};
      case "ui/open-link":
        if (!h.openLink) throw missing();
        await h.openLink((p as Params<"ui/open-link">).url);
        return {};
      case "ui/request-display-mode":
        if (!h.requestDisplayMode) return { mode: displayModeOf(o.view) };
        return { mode: await h.requestDisplayMode((p as Params<"ui/request-display-mode">).mode) };
      case "kumi/invoke": {
        if (!o.app || !h.invoke) throw missing();
        const ac = track(requestId);
        try {
          const q = p as Params<"kumi/invoke">;
          return await h.invoke(
            q.capability,
            q.args ?? {},
            (chunk) => {
              if (!ac.signal.aborted) post({ jsonrpc: "2.0", method: "kumi/notifications/chunk", params: { requestId, chunk } });
            },
            ac.signal,
          );
        } finally {
          untrack(requestId);
        }
      }
      default:
        throw new RpcError(RPC.methodNotFound, `Method not found: ${method}`);
    }
  };
  const track = (requestId: string | number | undefined) => {
    const ac = new AbortController();
    if (requestId !== undefined) inflight.set(String(requestId), ac);
    return ac;
  };
  const untrack = (requestId: string | number | undefined) => {
    if (requestId !== undefined) inflight.delete(String(requestId));
  };

  let resourceSent = false;
  const onNotification = (method: string, raw: unknown) => {
    if (method === "ui/notifications/sandbox-proxy-ready") {
      if (!o.sandbox || resourceSent) return;
      resourceSent = true;
      post({ jsonrpc: "2.0", method: "ui/notifications/sandbox-resource-ready", params: { html: o.sandbox.html, csp: o.sandbox.csp } });
      return;
    }
    if (method === "ui/notifications/initialized") {
      if (!handshaken || initialized) return;
      initialized = true;
      for (const m of queue.splice(0)) post({ jsonrpc: "2.0", method: m.method, params: m.params });
      h.onInitialized?.();
      return;
    }
    const schema = (paramSchemas as Record<string, { safeParse(v: unknown): { success: boolean; data?: unknown } }>)[method];
    const parsed = schema?.safeParse(raw ?? {});
    if (!parsed?.success) return;
    if (method === "notifications/cancelled") {
      const rid = String((parsed.data as { requestId: string | number }).requestId);
      cancelled.add(rid);
      inflight.get(rid)?.abort();
      inflight.delete(rid);
    } else if (method === "ui/notifications/size-changed") h.sizeChanged?.(parsed.data as { width?: number; height?: number });
    else if (method === "notifications/message") h.log?.(parsed.data as never);
  };

  const onMessage: MessageListener = (e) => {
    if (disposed) return;
    const frame = o.frameWindow();
    if (!frame || e.source !== frame || e.origin !== o.origin) return;
    const r = envelope.safeParse(e.data);
    if (!r.success) return;
    const m = r.data as { id?: string | number; method?: string; params?: unknown; result?: unknown; error?: unknown };
    // 界面对宿主请求（ui/resource-teardown）的应答
    if (m.method === undefined) {
      if (m.id !== undefined) waiting.get(m.id)?.(m.result ?? m.error);
      return;
    }
    if (m.id === undefined) return onNotification(m.method, m.params);
    const rid = m.id;
    const reply = (body: { result: unknown } | { error: { code: number; message: string; data?: unknown } }) => post({ jsonrpc: "2.0", id: rid, ...body });
    // 限流：滑动一分钟窗口，只算请求
    const t = now();
    while (recent.length && t - recent[0] >= 60_000) recent.shift();
    if (recent.length >= limit) return reply({ error: { code: RPC.rateLimited, message: "Too many requests" } });
    recent.push(t);
    if (!handshaken && m.method !== "ui/initialize" && m.method !== "ping") return reply({ error: { code: RPC.notInitialized, message: "Call ui/initialize first" } });
    void handle(m.method, m.params, rid).then(
      (result) => {
        if (!aborted(rid)) reply({ result: result ?? {} });
      },
      (err: unknown) => {
        if (aborted(rid)) return;
        if (err instanceof RpcError) return reply({ error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } });
        const x = err as { status?: number; message?: string; code?: string; details?: unknown };
        reply({ error: { code: RPC.server, message: x?.message ?? String(err), data: { status: x?.status ?? 500, ...(x?.code ? { code: x.code } : {}), ...(x?.details && typeof x.details === "object" ? { details: x.details } : {}) } } });
      },
    );
  };
  o.win.addEventListener("message", onMessage);

  return {
    sendToolInput: (args) => notify("ui/notifications/tool-input", { arguments: args }),
    sendToolResult: (result) => notify("ui/notifications/tool-result", result),
    sendToolCancelled: (reason) => notify("ui/notifications/tool-cancelled", reason ? { reason } : {}),
    setContext: (patch) => {
      if (initialized) post({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: patch });
    },
    teardown(timeoutMs = 500) {
      if (!initialized || disposed) return Promise.resolve();
      const id = `host-${++seq}`;
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        waiting.set(id, done);
        post({ jsonrpc: "2.0", id, method: "ui/resource-teardown", params: {} });
      });
    },
    dispose() {
      disposed = true;
      o.win.removeEventListener("message", onMessage);
      for (const ac of inflight.values()) ac.abort();
      inflight.clear();
      for (const w of waiting.values()) w(undefined);
    },
    get initialized() {
      return initialized;
    },
  };
}
