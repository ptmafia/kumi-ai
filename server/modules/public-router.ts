/**
 * 官方模块的匿名路由（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §9）：集中在这一张分派表里，只认白名单路径。
 * - /api/public/forms/* 由 server/api.ts 在 ensureOrigin（CSRF 检查）之前调用：外站跨域提交不带 Kumi 的 Cookie，也不按 Cookie 认人。
 * - /api/public/landing-pages/*（落地页数据信标）同样在 ensureOrigin 之前由 server/api.ts 调用。
 * - /f/*（表单页）、/s/*（Kumi 托管的落地页）与 /o/*（站内触达弹窗里的图片）由 server/index.ts 在交给前端之前调用。
 * 每个处理函数自己回响应头（CORS、CSP、noindex），不读也不发 Cookie。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleEmbedJs, handleFillPage, handleFormImage, handleNotFoundPage, handlePreviewPage, handleSubmit } from "../forms/public.ts";

const hosting = () => import("../landing-pages/hosting.ts");

type Route = { methods: string[]; path: RegExp; handle: (req: IncomingMessage, res: ServerResponse, m: RegExpExecArray) => void | Promise<void> };

const PAGE = ["GET", "HEAD"];

// i18n-ignore：下面的正则是固定的地址路径（结构：与语言无关；没命中就交给后面的处理）
const ROUTES: Route[] = [
  { methods: PAGE, path: /^\/f\/embed\.js$/, handle: (req, res) => handleEmbedJs(req, res) },
  { methods: PAGE, path: /^\/f\/p\/([^/]+)\/?$/, handle: (req, res, m) => handlePreviewPage(req, res, m[1]!) },
  // 表单里用到的资产库图片（server/forms/public.ts handleFormImage）
  { methods: PAGE, path: /^\/f\/p\/([^/]+)\/img\/([^/]+)$/, handle: (req, res, m) => handleFormImage(req, res, { token: m[1]! }, m[2]!) },
  { methods: PAGE, path: /^\/f\/([^/]+)\/img\/([^/]+)$/, handle: (req, res, m) => handleFormImage(req, res, { code: m[1]! }, m[2]!) },
  { methods: PAGE, path: /^\/f\/([^/]+)\/?$/, handle: (req, res, m) => handleFillPage(req, res, m[1]!) },
  // /f/ 下别的地址都不是 Kumi 应用的页面
  { methods: PAGE, path: /^\/f\//, handle: (req, res) => handleNotFoundPage(req, res) },
  { methods: ["POST", "OPTIONS"], path: /^\/api\/public\/forms\/([^/]+)\/responses$/, handle: (req, res, m) => handleSubmit(req, res, m[1]!) },
  // Kumi 托管的落地页（server/landing-pages/hosting.ts）：默认要被收录，不发 noindex（SEO 设置里关了收录的除外）
  { methods: PAGE, path: /^\/s\/([a-z0-9-]+)$/, handle: async (req, res, m) => (await hosting()).handleHostedRedirect(req, res, m[1]!) },
  { methods: PAGE, path: /^\/s\/([a-z0-9-]+)\/(?:index\.html)?$/, handle: async (req, res, m) => (await hosting()).handleHostedPage(req, res, m[1]!) },
  { methods: PAGE, path: /^\/s\/([a-z0-9-]+)\/img\/([^/]+)$/, handle: async (req, res, m) => (await hosting()).handleHostedImage(req, res, m[1]!, m[2]!) },
  // 发布时子集化的字体（server/fonts/publish.ts）
  { methods: PAGE, path: /^\/s\/([a-z0-9-]+)\/fonts\/([^/]+)$/, handle: async (req, res, m) => (await hosting()).handleHostedFont(req, res, m[1]!, m[2]!) },
  // 网站图标两档（版本里生成的 32 / 180 PNG）
  { methods: PAGE, path: /^\/s\/([a-z0-9-]+)\/(favicon-32\.png|apple-touch-icon\.png)$/, handle: async (req, res, m) => (await hosting()).handleHostedIcon(req, res, m[1]!, m[2]!) },
  { methods: PAGE, path: /^\/s\//, handle: async (req, res) => (await hosting()).handleHostedNotFound(req, res) },
  // 站内触达弹窗里的图片（访客在客户站上看到的弹窗从这里读图，server/onsite/creative.ts handleOnsiteImage）
  { methods: PAGE, path: /^\/o\/([A-Za-z0-9_-]{1,80})\/img\/([^/]+)$/, handle: async (req, res, m) => (await import("../onsite/creative.ts")).handleOnsiteImage(req, res, m[1]!, m[2]!) },
  // 落地页数据信标（server/landing-pages/beacon.ts）
  { methods: ["POST", "OPTIONS"], path: /^\/api\/public\/landing-pages\/([^/]+)\/events$/, handle: async (req, res, m) => (await import("../landing-pages/beacon.ts")).handleBeacon(req, res, m[1]!) },
];

/** 是不是公开端的路径（不看方法）：按角色部署时只有 public 角色的节点处理（server/index.ts） */
export function isPublicModulePath(pathname: string): boolean {
  return ROUTES.some((r) => r.path.test(pathname));
}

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
