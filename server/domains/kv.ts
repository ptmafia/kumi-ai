// 客户自定义域名的路径表 KV（设计 docs/superpowers/specs/2026-11-22-domains.md §3.6）：一个主机一个键 host:<host>，
// 值是 JSON { v: routesRev, ws, routes: { "/": "lp-…" }, notFound }，分发 Worker 每次请求读一次（绑定 DOMAINS）。
// 库是唯一数据源，这里只负责读写（整份值由 Task 4 的 syncDomainRoutes 按库推导）。
//
// 请求形状照官方 Workers KV 文档（developers.cloudflare.com/api/resources/kv/subresources/namespaces/subresources/values/）：
//   PUT    /accounts/{account}/storage/kv/namespaces/{ns}/values/{key}   请求体就是值（application/octet-stream）
//   GET    同上                                                         回原文（不是 JSON 信封），没有这个键 404
//   DELETE 同上
// 键名要 URL 编码（host:… 里的冒号）。刚写完 Kumi 自查直接读源（这里的 readRoutes），不走边缘缓存。
import { cfRequest, envelope, requireDomainsCf, CfDomainError, type DomainsCf } from "./cloudflare.ts";

export const routesKey = (host: string) => `host:${host}`;

const valuePath = (cfg: DomainsCf, host: string) =>
  `/accounts/${encodeURIComponent(cfg.publish.accountId)}/storage/kv/namespaces/${encodeURIComponent(cfg.kvNamespaceId)}/values/${encodeURIComponent(routesKey(host))}`;

export async function putRoutes(host: string, value: unknown, cfg: DomainsCf = requireDomainsCf()): Promise<void> {
  const path = valuePath(cfg, host);
  envelope(await cfRequest(cfg, "PUT", path, { text: JSON.stringify(value), contentType: "application/octet-stream" }), "PUT", path);
}

/** 删掉这个主机的路径表（主机名释放、域名删除时）；本来就没有也算成功 */
export async function deleteRoutes(host: string, cfg: DomainsCf = requireDomainsCf()): Promise<void> {
  const path = valuePath(cfg, host);
  const res = await cfRequest(cfg, "DELETE", path);
  if (res.status === 404) return;
  envelope(res, "DELETE", path);
}

/** 读源：没有这个键返回 null；值不是 JSON 视为坏值，报错（对账会按库重写） */
export async function readRoutes<T = unknown>(host: string, cfg: DomainsCf = requireDomainsCf()): Promise<T | null> {
  const path = valuePath(cfg, host);
  const res = await cfRequest(cfg, "GET", path);
  if (res.status === 404) return null;
  if (res.status >= 300) envelope(res, "GET", path);
  try {
    return JSON.parse(res.text) as T;
  } catch {
    throw new CfDomainError("CF_ERROR", `路径表 ${routesKey(host)} 的值不是 JSON`);
  }
}
