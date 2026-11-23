import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { fail } from "./store";

export function isPrivateAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const a = address.toLowerCase();
  // 只放行全球单播（2000::/3）；其中文档段 2001:db8::/32、6to4（2002::/16，可经中继内嵌任意 IPv4）、Teredo（2001:0::/32，同样内嵌 IPv4）一律拒绝
  return !/^[23][0-9a-f]{3}:/.test(a) || a.startsWith("2001:db8:") || a.startsWith("2002:") || /^2001:(0{1,4})?:/.test(a);
}
// DNS 解析没有自带超时：解析器卡住时整条调用会一直挂着，这里给一个上限（默认 10s）
let dnsLookup: (hostname: string) => Promise<{ address: string; family: number }[]> = (hostname) =>
  lookup(hostname, { all: true });
export function _setDnsLookupForTests(f: typeof dnsLookup | undefined) {
  dnsLookup = f ?? ((hostname) => lookup(hostname, { all: true }));
}
// 测试把平台官方地址（googleads.googleapis.com、xxx.myshopify.com…）改发到本机的假服务：业务代码照常用官方地址，只有出站这一层换地址
let rewriteForTests: ((url: string) => string) | undefined;
export function _setUrlRewriteForTests(f: ((url: string) => string) | undefined) {
  rewriteForTests = f;
}
function envMs(name: string, fallback: number) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
async function lookupWithTimeout(hostname: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      dnsLookup(hostname),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("dns timeout")),
          envMs("DNS_LOOKUP_TIMEOUT_MS", 10_000),
        );
      }),
    ]).catch((e) => {
      if (e instanceof Error && e.message === "dns timeout")
        fail(504, "解析服务地址超时，请稍后重试");
      // 域名不存在（多半是地址填错了）：说清是地址的问题，而不是 500「服务出错了」
      if ((e as NodeJS.ErrnoException)?.code === "ENOTFOUND" || (e as NodeJS.ErrnoException)?.code === "ENODATA") fail(400, "无法解析服务地址");
      throw e;
    });
  } finally {
    clearTimeout(timer);
  }
}
/** 运维在 .env 里显式放行的本地 / 私网主机（ALLOW_PRIVATE_INTEGRATIONS + PRIVATE_INTEGRATION_HOSTS） */
export function privateHostAllowed(hostname: string): boolean {
  return (
    process.env.ALLOW_PRIVATE_INTEGRATIONS === "true" &&
    (process.env.PRIVATE_INTEGRATION_HOSTS || "localhost,127.0.0.1")
      .split(",")
      .map((x) => x.trim())
      .includes(hostname.replace(/^\[|\]$/g, ""))
  );
}
export async function validateUrl(value: string) {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    fail(400, "请输入有效的 HTTP(S) URL");
  }
  if (!["http:", "https:"].includes(u!.protocol) || u!.username || u!.password)
    fail(400, "只支持不含用户名和密码的 HTTP(S) URL");
  const hostname = u!.hostname.replace(/^\[|\]$/g, "");
  const allow = privateHostAllowed(hostname);
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookupWithTimeout(hostname);
  if (!addresses.length) fail(400, "无法解析服务地址");
  if (!allow && addresses.some((a) => isPrivateAddress(a.address)))
    fail(
      400,
      "这个地址在本地或内网，不能直接访问。如需连接，请联系平台管理员放行。",
      undefined,
      { code: "private_address" },
    );
  return { url: u!, addresses };
}
export type SafeFetchInit = RequestInit & {
  /** 非流式：整次请求（含响应体）的总时限；流式：连接到收到响应头的时限。默认 60s。 */
  timeoutMs?: number;
  /** 设置即进入流式模式：没有总时限，响应体相邻两块数据之间最长空闲这么久（每收到一块重新计时）。 */
  idleTimeoutMs?: number;
  /** 请求正文上限，默认 2MB（LLM 长上下文按调用放宽）。 */
  maxBodyBytes?: number;
  /** 连接池（默认 Node 全局的，空闲 5 秒就关）：要延迟敏感、调用稀疏的出站（意图判断）传自己的长连接池 */
  agent?: http.Agent;
};
// DNS resolution is checked once and pinned into the socket lookup. Redirects are never followed.
export async function safeFetch(
  input: string | URL | Request,
  init: SafeFetchInit = {},
): Promise<Response> {
  const request = input instanceof Request ? input : null;
  const raw = request ? request.url : String(input);
  const { url, addresses } = await validateUrl(rewriteForTests ? rewriteForTests(raw) : raw);
  const headers = new Headers(init.headers || request?.headers);
  for (const name of [
    "host",
    "connection",
    "transfer-encoding",
    "content-length",
  ])
    headers.delete(name);
  const body =
    init.body ??
    (request && request.method !== "GET" && request.method !== "HEAD"
      ? await request.arrayBuffer()
      : undefined);
  let bytes: Buffer | undefined;
  if (body != null) {
    if (typeof body === "string") bytes = Buffer.from(body);
    else if (body instanceof URLSearchParams)
      // OAuth token and registration requests are form-encoded.
      bytes = Buffer.from(body.toString());
    else if (body instanceof ArrayBuffer) bytes = Buffer.from(body);
    else if (ArrayBuffer.isView(body))
      bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    else fail(400, "不支持的请求正文");
  }
  if (bytes && bytes.length > (init.maxBodyBytes ?? 2 * 1024 * 1024)) fail(400, "请求正文过大");
  // 默认 60s；沙箱 exec 这类调用方可以按自己的命令超时放宽（上限 20 分钟，盖住命令超时上限 + 余量）
  const timeoutMs = Math.min(Math.max(Number(init.timeoutMs) || 60_000, 1000), 20 * 60_000);
  // 流式模式（LLM 生成、MCP 长连接）：不设总时限，只限制"到响应头"与"相邻两块之间的空闲"；
  // 否则任何超过 timeoutMs 的生成都会被拦腰截断再重试。
  const idleMs = Number(init.idleTimeoutMs) > 0 ? Number(init.idleTimeoutMs) : 0;
  const deadline = new AbortController();
  const callerSignal = init.signal ?? request?.signal ?? undefined;
  const connectTimer = setTimeout(
    () => deadline.abort(new DOMException(`请求超过 ${timeoutMs}ms 未完成`, "TimeoutError")),
    timeoutMs,
  );
  connectTimer.unref?.();
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: init.method || request?.method || "GET",
        headers: Object.fromEntries(headers.entries()),
        signal,
        // 连接池只在协议对得上时用（https 的池给不了 http 地址，例如本地假服务）
        ...(init.agent && (init.agent instanceof https.Agent) === (url.protocol === "https:") ? { agent: init.agent } : {}),
        lookup: ((_h: any, opts: any, cb: any) => {
          if (typeof opts === "function") {
            cb = opts;
            opts = {};
          }
          const selected = opts?.family
            ? addresses.filter((x) => x.family === opts.family)
            : addresses;
          if (!selected.length) return cb(new Error("No compatible address"));
          if (opts?.all) cb(null, selected);
          else cb(null, selected[0].address, selected[0].family);
        }) as any,
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers))
          if (v) responseHeaders.set(k, Array.isArray(v) ? v.join(", ") : v);
        const noBody = res.statusCode === 204 || res.statusCode === 304;
        // 流式模式下连接时限到响应头为止；非流式保持原来的"整次请求总时限"
        if (idleMs || noBody) clearTimeout(connectTimer);
        const body = noBody
          ? null
          : idleMs
            ? idleGuard(Readable.toWeb(res) as any, idleMs, (e) => deadline.abort(e))
            : (Readable.toWeb(res) as any);
        resolve(new Response(body, { status: res.statusCode || 502, headers: responseHeaders }));
      },
    );
    req.once("error", (e) => {
      clearTimeout(connectTimer);
      reject(e);
    });
    if (bytes) req.write(bytes);
    req.end();
  });
}
/** 响应体空闲守卫：每次向上游要下一块时开始计时，idleMs 内没等到就中止整条连接。 */
function idleGuard(
  body: ReadableStream<Uint8Array>,
  idleMs: number,
  abort: (reason: unknown) => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const read = reader.read();
      // 超时后上游的 read 也会随连接销毁而 reject，这里吞掉，避免成为未处理的 rejection
      read.catch(() => {});
      try {
        const { done, value } = await Promise.race([
          read,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const e = new DOMException(`响应流超过 ${idleMs}ms 没有新数据`, "TimeoutError");
              abort(e);
              reject(e);
            }, idleMs);
          }),
        ]);
        if (done) controller.close();
        else controller.enqueue(value);
      } finally {
        clearTimeout(timer);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
/** LLM 调用专用出口：流式模式（无总时限 + 空闲时限）、正文上限 32MB（长对话上下文）。 */
export function llmFetch(input: string | URL | Request, init: SafeFetchInit = {}) {
  return safeFetch(input, {
    ...init,
    timeoutMs: envMs("LLM_CONNECT_TIMEOUT_MS", 60_000),
    idleTimeoutMs: envMs("LLM_IDLE_TIMEOUT_MS", 120_000),
    maxBodyBytes: 32 * 1024 * 1024,
  });
}
export async function readLimited(response: Response, max = 256_000) {
  if (!response.body) return "";
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw new Error("服务返回内容超过大小限制");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}
export function safeHeaders(headers: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (
      !/^[a-zA-Z0-9-]+$/.test(k) ||
      /[\r\n]/.test(v) ||
      [
        "host",
        "cookie",
        "connection",
        "content-length",
        "transfer-encoding",
      ].includes(k.toLowerCase())
    )
      fail(400, "请求头包含不允许的字段");
    out[k] = v;
  }
  return out;
}
