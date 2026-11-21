// Ptengine 代理（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §14「代理」、§15.2、调研 2026-11-21-ptengine-heatmap-experience-insight.md §5）：
//   POST /api/ptengine/:profileAssetId/graphql      → Ptengine 后端 /graphql
//   *    /api/ptengine/:profileAssetId/rest/<path>  → Ptengine 后端 /<path>
// 权限全部在 Kumi：读 = 能看到这个档案资产；写 = 能编辑 + 请求带 X-Kumi-Confirm: write（界面上人点了确认才带）+ 审计。只给登录用户（不收 API Key）。
// 服务端用档案连接凭证补上 Authorization / uid / sid / ts / ptengine-page-path；调用方带来的身份头（Authorization、Cookie、uid、sid、
// x-internal-*、x-account-id……）一律丢掉，只转发白名单里的几个头。Ptengine 后端对 sid 越权大多只记日志不拦（调研 §5），
// 所以 Kumi 这一侧把请求里出现的所有 sid / profileId / profile_id（请求头、查询串、JSON 正文任意深度、GraphQL 查询里的字面量）都核对一遍，
// 必须是这个档案的 sid。登录、二次验证、续期、取账号密码摘要、免鉴权的写接口一律不经代理。
// 请求正文上限 50MB、到响应头 120 秒（与 Ptengine 网关一致）；SSE / 非 JSON 的响应原样边收边转、不缓冲；
// JSON 响应读完后看错误码：凭证不认了（401、PTX_UNAUTHORIZED、UNAUTHENTICATED，或过期后的 PTX_FORBIDDEN）→ 档案标「需要重新连接」并通知管理者，
// 回 409 ptengine_reconnect；PTX_PROFILE_2FA_* 原样交回，另加 X-Kumi-Ptengine-Notice 头提示到 Ptengine 完成档案验证。
// 多节点：没有进程内的正确性状态（凭证在库），限流用共享计数（server/cluster/ratelimit.ts，按工作空间与档案）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { ApiError, audit, fail, type Context } from "../../store";
import { safeFetch } from "../../network.ts";
import { rateLimit } from "../../cluster/ratelimit.ts";
import { log } from "../../log";
import { msg } from "../../../shared/i18n/index.ts";
import { errorCodeOf, isAuthFailure, PTENGINE_TIMEOUT_MS, ptengineBackendUrl } from "./client.ts";
import { loadProfile, onCredentialRejected, profileToken, type LoadedProfile } from "./profiles.ts";

/** 请求正文上限（与 Ptengine 网关一致） */
export const PROXY_MAX_BODY = 50 * 1024 * 1024;
/** 缓冲读的 JSON 响应上限 */
const PROXY_MAX_RESPONSE = 50 * 1024 * 1024;
const envInt = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
};
/** 每分钟：每个工作空间合计、每个档案 */
const WORKSPACE_PER_MIN = () => envInt("PTENGINE_PROXY_WORKSPACE_PER_MIN", 600);
const PROFILE_PER_MIN = () => envInt("PTENGINE_PROXY_PROFILE_PER_MIN", 300);

/** 调用方能带过去的请求头（其余一律丢掉；身份相关的由服务端补） */
const FORWARD_HEADERS = new Set(["content-type", "accept", "accept-language", "traceid", "x-request-id"]);
/** 回给调用方的响应头 */
const RETURN_HEADERS = ["content-type", "cache-control", "etag", "last-modified", "content-disposition", "x-request-id"];
/** 请求里代表档案的键（正文任意深度、查询串、GraphQL 字面量） */
const SID_KEYS = new Set(["sid", "profileid", "profile_id", "profileids", "profile_ids", "sids"]);

/** 不经代理的 GraphQL 字段：登录 / 二次验证 / 账号密码与密钥 / 免鉴权的写 / 浮层令牌（只给 Ptengine 自己的浮层页）/ 内省 */
const DENIED_FIELDS = new Set([
  "newPtengineLogin",
  "googleSecondVerification",
  "logout",
  "getNewPtengineAccount",
  "getIntercomMessengerJwt",
  "updatePasswordFromNewPtengine",
  "updateAccountFromNewPtengine",
  "verifyPassword",
  "getQRCode",
  "verifyQRCode",
  "addSecondVerification",
  "deleteSecondVerification",
  "getSecondVerificationAuthStatus",
  "saveHeatMapPageConversionConfig",
  "getHeatMapConfigWithToken",
  "getHeatMapDataWithToken",
  "__schema",
  "__type",
]);
/** 不经代理的 REST 路径（前缀）：凭证由 Kumi 管（续期）、GraphQL 走专门的入口、Open API / OAuth / MCP 是别的鉴权方式 */
// i18n-ignore：结构 · 接口路径（不是自然语言）；没命中就不算禁止的路径，照常按读 / 写规则转发
const DENIED_REST = [/^\/renewauthtoken\b/i, /^\/graphql\b/i, /^\/logout\b/i, /^\/open-api\//i, /^\/oauth/i, /^\/\.well-known\//i, /^\/mcp\b/i, /^\/api\/custom-app\//i];
/** 用 POST 但只读的 REST 路径（其余 POST / PUT / PATCH / DELETE 都按写算） */
// i18n-ignore：结构 · 接口路径（不是自然语言）；没命中的 POST 按写算（要编辑权限与确认），只会更严
const READ_POSTS = [/^\/api\/v1\/data-query(\/(catalog|stream|dispatch))?$/i, /^\/insight$/i, /^\/schema-query\/(user-list|sql-query|process)$/i, /^\/api\/page-analysis\/[a-z0-9/-]+\/stream$/i];

// ---------------------------------------------------------------- GraphQL 粗解析（不引入 graphql 包：只认操作类型与根字段）

export type GraphqlShape = { operations: ("query" | "mutation" | "subscription")[]; fields: string[]; literalSids: string[] };

/**
 * 读出文档里的操作类型、每个操作的根字段名、查询文本里写死的 sid / profileId 字面量。
 * 跳过字符串、块字符串与注释；根层的片段展开（...）不认（展开里可能藏着不让调用的字段）→ 拒绝。
 */
export function analyzeGraphql(query: string): GraphqlShape {
  const src = String(query ?? "");
  const tokens: { t: string; v: string }[] = [];
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (/\s|,/.test(c)) {
      i++;
      continue;
    }
    if (src.startsWith('"""', i)) {
      const end = src.indexOf('"""', i + 3);
      const v = src.slice(i + 3, end < 0 ? src.length : end);
      tokens.push({ t: "str", v });
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let v = "";
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "\\") {
          v += src[j + 1] ?? "";
          j += 2;
          continue;
        }
        v += src[j++];
      }
      tokens.push({ t: "str", v });
      i = j + 1;
      continue;
    }
    if (src.startsWith("...", i)) {
      tokens.push({ t: "spread", v: "..." });
      i += 3;
      continue;
    }
    const m = /^[_A-Za-z][_0-9A-Za-z]*/.exec(src.slice(i, i + 200));
    if (m) {
      tokens.push({ t: "name", v: m[0] });
      i += m[0].length;
      continue;
    }
    const n = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i, i + 60));
    if (n) {
      tokens.push({ t: "num", v: n[0] });
      i += n[0].length;
      continue;
    }
    tokens.push({ t: "punct", v: c });
    i++;
  }
  const operations: GraphqlShape["operations"] = [];
  const fields: string[] = [];
  const literalSids: string[] = [];
  let depth = 0;
  let paren = 0;
  let def: "op" | "fragment" | null = null;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    // 字面量参数：sid: "…" / profileId: "…"
    if (tok.t === "name" && SID_KEYS.has(tok.v.toLowerCase()) && tokens[k + 1]?.v === ":" && tokens[k + 2]?.t === "str") literalSids.push(tokens[k + 2].v);
    if (tok.t === "name" && SID_KEYS.has(tok.v.toLowerCase()) && tokens[k + 1]?.v === ":" && tokens[k + 2]?.v === "[") {
      for (let j = k + 3; j < tokens.length && tokens[j].v !== "]"; j++) if (tokens[j].t === "str") literalSids.push(tokens[j].v);
    }
    // 变量的默认值：($sid: String = "…")——不传变量时 Ptengine 用默认值，同样要核对
    if (tok.v === "$" && tokens[k + 1]?.t === "name" && SID_KEYS.has(tokens[k + 1].v.toLowerCase())) {
      for (let j = k + 2; j < tokens.length && tokens[j].v !== "$" && tokens[j].v !== ")"; j++)
        if (tokens[j].v === "=") {
          for (let m = j + 1; m < tokens.length && tokens[m].v !== "$" && tokens[m].v !== ")"; m++) if (tokens[m].t === "str") literalSids.push(tokens[m].v);
          break;
        }
    }
    if (depth === 0 && paren === 0) {
      if (tok.t === "name" && (tok.v === "query" || tok.v === "mutation" || tok.v === "subscription")) {
        operations.push(tok.v);
        def = "op";
        continue;
      }
      if (tok.t === "name" && tok.v === "fragment") {
        def = "fragment";
        continue;
      }
      if (tok.v === "{" && def === null) {
        operations.push("query");
        def = "op";
      }
    }
    if (tok.v === "(") paren++;
    else if (tok.v === ")") paren = Math.max(0, paren - 1);
    else if (tok.v === "{" && paren === 0) depth++;
    else if (tok.v === "}" && paren === 0) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) def = null;
    } else if (depth === 1 && paren === 0 && def === "op") {
      if (tok.t === "spread") throw new ApiError(400, msg("GraphQL 根层不能用片段展开，请直接写字段"), { code: "ptengine_graphql_unsupported" });
      if (tok.t === "name" && tokens[k - 1]?.v !== "@" && tokens[k - 1]?.v !== ":") {
        // 别名：alias: field —— 取冒号后面的真名
        if (tokens[k + 1]?.v === ":" && tokens[k + 2]?.t === "name") {
          fields.push(tokens[k + 2].v);
          k += 2;
        } else fields.push(tok.v);
      }
    }
  }
  if (!operations.length) throw new ApiError(400, msg("看不懂这段 GraphQL"), { code: "ptengine_graphql_unsupported" });
  return { operations, fields, literalSids };
}

/** JSON 正文 / 变量里所有 sid 类的值 */
export function sidValues(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 40 || out.length > 1000) return out;
  if (Array.isArray(v)) for (const x of v) sidValues(x, out, depth + 1);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SID_KEYS.has(k.toLowerCase())) {
        if (typeof x === "string" || typeof x === "number") out.push(String(x));
        else if (Array.isArray(x)) for (const y of x) if (typeof y === "string" || typeof y === "number") out.push(String(y));
          else sidValues(y, out, depth + 1);
        else sidValues(x, out, depth + 1);
      } else sidValues(x, out, depth + 1);
    }
  return out;
}

const sidMismatch = (values: string[], sid: string) => values.find((x) => x.trim() !== sid);

function rejectSid(p: LoadedProfile): never {
  fail(403, "这次请求里带了不属于档案「{name}」的站点编号：经 Kumi 只能查这个档案自己的数据", { name: p.asset.name }, { code: "ptengine_sid_mismatch" });
}

export type ForwardRequest = {
  kind: "graphql" | "rest";
  method: string;
  /** rest：Ptengine 后端路径（以 / 开头，可带查询串）；graphql 忽略 */
  path: string;
  /** 调用方的请求头（小写键）；只有白名单里的会转发 */
  headers: Record<string, string | string[] | undefined>;
  body: Buffer | null;
};

export type Classified = { write: boolean; label: string };

/** 校验并分类：不让调用的拒绝；sid 不对拒绝；返回读 / 写与审计里写的标签 */
export function classifyRequest(p: LoadedProfile, r: ForwardRequest): Classified {
  const sid = p.row.sid;
  const ct = String(r.headers["content-type"] ?? "").toLowerCase();
  // 头里的 sid（会被丢掉，但带错了说明调用方以为在查别的档案）
  for (const h of ["sid", "profile-id", "profileid"]) {
    const v = r.headers[h];
    if (typeof v === "string" && v.trim() && v.trim() !== sid) rejectSid(p);
  }
  if (r.kind === "graphql") {
    if (r.method !== "POST") fail(405, "GraphQL 只接受 POST");
    if (!ct.includes("application/json")) fail(415, "GraphQL 请求要用 JSON 正文");
    let body: { query?: unknown; variables?: unknown; operationName?: unknown };
    try {
      body = JSON.parse((r.body ?? Buffer.alloc(0)).toString("utf8"));
    } catch {
      fail(400, "请求正文不是合法的 JSON");
    }
    if (Array.isArray(body!) || !body! || typeof body!.query !== "string") fail(400, "GraphQL 请求要带 query（不支持批量）");
    const shape = analyzeGraphql(body!.query as string);
    if (shape.operations.includes("subscription")) fail(400, "不支持 GraphQL 订阅");
    const denied = shape.fields.find((f) => DENIED_FIELDS.has(f));
    if (denied) fail(403, "「{field}」不能经 Kumi 调用", { field: denied }, { code: "ptengine_denied" });
    if (sidMismatch([...shape.literalSids, ...sidValues(body!.variables)], sid) !== undefined) rejectSid(p);
    const write = shape.operations.includes("mutation");
    return { write, label: `graphql ${write ? "mutation" : "query"} ${[...new Set(shape.fields)].slice(0, 8).join(",")}` };
  }
  // REST
  let url: URL;
  try {
    url = new URL(r.path, "http://ptengine.invalid");
  } catch {
    fail(400, "接口路径不对");
  }
  const path = url!.pathname.replace(/\/{2,}/g, "/");
  if (path.split("/").some((seg) => seg === ".." || seg === ".")) fail(400, "接口路径不对");
  if (DENIED_REST.some((re) => re.test(path))) fail(403, "「{path}」不能经 Kumi 调用", { path }, { code: "ptengine_denied" });
  const qs: string[] = [];
  for (const [k, v] of url!.searchParams) if (SID_KEYS.has(k.toLowerCase())) qs.push(v);
  if (sidMismatch(qs, sid) !== undefined) rejectSid(p);
  if (r.body?.length) {
    if (ct.includes("application/json")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(r.body.toString("utf8"));
      } catch {
        fail(400, "请求正文不是合法的 JSON");
      }
      if (sidMismatch(sidValues(parsed), sid) !== undefined) rejectSid(p);
    } else if (ct.includes("application/x-www-form-urlencoded")) {
      const form = new URLSearchParams(r.body.toString("utf8"));
      const vals: string[] = [];
      for (const [k, v] of form) if (SID_KEYS.has(k.toLowerCase())) vals.push(v);
      if (sidMismatch(vals, sid) !== undefined) rejectSid(p);
    } else fail(415, "经 Kumi 转发的请求正文只支持 JSON 或表单编码", undefined, { code: "ptengine_body_unsupported" });
  }
  const m = r.method.toUpperCase();
  const write = !(m === "GET" || m === "HEAD" || (m === "POST" && READ_POSTS.some((re) => re.test(path))));
  return { write, label: `${m} ${path}`.slice(0, 200) };
}

/** 要转发的请求头：白名单 + 服务端补的身份 */
function outgoingHeaders(p: LoadedProfile, token: string, r: ForwardRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers)) {
    const key = k.toLowerCase();
    if (!FORWARD_HEADERS.has(key) || typeof v !== "string") continue;
    if (/[\r\n]/.test(v)) continue;
    out[key] = v.slice(0, 500);
  }
  if (r.kind === "graphql") out["content-type"] = "application/json";
  out.authorization = `Bearer ${token}`;
  out.uid = p.row.accountId;
  out.sid = p.row.sid;
  out.ts = String(Date.now());
  // 档案级二次验证（Ptengine Profile2FAGuard 按这个头认档案）：照实告诉 Ptengine 在哪个档案里，档案开了二次验证时照样生效
  out["ptengine-page-path"] = `/${p.row.sid}/kumi`;
  return out;
}

/** 限流（共享计数）：按工作空间合计与按档案 */
async function limit(ctx: Context, id: string): Promise<void> {
  for (const [key, n] of [
    [`ptengine-proxy:w:${ctx.workspaceId}`, WORKSPACE_PER_MIN()],
    [`ptengine-proxy:p:${id}`, PROFILE_PER_MIN()],
  ] as const) {
    const r = await rateLimit(key, n, 60_000);
    if (!r.ok) throw new ApiError(429, msg("经 Kumi 调 Ptengine 太频繁了，{n} 秒后再试"), { params: { n: r.retryAfter }, retryAfter: r.retryAfter, code: "ptengine_rate_limited" });
  }
}

export type Forwarded = { status: number; headers: Headers; body: ReadableStream<Uint8Array> | null; json?: unknown; text?: string };

/** 凭证失效的判断：401 / PTX_UNAUTHORIZED / UNAUTHENTICATED；PTX_FORBIDDEN 只在令牌已过期时算（别的 PTX_FORBIDDEN 是权限问题） */
function credentialRejected(p: LoadedProfile, status: number, code: string): boolean {
  if (isAuthFailure(status, code)) return true;
  return code === "PTX_FORBIDDEN" && Number(p.row.tokenExpiresAt) <= Date.now();
}

const reconnectError = (p: LoadedProfile) =>
  new ApiError(409, msg("Ptengine 档案「{name}」的连接已失效：请档案的管理者在档案详情里点「重新连接」，重新登录一次 Ptengine"), { params: { name: p.asset.name }, code: "ptengine_reconnect", details: { profileId: p.asset.id } });

/**
 * 转发一次（HTTP 代理与服务端取数共用）：校验与分类在调用方做完（classifyRequest）。
 * JSON 响应读完（≤ 50MB）再判断错误码；SSE 与其他类型原样交回流。
 */
export async function forward(p: LoadedProfile, r: ForwardRequest, o: { signal?: AbortSignal; readJson?: boolean } = {}): Promise<Forwarded> {
  const token = profileToken(p);
  const target = r.kind === "graphql" ? "/graphql" : r.path.startsWith("/") ? r.path : `/${r.path}`;
  let res: Response;
  try {
    res = await safeFetch(`${ptengineBackendUrl()}${target}`, {
      method: r.method,
      headers: outgoingHeaders(p, token, r),
      ...(r.body?.length ? { body: r.body as unknown as BodyInit } : {}),
      maxBodyBytes: PROXY_MAX_BODY,
      timeoutMs: PTENGINE_TIMEOUT_MS,
      // 流式：到响应头 120 秒，之后相邻两块数据之间最长 120 秒（SSE 长回答不被拦腰截断）
      idleTimeoutMs: PTENGINE_TIMEOUT_MS,
      ...(o.signal ? { signal: o.signal } : {}),
    });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    if (e instanceof ApiError && e.status === 400) throw e;
    const timeout = (e as { name?: string })?.name === "TimeoutError";
    throw timeout ? new ApiError(504, msg("Ptengine 这次没有在时限内返回，稍后再试"), { code: "ptengine_timeout" }) : new ApiError(502, msg("连不上 Ptengine，稍后再试"), { code: "ptengine_unreachable" });
  }
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  const isJson = ct.includes("json") || (!ct && res.status >= 400);
  if (!isJson || ct.includes("event-stream")) {
    if (res.status === 401) {
      await res.body?.cancel().catch(() => {});
      await onCredentialRejected(p.row.workspaceId, p.row);
      throw reconnectError(p);
    }
    return { status: res.status, headers: res.headers, body: res.body };
  }
  const buf = await readCapped(res, PROXY_MAX_RESPONSE);
  const text = buf.toString("utf8");
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = undefined;
  }
  const code = errorCodeOf(json);
  if (credentialRejected(p, res.status, code)) {
    await onCredentialRejected(p.row.workspaceId, p.row);
    throw reconnectError(p);
  }
  return { status: res.status, headers: res.headers, body: null, json, text };
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel().catch(() => {});
        throw new ApiError(502, msg("Ptengine 返回的内容超过 50MB，请缩小查询范围"), { code: "ptengine_too_large" });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/** 读请求正文（≤ 50MB） */
async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > PROXY_MAX_BODY) fail(413, "请求正文超过 50MB");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > PROXY_MAX_BODY) fail(413, "请求正文超过 50MB");
    chunks.push(b);
  }
  return size ? Buffer.concat(chunks) : null;
}

/**
 * HTTP 入口：/api/ptengine/:id/graphql 与 /api/ptengine/:id/rest/<path>。
 * 返回 true 表示已经写完响应。
 */
export async function handleProxy(req: IncomingMessage, res: ServerResponse, ctx: Context, id: string, kind: "graphql" | "rest", restPath: string, search: string): Promise<boolean> {
  if (ctx.apiKeyId) fail(403, "Ptengine 代理需要登录使用，不接受 API Key");
  const method = (req.method || "GET").toUpperCase();
  const p = await loadProfile(ctx, id, "view");
  const fr: ForwardRequest = { kind, method, path: kind === "rest" ? `/${restPath.replace(/^\/+/, "")}${search}` : "/graphql", headers: req.headers as Record<string, string | string[] | undefined>, body: method === "GET" || method === "HEAD" ? null : await readBody(req) };
  const cls = classifyRequest(p, fr);
  if (cls.write) {
    if (p.asset.permission !== "edit" && p.asset.permission !== "manage") fail(403, "你对档案「{name}」只有查看权限，不能经它改 Ptengine 里的东西", { name: p.asset.name }, { code: "ptengine_write_forbidden" });
    if (String(req.headers["x-kumi-confirm"] ?? "").toLowerCase() !== "write")
      fail(428, "这是会改动 Ptengine 数据的请求，需要先确认（请求头 X-Kumi-Confirm: write）", undefined, { code: "ptengine_write_confirm" });
  }
  await limit(ctx, id);
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ac.abort();
  });
  let out: Forwarded;
  try {
    out = await forward(p, fr, { signal: ac.signal });
  } catch (e) {
    if (cls.write) await audit(ctx, "ptengine.proxy.write", id, { name: p.asset.name, sid: p.row.sid, request: cls.label, ok: false, error: e instanceof ApiError ? e.code ?? e.status : "error" });
    throw e;
  }
  if (cls.write) await audit(ctx, "ptengine.proxy.write", id, { name: p.asset.name, sid: p.row.sid, request: cls.label, status: out.status });
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  for (const h of RETURN_HEADERS) {
    const v = out.headers.get(h);
    if (v) headers[h] = v;
  }
  const code = out.json !== undefined ? errorCodeOf(out.json) : "";
  if (code.startsWith("PTX_PROFILE_2FA_")) headers["X-Kumi-Ptengine-Notice"] = "profile_2fa";
  if (out.body) {
    // 原样边收边转：SSE 立刻刷出去（不缓冲、不压缩）
    if ((headers["content-type"] ?? "").includes("event-stream")) headers["X-Accel-Buffering"] = "no";
    res.writeHead(out.status, headers);
    res.flushHeaders?.();
    const stream = Readable.fromWeb(out.body as never);
    let sent = 0;
    const sse = (headers["content-type"] ?? "").includes("event-stream");
    stream.on("data", (c: Buffer) => {
      sent += c.length;
      if (!sse && sent > PROXY_MAX_RESPONSE) {
        log.warn("[ptengine] 代理响应超过 50MB，截断", { profileId: id });
        stream.destroy();
        res.destroy();
      }
    });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
    return true;
  }
  res.writeHead(out.status, headers);
  res.end(out.text ?? "");
  return true;
}

/**
 * 服务端自己调（本体取数、Agent 的只读工具）：同一套校验，只许读；返回解析好的 JSON。
 * system 上下文（定时任务）按系统身份放行，普通调用按调用者对档案的查看权限。
 */
export async function callProfileJson(ctx: Context, p: LoadedProfile, r: { kind: "graphql" | "rest"; method: string; path: string; body?: unknown }, o: { signal?: AbortSignal } = {}): Promise<{ status: number; json: unknown }> {
  const fr: ForwardRequest = {
    kind: r.kind,
    method: r.method.toUpperCase(),
    path: r.path,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: r.body === undefined ? null : Buffer.from(JSON.stringify(r.body)),
  };
  const cls = classifyRequest(p, fr);
  if (cls.write) fail(403, "这里只能读 Ptengine 的数据，改动要在界面里确认后做", undefined, { code: "ptengine_read_only" });
  await limit(ctx, p.asset.id);
  const out = await forward(p, fr, o);
  if (out.body) {
    await out.body.cancel().catch(() => {});
    return { status: out.status, json: null };
  }
  return { status: out.status, json: out.json ?? null };
}
