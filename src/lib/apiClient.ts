/**
 * 前端请求客户端（不依赖浏览器全局，依赖全部注入，tests/api-client.test.ts 覆盖）。src/api.ts 用它组装出 api / post / … 。
 * - 超时：默认 30 秒，大请求体（上传附件）与下载（fetchRaw）默认 5 分钟，可逐次用 timeoutMs 覆盖；与调用方的 signal 合并。
 *   超时报一个没有 status 的错误（timeout: true）——调用方原有的"没有 status = 网络层失败"判断照样成立。
 * - 错误体：先看 content-type，是 JSON 才取 error；代理返回的 HTML 502/503 页面换成按状态码的中文说明，
 *   不再冒出 "Unexpected token '<'"。
 * - 幂等 GET 遇到 502/503/504 或网络错误，小退避后自动重试一次（滚动发布时旧实例下线的那一下）。
 * - 401：通知 onUnauthorized（应用弹出重新登录，不卸载当前页面）；登录相关接口（/auth/…）自己的 401 不算。
 * - 每个响应的 x-app-version 交给 onVersion（版本检查，见 lib/appVersion.ts）。
 */
import { locale, t } from "./i18n";

/** 浏览器的 IANA 时区名（取不到时为空串，服务端用服务器时区） */
function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/** 用户可见的文案集中在这里 */
export const API_MESSAGES = {
  timeout: t("请求超时，请检查网络后重试"),
  network: t("网络连接失败，请检查网络后重试"),
  unavailable: t("服务暂时不可用，请稍后重试"),
  tooMany: t("请求太频繁，请稍后重试"),
  badResponse: t("服务返回了无法识别的内容，请稍后重试"),
  failed: (status: number) => t("请求失败（HTTP {status}）", { status }),
} as const;

export type ApiError = Error & { status?: number; timeout?: boolean; /** 服务端给的错误代码（有的话） */ code?: string; /** 服务端给程序的细节（例如数据表校验失败的列） */ details?: Record<string, unknown> };
export type ApiOptions = RequestInit & { timeoutMs?: number };

export const DEFAULT_TIMEOUT_MS = 30_000;
export const UPLOAD_TIMEOUT_MS = 300_000;
/** 服务端要做重活的操作（发布、启动预览沙箱、测试模型 / MCP 连接）逐次用它覆盖默认超时 */
export const LONG_TIMEOUT_MS = 120_000;
/** 请求体超过这个长度就按上传处理（base64 附件） */
export const LARGE_BODY_CHARS = 1024 * 1024;
export const GET_RETRY_DELAY_MS = 400;
const RETRY_STATUSES = new Set([502, 503, 504]);

export function timeoutFor(options: ApiOptions): number {
  if (options.timeoutMs !== undefined) return options.timeoutMs;
  const body = options.body;
  const large = (typeof body === "string" && body.length > LARGE_BODY_CHARS) || (typeof Blob !== "undefined" && body instanceof Blob) || (typeof FormData !== "undefined" && body instanceof FormData);
  return large ? UPLOAD_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

/** 暂时性失败（值得自动重试）：网络错误、超时、5xx、429、408；其余 4xx 是服务端的明确结论 */
export function isTransientError(e: unknown): boolean {
  const status = (e as { status?: number } | null)?.status;
  return status === undefined || status >= 500 || status === 429 || status === 408;
}

export function errorMessageFor(status: number): string {
  if (status === 429) return API_MESSAGES.tooMany;
  if (status >= 500) return API_MESSAGES.unavailable;
  return API_MESSAGES.failed(status);
}

const isJson = (r: Response) => (r.headers.get("content-type") ?? "").includes("json");

/** 失败响应里给用户看的原因：JSON 且带 error 用它，否则按状态码。不会抛错。 */
export async function readErrorMessage(r: Response): Promise<string> {
  return (await readErrorBody(r)).message;
}

/** 失败响应的原因与错误代码（服务端 fail(…, { code }) 给程序判断用，例如 agent_unavailable）。不会抛错。 */
export async function readErrorBody(r: Response): Promise<{ message: string; code?: string; details?: Record<string, unknown> }> {
  if (isJson(r)) {
    try {
      const body = (await r.json()) as { error?: unknown; code?: unknown; details?: unknown } | null;
      if (body && typeof body.error === "string" && body.error)
        return { message: body.error, ...(typeof body.code === "string" ? { code: body.code } : {}), ...(body.details && typeof body.details === "object" ? { details: body.details as Record<string, unknown> } : {}) };
    } catch {
      // 落到按状态码
    }
  }
  return { message: errorMessageFor(r.status) };
}

const apiError = (message: string, extra: { status?: number; timeout?: boolean; code?: string; details?: Record<string, unknown> } = {}): ApiError => Object.assign(new Error(message), extra);

/** AbortSignal.any 的兜底（较老的 Safari 没有） */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const any = (AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (any) return any.call(AbortSignal, signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      c.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => c.abort(s.reason), { once: true });
  }
  return c.signal;
}

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const c = new AbortController();
  setTimeout(() => c.abort(new DOMException("timeout", "TimeoutError")), ms);
  return c.signal;
}

export type ApiClientDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  getWorkspaceId: () => string;
  onUnauthorized?: (path: string) => void;
  onVersion?: (version: string | null) => void;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createApiClient(deps: ApiClientDeps) {
  const sleep = deps.sleep ?? defaultSleep;

  /** 发一次请求：带头、超时；网络失败与超时都换成可读的错误。返回原始 Response。 */
  async function once(path: string, options: ApiOptions, json: boolean): Promise<Response> {
    const { timeoutMs: _t, signal: callerSignal, ...init } = options;
    const timeout = timeoutSignal(timeoutFor(options));
    const signal = callerSignal ? anySignal([callerSignal, timeout]) : timeout;
    let r: Response;
    try {
      r = await deps.fetch("/api" + path, {
        ...init,
        signal,
        headers: {
          ...(json ? { "Content-Type": "application/json" } : {}),
          "x-workspace-id": deps.getWorkspaceId(),
          // 服务端按它渲染错误信息的语言
          "x-locale": locale(),
          // 运行时系统提示词里的「今天」按用户的时区算（server/engine/language-reminder.ts）
          "x-time-zone": browserTimeZone(),
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch (e) {
      if (callerSignal?.aborted) throw e;
      if (timeout.aborted) throw apiError(API_MESSAGES.timeout, { timeout: true });
      throw apiError(API_MESSAGES.network);
    }
    deps.onVersion?.(r.headers.get("x-app-version"));
    if (r.status === 401 && !path.startsWith("/auth/")) deps.onUnauthorized?.(path);
    return r;
  }

  /** 幂等 GET 遇到网关错误或网络错误，重试一次。
   * 任何方法遇到 Kumi 自己回的 503 + Retry-After（实例在排空 / 启动中，请求被拒在执行之前）也重试一次：
   * 负载均衡会把重试送到别的实例（滚动发布时用户点发送不会失败）。 */
  async function withRetry(path: string, options: ApiOptions, json: boolean): Promise<Response> {
    const idempotent = (options.method ?? "GET").toUpperCase() === "GET";
    try {
      const r = await once(path, options, json);
      const retryAfter = Number(r.headers.get("retry-after"));
      if (r.status === 503 && isJson(r) && retryAfter > 0) {
        await sleep(Math.min(retryAfter, 5) * 1000);
        return once(path, options, json);
      }
      if (!idempotent || !RETRY_STATUSES.has(r.status)) return r;
    } catch (e) {
      const err = e as ApiError;
      if (!idempotent || options.signal?.aborted || err.timeout || err.status !== undefined || err.message !== API_MESSAGES.network) throw e;
    }
    await sleep(GET_RETRY_DELAY_MS);
    return once(path, options, json);
  }

  async function request<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
    const r = await withRetry(path, options, true);
    if (!r.ok) {
      const body = await readErrorBody(r);
      throw apiError(body.message, { status: r.status, ...(body.code ? { code: body.code } : {}), ...(body.details ? { details: body.details } : {}) });
    }
    const text = await r.text().catch(() => {
      throw apiError(API_MESSAGES.network);
    });
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw apiError(API_MESSAGES.badResponse);
    }
  }

  /** 下载类请求（blob）：同样的头、重试与 401 / 版本处理，但把 Response 原样交回；超时按传输大文件算（读响应体也计时） */
  const fetchRaw = (path: string, options: ApiOptions = {}) => withRetry(path, { timeoutMs: UPLOAD_TIMEOUT_MS, ...options }, false);

  return { request, fetchRaw };
}
