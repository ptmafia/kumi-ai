// 系统集成的定义与凭据信封（docs/superpowers/specs/2026-10-07-integrations-design.md §2）。
// 定义（资产的 config）可以被编辑者与 AI 改、会进版本历史，所以里面绝不能有密钥；凭据另存（全空间：资产的密钥列；每个人：integration_credentials），都是加密的 JSON 信封。
// 所有写入路径（通用 PUT、回滚、AI 的 save_integration）都经 store.ts validateResource → validateIntegration。
import { z } from "zod";
import { msg } from "../../shared/i18n/index.ts";
import type { CredentialEnvelope, IntegrationAction, IntegrationConfig } from "../../shared/types.ts";
import { fail, parse } from "../store";
import { privateHostAllowed, safeHeaders, validateUrl } from "../network";
import { PREVIEW_COMPONENTS, type PreviewSpec } from "../../shared/cards/types.ts";
import { LOOKUP_ID, LOOKUP_REF } from "../../shared/cards/preview.ts";
import { isPointer } from "../../shared/cards/values.ts";

export type { CredentialEnvelope, IntegrationAction, IntegrationConfig };

export const INTEGRATION_SLUG = /^[a-z][a-z0-9-]{1,39}$/;
export const ACTION_NAME = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_ACTIONS = 50;
export const MAX_SECRET_HEADERS = 10;
export const HEADER_NAME = /^[A-Za-z0-9-]{1,100}$/;
export const AWS_REGION = /^[a-z0-9-]{2,30}$/;
export const AWS_SERVICE = /^[a-z0-9-]{1,60}$/;
/** OAuth access token 的前缀（Bearer、token 之类，空字符串表示不带前缀） */
export const TOKEN_PREFIX = /^[A-Za-z0-9_-]{0,40}$/;
/**
 * 额外密钥请求头不能用的名字：认证 / 传输 / 请求体相关的头（盖掉会破坏认证或签名、或者被网络层丢掉），以及 AWS 签名自己的 X-Amz-*。
 */
const RESERVED_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "host",
  "cookie",
  "connection",
  "keep-alive",
  "content-length",
  "content-type",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "expect",
]);
export const reservedHeader = (name: string) => {
  const n = name.toLowerCase();
  return RESERVED_HEADERS.has(n) || n.startsWith("x-amz-") || n.startsWith("proxy-");
};

/** 写操作的预览声明（交互卡片 §3.7.1）：集成动作与应用工具（manifest v2）同一格式 */
export const previewDeclSchema = z
  .object({
    component: z.enum(PREVIEW_COMPONENTS),
    fields: z.record(z.union([z.string().max(500), z.number(), z.boolean()])),
    lookups: z
      .array(z.object({ id: z.string().regex(LOOKUP_ID), action: z.string().max(40), input: z.record(z.union([z.string().max(500), z.number(), z.boolean()])).optional() }))
      .max(3)
      .optional(),
    impact: z
      .array(z.object({ label: z.string().trim().min(1).max(40), value: z.string().max(500), format: z.enum(["count", "currency", "percent", "datetime", "text"]).optional() }))
      .max(4)
      .optional(),
    editable: z.array(z.string().max(500)).max(30).optional(),
  });

export const integrationActionSchema = z.object({
  name: z.string().regex(ACTION_NAME, msg("动作名只能用小写字母、数字和 _，以字母开头，不超过 40 个字符")),
  title: z.string().trim().min(1).max(100),
  description: z.string().max(2000).default(""),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().min(1).max(1000),
  input: z.record(z.any()).default({ type: "object", properties: {} }),
  effect: z.enum(["read", "write"]),
  approval: z.boolean().optional(),
  /** 写操作的预览（交互卡片 §3.7）：确认卡上显示「发出去的样子」，可以声明哪些参数允许用户改了再执行 */
  preview: previewDeclSchema.optional(),
  /** 不论方法都放进查询串的参数名（POST 接口也要查询参数时用，例如 Google Sheets 的 valueInputOption） */
  query: z
    .array(z.string().min(1).max(100))
    .max(50)
    .transform((names) => [...new Set(names)])
    .optional(),
  /** 响应格式：xml = RSS / Atom / XML 接口，引擎安全地转成 JSON（server/integrations/xml.ts）；不写 = JSON */
  responseFormat: z.enum(["json", "xml"]).optional(),
});

/** 集成定义。未知字段一律丢掉（不让密钥借别的字段名混进定义） */
export const integrationSchema = z.object({
  slug: z.string().regex(INTEGRATION_SLUG, msg("集成标识只能用小写字母、数字和 -，以字母开头，2–40 个字符")),
  description: z.string().max(2000).default(""),
  icon: z.string().max(60_000).optional(),
  docsUrl: z.string().max(2048).optional(),
  baseUrl: z.string().min(1).max(2048),
  auth: z.object({
    type: z.enum(["none", "api_key", "bearer", "basic", "oauth2", "aws_sigv4"]),
    in: z.enum(["header", "query"]).optional(),
    name: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).optional(),
    oauth: z
      .object({
        // authorization_code（默认）：用户在平台授权页同意后换 token；client_credentials：用 Client ID + Client Secret 直接向令牌地址换 token
        // （服务端对服务端，例如 Shopify 开发者后台的应用），不需要授权地址、回调地址，也没有 refresh token——过期前由引擎重新换
        grantType: z.enum(["authorization_code", "client_credentials"]).default("authorization_code"),
        authorizeUrl: z.string().max(2048).default(""),
        tokenUrl: z.string().min(1).max(2048),
        scopes: z.array(z.string().min(1).max(300)).max(100).default([]),
        // 可以先留空（K-02）：Kumi 不知道客户的 Client ID，由所有者在集成详情里登记（PUT /integrations/:id/oauth-app）
        clientId: z.string().trim().max(500).default(""),
        authParams: z.record(z.string().max(1000)).optional(),
        tokenAuth: z.enum(["body", "basic"]).default("body"),
        // access token 放进哪个请求头、带什么前缀（不填：Authorization: Bearer <token>；换了请求头又没写前缀时不带前缀，
        // 例如 Shopify 的 X-Shopify-Access-Token: <token>）
        tokenHeader: z.string().regex(HEADER_NAME, msg("令牌请求头名只能用字母、数字和 -")).optional(),
        tokenPrefix: z.string().regex(TOKEN_PREFIX, msg("令牌前缀只能是一个词（字母、数字、_ 和 -，最多 40 个字符），例如 Bearer；不要前缀就写空字符串")).optional(),
      })
      .optional(),
    // AWS SigV4：区域与服务名（例如 us-east-1 / ses），不是密钥；Access Key 在凭据里
    aws: z
      .object({
        region: z.string().regex(AWS_REGION, msg("AWS 区域只能用小写字母、数字和 -，例如 us-east-1")),
        service: z.string().regex(AWS_SERVICE, msg("AWS 服务名只能用小写字母、数字和 -，例如 ses")),
      })
      .optional(),
  }),
  // 额外的密钥请求头（例如 Google Ads 的 developer-token）：这里只有名字和说明，值在凭据信封的 headers 里
  secretHeaders: z
    .array(
      z.object({
        name: z.string().regex(HEADER_NAME, msg("请求头名只能用字母、数字和 -")),
        description: z.string().max(500).optional(),
        required: z.boolean().optional(),
        shared: z.boolean().optional(),
      }),
    )
    .max(MAX_SECRET_HEADERS)
    .optional(),
  credentialScope: z.enum(["workspace", "user"]).default("workspace"),
  headers: z.record(z.string().max(2000)).default({}),
  actions: z.array(integrationActionSchema).max(MAX_ACTIONS).default([]),
  status: z.enum(["draft", "ready"]).default("draft"),
});

/** 凭据信封：全空间存在资产的密钥列，每个人存在 integration_credentials.secret（都是加密后的 JSON） */
export const credentialEnvelopeSchema = z
  .object({
    apiKey: z.string().max(4000).optional(),
    token: z.string().max(4000).optional(),
    username: z.string().max(1000).optional(),
    password: z.string().max(4000).optional(),
    clientSecret: z.string().max(4000).optional(),
    oauth: z
      .object({
        accessToken: z.string().max(8000),
        refreshToken: z.string().max(8000).optional(),
        expiresAt: z.number().optional(),
        scope: z.string().max(4000).optional(),
      })
      .optional(),
    aws: z
      .object({
        accessKeyId: z.string().trim().min(1).max(200),
        secretAccessKey: z.string().trim().min(1).max(4000),
        sessionToken: z.string().trim().max(8000).optional(),
      })
      .strict()
      .optional(),
    /** 额外密钥请求头的值：键是小写头名；值不能有换行 */
    headers: z
      .record(z.string().regex(HEADER_NAME).transform((k) => k.toLowerCase()), z.string().max(4000).refine((v) => !/[\r\n\0]/.test(v)))
      .refine((h) => Object.keys(h).length <= MAX_SECRET_HEADERS)
      .optional(),
    /** 刷新失败、需要重新授权（服务端写入；接口传进来的会被丢掉） */
    needsReauth: z.boolean().optional(),
    /** 用 Kumi 的 Shopify 应用授权成功时记下的店铺（服务端写入；接口传进来的会被丢掉）：webhook 只认记了这家店的集成（安全复核 M1） */
    hostedShop: z.string().max(80).optional(),
  })
  .strict();

/** 解析凭据信封；错误信息里不带任何值（不能把密钥回显到响应或日志里） */
export function parseCredentialEnvelope(raw: string): CredentialEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    fail(400, "凭据格式不正确：需要 JSON 对象（apiKey、token、username、password、clientSecret、oauth、aws、headers）");
  }
  const r = credentialEnvelopeSchema.safeParse(value);
  if (!r.success) fail(400, "凭据格式不正确：需要 JSON 对象（apiKey、token、username、password、clientSecret、oauth、aws、headers）");
  return r.data!;
}

/** 名字像凭据的请求头 / 参数 */
const SECRET_NAME = /authorization|cookie|token|secret|key|password/i;

/** 收集 JSON Schema 里的每个属性（含嵌套的 properties / items），给密钥检查用 */
function eachProperty(schema: any, visit: (name: string, prop: any) => void, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 8) return;
  for (const [name, prop] of Object.entries<any>(schema.properties ?? {})) {
    visit(name, prop);
    eachProperty(prop, visit, depth + 1);
  }
  if (schema.items) eachProperty(schema.items, visit, depth + 1);
}
const hasPreset = (prop: any) =>
  !!prop && typeof prop === "object" && [prop.default, prop.const, ...(Array.isArray(prop.enum) ? prop.enum : []), ...(Array.isArray(prop.examples) ? prop.examples : [])].some((v) => typeof v === "string" && v.trim() !== "");

/**
 * 定义里不能有密钥：名字像凭据的固定请求头（Authorization、Cookie、*token*、*secret*、*key*、*password*，api_key 认证自己的参数名除外——它的值在连接时填）、
 * 值以 Bearer / Basic 开头的请求头、授权参数里的 secret / password、名字像凭据又带了默认值（default / const / enum / examples）的动作参数。
 */
export function assertNoSecretsInDefinition(cfg: IntegrationConfig): void {
  const authName = cfg.auth.type === "api_key" && cfg.auth.in === "header" ? (cfg.auth.name ?? "").toLowerCase() : "";
  for (const [name, value] of Object.entries(cfg.headers ?? {}))
    if (SECRET_NAME.test(name) || name.toLowerCase() === authName || /^\s*(bearer|basic)\s/i.test(value))
      fail(400, "集成定义里不能放密钥：请求头「{name}」请从 headers 里删掉，改在 secretHeaders 里声明，值由用户在连接时填写", { name });
  for (const name of Object.keys(cfg.auth.oauth?.authParams ?? {}))
    if (/secret|password/i.test(name)) fail(400, "集成定义里不能放密钥：授权参数「{name}」请删掉，凭据在连接时填写", { name });
  for (const a of cfg.actions)
    eachProperty(a.input, (name, prop) => {
      if (SECRET_NAME.test(name) && hasPreset(prop)) fail(400, "集成定义里不能放密钥：动作「{action}」的参数「{name}」不能带默认值或固定值", { action: a.name, name });
    });
}

/** https；运维显式放行的本地主机（ALLOW_PRIVATE_INTEGRATIONS）可以是 http——本地联调与测试用 */
export function secureUrl(value: string): URL | null {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if (u.protocol === "https:" || (u.protocol === "http:" && privateHostAllowed(u.hostname))) return u;
  return null;
}

/** 路径里的参数占位 {name} */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
export const pathParams = (path: string) => [...path.matchAll(PLACEHOLDER)].map((m) => m[1]);

/**
 * 动作路径：以 / 开头，不能有 //、反斜杠、. / .. 段（含百分号编码后的）、查询串或 #、空白；花括号只能是 {参数名}。
 * 这样拼到 baseUrl 后面不可能跑到别的主机或上级路径。
 */
export function safeActionPath(path: string): boolean {
  if (!path.startsWith("/") || /[\s?#\\]/.test(path) || path.includes("//")) return false;
  if (/[{}]/.test(path.replace(PLACEHOLDER, ""))) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path.replace(PLACEHOLDER, "x"));
  } catch {
    return false;
  }
  if (decoded.includes("//") || /[\\?#]/.test(decoded)) return false;
  return !decoded.split("/").some((seg) => seg === "." || seg === "..");
}

/**
 * 参数 JSON Schema 里写了 `const` 的参数在调用时强制取这个值（不论调用方传没传、传了什么）。
 * Agent 的工具参数校验会拒绝不等于 const 的值，但不会补上没传的；应用（kumi.integrations.call）、试调用、预览查数不走那道校验。
 * 所以统一在引擎拼请求前覆盖：例如 Shopify 的固定 GraphQL 查询（`query` 是 const），任何调用方都不能借读动作换成 mutation。
 * 嵌套对象的 const 在调用方传了这个对象时一并覆盖；返回新对象，不改调用方的输入。
 */
export function applyConstInputs(schema: unknown, input: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = { ...input };
  const props = schema && typeof schema === "object" ? (schema as { properties?: unknown }).properties : undefined;
  if (!props || typeof props !== "object" || depth > 8) return out;
  for (const [name, prop] of Object.entries(props as Record<string, any>)) {
    if (!prop || typeof prop !== "object") continue;
    if (Object.hasOwn(prop, "const")) out[name] = structuredClone(prop.const);
    else if (prop.properties && out[name] && typeof out[name] === "object" && !Array.isArray(out[name]))
      out[name] = applyConstInputs(prop, out[name] as Record<string, unknown>, depth + 1);
  }
  return out;
}

/** 结构之外的规则（同步）：地址、认证、请求头、动作、密钥 */
export function assertIntegrationRules(cfg: IntegrationConfig): void {
  const base = secureUrl(cfg.baseUrl);
  if (!base || base.search || base.hash) fail(400, "基础地址必须是 https 地址，不能带用户名、密码、查询参数或 #");
  if (cfg.docsUrl) {
    let ok = false;
    try {
      ok = ["http:", "https:"].includes(new URL(cfg.docsUrl).protocol);
    } catch {
      ok = false;
    }
    if (!ok) fail(400, "文档地址必须是 http(s) 地址");
  }
  if (cfg.auth.type === "api_key" && (!cfg.auth.in || !cfg.auth.name)) fail(400, "API Key 认证要写明放在请求头还是查询参数（auth.in）和参数名（auth.name）");
  if (cfg.auth.type === "oauth2") {
    const o = cfg.auth.oauth;
    if (!o) fail(400, "OAuth2 认证要填写授权地址、令牌地址与 Client ID（auth.oauth）");
    if (o!.grantType === "client_credentials") {
      if (!secureUrl(o!.tokenUrl) || (o!.authorizeUrl && !secureUrl(o!.authorizeUrl))) fail(400, "OAuth 的授权地址与令牌地址必须是 https 地址");
      // 客户端凭据属于应用本身，换来的 token 代表整个应用：只能全空间共用，不能「每个人连自己的账号」
      if (cfg.credentialScope === "user") fail(400, "客户端凭据（client_credentials）只能用于整个工作空间共用的凭据（credentialScope: \"workspace\"）");
    } else if (!secureUrl(o!.authorizeUrl) || !secureUrl(o!.tokenUrl)) fail(400, "OAuth 的授权地址与令牌地址必须是 https 地址");
    assertTokenHeaderRules(cfg);
  }
  if (cfg.auth.type === "aws_sigv4") {
    if (!cfg.auth.aws) fail(400, "AWS SigV4 认证要写明区域与服务名（auth.aws: { region, service }）");
    // 基础地址是 <服务>.<区域>.amazonaws.com 这种形式时，区域要对得上（签名里的区域不对，AWS 一律拒绝）
    const host = base!.hostname.toLowerCase();
    if (host.endsWith(".amazonaws.com") || host.endsWith(".amazonaws.com.cn")) {
      const labels = host.split(".");
      const named = labels.find((l) => /^[a-z]{2}(-gov)?-[a-z]+-\d+$/.test(l));
      if (named && named !== cfg.auth.aws!.region)
        fail(400, "AWS 区域「{region}」与基础地址里的区域「{host}」对不上", { region: cfg.auth.aws!.region, host: named });
    }
  }
  // 先查密钥：Cookie 之类的头给出「不能放密钥」的明确说明，而不是笼统的「不允许的字段」
  assertNoSecretsInDefinition(cfg);
  safeHeaders(cfg.headers);
  assertSecretHeaderRules(cfg);
  const names = new Set<string>();
  for (const a of cfg.actions) {
    if (names.has(a.name)) fail(400, "动作名不能重复：{name}", { name: a.name });
    names.add(a.name);
    // 删除 / 修改类方法一定有副作用：不能标成读操作（读操作不需要确认、只读令牌也能调）；POST 可以是查询类接口
    if (a.effect !== "write" && ["DELETE", "PUT", "PATCH"].includes(a.method))
      fail(400, "动作「{name}」用的是 {method}，必须标为写操作（effect: write）", { name: a.name, method: a.method });
    if (!safeActionPath(a.path)) fail(400, "动作「{name}」的路径必须以 / 开头，不能包含 //、..、查询串、协议或主机", { name: a.name });
    if (a.input?.type !== "object") fail(400, "动作「{name}」的参数 JSON Schema 根类型必须是 object", { name: a.name });
    const declared = a.input.properties && typeof a.input.properties === "object" ? a.input.properties : {};
    const inPath = pathParams(a.path);
    for (const p of inPath) if (!(p in declared)) fail(400, "动作「{name}」的路径参数「{param}」要在参数里声明", { name: a.name, param: p });
    for (const q of a.query ?? []) {
      if (!Object.hasOwn(declared, q)) fail(400, "动作「{name}」的查询参数「{param}」要在参数里声明", { name: a.name, param: q });
      if (inPath.includes(q)) fail(400, "动作「{name}」的参数「{param}」已经用在路径里，不能再放进查询串", { name: a.name, param: q });
      if (cfg.auth.type === "api_key" && cfg.auth.in === "query" && cfg.auth.name === q)
        fail(400, "动作「{name}」的查询参数「{param}」与 API Key 的参数名相同", { name: a.name, param: q });
    }
    if (a.preview) assertPreviewRules(a, cfg.actions);
  }
}

/** 额外密钥请求头：名字不重复、不是保留头、不和固定请求头或 API Key 的头重名 */
/** OAuth 的令牌请求头：Authorization 以外的保留头不能用（会被网络层改掉或破坏请求），也不能和固定请求头、额外请求头重名 */
function assertTokenHeaderRules(cfg: IntegrationConfig): void {
  const name = cfg.auth.oauth?.tokenHeader;
  if (!name) return;
  const n = name.toLowerCase();
  if (n !== "authorization" && reservedHeader(n)) fail(400, "令牌请求头不能用「{name}」：这个头由网络层设置", { name });
  if (Object.keys(cfg.headers ?? {}).some((k) => k.toLowerCase() === n)) fail(400, "令牌请求头「{name}」和固定请求头重名了", { name });
  if ((cfg.secretHeaders ?? []).some((h) => h.name.toLowerCase() === n)) fail(400, "令牌请求头「{name}」和额外请求头重名了", { name });
}

function assertSecretHeaderRules(cfg: IntegrationConfig): void {
  const seen = new Set<string>();
  const fixed = new Set(Object.keys(cfg.headers ?? {}).map((k) => k.toLowerCase()));
  const apiKeyHeader = cfg.auth.type === "api_key" && cfg.auth.in === "header" ? (cfg.auth.name ?? "").toLowerCase() : "";
  for (const h of cfg.secretHeaders ?? []) {
    const n = h.name.toLowerCase();
    if (seen.has(n)) fail(400, "额外请求头「{name}」重复了", { name: h.name });
    seen.add(n);
    if (reservedHeader(n)) fail(400, "额外请求头不能用「{name}」：这个头由认证或网络层设置", { name: h.name });
    if (fixed.has(n)) fail(400, "额外请求头「{name}」和固定请求头重名了", { name: h.name });
    if (n === apiKeyHeader) fail(400, "额外请求头「{name}」和 API Key 的请求头重名了", { name: h.name });
  }
}

/** 参数 schema 里有没有这个 JSON Pointer 指向的属性（逐层走 properties；遇到没有声明子属性的对象就算有） */
function schemaHasPath(schema: any, pointer: string): boolean {
  let cur = schema;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!cur || typeof cur !== "object") return false;
    if (cur.type === "array" || cur.items) {
      if (!/^\d+$/.test(key)) return false;
      cur = cur.items;
      continue;
    }
    const props = cur.properties;
    if (!props || typeof props !== "object") return cur.type === "object" && !cur.properties;
    if (!Object.hasOwn(props, key)) return false;
    cur = props[key];
  }
  return true;
}

/** 预览规则报错的文案：集成动作与应用工具各一套（整句翻译，不拼接） */
const PREVIEW_RULE_TEXT = {
  integration: {
    notWrite: msg("动作「{name}」是读操作，不需要预览：预览只用在写操作的确认上"),
    dupLookup: msg("动作「{name}」的预览查数 id「{id}」重复了"),
    noTarget: msg("动作「{name}」的预览查数用了不存在的动作「{action}」"),
    targetNotRead: msg("动作「{name}」的预览查数只能调用同一集成的读操作，「{action}」是写操作"),
    noParam: msg("动作「{name}」的预览里「{path}」不在参数里"),
    noLookup: msg("动作「{name}」的预览引用了没有声明的查数「{ref}」"),
    bareParam: msg("动作「{name}」的预览字段「{field}」写成了「{value}」：引用参数要写 JSON Pointer，例如 /{value}"),
    impactRef: msg("动作「{name}」的影响面「{label}」只能取参数或查数结果"),
    editable: msg("动作「{name}」的可修改字段「{path}」不在参数里"),
  },
  app: {
    notWrite: msg("kumi-app.json 不合法：工具「{name}」是读工具，不需要预览：预览只用在写工具的确认上"),
    dupLookup: msg("kumi-app.json 不合法：工具「{name}」的预览查数 id「{id}」重复了"),
    noTarget: msg("kumi-app.json 不合法：工具「{name}」的预览查数用了不存在的工具「{action}」"),
    targetNotRead: msg("kumi-app.json 不合法：工具「{name}」的预览查数只能调用同一应用的读工具，「{action}」是写工具"),
    noParam: msg("kumi-app.json 不合法：工具「{name}」的预览里「{path}」不在参数里"),
    noLookup: msg("kumi-app.json 不合法：工具「{name}」的预览引用了没有声明的查数「{ref}」"),
    bareParam: msg("kumi-app.json 不合法：工具「{name}」的预览字段「{field}」写成了「{value}」：引用参数要写 JSON Pointer，例如 /{value}"),
    impactRef: msg("kumi-app.json 不合法：工具「{name}」的影响面「{label}」只能取参数或查数结果"),
    editable: msg("kumi-app.json 不合法：工具「{name}」的可修改字段「{path}」不在参数里"),
  },
} as const;

type PreviewOwner = { name: string; effect: "read" | "write"; input: unknown; preview?: PreviewSpec };

/**
 * 写操作的预览声明（交互卡片 §3.7.1）：只能声明在写操作上；字段与影响面的值只能是参数的 JSON Pointer（且参数里有）、
 * 同一集成 / 同一应用读操作的 lookup 结果（lookup:<id>#<pointer>）或常量；editable 必须是参数里的路径；lookup 只能调同一来源的读操作。
 */
export function assertPreviewRules(a: PreviewOwner, siblings: { name: string; effect: "read" | "write" }[], kind: keyof typeof PREVIEW_RULE_TEXT = "integration"): void {
  const T = PREVIEW_RULE_TEXT[kind];
  const p = a.preview!;
  if (a.effect !== "write") fail(400, T.notWrite, { name: a.name });
  const ids = new Set<string>();
  for (const l of p.lookups ?? []) {
    if (ids.has(l.id)) fail(400, T.dupLookup, { name: a.name, id: l.id });
    ids.add(l.id);
    const target = siblings.find((x) => x.name === l.action);
    if (!target) fail(400, T.noTarget, { name: a.name, action: l.action });
    if (target!.effect !== "read") fail(400, T.targetNotRead, { name: a.name, action: l.action });
    for (const v of Object.values(l.input ?? {}))
      if (typeof v === "string" && v.startsWith("/") && !schemaHasPath(a.input, v)) fail(400, T.noParam, { name: a.name, path: v });
  }
  const checkRef = (v: unknown) => {
    if (typeof v !== "string") return;
    if (v.startsWith("/")) {
      if (!isPointer(v) || !schemaHasPath(a.input, v)) fail(400, T.noParam, { name: a.name, path: v });
      return;
    }
    if (v.startsWith("lookup:")) {
      const m = LOOKUP_REF.exec(v);
      if (!m || !ids.has(m[1])) fail(400, T.noLookup, { name: a.name, ref: v });
      return;
    }
  };
  for (const [field, v] of Object.entries(p.fields)) {
    // 组件字段只能取参数或查数结果：常量写成不以 / 开头的值（例如固定的 CTA），但看起来像参数名的裸字符串多半是漏了 /
    if (typeof v === "string" && /^[a-z_][a-z0-9_]*$/i.test(v) && Object.hasOwn((a.input as { properties?: object } | undefined)?.properties ?? {}, v))
      fail(400, T.bareParam, { name: a.name, field, value: v });
    checkRef(v);
  }
  for (const i of p.impact ?? []) {
    if (!i.value.startsWith("/") && !i.value.startsWith("lookup:")) fail(400, T.impactRef, { name: a.name, label: i.label });
    checkRef(i.value);
  }
  for (const e of p.editable ?? []) if (!isPointer(e) || !e.startsWith("/") || !schemaHasPath(a.input, e)) fail(400, T.editable, { name: a.name, path: e });
}

/** 校验一份集成定义：结构 + 规则 + 出站地址（DNS 解析、私网保护：与调用时同一道 validateUrl） */
export async function validateIntegration(input: unknown): Promise<IntegrationConfig> {
  const cfg = parse(integrationSchema, input) as IntegrationConfig;
  assertIntegrationRules(cfg);
  await validateUrl(cfg.baseUrl);
  if (cfg.auth.type === "oauth2") await validateUrl(cfg.auth.oauth!.tokenUrl);
  return cfg;
}

/** baseUrl 的来源（协议 + 主机 + 端口）；解析不了当作空 */
export function originOf(baseUrl: unknown): string {
  try {
    return new URL(String(baseUrl ?? "")).origin;
  } catch {
    return "";
  }
}
