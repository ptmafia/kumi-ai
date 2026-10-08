// 生产模式下的前端静态文件服务（dist/client）。
//   - /assets/ 下是带内容哈希的文件：长缓存 immutable；不存在时回 404（旧页面请求新版本已删掉的分块，
//     前端据此提示刷新），不能回落成 index.html——那会让浏览器把 HTML 当 JS 执行。
//   - 其他路径是 SPA 路由：回落 index.html，不缓存（发布新版本后下一次打开就拿到新入口）。
//   - index.html 按请求的 Accept-Language 写好 <html lang>、标题与描述（日文设计评审 #1）：首屏之前浏览器就知道是哪种语言，
//     日文不会先按中文字体排版；前端启动时 lib/i18n.ts 再按本机记住的选择校正一次（服务端读不到 localStorage）。
//   - 任何读文件错误（构建产物缺失、部署中文件被替换）只影响这一个请求，绝不让进程崩溃。
import { createReadStream, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { COMPRESS_MIN_BYTES, compress, requestEncoding, type Encoding } from "./compress";
import { LOCALE_TAG, msg, parseAcceptLanguage, pickLocale, translate, type Locale } from "../shared/i18n/index.ts";

const TITLE = msg("Kumi · 组建你的 Agent 团队");
const DESCRIPTION = msg("构建 Agent，连接工具和系统集成，管理资产，做评估，发布应用。");
const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 把 index.html 的 lang、<title>、<meta name="description"> 换成这个语言的 */
export function localizeIndexHtml(html: string, locale: Locale): string {
  return html
    .replace(/<html\b[^>]*>/i, `<html lang="${LOCALE_TAG[locale]}">`)
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeAttr(translate(locale, TITLE))}</title>`)
    .replace(/(<meta\s+name="description"\s+content=")[^"]*(")/i, (_m, a: string, b: string) => a + escapeAttr(translate(locale, DESCRIPTION)) + b);
}

export const requestLocale = (req: IncomingMessage): Locale => pickLocale(parseAcceptLanguage(req.headers["accept-language"]));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

function plain(res: ServerResponse, status: number, text = "") {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(text);
}

export function serveStatic(req: IncomingMessage, res: ServerResponse, rootDir: string): void {
  let path: string;
  try {
    path = decodeURIComponent((req.url || "/").split("?")[0]);
  } catch {
    return plain(res, 400);
  }
  const root = resolve(rootDir);
  let file = resolve(root, "." + path);
  if (!file.startsWith(root + "/") && file !== root) return plain(res, 403);
  const asset = path.startsWith("/assets/");
  if (!isFile(file)) {
    if (asset) return plain(res, 404, "Not found");
    file = join(root, "index.html");
    if (!isFile(file)) return plain(res, 503, "Service temporarily unavailable");
  }
  if (file.endsWith("index.html")) return serveIndex(req, res, file);
  const type = TYPES[extname(file)] || "application/octet-stream";
  const enc = COMPRESSIBLE.has(extname(file)) ? requestEncoding(req) : null;
  if (enc) return void serveCompressed(res, file, type, asset, enc);
  const stream = createReadStream(file);
  stream.on("error", () => plain(res, file.endsWith("index.html") ? 503 : 404));
  stream.once("open", () => {
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": asset ? "public, max-age=31536000, immutable" : "no-cache",
      Vary: "Accept-Encoding",
    });
    stream.pipe(res);
  });
  res.on("close", () => stream.destroy());
}

/** 文本类静态资源按 Accept-Encoding 压缩（server/compress.ts，规模化审查 S-80） */
const COMPRESSIBLE = new Set([".js", ".css", ".svg", ".json", ".webmanifest", ".html"]);
/**
 * 压好的内容按「路径 + 修改时间 + 大小 + 编码」缓存：/assets 下是带哈希的构建产物，每个文件只压一次（用最高档）；
 * 其余文件很少、很小。部署替换文件后修改时间变了，自然换新。
 */
const compressed = new Map<string, Promise<Buffer>>();
async function serveCompressed(res: ServerResponse, file: string, type: string, asset: boolean, enc: Encoding): Promise<void> {
  try {
    const st = statSync(file);
    const cacheControl = asset ? "public, max-age=31536000, immutable" : "no-cache";
    if (st.size < COMPRESS_MIN_BYTES) {
      const body = readFileSync(file);
      if (res.headersSent) return void res.destroy();
      res.writeHead(200, { "Content-Type": type, "Cache-Control": cacheControl, Vary: "Accept-Encoding" });
      return void res.end(body);
    }
    const key = `${file}:${st.mtimeMs}:${st.size}:${enc}`;
    let p = compressed.get(key);
    if (!p) {
      p = compress(readFileSync(file), enc, asset ? "max" : "fast");
      compressed.set(key, p);
      p.catch(() => compressed.delete(key));
    }
    const body = await p;
    if (res.headersSent || res.destroyed) return;
    res.writeHead(200, { "Content-Type": type, "Cache-Control": cacheControl, Vary: "Accept-Encoding", "Content-Encoding": enc, "Content-Length": String(body.length) });
    res.end(body);
  } catch {
    plain(res, asset ? 404 : 503, asset ? "Not found" : "Service temporarily unavailable");
  }
}

function serveIndex(req: IncomingMessage, res: ServerResponse, file: string): void {
  let html: string;
  try {
    html = readFileSync(file, "utf8");
  } catch {
    return plain(res, 503, "Service temporarily unavailable");
  }
  if (res.headersSent) return void res.destroy();
  res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-cache", Vary: "Accept-Language" });
  res.end(localizeIndexHtml(html, requestLocale(req)));
}
