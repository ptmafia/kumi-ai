// 客户自定义域名的 Cloudflare for SaaS 适配（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3、§3.4、§3.9）。
//
// 请求形状照官方文档（developers.cloudflare.com/api/resources/custom_hostnames/）：
//   POST   /zones/{zone}/custom_hostnames            {hostname, ssl:{method:"http" | "txt", type:"dv", settings:{min_tls_version:"1.2"}}}
//          txt = 预验证（C3，官方「Pre-validation」）：返回 ownership_verification {type:"txt", name:"_cf-custom-hostname.<主机>", value} 与
//          ssl.validation_records[{txt_name, txt_value}]（刚建好可能为空，几秒后再 GET）；两条 TXT 都在时主机名与证书就生效，不需要 CNAME 先指过来；
//          续期时若已 CNAME 过来且经 Cloudflare 代理，官方会自动改用 HTTP 验证。主机名属于客户自己的 Cloudflare 区时预验证不支持。
//   GET    /zones/{zone}/custom_hostnames?hostname.exact=&per_page=1000  （精确匹配；仍按 hostname 再比对一次）
//   GET    /zones/{zone}/custom_hostnames/{id}
//   PATCH  /zones/{zone}/custom_hostnames/{id}       {ssl:{…同上}}：触发重新验证 / 重新签发
//   DELETE /zones/{zone}/custom_hostnames/{id}
// 业务拒绝码出自官方「Custom hostname status codes」：1407–1411 主机名不被接受、1404 / 1405 配额（参照 Ptengine 边缘线
// iam-service src/components/page/edge/cloudflare-edge.client.ts）。1406「重复」只表示本区已有同名（例如上一次 POST 已生效但回包丢了），
// 不代表被别家占用：多家 SaaS 可以同时持有同名主机名，被别家占用时 POST 照样成功，只是一直停在 pending，
// verification_errors 为 "custom hostname does not CNAME to this zone."——由状态机结合 DNS 诊断（CNAME 指向别处）向用户解释。
//
// 全部调用幂等：建之前先按名查；删按 id 删、404 当成功。出错归类成 CfDomainError.code：
//   HOSTNAME_REJECTED（主机名不被接受或配额）、
//   CF_RATE_LIMITED（429，带 retryAfterMs）、CF_UNAVAILABLE（5xx / 网络错误 / 超时）、CF_ERROR（凭据或其它 4xx，配置问题）。
// 「暂时不通」（isTransient）由调用方推迟到下一轮，不改域名状态。证书层面的 CAA_BLOCKED / SSL_FAILED 不是错误，在 HostnameView.phase 里。
//
// Cloudflare API 地址是固定的官方域名（CF_API_BASE 只给测试与本地云用，生产环境设置会拒绝启动），与应用发布一样直接用 fetch
// （server/engine/cloudflare-publish.ts 的同一理由）；凭据沿用 CF_API_TOKEN，不新增密钥。
import { platformDomainsConfig, type PlatformDomains } from "../engine/cloudflare-platform.ts";

export type DomainsCf = Pick<PlatformDomains, "zoneId" | "kvNamespaceId" | "dispatchWorker"> & { publish: { accountId: string; apiToken: string } };

export type CfDomainErrorCode = "HOSTNAME_REJECTED" | "CF_RATE_LIMITED" | "CF_UNAVAILABLE" | "CF_ERROR";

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
 *   ssl_failed   证书签发失败 / 验证超时，或主机名已被删除
 *   caa_blocked  CAA 记录不允许签发机构（validation_errors 里带 caa；「multiple perspective CAA check error」与 dnssec 错误不算，原文在 errors）
 *   blocked      主机名被 Cloudflare 封禁（blocked / pending_blocked / test_blocked）：重新签发没用，不给这个动作
 */
export type HostnamePhase = "issuing" | "active" | "moved" | "ssl_expired" | "ssl_failed" | "caa_blocked" | "blocked";
/**
 * sslMethod：证书的验证方式（http / txt）；ownership：主机名的预验证 TXT（ownership_verification，官方返回 _cf-custom-hostname.<主机> 与值）；
 * sslRecords：证书的 TXT 验证记录（ssl.validation_records 里的 txt_name / txt_value；刚建好时可能为空，要再 GET 一次，官方文档原话）；
 * prevalidationUnsupported：主机名在客户自己的 Cloudflare 区里，预验证不支持（verification_errors 里官方的那句，见 PREVALIDATION_UNSUPPORTED_RE）。
 * cnameNotSeen：域名服务说主机名没有 CNAME 到本区（verification_errors 里官方的那句，见 NOT_CNAMED_RE）。公共 DNS 上 CNAME 已经指向 Kumi 时，
 * 这句话持续出现说明主机名正在别的平台（另一个 SaaS 区，例如 Ptengine 落地页）上生效——由状态机过了宽限期后判成 HOSTNAME_TAKEN_EXTERNAL。
 */
export type HostnameView = {
  id: string;
  hostname: string;
  status: string;
  sslStatus: string;
  phase: HostnamePhase;
  errors: string[];
  sslMethod: string;
  ownership: { name: string; value: string } | null;
  sslRecords: { name: string; value: string }[];
  prevalidationUnsupported: boolean;
  cnameNotSeen: boolean;
};

/** 证书验证方式（C3）：http = CNAME 指过来后自动验证；txt = 预验证（先加 TXT，证书签好再切 CNAME） */
export type SslMethod = "http" | "txt";
const sslSettings = (method: SslMethod) => ({ method, type: "dv", settings: { min_tls_version: "1.2" } }) as const;
/** 官方「Hostname validation → Error codes」页的原文：主机名属于已在 Cloudflare 上的区时预验证的 TXT 不生效（没命中 = 按普通「还没验证」处理，只是少一句原因） */
const NOT_CNAMED_RE = /does not cname to this zone/i; // i18n-ignore：结构 · Cloudflare 返回的固定英文错误文本（官方「被别的 SaaS 区占用时一直 pending」的那句）；没命中时照常按签发中处理
const PREVALIDATION_UNSUPPORTED_RE = /none of the a or aaaa records are owned by this account/i; // i18n-ignore：结构 · Cloudflare 返回的固定英文错误文本；没命中时照常按「主机名还没验证」处理，只是少一句原因
const HOSTNAME_ACTIVE = new Set(["active", "active_redeploying"]);
/** 已删除或正在删除：按名找到这样的记录当作没有（重建时等它删完） */
const HOSTNAME_DEAD = new Set(["deleted", "pending_deletion", "test_failed"]);
const HOSTNAME_BLOCKED = new Set(["blocked", "pending_blocked", "test_blocked"]);
const SSL_ACTIVE = new Set(["active", "pending_expiration"]);
const SSL_DEAD = new Set(["deleted", "pending_deletion", "deactivating", "inactive"]);
/** 官方业务拒绝码（1406 另外处理：本区已有同名，找到就沿用） */
const REJECT_CODES: Record<number, CfDomainErrorCode> = {
  1404: "HOSTNAME_REJECTED",
  1405: "HOSTNAME_REJECTED",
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
const SEARCH_PAGE_SIZE = 1000;

export function toHostnameView(h: any): HostnameView {
  const status = String(h?.status ?? "");
  const sslStatus = String(h?.ssl?.status ?? "");
  const errors = [
    ...(Array.isArray(h?.ssl?.validation_errors) ? h.ssl.validation_errors : []).map((e: any) => String(e?.message ?? "")),
    ...(Array.isArray(h?.verification_errors) ? h.verification_errors : []).map(String),
  ].filter(Boolean);
  // i18n-ignore：结构 · Cloudflare 返回的固定英文错误文本；没命中时按「签发中」显示，原文仍在 errors 里供诊断
  const caa = errors.some((m) => /\bcaa\b/i.test(m) && !/multiple perspective|dnssec/i.test(m)); // i18n-ignore：结构 · 同上
  let phase: HostnamePhase;
  if (status === "moved") phase = "moved";
  else if (HOSTNAME_BLOCKED.has(status)) phase = "blocked";
  else if (HOSTNAME_DEAD.has(status)) phase = "ssl_failed";
  else if (sslStatus === "expired") phase = "ssl_expired";
  else if (caa) phase = "caa_blocked";
  else if (SSL_DEAD.has(sslStatus) || sslStatus.endsWith("_timed_out")) phase = "ssl_failed";
  else if (HOSTNAME_ACTIVE.has(status) && SSL_ACTIVE.has(sslStatus)) phase = "active";
  else phase = "issuing";
  const ov = h?.ownership_verification;
  const ownership = ov && typeof ov.name === "string" && typeof ov.value === "string" ? { name: String(ov.name).toLowerCase().replace(/\.$/, ""), value: String(ov.value) } : null;
  const sslRecords = (Array.isArray(h?.ssl?.validation_records) ? h.ssl.validation_records : [])
    .filter((r: any) => typeof r?.txt_name === "string" && typeof r?.txt_value === "string" && r.txt_value)
    .map((r: any) => ({ name: String(r.txt_name).toLowerCase().replace(/\.$/, ""), value: String(r.txt_value) }));
  const verification = (Array.isArray(h?.verification_errors) ? h.verification_errors : []).map(String);
  return {
    id: String(h?.id ?? ""),
    hostname: String(h?.hostname ?? ""),
    status,
    sslStatus,
    phase,
    errors,
    sslMethod: String(h?.ssl?.method ?? ""),
    ownership,
    sslRecords,
    prevalidationUnsupported: verification.some((m: string) => PREVALIDATION_UNSUPPORTED_RE.test(m)),
    cnameNotSeen: verification.some((m: string) => NOT_CNAMED_RE.test(m)),
  };
}

/** 平台配置（没配齐时调用即是程序错误：域名功能在没配齐时整体不显示） */
export function requireDomainsCf(): DomainsCf {
  const cfg = platformDomainsConfig();
  if (!cfg) throw new CfDomainError("CF_ERROR", "客户自定义域名没有配置（CF_SAAS_ZONE_ID / CF_SAAS_CNAME_TARGET / CF_EDGE_KV_NAMESPACE_ID）");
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
export async function cfRequest(
  cfg: { publish: { apiToken: string } },
  method: string,
  path: string,
  body?: { json?: unknown; text?: string; contentType?: string; form?: FormData },
): Promise<CfResponse> {
  let waitedFor429 = false;
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch(apiBase() + path, {
        method,
        headers: {
          Authorization: `Bearer ${cfg.publish.apiToken}`,
          // multipart 由 fetch 按 FormData 自己带 boundary
          ...(body?.json !== undefined ? { "Content-Type": "application/json" } : body?.text !== undefined ? { "Content-Type": body.contentType ?? "text/plain" } : {}),
        },
        ...(body?.json !== undefined ? { body: JSON.stringify(body.json) } : body?.text !== undefined ? { body: body.text } : body?.form ? { body: body.form } : {}),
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

/** 按名精确查（hostname.exact，每页 1000；仍逐条比对 hostname，翻页兜底）；没有返回 undefined */
export async function findHostname(host: string, cfg: DomainsCf = requireDomainsCf()): Promise<HostnameView | undefined> {
  for (let page = 1; ; page++) {
    const path = hostnamesPath(cfg, `?hostname.exact=${enc(host)}&per_page=${SEARCH_PAGE_SIZE}&page=${page}`);
    const data = envelope(await cfRequest(cfg, "GET", path), "GET", path);
    const hit = (Array.isArray(data.result) ? data.result : []).find((h: any) => h?.hostname === host);
    if (hit) return toHostnameView(hit);
    if (page >= (Number(data.result_info?.total_pages) || 1)) return undefined;
  }
}

/**
 * 列出本区全部还能用的自定义主机名（对账用，每页 1000 翻页；已删除 / 正在删除的不算）。createdAt 是 Cloudflare 的建立时间（毫秒，读不到为 null）。
 */
export async function listHostnames(cfg: DomainsCf = requireDomainsCf()): Promise<(HostnameView & { createdAt: number | null })[]> {
  const out: (HostnameView & { createdAt: number | null })[] = [];
  for (let page = 1; ; page++) {
    const path = hostnamesPath(cfg, `?per_page=${SEARCH_PAGE_SIZE}&page=${page}`);
    const data = envelope(await cfRequest(cfg, "GET", path), "GET", path);
    for (const h of Array.isArray(data.result) ? data.result : []) {
      const view = toHostnameView(h);
      if (HOSTNAME_DEAD.has(view.status)) continue;
      const at = Date.parse(String(h?.created_at ?? ""));
      out.push({ ...view, createdAt: Number.isFinite(at) ? at : null });
    }
    if (page >= (Number(data.result_info?.total_pages) || 1)) return out;
  }
}

/** 本区里还能用的同名记录：已删除 / 正在删除的当作没有 */
async function findLive(host: string, cfg: DomainsCf): Promise<HostnameView | undefined> {
  const h = await findHostname(host, cfg);
  return h && !HOSTNAME_DEAD.has(h.status) ? h : undefined;
}

/**
 * 确保本区有这个主机名的自定义主机名（幂等：先查，有就沿用；没有才建）。返回视图与是否本次新建。
 * 建的时候回 1406（本区已有同名）：再查一次，找到就沿用（上一次 POST 已生效但回包丢了、或另一个节点刚建好）；
 * 仍找不到（例如旧记录还在删除中）按暂时不通 CF_UNAVAILABLE，下一轮再找再建。被别家 SaaS 占用不会走到这里（见文件头）。
 */
export async function ensureHostname(host: string, cfg: DomainsCf = requireDomainsCf(), method: SslMethod = "http"): Promise<{ hostname: HostnameView; created: boolean }> {
  const existing = await findLive(host, cfg);
  if (existing) return { hostname: existing, created: false };
  const path = hostnamesPath(cfg);
  const res = await cfRequest(cfg, "POST", path, { json: { hostname: host, ssl: sslSettings(method) } });
  if (res.status < 300 && res.json?.success === true) return { hostname: toHostnameView(res.json.result), created: true };
  const codes = errorCodes(res);
  if (codes.includes(1406)) {
    const raced = await findLive(host, cfg);
    if (raced) return { hostname: raced, created: false };
    console.warn(`[domains] 建主机名 ${host} 回 1406，但本区没找到可用的同名记录，下一轮重试`);
    throw new CfDomainError("CF_UNAVAILABLE", "证书与域名服务暂时没有就绪，稍后自动重试", res.status);
  }
  const reject = codes.map((c) => REJECT_CODES[c]).find(Boolean);
  if (reject) {
    console.warn(`[domains] Cloudflare 拒绝建主机名 ${host}：${codes.join(",")}`);
    throw new CfDomainError(reject, "这个域名不能接入", res.status);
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
 * 重新验证（补 Ptengine 缺的恢复路径，§3.4）：PATCH 带同样（或换成的）ssl 设置触发重新验证 / 重新签发。返回新的视图；
 * PATCH 被拒（主机名已不在、或 Cloudflare 不接受）返回 null——删掉重建由调用方经 service.ts dropHostname 做（删主机名只有那一个入口，要求持有认领）。
 * 限流 / 不可用照常抛出，由调用方推迟。
 */
export async function revalidate(host: string, id: string, cfg: DomainsCf = requireDomainsCf(), method: SslMethod = "http"): Promise<HostnameView | null> {
  const path = hostnamesPath(cfg, `/${enc(id)}`);
  const res = await cfRequest(cfg, "PATCH", path, { json: { ssl: sslSettings(method) } });
  if (res.status < 300 && res.json?.success === true) {
    const view = toHostnameView(res.json.result);
    if (view.hostname === host) return view;
  }
  console.warn(`[domains] 重新验证主机名 ${host} 失败（HTTP ${res.status}），交给调用方删掉重建`);
  return null;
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

/**
 * 分发 Worker 的 EDGE_KV 绑定检查（每天对账时跑，结果进平台管理「域名健康」）：读脚本设置（GET /accounts/{a}/workers/scripts/{name}/settings）的 bindings。
 *   ok               绑着 EDGE_KV → 本平台配置的 KV 命名空间
 *   missing          没绑 EDGE_KV：客户域名上的访问全部走应用分发，页面打不开
 *   wrong_namespace  绑了 EDGE_KV，但不是 kv_namespace 或指向别的命名空间：读不到 Kumi 写的路径表
 *   worker_missing   账号里没有这个脚本（CF_DISPATCH_WORKER 写错或 Worker 被删）
 * 读不到（限流 / 不通 / 凭据）照常抛出，由调用方记为「没能检查」。
 */
export type DispatchBinding = "ok" | "missing" | "wrong_namespace" | "worker_missing";
export async function checkDispatchBinding(cfg: Pick<DomainsCf, "kvNamespaceId" | "dispatchWorker" | "publish"> = requireDomainsCf()): Promise<DispatchBinding> {
  const path = `/accounts/${enc(cfg.publish.accountId)}/workers/scripts/${enc(cfg.dispatchWorker)}/settings`;
  const res = await cfRequest(cfg, "GET", path);
  if (res.status === 404) return "worker_missing";
  const bindings: any[] = Array.isArray(envelope(res, "GET", path).result?.bindings) ? res.json.result.bindings : [];
  const b = bindings.find((x) => x?.name === "EDGE_KV");
  if (!b) return "missing";
  return b.type === "kv_namespace" && b.namespace_id === cfg.kvNamespaceId ? "ok" : "wrong_namespace";
}
