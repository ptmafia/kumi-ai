// Ptengine 后端的最底层调用（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §14、§15）：登录、二次验证、列档案、续期、
// 按场景取数（/api/v1/data-query）与目录（/api/v1/data-query/catalog）。这里不管 Kumi 的权限，只负责「拿着一份凭证去 Ptengine 问」，
// 出站一律 safeFetch（server/network.ts：不跟随跳转、私网按 ALLOW_PRIVATE_INTEGRATIONS 放行）。
//
// 与 Ptengine 前端（frontend-base apps/x/src/api/account.ts、http.interceptor.ts、services/tokenRenewal.ts）一致的约定：
// - 登录 GraphQL newPtengineLogin，密码发 md5(明文)；data.remeberMe 必填（Ptengine 接口里就是这个拼写）；
// - 登录返回 needSecondVerification 时再调 googleSecondVerification(code)，返回 "success" 才算通过——Ptengine 后端在第一步就签出了令牌，
//   二次验证只在前端挡，所以 Kumi 在验证通过之前绝不保存、绝不使用这个令牌（server/integrations/ptengine/auth.ts 的登录票据）；
// - 列档案 profilesByPermission(permissionName: "PGA")，与前端 VITE_PROFILE_PERMISSION_NAME 同口径；
// - 续期 POST /renewAuthToken（Bearer 旧令牌）→ { token }，有效期重新计满（7 天）；已过期 / 账号停用 → 401 PTX_UNAUTHORIZED；
// - 出错时 Ptengine 回 { code, message, status: "error", httpStatus }（GraphQL 也是这个形状，不是 errors 数组），
//   经 acl 代理的 GraphQL 是 200 + errors[0].extensions.code（UNAUTHENTICATED / PTX_UNAUTHORIZED / PTX_PROFILE_2FA_*）。
// 任何返回值、日志、错误信息都不带令牌与密码。
import { createHash } from "node:crypto";
import { ApiError } from "../../store";
import { readLimited, safeFetch } from "../../network.ts";
import { msg } from "../../../shared/i18n/index.ts";

/** 默认地址：Ptengine 测试环境（用户 11-19：在有正式的服务间调用方式之前先用测试环境）；上线前换正式地址（docs/LAUNCH-CHECKLIST.md） */
export const DEFAULT_PTENGINE_BACKEND_URL = "https://devxbackend.ptengine.cn";
export const ptengineBackendUrl = (env: NodeJS.ProcessEnv = process.env): string => String(env.PTENGINE_BACKEND_URL || DEFAULT_PTENGINE_BACKEND_URL).trim().replace(/\/+$/, "");
/** 列档案的权限名（与 Ptengine 前端 VITE_PROFILE_PERMISSION_NAME 一致） */
const PROFILE_PERMISSION = "PGA";
/** 登录、列档案、续期这类小请求的时限 */
const SMALL_TIMEOUT_MS = 20_000;
/** 取数的时限（与 Ptengine 网关一致） */
export const PTENGINE_TIMEOUT_MS = 120_000;
/** 小请求的响应上限 */
const SMALL_MAX = 4 * 1024 * 1024;

export const md5 = (s: string): string => createHash("md5").update(s, "utf8").digest("hex");

/**
 * 追踪代码的 JS 主机（照 Ptengine iam 的 resolveTrackingJsHost）：PTENGINE_TRACKING_JS_HOST 覆盖；
 * 测试环境（地址以 dev / test / staging 开头）用 devjs.ptengine.com；正式环境按账号区域，EN → js.ptengine.com，其余 → js.ptengine.jp。
 */
export function trackingJsHost(area: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = String(env.PTENGINE_TRACKING_JS_HOST ?? "").trim().replace(/\/+$/, "");
  if (override) return override;
  let host = "";
  try {
    host = new URL(ptengineBackendUrl(env)).hostname;
  } catch {
    host = "";
  }
  // i18n-ignore：结构 · 按后端主机名认测试环境（不是自然语言）；没命中按正式环境的区域拼主机
  if (/^(dev|test|staging)/i.test(host)) return "https://devjs.ptengine.com";
  return area === "EN" ? "https://js.ptengine.com" : "https://js.ptengine.jp";
}

/** 档案的追踪代码（Ptengine iam trackingScriptTag 同一个写法）：落地页以后按档案注入 */
export const trackingSnippet = (sid: string, area: string, env: NodeJS.ProcessEnv = process.env): string =>
  `<!-- Ptengine Tag -->\n<script src="${trackingJsHost(area, env)}/${sid}.js"></script>\n<!-- End Ptengine Tag -->`;

/** JWT 的签发与到期（毫秒）；解析不了时 null */
export function jwtTimes(token: string): { iat: number; exp: number } | null {
  try {
    const p = JSON.parse(Buffer.from(String(token).split(".")[1] ?? "", "base64url").toString("utf8")) as { iat?: unknown; exp?: unknown };
    const iat = Number(p.iat);
    const exp = Number(p.exp);
    if (!Number.isFinite(iat) || !Number.isFinite(exp) || exp <= iat) return null;
    return { iat: iat * 1000, exp: exp * 1000 };
  } catch {
    return null;
  }
}

/** Ptengine 回来的错误：status 是 HTTP 状态，code 是 Ptengine 的错误码（ACCOUNT_PASSWORD_NOT_MATCHED、PTX_UNAUTHORIZED……） */
export class PtengineError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * 这个错误码说明凭证失效了（令牌过期、被吊销、账号停用、全局踢出）：档案要重新连接。只认明确的错误码——只有 401、没有错误码的，
 * 由调用方先用这份凭证探一次再定（server/integrations/ptengine/proxy.ts credentialRejected，安全评审 I1）。
 */
export function isAuthFailure(code: string): boolean {
  return code === "PTX_UNAUTHORIZED" || code === "UNAUTHENTICATED";
}

/** 响应体里的 Ptengine 错误码（{ code } 或 GraphQL errors[0].extensions.code） */
export function errorCodeOf(body: unknown): string {
  const b = body as { code?: unknown; errors?: { extensions?: { code?: unknown } }[]; error?: { code?: unknown } } | null;
  if (!b || typeof b !== "object") return "";
  if (typeof b.code === "string" && b.code) return b.code;
  const g = Array.isArray(b.errors) ? b.errors[0]?.extensions?.code : undefined;
  if (typeof g === "string") return g;
  if (b.error && typeof b.error === "object" && typeof b.error.code === "string") return b.error.code;
  return "";
}

type Call = { method?: string; path: string; token?: string; uid?: string; sid?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number; maxBytes?: number };

/** 调一次 Ptengine 后端，读 JSON。网络不通 → 502；超时 → 504；其余按原状态交回（不抛），由调用方判断 */
export async function ptengineJson(c: Call): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (c.body !== undefined) headers["content-type"] = "application/json";
  if (c.token) headers.authorization = `Bearer ${c.token}`;
  if (c.uid) headers.uid = c.uid;
  if (c.sid) {
    headers.sid = c.sid;
    headers["ptengine-page-path"] = `/${c.sid}/kumi`;
  }
  headers.ts = String(Date.now());
  let res: Response;
  try {
    res = await safeFetch(`${ptengineBackendUrl()}${c.path}`, {
      method: c.method ?? (c.body !== undefined ? "POST" : "GET"),
      headers,
      ...(c.body !== undefined ? { body: JSON.stringify(c.body) } : {}),
      timeoutMs: c.timeoutMs ?? SMALL_TIMEOUT_MS,
      maxBodyBytes: 1024 * 1024,
      ...(c.signal ? { signal: c.signal } : {}),
    });
  } catch (e) {
    if (c.signal?.aborted) throw e;
    if (e instanceof ApiError && e.status === 400) throw e;
    // i18n-ignore：结构 · 认 safeFetch 自己的超时报错文字（server/network.ts 固定写法）；没命中按连不上（502）报
    const timeout = (e as { name?: string })?.name === "TimeoutError" || /超过|timeout/i.test(String((e as Error)?.message ?? ""));
    throw timeout ? new ApiError(504, msg("Ptengine 这次没有在时限内返回，稍后再试"), { code: "ptengine_timeout" }) : new ApiError(502, msg("连不上 Ptengine，稍后再试"), { code: "ptengine_unreachable" });
  }
  let text = "";
  try {
    text = await readLimited(res, c.maxBytes ?? SMALL_MAX);
  } catch {
    throw new ApiError(502, msg("Ptengine 返回的内容太大"), { code: "ptengine_too_large" });
  }
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const LOGIN_QUERY =
  "query newPtengineLogin($data:AccountLoginInput!, $where: AccountUnionWhereUniqueInput!) { newPtengineLogin(data:$data, where:$where) { id ptiUid email token onlyPti needSecondVerification area } }";
const VERIFY_QUERY = "query googleSecondVerification($code:String!){ googleSecondVerification(code:$code) }";
const PROFILES_QUERY =
  "query profilesByPermission($input: ProfilesByPermissionInput!) { profilesByPermission(input: $input) { sid name area domain primaryDomain timeZone userRole } }";

/**
 * 档案采集域名的读 / 写（域名调研 §5 请 Ptengine 新增的接口草案；检查点 CP-1）。只给 Kumi 服务端的域名流程经 proxy.ts callInternalGraphql 调用：
 * 不进代理的 READ_GRAPHQL_FIELDS，前端与 Agent 经代理一律拒绝；写在开关 PTENGINE_TRACKING_DOMAINS_API 关着时不发出。
 * profileTrackingDomains 读的是 SDK 白名单的真实来源（ptengine_siteurl），开关打开后替代 profilesByPermission.domain 判断覆盖。
 */
export const TRACKING_DOMAINS_QUERY = "query profileTrackingDomains($sid: String!) { profileTrackingDomains(sid: $sid) { sid crossAnyDomain domains { domain primaryDomain protocolType } } }";
export const ADD_TRACKING_DOMAIN_MUTATION =
  "mutation addProfileTrackingDomain($sid: String!, $domain: String!) { addProfileTrackingDomain(sid: $sid, domain: $domain) { covered added domains { domain primaryDomain protocolType } } }";
export const REMOVE_TRACKING_DOMAIN_MUTATION =
  "mutation removeProfileTrackingDomain($sid: String!, $domain: String!) { removeProfileTrackingDomain(sid: $sid, domain: $domain) { sid crossAnyDomain domains { domain primaryDomain protocolType } } }";

/**
 * 区块配置（Ptengine LPO 配置，backend src/components/lp-optimize；计划 Task 12、检查点 CP-4）：一份配置 = 档案 × 页面地址 × 设备，blocks 是 { name, selectors }。
 * 只用这三个文档，服务端内部写（proxy.ts callInternalGraphql）只认它们逐字一致的写法，正文只收区块配置那几个字段（blockConfigInputProblem）。
 * saveLpoConfig 按配置 id 先删后插 blocks（整份覆盖）；不带 elements 就不动 Ptengine 那边配好的元素。
 * 不用 page-analysis 的 updateSlpoConfig(s)：它的区块按像素区间（yStart / yEnd）定位，Kumi 服务端算不出；以 PQ-6 答复为准再调整。
 */
export const LPO_CONFIGS_QUERY = "query getLpoConfigs($where: [LpoConfigInput!]!) { getLpoConfigs(where: $where) { id profileId url deviceType } }";
export const LPO_CREATE_MUTATION = "mutation createLpoConfig($input: LpoConfigInput!) { createLpoConfig(input: $input) { id profileId url deviceType } }";
export const LPO_SAVE_MUTATION = "mutation saveLpoConfig($input: LpoConfigSavingInput!) { saveLpoConfig(input: $input) }";
/** 区块配置写哪几种设备（Ptengine DeviceEnum） */
export const LPO_DEVICES = ["PC", "MOBILE"] as const;
/** 一份配置最多多少块（Kumi 页面的顶层区块） */
export const LPO_MAX_BLOCKS = 200;
// i18n-ignore：结构 · Kumi 区块选择器 [data-pt-block="<块 id>"] 的固定写法（没命中就不是 Kumi 写的区块，拒绝）
const BLOCK_SELECTOR_RE = /^\[data-pt-block="[a-z][a-z0-9_-]{1,31}"\]$/;

/**
 * 区块配置写入的正文检查：mutation 只能是 LPO_CREATE_MUTATION / LPO_SAVE_MUTATION，变量只有 input，input 只收区块配置的字段，
 * 每块只有 name（≤120 字）与 selectors（1–5 个 Kumi 区块选择器）。有问题返回说明（调用方拒绝），没问题 null。
 */
export function blockConfigInputProblem(query: string, variables: Record<string, unknown>): string | null {
  const create = query === LPO_CREATE_MUTATION;
  if (!create && query !== LPO_SAVE_MUTATION) return "document";
  const keys = Object.keys(variables);
  if (keys.length !== 1 || keys[0] !== "input") return "variables";
  const input = variables.input as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || Array.isArray(input)) return "input";
  const allowed = create ? ["profileId", "url", "deviceType", "name", "blocks"] : ["id", "name", "blocks"];
  if (Object.keys(input).some((k) => !allowed.includes(k))) return "field";
  if (create) {
    if (typeof input.profileId !== "string" || typeof input.url !== "string" || !/^https?:\/\//.test(input.url) || input.url.length > 2048) return "target";
    if (!(LPO_DEVICES as readonly unknown[]).includes(input.deviceType)) return "device";
  } else if (typeof input.id !== "string" || !input.id || input.id.length > 64) return "id";
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.length > 120)) return "name";
  const blocks = input.blocks;
  if (!Array.isArray(blocks) || blocks.length > LPO_MAX_BLOCKS) return "blocks";
  for (const b of blocks) {
    if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "name" && k !== "selectors")) return "block";
    const { name, selectors } = b as { name?: unknown; selectors?: unknown };
    if (typeof name !== "string" || !name || name.length > 120) return "block";
    if (!Array.isArray(selectors) || !selectors.length || selectors.length > 5 || selectors.some((x) => typeof x !== "string" || !BLOCK_SELECTOR_RE.test(x))) return "selector";
  }
  return null;
}

/**
 * 接口回来的 { domains: [{ domain, … }], crossAnyDomain? } → 采集域名列表（去空、最多 200 条）与「不限域名」（档案开了 crossAnyDomain 时 SDK 全放开）
 */
export function trackingDomainList(v: unknown): { domains: string[]; crossAnyDomain: boolean } {
  const o = (v && typeof v === "object" ? v : {}) as { domains?: unknown; crossAnyDomain?: unknown };
  const list = Array.isArray(o.domains) ? o.domains : [];
  return {
    domains: list
      .map((x) => (x && typeof x === "object" ? String((x as { domain?: unknown }).domain ?? "").trim() : ""))
      .filter(Boolean)
      .slice(0, 200),
    crossAnyDomain: o.crossAnyDomain === true,
  };
}

export type PtengineLogin = { token: string; accountId: string; uid: string; email: string; area: "JP" | "EN"; onlyPti: boolean; needSecondVerification: boolean };
export type PtengineProfileInfo = { sid: string; name: string; area: string; domains: string[]; primaryDomain: string; timeZone: string; role: string };

const gqlError = (status: number, body: any): PtengineError => {
  const code = errorCodeOf(body) || (status >= 500 ? "PTX_SERVICE_ERROR" : "UNKNOWN");
  const message = String(body?.message ?? body?.errors?.[0]?.message ?? "").slice(0, 300);
  return new PtengineError(status, code, message);
};

/** 账号登录（密码由调用方先 md5） */
export async function ptengineLogin(email: string, passwordMd5: string, signal?: AbortSignal): Promise<PtengineLogin> {
  const r = await ptengineJson({ path: "/graphql", body: { operationName: "newPtengineLogin", query: LOGIN_QUERY, variables: { data: { remeberMe: false }, where: { email, password: passwordMd5 } } }, ...(signal ? { signal } : {}) });
  const a = r.body?.data?.newPtengineLogin;
  if (r.status >= 300 || !a || r.body?.errors?.length) throw gqlError(r.status, r.body);
  if (typeof a.token !== "string" || !a.token) throw new PtengineError(502, "NO_TOKEN", "");
  return {
    token: a.token,
    accountId: String(a.id ?? ""),
    uid: String(a.ptiUid ?? ""),
    email: String(a.email ?? email),
    area: a.area === "EN" ? "EN" : "JP",
    onlyPti: a.onlyPti === true,
    needSecondVerification: a.needSecondVerification === true,
  };
}

/** 二次验证：验证码对 → true */
export async function ptengineVerifyCode(token: string, code: string, signal?: AbortSignal): Promise<boolean> {
  const r = await ptengineJson({ path: "/graphql", token, body: { operationName: "googleSecondVerification", query: VERIFY_QUERY, variables: { code } }, ...(signal ? { signal } : {}) });
  if (r.status >= 300 || r.body?.errors?.length) throw gqlError(r.status, r.body);
  return r.body?.data?.googleSecondVerification === "success";
}

const splitDomains = (s: unknown): string[] =>
  String(s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 200);

/** 这份凭证能看到的档案 */
export async function ptengineProfiles(token: string, accountId: string, signal?: AbortSignal): Promise<PtengineProfileInfo[]> {
  const r = await ptengineJson({ path: "/graphql", token, uid: accountId, body: { operationName: "profilesByPermission", query: PROFILES_QUERY, variables: { input: { permissionName: PROFILE_PERMISSION } } }, ...(signal ? { signal } : {}) });
  const list = r.body?.data?.profilesByPermission;
  if (r.status >= 300 || !Array.isArray(list) || r.body?.errors?.length) throw gqlError(r.status, r.body);
  return list
    .filter((p: any) => p && typeof p.sid === "string" && /^[a-z0-9]{1,32}$/i.test(p.sid))
    .map((p: any) => ({
      sid: String(p.sid),
      name: String(p.name ?? p.sid).slice(0, 200) || String(p.sid),
      area: p.area === "EN" ? "EN" : "JP",
      domains: splitDomains(p.domain),
      primaryDomain: splitDomains(p.primaryDomain)[0] ?? splitDomains(p.domain)[0] ?? "",
      timeZone: String(p.timeZone ?? "").slice(0, 64),
      role: String(p.userRole ?? "").slice(0, 32),
    }));
}

/** 续期：换一枚有效期计满的新令牌 */
export async function ptengineRenew(token: string, signal?: AbortSignal): Promise<string> {
  const r = await ptengineJson({ method: "POST", path: "/renewAuthToken", token, ...(signal ? { signal } : {}) });
  if (r.status >= 300 || typeof r.body?.token !== "string" || !r.body.token) throw gqlError(r.status, r.body);
  return r.body.token;
}
