/**
 * 官方模块的匿名路由（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §9）：集中在这一张分派表里，只认白名单路径。
 * - /api/public/forms/* 由 server/api.ts 在 ensureOrigin（CSRF 检查）之前调用：外站跨域提交不带 Kumi 的 Cookie，也不按 Cookie 认人。
 * - /f/*（以及之后落地页的 /s/*）由 server/index.ts 在交给前端之前调用。
 * 每个处理函数自己回响应头（CORS、CSP、noindex），不读也不发 Cookie。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleEmbedJs, handleFillPage, handleNotFoundPage, handlePreviewPage, handleSubmit } from "../forms/public.ts";

type Route = { methods: string[]; path: RegExp; handle: (req: IncomingMessage, res: ServerResponse, m: RegExpExecArray) => void | Promise<void> };

const PAGE = ["GET", "HEAD"];

// i18n-ignore：下面的正则是固定的地址路径（结构：与语言无关；没命中就交给后面的处理）
const ROUTES: Route[] = [
  { methods: PAGE, path: /^\/f\/embed\.js$/, handle: (req, res) => handleEmbedJs(req, res) },
  { methods: PAGE, path: /^\/f\/p\/([^/]+)\/?$/, handle: (req, res, m) => handlePreviewPage(req, res, m[1]!) },
  { methods: PAGE, path: /^\/f\/([^/]+)\/?$/, handle: (req, res, m) => handleFillPage(req, res, m[1]!) },
  // /f/ 下别的地址都不是 Kumi 应用的页面
  { methods: PAGE, path: /^\/f\//, handle: (req, res) => handleNotFoundPage(req, res) },
  { methods: ["POST", "OPTIONS"], path: /^\/api\/public\/forms\/([^/]+)\/responses$/, handle: (req, res, m) => handleSubmit(req, res, m[1]!) },
];

/** 是官方模块的匿名路由就处理并返回 true；否则 false（交给后面的处理） */
export async function handlePublicModules(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const method = req.method || "GET";
  for (const r of ROUTES) {
    const m = r.path.exec(url.pathname);
    if (!m || !r.methods.includes(method)) continue;
    await r.handle(req, res, m);
    return true;
  }
  return false;
}
