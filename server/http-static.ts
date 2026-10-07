// 生产模式下的前端静态文件服务（dist/client）。
//   - /assets/ 下是带内容哈希的文件：长缓存 immutable；不存在时回 404（旧页面请求新版本已删掉的分块，
//     前端据此提示刷新），不能回落成 index.html——那会让浏览器把 HTML 当 JS 执行。
//   - 其他路径是 SPA 路由：回落 index.html，不缓存（发布新版本后下一次打开就拿到新入口）。
//   - 任何读文件错误（构建产物缺失、部署中文件被替换）只影响这一个请求，绝不让进程崩溃。
import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";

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
  const stream = createReadStream(file);
  stream.on("error", () => plain(res, file.endsWith("index.html") ? 503 : 404));
  stream.once("open", () => {
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file)] || "application/octet-stream",
      "Cache-Control": asset ? "public, max-age=31536000, immutable" : "no-cache",
    });
    stream.pipe(res);
  });
  res.on("close", () => stream.destroy());
}
