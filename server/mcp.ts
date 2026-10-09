import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { ElicitRequestSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { safeFetch, safeHeaders, validateUrl } from "./network";
import { resourceSecret, resource, type Context, fail } from "./store";
import { oauthProviderFor, publicBaseUrl } from "./oauth";

// MCP 传输的出站 fetch：流式模式（只限连接与空闲、没有总时限）。SSE / streamable-HTTP 的 GET 长连接
// 与带进度的 POST 响应流都是长寿命的，套 safeFetch 默认的 60s 总时限会被定时掐断。
// 空闲上限默认 5 分钟（MCP_IDLE_TIMEOUT_MS），连接断了由下面的重连逻辑兜住。
function mcpFetch(url: any, init?: any) {
  const idle = Number(process.env.MCP_IDLE_TIMEOUT_MS);
  return safeFetch(url, { ...init, idleTimeoutMs: Number.isFinite(idle) && idle > 0 ? idle : 5 * 60_000 });
}

/** 外部 MCP 服务在工具调用中要信息（elicitation/create）时由谁回答：返回 MCP 的 ElicitResult */
export type ElicitHandler = (params: { mode?: string; message?: string; requestedSchema?: unknown; [k: string]: unknown }) => Promise<{ action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }>;
export type McpConnectOptions = { onElicit?: ElicitHandler };

/** 建一个已完成握手的 MCP 客户端（每次重连都重新读资源与密钥）。 */
async function openClient(ctx: Context, rid: string, signal?: AbortSignal, opts: McpConnectOptions = {}) {
  const r = await resource(ctx, rid, "mcp");
  await validateUrl(r.data.url);
  const headers = safeHeaders(r.data.headers || {});
  const mode = r.data.auth || "bearer";
  // OAuth connections let the SDK attach and refresh the token itself.
  const authProvider =
    mode === "oauth"
      ? await oauthProviderFor(
          ctx,
          rid,
          publicBaseUrl(),
        )
      : undefined;
  if (mode === "bearer") {
    const key = await resourceSecret(ctx, rid);
    if (key) headers.Authorization = `Bearer ${key}`;
  }
  // 开了「在会话里显示它的界面」（交互卡片 §5.7）：声明 MCP Apps 扩展与 elicitation（表单模式）
  const ui = r.data.uiEnabled === true;
  const client = new Client(
    { name: "kumi-local", version: "1.0.0" },
    { capabilities: ui ? ({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } }, elicitation: { form: {} } } as never) : {} },
  );
  if (ui) client.setRequestHandler(ElicitRequestSchema, async (req) => (opts.onElicit ? ((await opts.onElicit(req.params as never)) as never) : ({ action: "decline" } as never)));
  const transport =
    r.data.transport === "sse"
      ? new SSEClientTransport(new URL(r.data.url), {
          requestInit: { headers },
          ...(authProvider ? { authProvider } : {}),
          fetch: mcpFetch as typeof fetch,
          eventSourceInit: {
            fetch: ((url: any, init: any) =>
              mcpFetch(url, {
                ...init,
                headers: {
                  ...Object.fromEntries(new Headers(init?.headers)),
                  ...headers,
                },
              })) as any,
          },
        })
      : new StreamableHTTPClientTransport(new URL(r.data.url), {
          requestInit: { headers },
          fetch: mcpFetch as typeof fetch,
          ...(authProvider ? { authProvider } : {}),
        });
  const abort = () => void client.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    await client.connect(transport, { timeout: 15_000 });
    return client;
  } catch (e) {
    await client.close().catch(() => {});
    throw e;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);
/** 请求肯定没到服务端（没连上 / 本地已知断开）：重连后重发是安全的。 */
function notSent(e: unknown): boolean {
  for (let x: any = e, i = 0; x && i < 5; x = x.cause, i++) {
    if (x.message === "Not connected" || NOT_SENT_CODES.has(x.code)) return true;
  }
  return false;
}
/** 传输层错误（连接断开 / 网络失败）而不是服务端返回的 JSON-RPC 错误或请求超时。 */
function transportError(e: unknown): boolean {
  if (e instanceof McpError) return e.code === ErrorCode.ConnectionClosed;
  return e instanceof Error && !(e as any).status;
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
  // 连接已知断开（onclose 或上一次调用遇到传输错误）：下一次调用前先重连
  let broken = false;
  const watch = (c: Client) => {
    c.onclose = () => {
      if (c === client) broken = true;
    };
  };
  watch(client);
  let closed = false;
  const abort = () => void client.close();
  signal?.addEventListener("abort", abort, { once: true });
  // 单飞重连（终审 M15）：并行的几个调用同时发现断开时只重连一次；发现时客户端已经被别人换掉了就直接用新的，
  // 不再把别人刚建好的连接又关掉
  let reconnecting: Promise<void> | undefined;
  const reconnect = (callSignal?: AbortSignal, seen: Client = client): Promise<void> => {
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
    let tools: any[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const listed = await client.listTools(cursor ? { cursor } : undefined, {
        timeout: 15_000,
        signal,
      });
      tools.push(...listed.tools);
      cursor = listed.nextCursor;
      if (!cursor) break;
    }
    if (tools.length > 200 || cursor)
      fail(400, "MCP 工具数量过多，请通过服务端限制到 200 个以内");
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
       *   - 调用中遇到传输错误 → 请求没送达（连不上）或工具声明幂等时重连后重发一次；
       *     否则请求可能已经到了服务端，不重发（避免重复执行），只标记断开，下一次调用前重连。
       */
      async callTool(
        params: { name: string; arguments?: Record<string, unknown> },
        opts: { signal?: AbortSignal; timeout?: number },
        retry: { idempotent?: boolean } = {},
      ): Promise<any> {
        if (broken) await reconnect(opts.signal);
        const used = client;
        try {
          return await used.callTool(params, undefined, opts);
        } catch (e) {
          if (opts.signal?.aborted || closed || !transportError(e)) throw e;
          if (client === used) broken = true;
          if (!notSent(e) && !retry.idempotent) throw e;
          await reconnect(opts.signal, used);
          return await client.callTool(params, undefined, opts);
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
