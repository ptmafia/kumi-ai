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
import { isHostError, normalizeHost } from "../../../shared/domains/host.ts";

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
 * 登记 / 删除采集域名的正文检查：文档只能是上面对应的那一份、变量只有 { sid, domain }，domain 是规范化好的主机名（小写 ASCII、不带协议 / 端口 / 路径 / 通配符、不是 IP，
 * 与 Kumi 收客户域名同一套规则 shared/domains/host.ts normalizeHost；本地云放行 *.localhost）。sid 与档案的核对在 proxy.ts 通用的站点编号核对里。有问题返回说明，没问题 null。
 */
export function trackingDomainInputProblem(query: string, variables: Record<string, unknown>, doc: string, rules: { allowLocalhost: boolean }): string | null {
  if (query !== doc) return "document";
  const keys = Object.keys(variables).sort();
  if (keys.length !== 2 || keys[0] !== "domain" || keys[1] !== "sid") return "variables";
  if (typeof variables.sid !== "string" || !variables.sid) return "sid";
  const d = variables.domain;
  if (typeof d !== "string") return "domain";
  const n = normalizeHost(d, { allowLocalhost: rules.allowLocalhost });
  if (isHostError(n) || n.ascii !== d) return "domain";
  return null;
}

/**
 * 站内触达的前提检查读档案套餐（server/integrations/ptengine/package.ts，计划 Task 26）：只取站内触达用得到的几项权限与用量——
 * 施策数上限 campaigns（CREATE_CAMPAIGN，-1 不限）与已用、按人群投放 useCampaignUserGroupAndSession、JS 触发 useCampaignJSTrigger、A/B useCampaignAbTest、
 * 本月投放人数配额 monthlyCampaignViewUsers 与已用（backend np-package.graphql:298-319 PtxPrivilegeType、:339-343 PtxPrivilegeUsageType，:162-183 NpProfilePackageInfoType；
 * np-package.service.ts:609-633 buildPtxPrivilegeType、:392-404 buildPtxPrivilegeUsageType）。不取价格、账单那些。
 */
export const NP_PACKAGE_PTX_QUERY =
  "query getProfileNpPackageInfo($profileId: String!) { getProfileNpPackageInfo(profileId: $profileId) { sid ptxPrivilege { campaigns useCampaignAbTest useCampaignUserGroupAndSession useCampaignJSTrigger monthlyCampaignViewUsers } ptxPrivilegeUsage { campaigns monthlyCampaignViewUsers } } }";
/**
 * 旧套餐体系的档案（Ptengine 新套餐表 np_package_profile 里没有它：getProfileNpPackageInfo 返回 null，np-package.service.ts:272-275 / :1451-1454 isUseNpPackageProfile）
 * 读旧套餐：backend package.resolver.ts:47-53 getProfilePackage(profileId, skipMonthlyActiveUsers)（只过 AuthenticationGuard）→ package.service.ts:653-733
 * getProfilePackageAllInfoByProfileId：privilege { campaigns（CREATE_CAMPAIGN，-1 不限）, useABTest（USE_AB_TEST） }、usage { campaigns（countEngageByProfileId） }；
 * 旧套餐表里也没有这个档案时 privilege / usage 是 null。skipMonthlyActiveUsers: true 不去算月活（省一次统计查询）。内部只读，只认逐字一致的这一份文档。
 */
export const PTX_LEGACY_PACKAGE_QUERY =
  "query getProfilePackage($profileId: String!) { getProfilePackage(profileId: $profileId, skipMonthlyActiveUsers: true) { sid privilege { campaigns useABTest } usage { campaigns } } }";
/**
 * 区块配置（Ptengine page-analysis，backend src/components/page-analysis；计划 Task 12 评审修正、检查点 CP-4）：
 * Ptengine 的区块分析（composite-query landing-page-blocks.handler.ts loadBlockConfigs → getPageAnalysisConfigs）读 page_config_index / page_block_config，
 * 曝光与流失按每块的 yStart / yEnd 算；一份配置 = 档案 × 规范化地址（handleUrl：去协议、去 www.、去 ?#、去尾斜杠）× 设备 × engageVersion '' × historyHeatmap ''。
 * 只用这四个文档，服务端内部写（proxy.ts callInternalGraphql）只认它们逐字一致的写法，正文只收区块配置那几个字段（blockConfigInputProblem）：
 *   - getSlpoConfigs(where)：查（Kumi 自己调时不带 blockScreenshot——带了 Ptengine 会调截图服务并回写库，page-analysis.service.ts:332-360）；
 *   - createSlpoConfig(input)：只建配置索引、不带 blocks（带 blocks 时 Ptengine 无条件读 blockScreenshot.url 并截图，page-analysis.service.ts:676-683）；
 *     同键已存在时返回已有的那份（:584-643）；
 *   - updateSlpoConfig({ id, name, blocks })：按配置 id 先删后插 blocks（整份覆盖，:761-856），不带 elements 就不动 Ptengine 那边配的元素，
 *     不带 blockScreenshot 不截图；name 为空时不改名（updateLpoConfigName :1121）；出错返回 false 而不是抛错（要严格判 true）；
 *   - deletePageAnalysisBE([{ id, blocks: [{ id, name }] }])：按块 id 删（:1188-1218），页面离开这个地址 / 档案时清掉 Kumi 写的区块。
 * 每块 { name, yStart, yEnd, elements: [{ selector: '[data-pt-block="<块 id>"]', content: <区块名>, bottom: yEnd }] }。
 */
export const SLPO_CONFIGS_QUERY =
  "query getSlpoConfigs($where: [PageAnalysisConfigInput!]!) { getSlpoConfigs(where: $where) { id profileId url originalUrl deviceType engageVersion historyHeatmap blocks { id name yStart yEnd elements { selector } } } }";
export const SLPO_CREATE_MUTATION = "mutation createSlpoConfig($input: PageAnalysisConfigInput!) { createSlpoConfig(input: $input) { id profileId url deviceType } }";
export const SLPO_SAVE_MUTATION = "mutation updateSlpoConfig($input: PageAnalysisConfigSavingInput!) { updateSlpoConfig(input: $input) }";
export const SLPO_DELETE_BLOCKS_MUTATION = "mutation deletePageAnalysisBE($input: [PageAnalysisConfigSavingInput!]!) { deletePageAnalysisBE(input: $input) }";
// i18n-ignore：结构 · Ptengine 体验记录版本编号（uuid；A/B 测试版本 B 的区块配置桶 engageVersion；没命中就拒绝）
export const ENGAGE_VERSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 区块配置写哪几种设备（Ptengine DeviceEnum） */
export const SLPO_DEVICES = ["PC", "MOBILE"] as const;
/** 一份配置最多多少块（Kumi 页面的顶层区块） */
export const SLPO_MAX_BLOCKS = 200;
// i18n-ignore：结构 · Kumi 区块选择器 [data-pt-block="<块 id>"] 的固定写法（没命中就不是 Kumi 写的区块，拒绝 / 不当成 Kumi 的）
export const KUMI_BLOCK_SELECTOR_RE = /^\[data-pt-block="[a-z][a-z0-9_-]{1,31}"\]$/;

const isInt = (v: unknown, max = 2 ** 31) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < max;
const plainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 区块配置写入的正文检查：mutation 只能是上面三个文档之一、变量只有 input、input 只收区块配置的字段；
 * 每块只有 name / yStart / yEnd / elements（删除时只有 id / name），elements 只有 Kumi 区块选择器。有问题返回说明（调用方拒绝），没问题 null。
 */
export function blockConfigInputProblem(query: string, variables: Record<string, unknown>): string | null {
  const keys = Object.keys(variables);
  if (keys.length !== 1 || keys[0] !== "input") return "variables";
  const input = variables.input;
  if (query === SLPO_DELETE_BLOCKS_MUTATION) {
    if (!Array.isArray(input) || !input.length || input.length > 4) return "input";
    for (const c of input) {
      if (!plainObj(c) || Object.keys(c).some((k) => k !== "id" && k !== "blocks") || !isInt(c.id) || !Array.isArray(c.blocks) || c.blocks.length > SLPO_MAX_BLOCKS) return "target";
      if (c.blocks.some((b) => !plainObj(b) || Object.keys(b).some((k) => k !== "id" && k !== "name") || !isInt(b.id) || typeof b.name !== "string")) return "block";
    }
    return null;
  }
  const create = query === SLPO_CREATE_MUTATION;
  if (!create && query !== SLPO_SAVE_MUTATION) return "document";
  if (!plainObj(input)) return "input";
  // engageVersion：A/B 测试版本 B 的配置桶（Ptengine 体验记录里版本 B 的编号，page-analysis.service.ts:388 / :594-632 按它分桶；Task 23）
  const allowed = create ? ["profileId", "url", "deviceType", "name", "engageVersion"] : ["id", "name", "blocks"];
  if (Object.keys(input).some((k) => !allowed.includes(k))) return "field";
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.length > 120)) return "name";
  if (create) {
    if (typeof input.profileId !== "string" || typeof input.url !== "string" || !/^https?:\/\//.test(input.url) || input.url.length > 2048) return "target";
    if (!(SLPO_DEVICES as readonly unknown[]).includes(input.deviceType)) return "device";
    if (input.engageVersion !== undefined && !(typeof input.engageVersion === "string" && ENGAGE_VERSION_ID_RE.test(input.engageVersion))) return "engage_version";
    return null;
  }
  if (!isInt(input.id)) return "id";
  const blocks = input.blocks;
  if (!Array.isArray(blocks) || blocks.length > SLPO_MAX_BLOCKS) return "blocks";
  for (const b of blocks) {
    if (!plainObj(b) || Object.keys(b).some((k) => !["name", "yStart", "yEnd", "elements"].includes(k))) return "block";
    if (typeof b.name !== "string" || !b.name || b.name.length > 120 || !isInt(b.yStart, 1_000_000) || !isInt(b.yEnd, 1_000_000) || (b.yEnd as number) <= (b.yStart as number)) return "block";
    const els = b.elements;
    if (!Array.isArray(els) || els.length !== 1) return "selector";
    const e = els[0];
    if (!plainObj(e) || Object.keys(e).some((k) => !["selector", "content", "bottom"].includes(k)) || typeof e.selector !== "string" || !KUMI_BLOCK_SELECTOR_RE.test(e.selector) || typeof e.content !== "string" || e.content.length > 120 || !isInt(e.bottom, 1_000_000)) return "selector";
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

/** 区块配置查询的正文检查：只认 SLPO_CONFIGS_QUERY，where 每项只有 profileId / url / deviceType / engageVersion（版本 B 的配置桶）（不收 blockScreenshot：带了 Ptengine 会截图并回写库） */
export function blockConfigQueryProblem(query: string, variables: Record<string, unknown>): string | null {
  if (query !== SLPO_CONFIGS_QUERY) return "document";
  const keys = Object.keys(variables);
  if (keys.length !== 1 || keys[0] !== "where" || !Array.isArray(variables.where) || !variables.where.length || variables.where.length > 4) return "variables";
  for (const w of variables.where) {
    if (!plainObj(w) || Object.keys(w).some((k) => !["profileId", "url", "deviceType", "engageVersion"].includes(k))) return "where";
    if (w.engageVersion !== undefined && !(typeof w.engageVersion === "string" && ENGAGE_VERSION_ID_RE.test(w.engageVersion))) return "where";
  }
  return null;
}
