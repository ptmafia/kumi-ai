import {
  McpClient,
  McpConnectionClosedError,
  McpError,
  McpHttpError,
  McpSessionExpiredError,
  StreamableHttpTransport,
  type CallToolResult,
  type Tool,
} from "@earendil-works/pi-mcp";
import { adaptOAuthProvider, McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { safeFetch, safeHeaders, validateUrl } from "./network";
import { resourceSecret, resource, type Context, fail, addResource, updateResource, validateResource, requireOwner, audit, now } from "./store";
import type { Resource } from "../shared/types";
import { oauthProviderFor, publicBaseUrl } from "./oauth";
import { markMcpFailed, markMcpHealthy } from "./mcp-health.ts";

// MCP 传输的出站 fetch：流式模式（只限连接与空闲、没有总时限）。streamable-HTTP 的 GET 长连接
// 与带进度的 POST 响应流都是长寿命的，套 safeFetch 默认的 60s 总时限会被定时掐断。
// 空闲上限默认 5 分钟（MCP_IDLE_TIMEOUT_MS），连接断了由下面的重连逻辑兜住。
function mcpFetch(url: string | URL, init?: RequestInit) {
  const idle = Number(process.env.MCP_IDLE_TIMEOUT_MS);
  return safeFetch(url, { ...init, idleTimeoutMs: Number.isFinite(idle) && idle > 0 ? idle : 5 * 60_000 });
}

/** 这一次调用已被客户端取消（超时 / 运行取消），响应流被我们掐断。不带 code：pi-mcp 不会拿它当临时错误去续传这条流 */
class McpRequestCancelled extends Error {
  constructor() {
    super("MCP request cancelled by client");
  }
}
type JsonRpcOut = { id?: string | number | null; method?: unknown; params?: { requestId?: string | number } };
const parseOutgoing = (body: unknown): JsonRpcOut | null => {
  if (typeof body !== "string") return null;
  try {
    const m = JSON.parse(body);
    return m && typeof m === "object" && !Array.isArray(m) ? m : null;
  } catch {
    return null;
  }
};

/**
 * 每个 MCP 客户端自己的出站 fetch（2026-10-17）：pi-mcp 的传输只在整条连接关闭时中止 fetch；单次调用超时 / 被取消时
 * 只发 notifications/cancelled，那次 POST 的响应流（SSE）照旧开着、一直读——服务端不配合就一直占着连接，直到运行结束关客户端。
 * 这里记下在途请求（JSON-RPC id → 掐断函数），看到客户端发出某个 id 的取消通知就掐断那一次请求：还没到响应头就中止请求，
 * 已经在流就关掉响应流（底层连接随之断开）。其他在途调用、GET 长连接不受影响。
 */
function cancellableMcpFetch() {
  const inflight = new Map<string | number, () => void>();
  return async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const msg = parseOutgoing(init?.body);
    const cancelled = msg?.method === "notifications/cancelled" ? msg.params?.requestId : undefined;
    if (cancelled != null) inflight.get(cancelled)?.();
    const id = msg && typeof msg.method === "string" && msg.id != null ? msg.id : undefined;
    if (id === undefined) return mcpFetch(url, init);
    const ac = new AbortController();
    inflight.set(id, () => {
      inflight.delete(id);
      ac.abort(new McpRequestCancelled());
    });
    let res: Response;
    try {
      res = await mcpFetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, ac.signal]) : ac.signal });
    } catch (e) {
      inflight.delete(id);
      throw e;
    }
    if (!res.body || !inflight.has(id)) {
      inflight.delete(id);
      return res;
    }
    const reader = res.body.getReader();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let stopped = false;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      async pull(c) {
        try {
          const { done, value } = await reader.read();
          if (stopped) return;
          if (done) {
            inflight.delete(id);
            c.close();
          } else c.enqueue(value);
        } catch (e) {
          inflight.delete(id);
          if (!stopped) c.error(e);
        }
      },
      cancel(reason) {
        stopped = true;
        inflight.delete(id);
        return reader.cancel(reason);
      },
    });
    inflight.set(id, () => {
      inflight.delete(id);
      if (stopped) return;
      stopped = true;
      controller.error(new McpRequestCancelled());
      void reader.cancel().catch(() => {});
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

/** 外部 MCP 服务在工具调用中要信息（elicitation/create）时由谁回答：返回 MCP 的 ElicitResult */
export type ElicitHandler = (params: { mode?: string; message?: string; requestedSchema?: unknown; [k: string]: unknown }) => Promise<{ action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }>;
export type McpConnectOptions = { onElicit?: ElicitHandler };

/** 建一个已完成握手的 MCP 客户端（每次重连都重新读资源与密钥）。传输只有 streamable-http（旧的 HTTP+SSE 已去掉）。 */
async function openClient(ctx: Context, rid: string, signal?: AbortSignal, opts: McpConnectOptions = {}) {
  const r = await resource(ctx, rid, "mcp");
  await validateUrl(r.data.url);
  const headers = safeHeaders(r.data.headers || {});
  const mode = r.data.auth || "bearer";
  // OAuth：由传输层带上 token，401 时刷新、403 insufficient_scope 时按「已授权 + 新要的」scope 重新要授权（要人点时报需要授权）
  const authProvider = mode === "oauth" ? adaptOAuthProvider(await oauthProviderFor(ctx, rid, publicBaseUrl(), false)) : undefined;
  if (mode === "bearer") {
    const key = await resourceSecret(ctx, rid);
    if (key) headers.Authorization = `Bearer ${key}`;
  }
  // 开了「在会话里显示它的界面」（交互卡片 §5.7）：声明 MCP Apps 扩展与 elicitation（表单模式）
  const ui = r.data.uiEnabled === true;
  const client = new McpClient({
    name: "kumi-local",
    version: "1.0.0",
    requestTimeoutMs: 15_000,
    capabilities: ui ? ({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } }, elicitation: { form: {} } } as never) : {},
  });
  if (ui) client.setRequestHandler("elicitation/create", async (params) => (opts.onElicit ? await opts.onElicit(params as never) : { action: "decline" }));
  const transport = new StreamableHttpTransport({ url: r.data.url, headers, fetch: cancellableMcpFetch(),...(authProvider ? { authProvider } : {}) });
  const abort = () => void client.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    await client.connect(transport);
    return client;
  } catch (e) {
    await client.close().catch(() => {});
    if (e instanceof McpOAuthAuthorizationRequiredError) fail(400, "这个 MCP 连接需要重新授权：请在连接列表里点「授权」后再试");
    throw e;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);
/** 请求肯定没被服务端处理（没连上 / 客户端已关闭 / 会话过期被 404 拒绝）：重连后重发是安全的。 */
function notSent(e: unknown): boolean {
  if (e instanceof McpSessionExpiredError) return true;
  if (e instanceof McpConnectionClosedError && e.message.startsWith("MCP client is ")) return true;
  for (let x: any = e, i = 0; x && i < 5; x = x.cause, i++) if (NOT_SENT_CODES.has(x.code)) return true;
  return false;
}
/** 传输层错误（连接断开 / 网络失败 / 会话过期 / 响应流中断），而不是服务端返回的 JSON-RPC 错误、HTTP 错误或请求超时。 */
function transportError(e: unknown): boolean {
  if (e instanceof McpSessionExpiredError || e instanceof McpConnectionClosedError) return true;
  if (e instanceof McpError) return e.message.startsWith("MCP response stream failed");
  if (e instanceof McpHttpError) return false;
  return e instanceof Error && !(e as any).status && e.name !== "McpTimeoutError" && e.name !== "McpAbortError";
}

/**
 * 连接一个 MCP 服务器并列出工具。signal 只管"连接 + 列工具"这一段（截止时间 / 运行取消），
 * 连上之后连接的寿命由调用方 close() 决定。
 */
export async function connectMcp(
  ctx: Context,
  rid: string,
  signal?: AbortSignal,
  opts: McpConnectOptions = {},
) {
  let client = await openClient(ctx, rid, signal, opts);
  // 连接已知断开（关闭、会话过期或上一次调用遇到传输错误）：下一次调用前先重连
  let broken = false;
  const watch = (c: McpClient) => {
    c.onClose(() => {
      if (c === client) broken = true;
    });
    // GET 长连接发现会话过期：下一次调用前重新握手
    c.onError((e) => {
      if (c === client && e instanceof McpSessionExpiredError) broken = true;
    });
  };
  watch(client);
  let closed = false;
  const abort = () => void client.close();
  signal?.addEventListener("abort", abort, { once: true });
  // 单飞重连（终审 M15）：并行的几个调用同时发现断开时只重连一次；发现时客户端已经被别人换掉了就直接用新的，
  // 不再把别人刚建好的连接又关掉
  let reconnecting: Promise<void> | undefined;
  const reconnect = (callSignal?: AbortSignal, seen: McpClient = client): Promise<void> => {
    if (client !== seen && !broken) return Promise.resolve();
    reconnecting ??= doReconnect(callSignal).finally(() => (reconnecting = undefined));
    return reconnecting;
  };
  const doReconnect = async (callSignal?: AbortSignal) => {
    if (closed) throw new Error("MCP 连接已关闭");
    const old = client;
    await old.close().catch(() => {});
    const next = await openClient(ctx, rid, callSignal, opts);
    if (closed) {
      await next.close().catch(() => {});
      throw new Error("MCP 连接已关闭");
    }
    client = next;
    broken = false;
    watch(next);
  };
  try {
    const tools: Tool[] = await client.listTools({ timeoutMs: 15_000, signal });
    if (tools.length > 200) fail(400, "MCP 工具数量过多，请通过服务端限制到 200 个以内");
    signal?.removeEventListener("abort", abort);
    return {
      /** 当前的底层客户端（重连后会换成新的） */
      get client() {
        return client;
      },
      tools,
      /**
       * 调用远端工具，带一次重连：
       *   - 连接已知断开 → 先重连再发（请求还没发出，安全）；
       *   - 会话过期（404）→ 重新握手一次再发（服务端没处理过这次请求，安全）；
       *   - 调用中遇到其他传输错误 → 请求没送达（连不上）或工具声明幂等时重连后重发一次；
       *     否则请求可能已经到了服务端，不重发（避免重复执行），只标记断开，下一次调用前重连。
       * 服务端发来进度通知时请求时限重新计时（长任务不被 45 秒掐断）。
       */
      async callTool(
        params: { name: string; arguments?: Record<string, unknown> },
        opts: { signal?: AbortSignal; timeout?: number },
        retry: { idempotent?: boolean } = {},
      ): Promise<CallToolResult> {
        const request = { signal: opts.signal, timeoutMs: opts.timeout, onProgress: () => {} };
        if (broken) await reconnect(opts.signal);
        const used = client;
        try {
          return await used.callTool(params.name, params.arguments, request);
        } catch (e) {
          if (opts.signal?.aborted || closed || !transportError(e)) throw e;
          if (client === used) broken = true;
          if (!notSent(e) && !retry.idempotent) throw e;
          await reconnect(opts.signal, used);
          return await client.callTool(params.name, params.arguments, request);
        }
      },
      close: async () => {
        closed = true;
        await client.close();
      },
    };
  } catch (e) {
    signal?.removeEventListener("abort", abort);
    await client.close().catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------- 建 / 改连接、发现工具（连接页的接口与 Kumi 的「接入 MCP」共用）

/** 地址的来源（协议 + 主机 + 端口）；解析不了时原样返回整串（不同就算变了） */
// 地址来源变了清空凭据：判定在 shared/connection-secret.ts（HTTP 工具、模型连接同一条）
export { mcpSecretOnSave } from "../shared/connection-secret.ts";
import { mcpSecretOnSave } from "../shared/connection-secret.ts";

/**
 * 建或改一个 MCP 连接：与 POST / PUT /resources（kind=mcp）同一套规则——只有工作空间所有者能做；地址要过出站检查；
 * 自定义请求头里不能放认证信息；工具清单只由「发现」写（保留原来的），勾选的工具只能是清单里有的；地址变了状态回到「未验证」；
 * 密钥栏按 mcpSecretOnSave（地址来源变了清空凭据）。写审计 resource.create / resource.update。
 */
export async function saveMcpConnection(ctx: Context, input: { id?: string; name: string; data: unknown; secret?: string }): Promise<Resource> {
  requireOwner(ctx);
  const old = input.id ? await resource(ctx, input.id, "mcp") : null;
  const data = await validateResource(ctx, "mcp", input.data);
  await validateUrl(data.url);
  safeHeaders(data.headers);
  if (Object.keys(data.headers).some((k) => /authorization|token|secret|api.?key|password/i.test(k))) fail(400, "敏感认证信息请填写到单独的密钥栏，不要放入自定义请求头");
  // 外部界面要沙箱代理域名（交互卡片 §5.7）：平台没配时不能开
  if (data.uiEnabled && !old?.data.uiEnabled && !process.env.MCP_APPS_SANDBOX_DOMAIN?.trim()) fail(400, "平台没有配置 MCP 界面的沙箱域名，暂时不能开启，请联系平台管理员");
  data.tools = old?.data.tools || [];
  data.status = old?.data.url === data.url ? old?.data.status || "unverified" : "unverified";
  const names = new Set(data.tools.map((x: any) => x.name));
  data.enabledTools = data.enabledTools.filter((x: string) => names.has(x));
  // 按工具的确认方式只留服务现有的工具（发现到的清单最多 MAX_ENABLED_MCP_TOOLS 个，这里也就有了上限）
  data.toolApproval = Object.fromEntries(Object.entries(data.toolApproval ?? {}).filter(([k]) => names.has(k)));
  const secret = mcpSecretOnSave(old?.data ?? null, data, input.secret);
  const saved = old ? await updateResource(ctx, old.id, input.name, data, secret) : await addResource(ctx, "mcp", input.name, data, secret);
  await audit(ctx, old ? "resource.update" : "resource.create", saved.id, { kind: "mcp", name: input.name });
  if (!!data.uiEnabled !== !!old?.data.uiEnabled) await audit(ctx, "mcp.ui_enable", saved.id, { enabled: !!data.uiEnabled });
  return saved;
}

/**
 * 连接测试 / 发现工具（POST /mcp/:id/discover）：连上服务、列出工具写进连接（只保留还在的已勾选工具），状态记成已连接；
 * 连不上时状态记成出错，错误照旧抛出。只有工作空间所有者能做。
 */
export async function discoverMcp(ctx: Context, rid: string): Promise<Resource> {
  requireOwner(ctx);
  const r = await resource(ctx, rid, "mcp");
  try {
    const c = await connectMcp(ctx, r.id);
    const tools = c.tools.map((t) => ({
      name: t.name,
      // 会话里的步骤标题用它（「服务名 · 工具标题」）；没有就由前端按工具名排成可读的样子
      ...(t.title ? { title: t.title } : {}),
      description: t.description || "",
      inputSchema: t.inputSchema,
      annotations: t.annotations,
      // 界面元数据（MCP Apps）：资源 URI 与可见范围，详情页标出「带界面」「只给界面用」
      ...(t._meta?.ui ? { _meta: { ui: t._meta.ui } } : {}),
    }));
    await c.close();
    const kept = (r.data.enabledTools || []).filter((n: string) => tools.some((t) => t.name === n));
    markMcpHealthy(ctx.workspaceId, r.id);
    return await updateResource(ctx, r.id, r.name, { ...r.data, tools, enabledTools: kept, status: "connected", lastChecked: now() });
  } catch (e) {
    markMcpFailed(ctx.workspaceId, r.id, e instanceof Error ? e.message : String(e));
    await updateResource(ctx, r.id, r.name, { ...r.data, status: "error", lastChecked: now() });
    throw e;
  }
}
