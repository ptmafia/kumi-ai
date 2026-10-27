// 系统集成的凭据（docs/superpowers/specs/2026-10-07-integrations-design.md §2、§6）：
// - 全空间：资产明细行（asset_integrations）的加密密钥列，JSON 信封；只有工作空间所有者能设。
// - 每个人：integration_credentials（workspaceId, integrationId, userId），成员自己连、只给自己用。
// credentialScope=user 的集成只读调用者自己的那一份，绝不回落到全空间信封（全空间信封里只该有属于集成本身的东西：OAuth 的 clientSecret、标了 shared 的额外请求头）。
// 这里的任何返回值、错误信息都不带凭据内容；写入后让工作空间的脱敏清单重载。
import { In } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { AssetIntegrations, Assets, IntegrationCredentials } from "../db/entities.ts";
import { decrypt, encrypt, fail, now, requireOwner, resource, transaction, type Context } from "../store";
import { invalidateWorkspaceSecrets } from "../redact";
import type { Resource } from "../../shared/types";
import { credentialEnvelopeSchema, type CredentialEnvelope, type IntegrationConfig } from "./schema";
import { hostedEligible, hostedOfView, hostedView } from "./hosted.ts";

export type CredentialScope = "workspace" | "user";
export type OAuthTokens = NonNullable<CredentialEnvelope["oauth"]>;
/**
 * setupRequired：OAuth 集成还没登记 Client ID（K-02），所有者完成设置之前谁都连不上。
 * headers：定义里声明的每个额外密钥请求头填了没有（只有是否，没有值；所有角色看到的都一样）。
 * authorized：声明了额外请求头时才有——主认证（授权、Token、AWS Key）本身齐了没有；connected 还要求必填的请求头也都填了。
 */
export type Connection = {
  connected: boolean;
  scope: CredentialScope;
  expiresAt?: number;
  /** 最近一次成功取数（毫秒；GET /integrations/connections 才带，server/integrations/usage.ts） */
  lastUsedAt?: number;
  needsReauth?: boolean;
  setupRequired?: boolean;
  headers?: Record<string, boolean>;
  authorized?: boolean;
  /** 用 Kumi 的平台应用授权（托管，server/integrations/hosted.ts）：不用登记 OAuth 应用，所有者点「授权」就好 */
  hosted?: true;
  /** 现在用的是自带凭据，但这个集成可以改回用 Kumi 的应用（界面给「改回用 Kumi 的应用」） */
  hostedAvailable?: true;
};

/** 库里的信封解析不了（被改坏、旧格式）时当作没有，不抛出带内容的错误 */
function parseStored(raw: string | null | undefined): CredentialEnvelope | null {
  if (!raw) return null;
  try {
    const r = credentialEnvelopeSchema.safeParse(JSON.parse(raw));
    return r.success ? (r.data as CredentialEnvelope) : null;
  } catch {
    return null;
  }
}

function decryptStored(raw: string | null | undefined): CredentialEnvelope | null {
  try {
    return parseStored(decrypt(raw ?? null));
  } catch {
    return null;
  }
}

/** 接口传进来的信封：校验结构（错误信息不带值），丢掉只能由服务端写的 needsReauth */
function parseInput(value: unknown): CredentialEnvelope {
  const r = credentialEnvelopeSchema.safeParse(value);
  if (!r.success) fail(400, "凭据格式不正确：需要 JSON 对象（apiKey、token、username、password、clientSecret、oauth、aws、headers）");
  const { needsReauth: _ignored, hostedShop: _server, ...env } = r.data! as CredentialEnvelope;
  return env;
}

const isEmpty = (env: CredentialEnvelope) =>
  Object.values(env).every((v) => v === undefined || v === "" || (typeof v === "object" && v !== null && !Object.keys(v).length));

async function detailLocator(workspaceId: string, integrationId: string): Promise<string | null> {
  const a = await repo(Assets).findOne({ where: { id: integrationId, workspaceId, kind: "integration" }, select: { id: true, locatorId: true } });
  return a?.locatorId ?? null;
}

/** 全空间信封（不查权限：调用方已经按权限拿到了集成） */
async function readWorkspace(workspaceId: string, integrationId: string): Promise<CredentialEnvelope | null> {
  const loc = await detailLocator(workspaceId, integrationId);
  if (!loc) return null;
  const row = await repo(AssetIntegrations).findOne({ where: { id: loc }, select: { id: true, secret: true } });
  try {
    return parseStored(decrypt(row?.secret ?? null));
  } catch {
    return null;
  }
}

/**
 * 直接写明细行的密钥列：不改集成的修改时间与修改人（Agent 工具执行前比对 updatedAt；刷新 token 不算改集成）。
 * locked 是同一事务里 readScopeLocked 的结果（assets 行已锁）；hasSecret 没变就不碰 assets 行。
 */
async function writeWorkspace(workspaceId: string, integrationId: string, env: CredentialEnvelope | null, locked: Locked): Promise<void> {
  if (!locked.loc) fail(404, "找不到资产，或资产不属于当前工作空间");
  const empty = !env || isEmpty(env);
  await repo(AssetIntegrations).update({ id: locked.loc! }, { secret: empty ? null : encrypt(JSON.stringify(env)) });
  if (locked.hasSecret !== !empty) await repo(Assets).update({ id: integrationId, workspaceId }, { hasSecret: !empty });
}

async function readUser(workspaceId: string, integrationId: string, userId: string): Promise<CredentialEnvelope | null> {
  if (!userId) return null;
  const row = await repo(IntegrationCredentials).findOne({ where: { integrationId, userId, workspaceId } });
  if (!row) return null;
  try {
    return parseStored(decrypt(row.secret));
  } catch {
    return null;
  }
}

async function writeUser(workspaceId: string, integrationId: string, userId: string, env: CredentialEnvelope | null): Promise<void> {
  if (!env || isEmpty(env)) {
    await repo(IntegrationCredentials).delete({ integrationId, userId, workspaceId });
    return;
  }
  const row = { integrationId, userId, workspaceId, secret: encrypt(JSON.stringify(env)), updatedAt: now() };
  const has = await repo(IntegrationCredentials).findOne({ where: { integrationId, userId }, select: { integrationId: true, userId: true, workspaceId: true } });
  if (has && has.workspaceId !== workspaceId) fail(404, "找不到资产，或资产不属于当前工作空间");
  if (has) await repo(IntegrationCredentials).update({ integrationId, userId, workspaceId }, { secret: row.secret, updatedAt: row.updatedAt });
  else await repo(IntegrationCredentials).insert(row);
}

const scopeOf = (integration: Resource<IntegrationConfig>): CredentialScope => (integration.data?.credentialScope === "user" ? "user" : "workspace");

async function readScope(ctx: Context, integration: Resource<IntegrationConfig>, scope: CredentialScope) {
  return scope === "user" ? readUser(ctx.workspaceId, integration.id, ctx.userId) : readWorkspace(ctx.workspaceId, integration.id);
}
const isSqlite = () => getDataSource().options.type === "better-sqlite3";

/** 加锁读的结果：信封、集成的明细行 id、assets 行上的 hasSecret（全空间写回时用来判断要不要改 assets 行） */
type Locked = { env: CredentialEnvelope | null; loc: string | null; hasSecret: boolean };

/**
 * 读-改-写里的「读」：必须在事务里调用。pg 的加锁顺序与 updateAsset 一致——先 SELECT … FOR UPDATE 集成的 assets 行，
 * 再锁凭据所在的行（全空间：集成的明细行；每个人：integration_credentials 的那一行）。顺序反过来的话，
 * 刷新持明细行等 assets 行、保存集成持 assets 行等明细行，就会死锁。每个人的凭据也先锁 assets 行：
 * 换主机清空凭据（updateAsset 里删 integration_credentials）同样是先 assets 后凭据；同一集成的读-改-写因此全部串行，
 * 直接用加锁读出的值（与 server/oauth.ts 的 patchAuth 同一做法）。sqlite 事务本身串行，普通读即可。
 */
async function readScopeLocked(ctx: Context, integrationId: string, scope: CredentialScope): Promise<Locked> {
  const assets = repo(Assets).createQueryBuilder("a").select(["a.id", "a.locatorId", "a.hasSecret"]);
  if (!isSqlite()) assets.setLock("pessimistic_write");
  const a = await assets.where("a.id = :id AND a.workspaceId = :ws AND a.kind = :kind", { id: integrationId, ws: ctx.workspaceId, kind: "integration" }).getOne();
  const locked: Locked = { env: null, loc: a?.locatorId ?? null, hasSecret: !!a?.hasSecret };
  if (!a) return locked;
  let secret: string | null | undefined;
  if (scope === "user") {
    if (!ctx.userId) return locked;
    const q = repo(IntegrationCredentials)
      .createQueryBuilder("c")
      .where("c.integrationId = :id AND c.userId = :uid AND c.workspaceId = :ws", { id: integrationId, uid: ctx.userId, ws: ctx.workspaceId });
    if (!isSqlite()) q.setLock("pessimistic_write");
    secret = (await q.getOne())?.secret;
  } else {
    if (!locked.loc) return locked;
    const q = repo(AssetIntegrations).createQueryBuilder("d").where("d.id = :loc", { loc: locked.loc });
    if (!isSqlite()) q.setLock("pessimistic_write");
    secret = (await q.getOne())?.secret;
  }
  locked.env = decryptStored(secret);
  return locked;
}

async function writeScope(ctx: Context, integrationId: string, scope: CredentialScope, env: CredentialEnvelope | null, locked: Locked) {
  if (scope === "user") await writeUser(ctx.workspaceId, integrationId, ctx.userId, env);
  else await writeWorkspace(ctx.workspaceId, integrationId, env, locked);
}

/**
 * 调用这个集成要用的凭据：credentialScope=user 按 ctx.userId 读自己的（没有就是 null，绝不用全空间的），否则读全空间信封。
 * 不查权限——调用方已经按权限（或运行内部的 trusted 读取）拿到了集成。
 */
export async function getCredential(ctx: Context, integration: Resource<IntegrationConfig>): Promise<CredentialEnvelope | null> {
  return readScope(ctx, integration, scopeOf(integration));
}

/** 这个集成的额外密钥请求头 h 的值存在哪个范围：每个人凭据的集成里标了 shared 的头属于集成本身，在全空间信封（与 OAuth 的 clientSecret 同理） */
export function headerScope(cfg: IntegrationConfig, h: { shared?: boolean }): CredentialScope {
  return cfg.credentialScope === "user" && !h.shared ? "user" : "workspace";
}
/** 有没有要从全空间信封里取的共享请求头（每个人凭据的集成才需要另读全空间信封） */
const needsSharedHeaders = (cfg: IntegrationConfig) => cfg.credentialScope === "user" && (cfg.secretHeaders ?? []).some((h) => h.shared);
/** 调用要不要读凭据：认证方式要，或者声明了额外密钥请求头 */
export const needsCredential = (cfg: IntegrationConfig) => (cfg.auth?.type ?? "none") !== "none" || (cfg.secretHeaders?.length ?? 0) > 0;

/**
 * 每个额外密钥请求头的值（按声明的名字；没填的不在里面）。env 是调用者范围的信封；共享头要的全空间信封没给时这里去读。
 */
export async function secretHeaderValues(ctx: Context, integration: Resource<IntegrationConfig>, env: CredentialEnvelope | null, wsEnv?: CredentialEnvelope | null): Promise<Record<string, string>> {
  const cfg = integration.data;
  const out: Record<string, string> = {};
  if (!cfg.secretHeaders?.length) return out;
  const ws = needsSharedHeaders(cfg) ? (wsEnv !== undefined ? wsEnv : await readWorkspace(ctx.workspaceId, integration.id)) : null;
  for (const h of cfg.secretHeaders) {
    const src = headerScope(cfg, h) === scopeOf(integration) ? env : ws;
    const v = src?.headers?.[h.name.toLowerCase()];
    if (v) out[h.name] = v;
  }
  return out;
}

/** OAuth 刷新要的 clientSecret：属于集成本身，永远在全空间信封里 */
export async function clientSecretOf(ctx: Context, integration: Resource<IntegrationConfig>): Promise<string | undefined> {
  return (await readWorkspace(ctx.workspaceId, integration.id))?.clientSecret || undefined;
}

/**
 * 这份凭据够不够发请求：认证方式要的字段齐了，必填的额外请求头也都有值。
 * headers 是 secretHeaderValues 的结果；不给时按 env 里的算（全空间凭据的集成、或者没有共享头时足够）。
 */
export function usable(cfg: IntegrationConfig, env: CredentialEnvelope | null, headers?: Record<string, string>): boolean {
  if (!authUsable(cfg, env)) return false;
  for (const h of cfg.secretHeaders ?? [])
    if (h.required !== false && !(headers ? headers[h.name] : env?.headers?.[h.name.toLowerCase()])) return false;
  return true;
}

function authUsable(cfg: IntegrationConfig, env: CredentialEnvelope | null): boolean {
  switch (cfg.auth?.type) {
    case "none":
      return true;
    case "api_key":
      return !!env?.apiKey;
    case "bearer":
      return !!env?.token;
    case "basic":
      return !!env?.username;
    case "oauth2":
      // 客户端凭据：有 Client Secret 就能用（token 由引擎按需换取、过期前续期）
      if (cfg.auth.oauth?.grantType === "client_credentials") return !!env?.clientSecret && !env.needsReauth;
      return !!env?.oauth?.accessToken && !env.needsReauth;
    case "aws_sigv4":
      return !!env?.aws?.accessKeyId && !!env.aws.secretAccessKey;
    default:
      return false;
  }
}

/** 每个声明的额外请求头填了没有（键是声明里的名字） */
function headerStatus(integration: Resource<IntegrationConfig>, env: CredentialEnvelope | null, wsEnv: CredentialEnvelope | null): Record<string, string> {
  const cfg = integration.data;
  const out: Record<string, string> = {};
  for (const h of cfg.secretHeaders ?? []) {
    const src = headerScope(cfg, h) === scopeOf(integration) ? env : wsEnv;
    const v = src?.headers?.[h.name.toLowerCase()];
    if (v) out[h.name] = v;
  }
  return out;
}

/** 按凭据算连接状态（不含任何凭据内容）；wsEnv 是每个人凭据的集成里共享请求头所在的全空间信封。托管的按生效配置算（hostedView） */
function connectionFrom(stored: Resource<IntegrationConfig>, env: CredentialEnvelope | null, wsEnv: CredentialEnvelope | null = null): Connection {
  const integration = hostedView(stored);
  const hosted = !!hostedOfView(integration.data);
  const out = connectionOfConfig(integration, env, wsEnv);
  if (hosted) out.hosted = true;
  else if (stored.data?.auth?.oauth?.clientId && hostedEligible(stored.data)) out.hostedAvailable = true;
  return out;
}

function connectionOfConfig(integration: Resource<IntegrationConfig>, env: CredentialEnvelope | null, wsEnv: CredentialEnvelope | null): Connection {
  const cfg = integration.data;
  const scope = scopeOf(integration);
  const values = headerStatus(integration, env, wsEnv);
  const headers = cfg.secretHeaders?.length ? Object.fromEntries(cfg.secretHeaders.map((h) => [h.name, !!values[h.name]])) : undefined;
  if (!needsCredential(cfg)) return { connected: true, scope };
  const out: Connection = { connected: usable(cfg, env, values), scope, ...(headers ? { headers, authorized: authUsable(cfg, env) } : {}) };
  if (cfg.auth?.type === "oauth2" && !cfg.auth.oauth?.clientId) {
    out.setupRequired = true;
    out.connected = false;
    if (out.authorized !== undefined) out.authorized = false;
  }
  // 客户端凭据的 token 由引擎自动续期，不给界面显示它的有效期
  if (cfg.auth?.type === "oauth2" && cfg.auth.oauth?.grantType !== "client_credentials" && env?.oauth?.expiresAt) out.expiresAt = env.oauth.expiresAt;
  if (env?.needsReauth) out.needsReauth = true;
  return out;
}

/** 调用者看到的连接状态（不含任何凭据内容） */
export async function connectionOf(ctx: Context, integration: Resource<IntegrationConfig>): Promise<Connection> {
  if (!needsCredential(integration.data)) return connectionFrom(integration, null);
  const ws = needsSharedHeaders(integration.data) ? await readWorkspace(ctx.workspaceId, integration.id) : null;
  return connectionFrom(integration, await getCredential(ctx, integration), ws);
}


/**
 * 一批集成的连接状态（列表、Agent 编辑页用，免得逐个请求）：规则与 connectionOf 相同——每个人凭据只看调用者自己的，
 * 全空间看集成的信封。调用方负责只传调用者看得到的集成。全空间与每个人各查一次库（分批 In）。
 */
export async function connectionsOf(ctx: Context, list: Resource<IntegrationConfig>[]): Promise<Record<string, Connection>> {
  const needs = list.filter((i) => needsCredential(i.data));
  // 全空间信封：全空间凭据的集成，以及有共享请求头的每个人凭据集成
  const wsIds = needs.filter((i) => scopeOf(i) === "workspace" || needsSharedHeaders(i.data)).map((i) => i.id);
  const userIds = needs.filter((i) => scopeOf(i) === "user").map((i) => i.id);
  const wsEnvs = new Map<string, CredentialEnvelope | null>();
  const envs = new Map<string, CredentialEnvelope | null>();
  for (let n = 0; n < wsIds.length; n += 500) {
    const assets = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "integration", id: In(wsIds.slice(n, n + 500)) }, select: { id: true, locatorId: true } });
    const locs = assets.map((a) => a.locatorId).filter((l): l is string => !!l);
    const rows = locs.length ? await repo(AssetIntegrations).find({ where: { id: In(locs) }, select: { id: true, secret: true } }) : [];
    const secretOf = new Map(rows.map((r) => [r.id, r.secret]));
    for (const a of assets) wsEnvs.set(a.id, decryptStored(a.locatorId ? secretOf.get(a.locatorId) : null));
  }
  if (ctx.userId)
    for (let n = 0; n < userIds.length; n += 500) {
      const rows = await repo(IntegrationCredentials).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, integrationId: In(userIds.slice(n, n + 500)) } });
      for (const r of rows) envs.set(r.integrationId, decryptStored(r.secret));
    }
  const envOf = (i: Resource<IntegrationConfig>) => (scopeOf(i) === "user" ? envs.get(i.id) : wsEnvs.get(i.id)) ?? null;
  return Object.fromEntries(list.map((i) => [i.id, connectionFrom(i, envOf(i), wsEnvs.get(i.id) ?? null)]));
}

/**
 * 设置凭据：scope=workspace 要工作空间所有者；scope=user 只写调用者自己的，而且集成得是每个人连自己的账号。
 * 整份替换，但没给 oauth 时保留已有的 token（OAuth 授权拿到的 token 不因所有者重设 clientSecret 而丢失）。
 */
export async function setCredential(ctx: Context, id: string, scope: CredentialScope, value: CredentialEnvelope): Promise<Connection> {
  const integration = (await resource(ctx, id, "integration")) as Resource<IntegrationConfig>;
  if (scope === "workspace") requireOwner(ctx);
  else if (scopeOf(integration) !== "user") fail(400, "这个集成使用整个工作空间共用的凭据，不能设置个人凭据");
  const env = parseInput(value);
  await transaction(async () => {
    const locked = await readScopeLocked(ctx, integration.id, scope);
    const old = locked.env;
    const next: CredentialEnvelope = { ...env };
    // 客户端凭据换了 Client Secret：旧 Secret 换来的 token 与「需要重新填写」的标记都作废（下次调用用新 Secret 重新换）
    const newClientSecret = integration.data.auth?.oauth?.grantType === "client_credentials" && !!env.clientSecret && env.clientSecret !== old?.clientSecret;
    if (!env.oauth && old?.oauth && !newClientSecret) next.oauth = old.oauth;
    if (!env.oauth && old?.needsReauth && !newClientSecret) next.needsReauth = true;
    // 额外请求头单独设置（setCredentialHeaders）：重填主凭据时没给 headers 就保留已有的
    if (env.headers === undefined && old?.headers) next.headers = old.headers;
    await writeScope(ctx, integration.id, scope, next, locked);
  });
  // 事务提交之后再让脱敏清单重载（提交前重载可能读到旧值）
  invalidateWorkspaceSecrets(ctx.workspaceId);
  return connectionOf(ctx, integration);
}

/**
 * 设置额外密钥请求头（逐个合并，空串表示清除这个头）：只接受定义里声明过的头。
 * 范围：头所在的范围（headerScope）必须是 scope——全空间（所有者）填全空间凭据集成的头、以及每个人凭据集成里的共享头；
 * 每个人填自己的非共享头。主凭据、OAuth token、clientSecret 原样保留。
 */
export async function setCredentialHeaders(ctx: Context, id: string, scope: CredentialScope, values: Record<string, string>): Promise<Connection> {
  const integration = (await resource(ctx, id, "integration")) as Resource<IntegrationConfig>;
  const cfg = integration.data;
  if (scope === "workspace") requireOwner(ctx);
  const declared = new Map((cfg.secretHeaders ?? []).map((h) => [h.name.toLowerCase(), h]));
  const patch: Record<string, string> = {};
  for (const [name, raw] of Object.entries(values ?? {})) {
    const h = declared.get(name.toLowerCase());
    if (!h) fail(400, "这个集成没有声明请求头「{name}」", { name });
    if (headerScope(cfg, h!) !== scope) {
      if (scope === "user") fail(400, "请求头「{name}」由工作空间所有者统一填写", { name: h!.name });
      fail(400, "请求头「{name}」由每个人填写自己的", { name: h!.name });
    }
    const v = typeof raw === "string" ? raw.trim() : "";
    if (v.length > 4000 || /[\r\n\0]/.test(v)) fail(400, "请求头「{name}」的值不能有换行，最长 4000 个字符", { name: h!.name });
    patch[h!.name.toLowerCase()] = v;
  }
  await transaction(async () => {
    const locked = await readScopeLocked(ctx, integration.id, scope);
    const old = locked.env ?? {};
    const headers = { ...(old.headers ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v) headers[k] = v;
      else delete headers[k];
    }
    const next: CredentialEnvelope = { ...old, headers };
    if (!Object.keys(headers).length) delete next.headers;
    await writeScope(ctx, integration.id, scope, next, locked);
  });
  invalidateWorkspaceSecrets(ctx.workspaceId);
  return connectionOf(ctx, integration);
}

/** 清除凭据：全空间要所有者；每个人只清自己的 */
export async function clearCredential(ctx: Context, id: string, scope: CredentialScope): Promise<Connection> {
  const integration = (await resource(ctx, id, "integration")) as Resource<IntegrationConfig>;
  if (scope === "workspace") requireOwner(ctx);
  // 同样先锁再写（与刷新、保存集成同一加锁顺序）
  await transaction(async () => writeScope(ctx, integration.id, scope, null, await readScopeLocked(ctx, integration.id, scope)));
  invalidateWorkspaceSecrets(ctx.workspaceId);
  return connectionOf(ctx, integration);
}

/**
 * 存 OAuth token（授权完成、刷新成功）：合进对应范围的信封（全空间的 clientSecret 保留），清掉「需要重新授权」。
 * expectRefreshToken：刷新时传入用掉的 refresh token——库里的已经不是它（凭据被清除、换了主机、别处已经刷新过）就不写，
 * 免得把凭据写回一个已经清空的集成。调用方负责权限（授权流程按发起人与范围检查；刷新是调用者自己的凭据）。
 * expectClientSecret：客户端凭据换 token 时传入用的 clientSecret——库里的已经不是它（被清除、被换掉）就不写。
 * invalidate：写成功后让脱敏清单重载（默认）；在 withCredentialLock 里调用时传 false，由调用方在锁（事务）结束后再重载——
 * 事务提交前重载可能读到旧值。
 */
export async function saveOAuthTokens(
  ctx: Context,
  integration: Resource<IntegrationConfig>,
  scope: CredentialScope,
  tokens: OAuthTokens,
  o: { expectRefreshToken?: string; expectClientSecret?: string; invalidate?: boolean; /** 托管 Shopify 授权成功：记下店铺（webhook 只认它） */ hostedShop?: string } = {},
): Promise<boolean> {
  const saved = await transaction(async () => {
    const locked = await readScopeLocked(ctx, integration.id, scope);
    const old = locked.env;
    if (o.expectRefreshToken !== undefined && old?.oauth?.refreshToken !== o.expectRefreshToken) return false;
    if (o.expectClientSecret !== undefined && old?.clientSecret !== o.expectClientSecret) return false;
    const { needsReauth: _done, ...rest } = old ?? {};
    await writeScope(ctx, integration.id, scope, { ...rest, oauth: tokens, ...(o.hostedShop ? { hostedShop: o.hostedShop } : {}) }, locked);
    return true;
  });
  if (saved && o.invalidate !== false) invalidateWorkspaceSecrets(ctx.workspaceId);
  return saved;
}

/** 刷新失败：丢掉已经用不了的 token，标记需要重新授权（clientSecret 之类的其余字段保留）；同样只在 refresh token 没被换掉时写 */
export async function markNeedsReauth(ctx: Context, integration: Resource<IntegrationConfig>, expectRefreshToken: string | undefined): Promise<void> {
  const scope = scopeOf(integration);
  await transaction(async () => {
    const locked = await readScopeLocked(ctx, integration.id, scope);
    const old = locked.env;
    if (!old || old.oauth?.refreshToken !== expectRefreshToken) return;
    const { oauth: _gone, ...rest } = old;
    await writeScope(ctx, integration.id, scope, { ...rest, needsReauth: true }, locked);
  });
}

/** 进程内按键排队（sqlite 用：单进程部署；不能在持着库锁的事务里等网络——sqlite 的事务锁住整个进程的数据库访问） */
const localQueues = new Map<string, Promise<unknown>>();
async function localQueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (localQueues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(
    () => {},
    () => {},
  );
  localQueues.set(key, tail);
  try {
    return await run;
  } finally {
    if (localQueues.get(key) === tail) localQueues.delete(key);
  }
}

/**
 * 跨实例串行化一份凭据的读-改-写（OAuth 刷新）：多实例部署时两个实例可能同时发现 token 快过期，
 * 平台若每次刷新都轮换 refresh token，后到的一方会被拒、还会误标需要重新授权。
 * - pg：在事务里先锁集成的 assets 行、再锁凭据所在的行（readScopeLocked，与 updateAsset 同一顺序），
 *   fn 拿到锁内读出的最新信封；fn 里的 saveOAuthTokens / markNeedsReauth 加入同一事务，提交时一并写回、放锁。
 *   fn 会在持锁时等 token 端点（有超时）——别在里面做别的慢事。持锁请求是有意的：refresh token 会轮换的平台，
 *   同一个 refresh token 被两个实例各用一次，后到的会被拒，有的平台还会因此吊销整组 token，所以「只刷新一次」必须靠锁住整个请求。
 *   fn 里写回的 token 要在这里返回之后（事务已提交）再让脱敏清单重载（saveOAuthTokens 传 invalidate: false）。
 *   fn 抛错整个事务回滚：要写回的结果（例如标记需要重新授权）请以返回值带出、在外面再抛。
 * - sqlite：单进程，按集成 + 凭据范围在进程内排队，fn 拿到排队后读出的信封（写入各自开事务）。
 */
export async function withCredentialLock<T>(
  ctx: Context,
  integration: Resource<IntegrationConfig>,
  fn: (env: CredentialEnvelope | null) => Promise<T>,
): Promise<T> {
  const scope = scopeOf(integration);
  if (isSqlite()) {
    const key = `${ctx.workspaceId}:${integration.id}:${scope === "user" ? ctx.userId : "*"}`;
    return localQueue(key, async () => fn(await readScope(ctx, integration, scope)));
  }
  return transaction(async () => fn((await readScopeLocked(ctx, integration.id, scope)).env));
}

/**
 * 复制集成到调用者管理的另一个工作空间（server/integrations/copy.ts）用：读出源集成要带走的凭据——
 * 全空间信封（属于集成本身：API Key / token / 用户名密码 / AWS / Client Secret / 额外请求头），每个人凭据只取调用者本人的那一份。
 * OAuth 的令牌一律不带（安全复核 A/B）：授权码模式的 access / refresh token 两边共用的话，一边续期会让另一边失效
 * （开了重用检测的平台还会两边一起吊销），源断开后副本也撤不回——目标空间要自己授权一次；客户端凭据换来的 token 只是缓存，
 * 目标用自己的 Client Secret 按需重新换。「需要重新授权」的标记随令牌一起丢掉。
 * 只在服务端内存里流转，调用方负责用目标工作空间的写入路径重新加密；不查权限（调用方已经确认是两边的所有者）。
 */
export async function credentialsForCopy(ctx: Context, integration: Resource<IntegrationConfig>): Promise<{ workspace: CredentialEnvelope | null; user: CredentialEnvelope | null }> {
  const strip = (env: CredentialEnvelope | null): CredentialEnvelope | null => {
    if (!env) return null;
    const { oauth: _token, needsReauth: _flag, hostedShop: _shop, ...rest } = env;
    return isEmpty(rest) ? null : rest;
  };
  const workspace = strip(await readWorkspace(ctx.workspaceId, integration.id));
  const user = scopeOf(integration) === "user" ? strip(await readUser(ctx.workspaceId, integration.id, ctx.userId)) : null;
  return { workspace, user };
}

/** 一份信封里有哪几类凭据（只有类别，没有值）：复制对话框列给用户确认 */
export type CredentialKind = "api_key" | "token" | "basic" | "client_secret" | "aws" | "headers";
export function credentialKinds(env: CredentialEnvelope | null): { kinds: CredentialKind[]; headers: number } {
  if (!env) return { kinds: [], headers: 0 };
  const kinds: CredentialKind[] = [];
  if (env.apiKey) kinds.push("api_key");
  if (env.token) kinds.push("token");
  if (env.username || env.password) kinds.push("basic");
  if (env.clientSecret) kinds.push("client_secret");
  if (env.aws?.accessKeyId || env.aws?.secretAccessKey) kinds.push("aws");
  const headers = Object.values(env.headers ?? {}).filter(Boolean).length;
  if (headers) kinds.push("headers");
  return { kinds, headers };
}

/** 把调用者本人的个人凭据写进目标工作空间的集成（同样先锁再写；加密由 writeUser 用 encrypt 重新做，新的随机 IV） */
export async function writeCopiedUserCredential(ctx: Context, integrationId: string, env: CredentialEnvelope): Promise<void> {
  await transaction(async () => {
    await readScopeLocked(ctx, integrationId, "user");
    await writeUser(ctx.workspaceId, integrationId, ctx.userId, env);
  });
  invalidateWorkspaceSecrets(ctx.workspaceId);
}

/**
 * Kumi 托管的 Shopify 应用被卸载 / 店铺要求删除数据（server/integrations/shopify-webhooks.ts）：不查权限——webhook 已经验过签，
 * 调用方只传走托管、店铺对得上的集成。uninstalled：令牌删掉、标「需要重新授权」（其余保留）；redact：整份清掉。
 */
export async function dropHostedCredential(ctx: Context, integrationId: string, how: "uninstalled" | "redact"): Promise<void> {
  await transaction(async () => {
    const locked = await readScopeLocked(ctx, integrationId, "workspace");
    if (!locked.loc) return;
    if (how === "redact") return writeScope(ctx, integrationId, "workspace", null, locked);
    const { oauth: _gone, ...rest } = locked.env ?? {};
    await writeScope(ctx, integrationId, "workspace", { ...rest, needsReauth: true }, locked);
  });
  invalidateWorkspaceSecrets(ctx.workspaceId);
}

/** 授权成功时记下的 Kumi Shopify 应用店铺（全空间信封里的 hostedShop；没有 null）：webhook 只认记了这家店的集成 */
export async function hostedShopOf(workspaceId: string, integrationId: string): Promise<string | null> {
  return (await readWorkspace(workspaceId, integrationId))?.hostedShop ?? null;
}
