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
  return !/^[23][0-9a-f]{3}:/.test(a) || a.startsWith("2001:db8:");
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
  const allow =
    process.env.ALLOW_PRIVATE_INTEGRATIONS === "true" &&
    (process.env.PRIVATE_INTEGRATION_HOSTS || "localhost,127.0.0.1")
      .split(",")
      .map((x) => x.trim())
      .includes(hostname);
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true });
  if (!addresses.length) fail(400, "无法解析服务地址");
  if (!allow && addresses.some((a) => isPrivateAddress(a.address)))
    fail(
      400,
      "该地址属于本地或私有网络；如需连接本地服务，请在 .env 中显式允许该主机",
    );
  return { url: u!, addresses };
}
// DNS resolution is checked once and pinned into the socket lookup. Redirects are never followed.
export async function safeFetch(
  input: string | URL | Request,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const request = input instanceof Request ? input : null;
  const { url, addresses } = await validateUrl(
    request ? request.url : String(input),
  );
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
  if (bytes && bytes.length > 2 * 1024 * 1024) fail(400, "请求正文过大");
  // 默认 60s；沙箱 exec 这类调用方可以按自己的命令超时放宽（上限 15 分钟）
  const timeoutMs = Math.min(Math.max(Number(init.timeoutMs) || 60_000, 1000), 15 * 60_000);
  const signal = AbortSignal.any([
    ...(init.signal ? [init.signal] : request?.signal ? [request.signal] : []),
    AbortSignal.timeout(timeoutMs),
  ]);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: init.method || request?.method || "GET",
        headers: Object.fromEntries(headers.entries()),
        signal,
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
        resolve(
          new Response(
            res.statusCode === 204 || res.statusCode === 304
              ? null
              : (Readable.toWeb(res) as any),
            { status: res.statusCode || 502, headers: responseHeaders },
          ),
        );
      },
    );
    req.once("error", reject);
    if (bytes) req.write(bytes);
    req.end();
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
