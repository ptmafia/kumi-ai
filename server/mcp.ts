import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { safeFetch, safeHeaders, validateUrl } from "./network";
import { resourceSecret, resource, type Context, fail } from "./store";
import { oauthProviderFor } from "./oauth";

export async function connectMcp(
  ctx: Context,
  rid: string,
  signal?: AbortSignal,
) {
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
          `http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || 3008}`,
        )
      : undefined;
  if (mode === "bearer") {
    const key = await resourceSecret(ctx, rid);
    if (key) headers.Authorization = `Bearer ${key}`;
  }
  const client = new Client(
    { name: "pi-studio-local", version: "1.0.0" },
    { capabilities: {} },
  );
  const transport =
    r.data.transport === "sse"
      ? new SSEClientTransport(new URL(r.data.url), {
          requestInit: { headers },
          ...(authProvider ? { authProvider } : {}),
          fetch: safeFetch as typeof fetch,
          eventSourceInit: {
            fetch: ((url: any, init: any) =>
              safeFetch(url, {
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
          fetch: safeFetch as typeof fetch,
          ...(authProvider ? { authProvider } : {}),
        });
  const abort = () => void client.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await client.connect(transport, { timeout: 15_000 });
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
    return {
      client,
      tools,
      close: async () => {
        signal?.removeEventListener("abort", abort);
        await client.close();
      },
    };
  } catch (e) {
    signal?.removeEventListener("abort", abort);
    await client.close().catch(() => {});
    throw e;
  }
}
