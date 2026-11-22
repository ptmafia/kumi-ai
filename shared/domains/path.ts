// 落地页在客户域名下的路径（设计 docs/superpowers/specs/2026-11-22-domains.md §1.2、§3.3、§3.6）：前后端共用的纯函数。
// 规范化与校验规则同 Ptengine（补开头的 /、合并重复的 /、去掉结尾的 /，根路径就是 /；/^\/[a-zA-Z0-9\-_/]*$/），
// 另外保留首段 __kumi（分发 Worker 的签名通道，自定义域名上一律 404）与 .well-known。

export type PathError = "invalid" | "reserved" | "too_long";

/** 路径最长（landing_pages.path 列宽） */
export const PATH_MAX = 255;
/** 保留的首段：不能用作页面路径 */
export const RESERVED_FIRST_SEGMENTS: readonly string[] = ["__kumi", ".well-known"];
// i18n-ignore：结构 · 与 Ptengine 落地页路径同一条校验正则
const PATH_RE = /^\/[a-zA-Z0-9\-_/]*$/;

/** 规范化：去空白、补开头的 /、合并重复的 /、去掉结尾的 /；空输入就是根路径 / */
export function normalizePath(input: string): string {
  const s = `/${String(input ?? "").trim()}`.replace(/\/{2,}/g, "/");
  return s.length > 1 ? s.replace(/\/+$/, "") || "/" : "/";
}

/** 校验规范化之后的路径；合法返回 null */
export function validatePath(path: string): PathError | null {
  const first = path.split("/")[1] ?? "";
  if (RESERVED_FIRST_SEGMENTS.includes(first.toLowerCase())) return "reserved";
  if (path.length > PATH_MAX) return "too_long";
  if (!PATH_RE.test(path)) return "invalid";
  return null;
}

/**
 * 客户域名对外的协议与端口（服务端 platformDomainsConfig().edge，GET /api/domains 的 edge）：生产恒为 https、默认端口；
 * 本地云（客户域名用 *.localhost）由本地边缘提供页面，协议与端口跟应用发布地址模板（例 http + 8788）。
 */
export type DomainEdge = { protocol: "https:" | "http:"; port: string };
export const HTTPS_EDGE: DomainEdge = { protocol: "https:", port: "" };

/** 应用发布地址模板（CF_PUBLISH_URL_TEMPLATE，含 {name}）用的协议与端口；解析不了时 https */
export function edgeFromTemplate(urlTemplate: string): DomainEdge {
  try {
    const u = new URL(urlTemplate.replace(/\{[^}]*\}/g, "x"));
    return { protocol: u.protocol === "http:" ? "http:" : "https:", port: u.port };
  } catch {
    return HTTPS_EDGE;
  }
}

/** 客户域名的源（协议 + 主机 + 非默认端口）：表单允许来源、页面地址共用 */
export function domainOrigin(host: string, edge: DomainEdge): string {
  return `${edge.protocol}//${host}${edge.port ? `:${edge.port}` : ""}`;
}

/** 页面的完整地址：<源><path>/，根路径是 <源>/（结尾的斜杠让页面里相对路径的图片、字体能加载，同 /s/:slug） */
export function fullUrl(host: string, path: string, edge: DomainEdge): string {
  const p = normalizePath(path);
  return `${domainOrigin(host, edge)}${p === "/" ? "/" : `${p}/`}`;
}
