// 客户自定义域名的 Cloudflare for SaaS 适配（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3、§3.4、§3.9）。
//
// 请求形状照官方文档（developers.cloudflare.com/api/resources/custom_hostnames/）：
//   POST   /zones/{zone}/custom_hostnames            {hostname, ssl:{method:"http", type:"dv", settings:{min_tls_version:"1.2"}}}
//   GET    /zones/{zone}/custom_hostnames?hostname=  （按名过滤不是精确匹配，翻页后精确比对）
//   GET    /zones/{zone}/custom_hostnames/{id}
//   PATCH  /zones/{zone}/custom_hostnames/{id}       {ssl:{…同上}}：触发重新验证 / 重新签发
//   DELETE /zones/{zone}/custom_hostnames/{id}
// 业务拒绝码出自官方「Custom hostname status codes」：1406 重复（本区已有同名的不算，见 ensureHostname）、1407–1411 主机名不被接受、
// 1404 / 1405 配额（参照 Ptengine 边缘线 iam-service src/components/page/edge/cloudflare-edge.client.ts）。
//
// 全部调用幂等：建之前先按名查；删按 id 删、404 当成功。出错归类成 CfDomainError.code：
//   HOSTNAME_TAKEN_EXTERNAL（已在别的平台 / 别的 SaaS 区使用）、HOSTNAME_REJECTED（主机名不被接受或配额）、
//   CF_RATE_LIMITED（429，带 retryAfterMs）、CF_UNAVAILABLE（5xx / 网络错误 / 超时）、CF_ERROR（凭据或其它 4xx，配置问题）。
// 「暂时不通」（isTransient）由调用方推迟到下一轮，不改域名状态。证书层面的 CAA_BLOCKED / SSL_FAILED 不是错误，在 HostnameView.phase 里。
//
// Cloudflare API 地址是固定的官方域名（CF_API_BASE 只给测试与本地云用，生产环境设置会拒绝启动），与应用发布一样直接用 fetch
// （server/engine/cloudflare-publish.ts 的同一理由）；凭据沿用 CF_API_TOKEN，不新增密钥。
import { platformDomainsConfig, type PlatformDomains } from "../engine/cloudflare-platform.ts";

export type DomainsCf = Pick<PlatformDomains, "zoneId" | "kvNamespaceId"> & { publish: { accountId: string; apiToken: string } };

export type CfDomainErrorCode = "HOSTNAME_TAKEN_EXTERNAL" | "HOSTNAME_REJECTED" | "CF_RATE_LIMITED" | "CF_UNAVAILABLE" | "CF_ERROR";

export class CfDomainError extends Error {
  constructor(
    readonly code: CfDomainErrorCode,
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "CfDomainError";
  }
}

/** 暂时不通（限流、5xx、网络）：推迟重试，不改状态、不当成失败 */
export const isTransient = (e: unknown): e is CfDomainError => e instanceof CfDomainError && (e.code === "CF_UNAVAILABLE" || e.code === "CF_RATE_LIMITED");

/**
 * 自定义主机名的归一化视图。status / sslStatus 是 Cloudflare 原样的值（存进 domains.cfStatus / sslStatus 排查用），phase 是给状态机的结论：
 *   issuing      主机名或证书还在验证 / 签发（含 Cloudflare 新增的未知状态：按「还在进行」处理，不误判成终态）
 *   active       主机名与证书都已生效
 *   moved        曾经生效，CNAME 不再指向 Kumi（Cloudflare 报 moved）
 *   ssl_expired  证书过期
 *   ssl_failed   证书签发失败 / 验证超时，或主机名被 Cloudflare 停用、删除
 *   caa_blocked  CAA 记录不允许签发机构（validation_errors 里带 caa）
 */
export type HostnamePhase = "issuing" | "active" | "moved" | "ssl_expired" | "ssl_failed" | "caa_blocked";
export type HostnameView = { id: string; hostname: string; status: string; sslStatus: string; phase: HostnamePhase; errors: string[] };

const SSL_SETTINGS = { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } as const;
const HOSTNAME_ACTIVE = new Set(["active", "active_redeploying"]);
const HOSTNAME_DEAD = new Set(["deleted", "blocked", "pending_deletion", "pending_blocked", "test_failed", "test_blocked"]);
const SSL_ACTIVE = new Set(["active", "pending_expiration"]);
const SSL_DEAD = new Set(["deleted", "pending_deletion", "deactivating", "inactive"]);
/** 官方业务拒绝码 → 归类（1406 另外处理：本区已有同名的按「沿用」） */
const REJECT_CODES: Record<number, CfDomainErrorCode> = {
  1404: "HOSTNAME_REJECTED",
  1405: "HOSTNAME_REJECTED",
  1406: "HOSTNAME_TAKEN_EXTERNAL",
  1407: "HOSTNAME_REJECTED",
  1408: "HOSTNAME_REJECTED",
  1409: "HOSTNAME_REJECTED",
  1410: "HOSTNAME_REJECTED",
  1411: "HOSTNAME_REJECTED",
};
/** 每次调用的超时；5xx / 网络错误在一次操作内最多重试一次 */
const CALL_TIMEOUT_MS = 10_000;
/** 429 的 Retry-After 不超过它就在请求里等一次再试，更长的交给调用方按 retryAfterMs 推迟 */
const MAX_INLINE_WAIT_MS = 3_000;
const SEARCH_PAGE_SIZE = 50;

export function toHostnameView(h: any): HostnameView {
  const status = String(h?.status ?? "");
  const sslStatus = String(h?.ssl?.status ?? "");
  const errors = [
    ...(Array.isArray(h?.ssl?.validation_errors) ? h.ssl.validation_errors : []).map((e: any) => String(e?.message ?? "")),
    ...(Array.isArray(h?.verification_errors) ? h.verification_errors : []).map(String),
  ].filter(Boolean);
  // i18n-ignore：结构 · Cloudflare 返回的 CAA 错误文本
  const caa = errors.some((m) => /\bcaa\b/i.test(m));
  let phase: HostnamePhase;
  if (status === "moved") phase = "moved";
  else if (HOSTNAME_DEAD.has(status)) phase = "ssl_failed";
  else if (sslStatus === "expired") phase = "ssl_expired";
  else if (caa) phase = "caa_blocked";
  else if (SSL_DEAD.has(sslStatus) || sslStatus.endsWith("_timed_out")) phase = "ssl_failed";
  else if (HOSTNAME_ACTIVE.has(status) && SSL_ACTIVE.has(sslStatus)) phase = "active";
  else phase = "issuing";
  return { id: String(h?.id ?? ""), hostname: String(h?.hostname ?? ""), status, sslStatus, phase, errors };
}

/** 平台配置（没配齐时调用即是程序错误：域名功能在没配齐时整体不显示） */
export function requireDomainsCf(): DomainsCf {
  const cfg = platformDomainsConfig();
  if (!cfg) throw new CfDomainError("CF_ERROR", "客户自定义域名没有配置（CF_SAAS_ZONE_ID / CF_SAAS_CNAME_TARGET / CF_DOMAINS_KV_NAMESPACE_ID）");
  return cfg;
}

const apiBase = () => (process.env.CF_API_BASE || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function retryAfterOf(r: Response): number | undefined {
  const v = r.headers.get("retry-after");
  if (!v) return undefined;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** 日志里去掉账号 id（与应用发布一致：用户看到的不提供应商名，细节进服务端日志） */
const logPath = (path: string) => path.replace(/\/accounts\/[^/]+/, "/accounts/…");

export type CfResponse = { status: number; json: any; text: string };

/**
 * 一次 Cloudflare 调用（domains 共用，kv.ts 也走这里）：
 *   - 网络错误 / 超时 / 5xx：等 300ms 重试一次，仍失败抛 CF_UNAVAILABLE；
 *   - 429：Retry-After ≤ 3 秒就等一次再试，否则（或再次 429）抛 CF_RATE_LIMITED 带 retryAfterMs；
 *   - 其余状态原样返回（由调用方判 404 / 业务拒绝），不抛。
 */
export async function cfRequest(cfg: DomainsCf, method: string, path: string, body?: { json?: unknown; text?: string }): Promise<CfResponse> {
  let waitedFor429 = false;
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch(apiBase() + path, {
        method,
        headers: {
          Authorization: `Bearer ${cfg.publish.apiToken}`,
          ...(body?.json !== undefined ? { "Content-Type": "application/json" } : body?.text !== undefined ? { "Content-Type": "text/plain" } : {}),
        },
        ...(body?.json !== undefined ? { body: JSON.stringify(body.json) } : body?.text !== undefined ? { body: body.text } : {}),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (e) {
      if (attempt < 1) {
        await sleep(300);
        continue;
      }
      console.warn(`[domains] 连接 Cloudflare API 失败（${method} ${logPath(path)}）：${(e as Error).message}`);
      throw new CfDomainError("CF_UNAVAILABLE", `连接证书与域名服务失败：${(e as Error).message}`);
    }
    if (r.status === 429) {
      const wait = retryAfterOf(r);
      await r.body?.cancel().catch(() => {});
      if (!waitedFor429 && wait !== undefined && wait <= MAX_INLINE_WAIT_MS) {
        waitedFor429 = true;
        await sleep(wait);
        continue;
      }
      console.warn(`[domains] Cloudflare API 限流（${method} ${logPath(path)}），Retry-After ${wait ?? "无"} ms`);
      throw new CfDomainError("CF_RATE_LIMITED", "证书与域名服务暂时限流，稍后自动重试", 429, wait);
    }
    if (r.status >= 500) {
      await r.body?.cancel().catch(() => {});
      if (attempt < 1) {
        await sleep(300);
        continue;
      }
      console.warn(`[domains] Cloudflare API 不可用（${method} ${logPath(path)}）：HTTP ${r.status}`);
      throw new CfDomainError("CF_UNAVAILABLE", `证书与域名服务暂时不可用（HTTP ${r.status}）`, r.status);
    }
    const text = await r.text();
    let json: any = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: r.status, json, text };
  }
}

const errorCodes = (res: CfResponse): number[] => (Array.isArray(res.json?.errors) ? res.json.errors.map((e: any) => Number(e?.code)) : []);

/** 2xx 且 success:true 才算成功，否则抛 CF_ERROR（凭据 / 参数 / 其它 4xx：配置或程序问题） */
export function envelope(res: CfResponse, method: string, path: string): any {
  if (res.status < 300 && res.json?.success === true) return res.json;
  return failed(res, method, path);
}

function failed(res: CfResponse, method: string, path: string): never {
  const detail = Array.isArray(res.json?.errors) ? res.json.errors.map((e: any) => `${e?.code} ${e?.message}`).join("；") : res.text.slice(0, 200);
  console.warn(`[domains] Cloudflare API 调用失败（${method} ${logPath(path)}）：HTTP ${res.status} ${detail}`);
  throw new CfDomainError("CF_ERROR", `证书与域名服务调用失败（HTTP ${res.status}）`, res.status);
}

const hostnamesPath = (cfg: DomainsCf, suffix = "") => `/zones/${enc(cfg.zoneId)}/custom_hostnames${suffix}`;

/** 按名精确查（官方按名过滤是包含匹配，同名的不一定在第一页：翻页后精确比对）；没有返回 undefined */
export async function findHostname(host: string, cfg: DomainsCf = requireDomainsCf()): Promise<HostnameView | undefined> {
  for (let page = 1; ; page++) {
    const path = hostnamesPath(cfg, `?hostname=${enc(host)}&per_page=${SEARCH_PAGE_SIZE}&page=${page}`);
    const data = envelope(await cfRequest(cfg, "GET", path), "GET", path);
    const hit = (Array.isArray(data.result) ? data.result : []).find((h: any) => h?.hostname === host);
    if (hit) return toHostnameView(hit);
    if (page >= (Number(data.result_info?.total_pages) || 1)) return undefined;
  }
}

/**
 * 确保本区有这个主机名的自定义主机名（幂等：先查，有就沿用；没有才建）。返回视图与是否本次新建。
 * 建的时候 Cloudflare 回 1406（重复）而本区查不到同名的 → 已在别的平台使用：HOSTNAME_TAKEN_EXTERNAL；
 * 本区查得到（并发的另一个节点刚建好）→ 沿用。
 */
export async function ensureHostname(host: string, cfg: DomainsCf = requireDomainsCf()): Promise<{ hostname: HostnameView; created: boolean }> {
  const existing = await findHostname(host, cfg);
  if (existing) return { hostname: existing, created: false };
  const path = hostnamesPath(cfg);
  const res = await cfRequest(cfg, "POST", path, { json: { hostname: host, ssl: SSL_SETTINGS } });
  if (res.status < 300 && res.json?.success === true) return { hostname: toHostnameView(res.json.result), created: true };
  const reject = errorCodes(res)
    .map((c) => REJECT_CODES[c])
    .find(Boolean);
  if (reject === "HOSTNAME_TAKEN_EXTERNAL") {
    const raced = await findHostname(host, cfg);
    if (raced) return { hostname: raced, created: false };
  }
  if (reject) {
    console.warn(`[domains] Cloudflare 拒绝建主机名 ${host}：${errorCodes(res).join(",")}`);
    throw new CfDomainError(reject, reject === "HOSTNAME_TAKEN_EXTERNAL" ? "这个域名正在别的平台使用" : "这个域名不能接入", res.status);
  }
  return failed(res, "POST", path);
}

/** 按 id 读；不存在（已被删除）返回 undefined */
export async function readHostname(id: string, cfg: DomainsCf = requireDomainsCf()): Promise<HostnameView | undefined> {
  const path = hostnamesPath(cfg, `/${enc(id)}`);
  const res = await cfRequest(cfg, "GET", path);
  if (res.status === 404) return undefined;
  return toHostnameView(envelope(res, "GET", path).result);
}

/**
 * 重新签发（补 Ptengine 缺的恢复路径，§3.4）：先 PATCH 带同样的 ssl 设置触发重新验证；PATCH 被拒（主机名已不在、或 Cloudflare 不接受）
 * 就删掉重建。返回新的视图（重建时 id 会变，调用方要写回 cfHostnameId）。限流 / 不可用照常抛出，由调用方推迟。
 */
export async function reissue(host: string, id: string, cfg: DomainsCf = requireDomainsCf()): Promise<{ hostname: HostnameView; recreated: boolean }> {
  const path = hostnamesPath(cfg, `/${enc(id)}`);
  const res = await cfRequest(cfg, "PATCH", path, { json: { ssl: SSL_SETTINGS } });
  if (res.status < 300 && res.json?.success === true) {
    const view = toHostnameView(res.json.result);
    if (view.hostname === host) return { hostname: view, recreated: false };
  }
  console.warn(`[domains] 重新验证主机名 ${host} 失败（HTTP ${res.status}），删掉重建`);
  await deleteHostname(id, host, cfg);
  const { hostname } = await ensureHostname(host, cfg);
  return { hostname, recreated: true };
}

/**
 * 按 id 删；已经不存在（404）当成功。给了 host 时先读一次，id 属于别的主机名（库里的 id 写错）就不删并报错，免得删掉别的客户的主机名。
 */
export async function deleteHostname(id: string, host?: string, cfg: DomainsCf = requireDomainsCf()): Promise<void> {
  const path = hostnamesPath(cfg, `/${enc(id)}`);
  if (host) {
    const got = await cfRequest(cfg, "GET", path);
    if (got.status === 404) return;
    const owner = envelope(got, "GET", path).result?.hostname;
    if (owner !== host) throw new CfDomainError("CF_ERROR", `自定义主机名 ${id} 属于 ${String(owner)}，不是 ${host}，没有删除`);
  }
  const res = await cfRequest(cfg, "DELETE", path);
  if (res.status === 404) return;
  envelope(res, "DELETE", path);
}
