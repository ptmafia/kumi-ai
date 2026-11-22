// 边缘路由 KV（设计 docs/superpowers/specs/2026-11-22-domains.md §3.6；第 1 期整改 A1）：分发 Worker 绑定 DOMAINS 读它。
// 键按前缀分类，对账用同一个枚举函数 listKeys(prefix)：
//   host:<host>     这个主机的路径表（值格式见 server/domains/routes.ts RoutesValue），metadata { v: routesRev, h: 值的哈希 }
//   alias:<slug>    应用发布地址 lp-<slug> → { script: 落地页脚本 }，metadata { h }（server/landing-pages/edge.ts）
//   script:<脚本>   落地页在客户域名上时 → { to: 客户地址规范根 }（应用发布地址 301 过去），metadata { h }
// 库是唯一数据源，这里只负责读写与枚举（整份值由 syncDomainRoutes 按库推导）。
//
// 请求形状照官方 Workers KV 文档（developers.cloudflare.com/api/resources/kv/subresources/namespaces/）：
//   PUT    /accounts/{account}/storage/kv/namespaces/{ns}/values/{key}   multipart：value（值原文）+ metadata（JSON，≤ 1024 字节）
//   GET    同上                                                         回原文（不是 JSON 信封），没有这个键 404
//   DELETE 同上
//   GET    /accounts/{account}/storage/kv/namespaces/{ns}/keys?prefix=&limit=1000[&cursor=]   键名 + metadata，按 result_info.cursor 翻页
//   GET    /accounts/{account}/storage/kv/namespaces/{ns}/metadata/{key}  一个键的 metadata（没有这个键 404；写时没带为 null）
// 键名要 URL 编码（host:… 里的冒号）。刚写完 Kumi 自查直接读源（readRoutes），不走边缘缓存。
import { cfRequest, envelope, CfDomainError } from "./cloudflare.ts";
import { platformEdgeKv } from "../engine/cloudflare-platform.ts";

/** 读写 KV 只要账号、令牌与命名空间（不要求配了客户域名的 SaaS 区） */
export type EdgeKvCf = { kvNamespaceId: string; publish: { accountId: string; apiToken: string } };
type DomainsCf = EdgeKvCf;

/** 平台的边缘路由 KV；没配齐时调用即是程序错误（落地页在没配时不走边缘） */
export function requireEdgeKv(): EdgeKvCf {
  const cfg = platformEdgeKv();
  if (!cfg) throw new CfDomainError("CF_ERROR", "边缘路由 KV 没有配置（应用发布 + CF_DOMAINS_KV_NAMESPACE_ID）");
  return cfg;
}

export const HOST_PREFIX = "host:";
export const ALIAS_PREFIX = "alias:";
export const SCRIPT_PREFIX = "script:";
export const routesKey = (host: string) => `${HOST_PREFIX}${host}`;

const nsPath = (cfg: DomainsCf) => `/accounts/${encodeURIComponent(cfg.publish.accountId)}/storage/kv/namespaces/${encodeURIComponent(cfg.kvNamespaceId)}`;
const valuePath = (cfg: DomainsCf, key: string) => `${nsPath(cfg)}/values/${encodeURIComponent(key)}`;

/** 写一个键：值存 JSON 原文，metadata 随键存（listKeys 时一起返回，对账不用逐个读值） */
export async function putKey(key: string, value: unknown, metadata: Record<string, unknown>, cfg: DomainsCf = requireEdgeKv()): Promise<void> {
  const path = valuePath(cfg, key);
  const form = new FormData();
  form.append("value", JSON.stringify(value));
  form.append("metadata", JSON.stringify(metadata));
  envelope(await cfRequest(cfg, "PUT", path, { form }), "PUT", path);
}

/** 删一个键；本来就没有也算成功 */
export async function deleteKey(key: string, cfg: DomainsCf = requireEdgeKv()): Promise<void> {
  const path = valuePath(cfg, key);
  const res = await cfRequest(cfg, "DELETE", path);
  if (res.status === 404) return;
  envelope(res, "DELETE", path);
}

export type KvKey = { name: string; metadata: Record<string, unknown> | null };

/** 按前缀枚举全部键（每页 1000，按 cursor 翻页），带写入时的 metadata */
export async function listKeys(prefix: string, cfg: DomainsCf = requireEdgeKv()): Promise<KvKey[]> {
  const out: KvKey[] = [];
  let cursor = "";
  for (;;) {
    const path = `${nsPath(cfg)}/keys?prefix=${encodeURIComponent(prefix)}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const data = envelope(await cfRequest(cfg, "GET", path), "GET", path);
    for (const k of Array.isArray(data.result) ? data.result : []) {
      if (typeof k?.name !== "string") continue;
      out.push({ name: k.name, metadata: k.metadata && typeof k.metadata === "object" ? (k.metadata as Record<string, unknown>) : null });
    }
    cursor = String(data.result_info?.cursor ?? "");
    if (!cursor) return out;
  }
}

/** 读一个键的 metadata（读源，对账在锁里复核用）：没有这个键返回 undefined，写时没带返回 null */
export async function readKeyMeta(key: string, cfg: DomainsCf = requireEdgeKv()): Promise<Record<string, unknown> | null | undefined> {
  const path = `${nsPath(cfg)}/metadata/${encodeURIComponent(key)}`;
  const res = await cfRequest(cfg, "GET", path);
  if (res.status === 404) return undefined;
  const r = envelope(res, "GET", path).result;
  return r && typeof r === "object" ? (r as Record<string, unknown>) : null;
}

/** 写这个主机的路径表（metadata 带版本与值哈希） */
export const putRoutes = (host: string, value: unknown, metadata: { v: number; h: string }, cfg: DomainsCf = requireEdgeKv()) => putKey(routesKey(host), value, metadata, cfg);

/** 删掉这个主机的路径表（主机名释放、域名删除时）；本来就没有也算成功 */
export const deleteRoutes = (host: string, cfg: DomainsCf = requireEdgeKv()) => deleteKey(routesKey(host), cfg);

/** readRoutes 读到的值不是 JSON（坏值） */
export const KV_BAD_VALUE: unique symbol = Symbol("KV_BAD_VALUE");

/** 读源（自查用，不走边缘缓存）：没有这个键返回 null；值不是 JSON 返回 KV_BAD_VALUE（不抛） */
export async function readRoutes<T = unknown>(host: string, cfg: DomainsCf = requireEdgeKv()): Promise<T | null | typeof KV_BAD_VALUE> {
  const path = valuePath(cfg, routesKey(host));
  const res = await cfRequest(cfg, "GET", path);
  if (res.status === 404) return null;
  if (res.status >= 300) envelope(res, "GET", path);
  try {
    return JSON.parse(res.text) as T;
  } catch {
    console.warn(`[domains] 路径表 ${routesKey(host)} 的值不是 JSON`);
    return KV_BAD_VALUE;
  }
}
