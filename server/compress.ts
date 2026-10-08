// 传输压缩（规模化审查 S-80）：JSON 接口与静态资源按 Accept-Encoding 选 br（优先）或 gzip，小于 1KB 的不压。
// SSE（text/event-stream）不经过这里：压缩会把事件攒在缓冲里，前端收不到实时进度（server/api.ts streamRunEvents 直接写）。
// 部署在会压缩的反向代理后面也没关系：已经带 Content-Encoding 的响应代理不会再压一遍。
import { brotliCompress, constants, gzip } from "node:zlib";
import type { IncomingMessage } from "node:http";

export const COMPRESS_MIN_BYTES = 1024;
export type Encoding = "br" | "gzip";

/** 按 Accept-Encoding 选编码：br 优先、其次 gzip；q=0 表示明确不要 */
export function pickEncoding(accept: string | string[] | undefined): Encoding | null {
  const header = Array.isArray(accept) ? accept.join(",") : (accept ?? "");
  const ok = new Map<string, number>();
  for (const part of header.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    ok.set(name, q ? Number(q.slice(2)) : 1);
  }
  const allowed = (e: string) => (ok.get(e) ?? ok.get("*") ?? 0) > 0;
  return allowed("br") ? "br" : allowed("gzip") ? "gzip" : null;
}

export const requestEncoding = (req: IncomingMessage | undefined) => pickEncoding(req?.headers["accept-encoding"]);

/**
 * 压缩一段内容（在线程池里做，不阻塞事件循环）。level：接口响应要快（br 4 / gzip 6），
 * 带哈希的静态资源只压一次就缓存（br 9 / gzip 9）。
 */
export function compress(body: Buffer, enc: Encoding, level: "fast" | "max" = "fast"): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (e: Error | null, out: Buffer) => (e ? reject(e) : resolve(out));
    if (enc === "br")
      brotliCompress(body, { params: { [constants.BROTLI_PARAM_QUALITY]: level === "max" ? 9 : 4, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }, done);
    else gzip(body, { level: level === "max" ? 9 : 6 }, done);
  });
}
