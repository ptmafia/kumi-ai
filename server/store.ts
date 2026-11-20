import { interpolate, msg, translate, type Locale, type Params } from "../shared/i18n/index.ts";
import { MEMORY_KINDS } from "../shared/declared/types.ts";
import type { AuditFilter } from "../shared/audit.ts";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import { AVATAR_DATA_LIMITS, AVATAR_THUMB_LIMITS, checkAvatarImage, isAgentIconName, isSingleEmoji } from "../shared/agent-avatar.ts";
import { clampMemory } from "../shared/agent-memory.ts";
import { clampApp } from "../shared/agent-sandbox.ts";
import { isBuiltinProvider } from "./engine/catalog";
import { availableManagedModel, kumiResourceData } from "./billing/kumi-catalog.ts";
import type { Resource, Kind, Workspace } from "../shared/types";
import { RUN_LIMITS } from "../shared/types";
import { repo, tx, initDb, getDataSource } from "./db/data-source.ts";
import { invalidateWorkspaceSecrets } from "./redact.ts";
import {
  Memberships,
  Sessions,
  Runs,
  ApiKeys,
  Audit,
  Assets,
  IntegrationCredentials,
  Users,
} from "./db/entities.ts";
import { assetSecret, assetVersion, assetVersions, createAsset, getAsset, listAssets, updateAsset, type AssetMeta, type LoadedAsset } from "./assets/repo";
import { assetKindFor, type AssetKind, type WireKind } from "./assets/codecs";
import { lockTree } from "./assets/paths";
import { MAX_ENABLED_MCP_TOOLS, MCP_TOOL_APPROVALS } from "../shared/mcp-tools.ts";

export { initDb };

export const dataDir = resolve(process.env.DATA_DIR || "./data");
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
/** KUMI_ENCRYPTION_KEY：32 字节密钥的 base64（生产建议放在密钥管理服务里注入，而不是依赖数据卷上的文件）。 */
export function parseKeyFromEnv(v: string | undefined): Buffer | undefined {
  const raw = String(v ?? "").trim();
  if (!raw) return undefined;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("KUMI_ENCRYPTION_KEY 必须是 32 字节密钥的 base64（例如 openssl rand -base64 32 的输出）");
  return key;
}
/**
 * 主密钥：优先 KUMI_ENCRYPTION_KEY；否则 DATA_DIR/.encryption-key（没有就生成）。
 * 多个实例同时首次启动、共享卷时可能读到正在写的文件：短暂重试；换了密钥由 server/key-check.ts 在启动时用库里的指纹拦下。
 */
function loadMasterKey(): Buffer {
  const fromEnv = parseKeyFromEnv(process.env.KUMI_ENCRYPTION_KEY);
  if (fromEnv) return fromEnv;
  const keyPath = join(dataDir, ".encryption-key");
  for (let i = 0; ; i++) {
    try {
      if (!existsSync(keyPath)) writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const key = readFileSync(keyPath);
    if (key.length === 32) return key;
    if (i >= 20) throw new Error(`主密钥文件 ${keyPath} 损坏（长度 ${key.length}，应为 32 字节）`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}
const masterKey = loadMasterKey();
/** 主密钥指纹（不可逆，用来核对密钥没有换） */
export const encryptionKeyFingerprint = () => createHmac("sha256", masterKey).update("kumi-encryption-key-check").digest("hex");
/** 按用途从主密钥派生的签名密钥（不落库；用途不同密钥不同）：应用预览令牌等无状态签名用 */
export const derivedKey = (purpose: string): Buffer => createHmac("sha256", masterKey).update(`kumi-derived:${purpose}`).digest();
export const id = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;
export const now = () => Date.now();
export const sha = (s: string | Uint8Array) =>
  createHash("sha256").update(s).digest("hex");
export function encrypt(value: string) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", masterKey, iv);
  return Buffer.concat([
    iv,
    c.update(value, "utf8"),
    c.final(),
    c.getAuthTag(),
  ]).toString("base64");
}
export function decrypt(value: string | null | undefined) {
  if (!value) return "";
  const b = Buffer.from(value, "base64"),
    d = createDecipheriv("aes-256-gcm", masterKey, b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString(
    "utf8",
  );
}
export function hashPassword(p: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(p, salt, 64).toString("hex")}`;
}
export function checkPassword(p: string, hash: string) {
  const [salt, key] = hash.split(":");
  const actual = scryptSync(p, salt, 64),
    expected = Buffer.from(key || "", "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
/**
 * 给用户看的错误。message 是中文源文案（可带 {name} 占位符），params 是占位符的值：
 * e.message 是插值后的中文（日志、测试照旧）；发给客户端时按请求语言翻译（server/api.ts，shared/i18n）。
 */
export class ApiError extends Error {
  /** 503 / 429 时告诉客户端多少秒后重试（Retry-After 头） */
  public retryAfter?: number;
  /** 未插值的源文案（翻译用的键） */
  public source: string;
  public params?: Params;
  /** 给程序判断用的错误代码（例如 integration_not_connected）：随响应一起发给客户端 */
  public code?: string;
  /** 给程序用的细节（例如数据表校验失败的列：{ column, reason }）：随响应一起发给客户端，不含敏感信息 */
  public details?: Record<string, unknown>;
  constructor(
    public status: number,
    message: string,
    extra: { retryAfter?: number; params?: Params; code?: string; details?: Record<string, unknown> } = {},
  ) {
    super(interpolate(message, extra.params));
    this.source = message;
    if (extra.params) this.params = extra.params;
    if (extra.retryAfter) this.retryAfter = extra.retryAfter;
    if (extra.code) this.code = extra.code;
    if (extra.details) this.details = extra.details;
  }
  /** 按语言渲染 */
  localized(locale: Locale): string {
    return translate(locale, this.source, this.params);
  }
}
export function fail(status: number, message: string, params?: Params, extra: { code?: string; details?: Record<string, unknown> } = {}): never {
  throw new ApiError(status, message, { ...(params ? { params } : {}), ...extra });
}
export function transaction<T>(
  fn: () => Promise<T>,
  opts: { serializable?: boolean } = {},
): Promise<T> {
  // 保留原函数名与调用形态，内部转调 Task 4 的 TypeORM 事务。不传 manager 也正确：
  // 块内的 repo() 经 AsyncLocalStorage 自动落进本事务，嵌套调用加入外层事务。
  // 与同步版不同，块内每个 await 都是调度点，check-then-act 必须另行加固（spec §6.3）；
  // 块内禁止 await 非数据库操作（Global Constraints）。
  return tx(async () => fn(), opts);
}
export type Context = {
  workspaceId: string;
  userId: string;
  role: "owner" | "editor" | "member" | "viewer";
  /** Present only for API-key contexts: an empty array means every agent. */
  agentScope?: string[];
  apiKeyId?: string;
  /** 运行内部按 Agent 配置加载被引用的资产（技能、工具、模型连接、子 Agent、记忆）：这些配置类资产的读取不检查权限；
   * 内容类（会话、文件、页面、应用、消息、数据表、目录）照常检查——Agent 不能借别人的运行读到私有内容（server/assets/repo.ts） */
  trusted?: boolean;
  /** 系统内部维护（清理钩子、应用模块判断可用性等）：读取完全不检查权限 */
  system?: boolean;
  /**
   * 外部 AI 客户端经 Kumi 的 MCP 服务调用（server/oauth-server/grants.ts contextForMcpToken）：只用来区分审计、限流与确认通道，业务代码不按它分支。
   * 这时 apiKeyId 也是 grant id（非登录凭据：现有「需要登录」的判断与 ACL 的凭据上限照样生效）。
   */
  mcp?: { grantId: string; clientId: string; clientName: string; scopes: string[]; channel?: "elicitation_form" | "elicitation_url" | "mcp_app" };
};
export async function authorize(userId: string, workspaceId: string): Promise<Context> {
  const row = await repo(Memberships).findOneBy({ workspaceId, userId });
  if (!row) fail(403, "你无权访问这个工作空间");
  return { workspaceId, userId, role: row.role as Context["role"] };
}
/** 角色顺序：所有者 > 编辑者 > 成员 > 查看者（K-23） */
export const ROLE_RANK: Record<Context["role"], number> = { viewer: 0, member: 1, editor: 2, owner: 3 };
/** 新建、修改配置与共享内容（Agent、技能、工具、连接、评估、应用发布…）：编辑者以上 */
export function requireEdit(ctx: Context) {
  if (ctx.role === "viewer") fail(403, "你是查看者，不能这样做；需要编辑权限请联系所有者。");
  if (ctx.role === "member") fail(403, "你是成员，可以使用 Agent，但不能修改配置；需要编辑权限请联系所有者。");
}
/** 使用：发起会话、运行 Agent、处理自己会话里的确认、整理自己的产出——成员以上（查看者不行） */
export function requireRun(ctx: Context) {
  if (ctx.role === "viewer") fail(403, "你是查看者，不能这样做；需要编辑权限请联系所有者。");
}
export function requireOwner(ctx: Context) {
  if (ctx.role !== "owner") fail(403, "只有工作空间所有者可以这样做");
}
export function requireAgentScope(ctx: Context, agentId: string) {
  if (
    ctx.agentScope &&
    ctx.agentScope.length &&
    !ctx.agentScope.includes(agentId)
  )
    fail(403, "这个 API Key 无权访问这个 Agent");
}
// ---------- 资源（兼容外观）：底层是资产模型（server/assets，docs/superpowers/specs/2026-10-07-asset-model-design.md） ----------
// resource() / resources() / addResource() / updateResource() 的形状不变，读写都经资产权限：
//   读需要 view、改需要 edit；没有权限当作不存在（404）。运行内部加载被引用的资产用 ctx.trusted（只限读）。

/** 对外类型 → 资产类型（artifact 类型族对应 page / file / app） */
function assetKindsOf(kind: Kind): AssetKind[] {
  return kind === "artifact" ? ["page", "file", "app"] : [kind as AssetKind];
}
/** 不传类型时 resources() 列出的类型（bootstrap 用）：配置类 + 产物；目录、会话、消息、数据表走资产接口 */
const DEFAULT_LIST_KINDS: AssetKind[] = ["agent", "skill", "tool", "mcp", "provider", "memory", "integration", "page", "file", "app"];

export function toResource(a: LoadedAsset | (AssetMeta & { permission: string; data?: any })): Resource {
  // 「Kumi 模型」连接（计费 B1）：Key 在平台，不在资源里——算「有密钥」；可选模型与默认模型按当前平台配置现算
  const kumi = a.wireKind === "provider" && a.data?.protocol === "kumi";
  return {
    id: a.id,
    workspaceId: a.workspaceId,
    kind: a.wireKind as Kind,
    name: a.name,
    data: kumi ? kumiResourceData(a.data) : a.data,
    hasSecret: kumi || !!a.hasSecret,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    assetKind: a.kind,
    ownerId: a.ownerId,
    visibility: a.visibility as Resource["visibility"],
    parentId: a.parentId,
    permission: a.permission as Resource["permission"],
  };
}

/** includeHidden：应用模块自己判断可用性时用（例如告诉安装者「已不再分享」而不是 404）——不检查权限的读取 */
export async function resource(ctx: Context, rid: string, kind?: Kind, o: { includeHidden?: boolean } = {}): Promise<Resource> {
  const a = await getAsset(o.includeHidden ? { ...ctx, system: true } : ctx, rid, kind ? { kinds: assetKindsOf(kind) } : {});
  if (!kind && !DEFAULT_LIST_KINDS.includes(a.kind) && a.kind !== "folder") return toResource(a);
  return (await withKumiAccess(ctx, [toResource(a)]))[0]!;
}
/**
 * 「Kumi 模型」连接的可选模型按这个工作空间的套餐标 allowed / requires（计费 B4 / B11：免费版只有经济档，免费邮箱试用到标准档）。
 * toResource 是同步的、不知道套餐，列出与读取资源的地方（resources()、resource()、bootstrap）都过一遍这里；没有 Kumi 连接时不查库。
 */
export async function withKumiAccess(ctx: Context, list0: Resource[]): Promise<Resource[]> {
  // 沿用来的模型连接（server/provider-inherit.ts）也在这里解析：resource()、resources()、bootstrap 都经过这一处
  const list = list0.some((r) => r.kind === "provider") ? await (await import("./provider-inherit.ts")).resolveInheritedProviders(list0) : list0;
  const isKumi = (r: Resource) => r.kind === "provider" && (r.data as { protocol?: string } | undefined)?.protocol === "kumi" && Array.isArray((r.data as { models?: unknown }).models);
  if (!list.some(isKumi)) return list;
  const { modelTierAccess } = await import("./billing/credits.ts");
  const access = await modelTierAccess(ctx.workspaceId);
  return list.map((r) => {
    if (!isKumi(r)) return r;
    const models = (r.data as { models: { tier: string; allowed: boolean; requires?: string }[] }).models.map((m) => {
      const allowed = access.allowed.includes(m.tier as never);
      const requires = allowed ? undefined : access.requires[m.tier as keyof typeof access.requires];
      const { requires: _old, ...rest } = m;
      return { ...rest, allowed, ...(requires ? { requires } : {}) };
    });
    return { ...r, data: { ...r.data, models } };
  });
}
/**
 * Agent 绑定了、还存在、但当前用户看不到的配置（例如技能被移进了别人的私有目录）：标在 Agent 的 hiddenRefs 上，
 * 编辑页据此保留这些绑定、不当作「已删除」。只给 id，不透露名字。
 */
export async function withHiddenRefs(ctx: Context, list: Resource[]): Promise<Resource[]> {
  const agents = list.filter((r) => r.kind === "agent");
  const listed = new Set(list.map((r) => r.id));
  const ids = [...new Set(agents.flatMap((r) => agentRefIds(r.data)))].filter((id) => list.length === 1 || !listed.has(id));
  if (!ids.length) return list;
  const { Assets } = await import("./db/entities.ts");
  const { In, IsNull } = await import("typeorm");
  const { permissionsOf } = await import("./assets/acl");
  const rows = await repo(Assets).find({ where: { id: In(ids), workspaceId: ctx.workspaceId, deletedAt: IsNull() } });
  const perms = await permissionsOf(ctx, rows);
  const hidden = new Set(rows.filter((r) => (perms.get(r.id) ?? "none") === "none").map((r) => r.id));
  if (!hidden.size) return list;
  return list.map((r) => (r.kind === "agent" ? { ...r, hiddenRefs: agentRefIds(r.data).filter((id) => hidden.has(id)) } : r));
}
/** bootstrap 与 GET /resources 列出的类型：配置类。页面、文件、应用数量可以很大，按需读（资产库分页、会话的产出、详情页） */
export const CONFIG_LIST_KINDS: AssetKind[] = ["agent", "skill", "tool", "mcp", "provider", "memory", "integration", "ontology"];

/**
 * 这个会话产出的页面、文件、应用（会话里的资产卡片用）：按资产摘要里的 sessionId 找，再按当前用户的权限过滤。
 * 页面正文不带（卡片按需取）。
 */
export async function sessionArtifacts(ctx: Context, sessionId: string): Promise<Resource[]> {
  const rows = await repo(Assets)
    .createQueryBuilder("a")
    .select(["a.id"])
    .where("a.workspaceId = :ws", { ws: ctx.workspaceId })
    .andWhere("a.kind IN (:...kinds)", { kinds: ["page", "file", "app"] })
    .andWhere("a.deletedAt IS NULL")
    .andWhere("a.summary LIKE :sid", { sid: `%"sessionId":"${sessionId.replace(/[^A-Za-z0-9_-]/g, "")}"%` })
    .limit(500)
    .getMany();
  if (!rows.length) return [];
  return (await listAssets(ctx, { kinds: ["page", "file", "app"], ids: rows.map((r) => r.id), withData: true, pageContent: false })).map(toResource);
}

export async function resources(ctx: Context, kind?: Kind, o: { includeHidden?: boolean; pageContent?: boolean } = {}): Promise<Resource[]> {
  const list = await listAssets(o.includeHidden ? { ...ctx, system: true } : ctx, { kinds: kind ? assetKindsOf(kind) : DEFAULT_LIST_KINDS, withData: true, pageContent: o.pageContent });
  return withKumiAccess(ctx, list.map(toResource));
}
export async function resourceSecret(ctx: Context, rid: string): Promise<string> {
  // 沿用来的模型连接（server/provider-inherit.ts）：新空间里没有 Key，引用还有效时按来源现取
  const a = await getAsset(ctx, rid, { withData: false });
  if (a.kind === "provider" && (a.summary as { protocol?: unknown } | undefined)?.protocol === "inherit") return (await import("./provider-inherit.ts")).inheritedSecret(ctx.workspaceId, rid);
  return assetSecret(ctx, rid);
}
export async function addResource(
  ctx: Context,
  kind: Kind,
  name: string,
  data: any,
  secret = "",
  o: { parentId?: string | null; ownerId?: string } = {},
): Promise<Resource> {
  if (kind === "integration")
    return toResource(
      await transaction(async () => {
        await lockTree(ctx.workspaceId);
        await assertSlugFree(ctx, data?.slug, null);
        return createAsset(ctx, "integration", name, data, { secret: secret || undefined, ...o });
      }),
    );
  const assetKind = assetKindFor(kind as WireKind, data);
  // 新应用按套餐的应用数（计费 B4）：到了上限 402 plan_required；发布前 planAppPublish 已先查过一次，这里兜底
  if (assetKind === "app") await requireAppSlot(ctx);
  const a = await createAsset(ctx, assetKind, name, data, { secret: secret || undefined, ...o });
  return toResource(a);
}
/** 再新建一个应用前的套餐检查（计费 B4）：apps 到了上限 → 402 plan_required。只拦新建，已有应用照常更新 */
export async function requireAppSlot(ctx: Context): Promise<void> {
  const { requireEntitlement } = await import("./billing/subscriptions.ts");
  const { appCount } = await import("./billing/limits.ts");
  await requireEntitlement(ctx, "apps", () => appCount(ctx.workspaceId));
}
/**
 * 系统集成的 slug 在工作空间内唯一（应用按 slug 调用、Agent 工具名里也有它）：调用方先锁工作空间行（lockTree），
 * 再按列表摘要里的 slug 查重——查重与写入在同一事务、同一把锁下，并发新建同名的只有一个成功（sqlite 的事务本身串行）。
 * 不看权限：别人私有目录里的同名集成同样算占用。
 */
async function assertSlugFree(ctx: Context, slug: unknown, selfId: string | null) {
  const s = String(slug ?? "");
  // 只查合法的 slug（定义已经校验过；也保证 LIKE 里不会有 % / _ 通配符）
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(s)) return;
  const taken = await repo(Assets)
    .createQueryBuilder("a")
    .select(["a.id"])
    .where("a.workspaceId = :ws AND a.kind = 'integration'", { ws: ctx.workspaceId })
    .andWhere("a.summary LIKE :slug", { slug: `%"slug":"${s}"%` })
    .getMany();
  if (taken.some((a) => a.id !== selfId)) fail(409, "已有标识为「{slug}」的系统集成，请换一个标识", { slug: s });
}
export async function resourceVersions(ctx: Context, rid: string) {
  return assetVersions(ctx, rid);
}
export async function rollbackResource(ctx: Context, rid: string, version: number): Promise<Resource> {
  const current = await resource(ctx, rid);
  if (current.kind === "artifact" && current.data?.format === "app") fail(400, "应用请在版本历史里回滚");
  if (current.kind === "ontology") useOntologyApi();
  // 界面配置的回退走 /api/ui-config/assets/:id/revert（团队默认只有所有者、个人界面只有本人）
  if (current.kind === "ui_config") fail(400, "界面请在资产库的「界面」里回退");
  const target = await assetVersion(ctx, rid, version);
  const data = await validateResource(ctx, current.kind, target.data, new Set([...agentRefIds(current.data), ...agentRefIds(target.data)]));
  return updateResource(ctx, rid, target.name, data);
}
/**
 * 应用资产（artifact / format:"app"）的不变量，所有改写路径（通用 PUT、save_asset 替换、发布、分享、下线）都经过这里：
 * 只有作者能改；格式不能在应用与其他类型之间互换；脚本名与作者不能变（否则能借下线覆盖别的空间的线上应用）。
 */
function guardAppUpdate(ctx: Context, old: Resource, data: any) {
  const wasApp = old.kind === "artifact" && old.data?.format === "app";
  const isApp = old.kind === "artifact" && data?.format === "app";
  if (!wasApp && !isApp) return;
  if (!wasApp) fail(400, "应用只能通过发布创建");
  if (old.ownerId !== ctx.userId) fail(403, "只有应用作者可以修改这个应用");
  if (!isApp) fail(400, "应用不能改成其他类型的资产");
  if (data.scriptName !== old.data.scriptName || (data.ownerId && data.ownerId !== old.ownerId)) fail(400, "应用的脚本名与作者不能修改");
}
export async function updateResource(
  ctx: Context,
  rid: string,
  name: string,
  data: any,
  secret?: string,
): Promise<Resource> {
  const old = await resource(ctx, rid);
  guardAppUpdate(ctx, old, data);
  const kind = old.kind === "artifact" ? assetKindFor("artifact", data) : (old.assetKind as AssetKind);
  if (kind === "integration") return toResource(await updateIntegration(ctx, old, name, data, secret));
  const updated = await updateAsset(ctx, rid, { name, data, secret, kind });
  // 应用的分享状态（data.visibility）是资产的属性：映射到资产对全体成员的可见性（作者才能改，guardAppUpdate 已保证）
  if (kind === "app" && data?.visibility && data.visibility !== old.data?.visibility)
    return toResource(await (await import("./assets/repo")).shareAsset({ ...ctx, role: ctx.role === "viewer" ? "editor" : ctx.role }, rid, { visibility: data.visibility === "workspace" ? "view" : "private" }).then(() => getAsset(ctx, rid)));
  return toResource(updated);
}
/**
 * 改系统集成（通用 PUT、回滚、AI 的 save_integration 都经过这里）：slug 查重；baseUrl 或 OAuth 令牌地址换了来源（协议 / 主机 / 端口）、或换了 OAuth Client ID 时，
 * 全空间密钥清空（同一次请求里给了新密钥就用新的）、每个人的凭据全部删除——已有的凭据不能被带去新主机（与 MCP 改地址后回到未验证同一思路）。
 */
async function updateIntegration(ctx: Context, old: Resource, name: string, data: any, secret?: string) {
  const { originOf } = await import("./integrations/schema.ts");
  const { hostedPlatformOf } = await import("./integrations/hosted.ts");
  // 草稿 → 已发布：所有更新路径都过同一套发布前检查（server/integrations/publish.ts），不满足就拒绝；状态切换写审计
  const publishing = old.data?.status !== "ready" && data?.status === "ready";
  const unpublishing = old.data?.status === "ready" && data?.status === "draft";
  if (publishing) {
    const { publishProblems } = await import("./integrations/publish.ts");
    const { problems } = await publishProblems(ctx, { ...old, data } as Resource<any>);
    if (problems.length) fail(409, problems[0]);
  }
  const out = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    await assertSlugFree(ctx, data?.slug, old.id);
    // 锁内重读：比较的是此刻库里的地址，并发的另一次修改已经提交的话以它为准
    const current = await resource(ctx, old.id);
    // OAuth 令牌地址同理：刷新时 refresh token 与 clientSecret 会发到那里。
    // 换了 Client ID（K-02）：旧应用签发的 token、旧的 Client Secret 对新应用都没用，一并清空
    const moved =
      originOf(current.data?.baseUrl) !== originOf(data?.baseUrl) ||
      originOf(current.data?.auth?.oauth?.tokenUrl) !== originOf(data?.auth?.oauth?.tokenUrl) ||
      (current.data?.auth?.oauth?.clientId ?? "") !== (data?.auth?.oauth?.clientId ?? "") ||
      // 走不走 Kumi 托管的平台应用变了（server/integrations/hosted.ts）：Kumi 应用签发的令牌不能挂在非托管的定义下继续用，反之亦然
      !!hostedPlatformOf(current.data) !== !!hostedPlatformOf(data);
    const updated = await updateAsset(ctx, old.id, { name, data, secret: moved && secret === undefined ? "" : secret, kind: "integration" });
    if (moved) await repo(IntegrationCredentials).delete({ integrationId: old.id, workspaceId: ctx.workspaceId });
    return updated;
  });
  if (publishing) await audit(ctx, "integration.publish", old.id, {});
  if (unpublishing) await audit(ctx, "integration.unpublish", old.id, {});
  return out;
}
/** 限定了 Agent 的 API Key 是否能碰这个 Agent 的东西（不在范围内的会话 / 运行一律当作不存在） */
export const inAgentScope = (ctx: Context, agentId: string) => !ctx.agentScope?.length || ctx.agentScope.includes(agentId);
/**
 * 会话（conversation 资产）：读需要 view，发消息 / 改名 / 导航需要 edit，删除需要 manage（资产权限）。
 * 不存在、已删除（在回收站）、API Key 范围外的一律 404；存在但登录成员看不到的回 403（走查 K-27：之前也是 404，
 * 界面说「会话不存在，可能已被删除」，其实是没权限），说明可以请谁分享。会话 id 是随机的，只告诉工作空间成员它在、归谁。
 * 所有者已被移出工作空间的会话（移出时归档，K-26）仍是 404：没有人能分享它。
 */
export async function ownSession(ctx: Context, sid: string, need: "view" | "edit" | "manage" = "view") {
  const s = await repo(Sessions).findOneBy({ id: sid, workspaceId: ctx.workspaceId });
  if (!s || !inAgentScope(ctx, s.agentId)) fail(404, "会话不存在");
  try {
    await getAsset(ctx, sid, { kinds: ["conversation"], need, withData: false });
  } catch (e) {
    if ((e as ApiError).status === 404) {
      const a = ctx.apiKeyId ? null : await repo(Assets).findOne({ where: { id: sid, workspaceId: ctx.workspaceId }, select: { id: true, ownerId: true, deletedAt: true } });
      // 所有者已被移出工作空间：会话随移出归档、谁都看不到（K-26），也没人能分享——当作不存在，不叫人去找已不在的人
      const ownerStillMember = a && a.deletedAt == null && (await repo(Memberships).existsBy({ workspaceId: ctx.workspaceId, userId: a.ownerId }));
      if (a && ownerStillMember) {
        const owner = await repo(Users).findOne({ where: { id: a.ownerId }, select: { id: true, name: true } });
        fail(403, "你没有权限查看这个会话，可以请 {owner} 分享给你", { owner: owner?.name ?? "" }, { code: "session_forbidden" });
      }
      fail(404, "会话不存在");
    }
    throw e;
  }
  return s!;
}
export async function ownRun(ctx: Context, rid: string, need: "view" | "edit" = "view") {
  const r = await repo(Runs).findOneBy({ id: rid, workspaceId: ctx.workspaceId });
  if (!r) fail(404, "运行不存在");
  // 运行跟着它的会话走：看得到会话才看得到运行；插话、停止、审批要能编辑会话
  await ownSession(ctx, r!.sessionId, need).catch((e) => {
    if ((e as ApiError).status === 404) fail(404, "运行不存在");
    throw e;
  });
  return r!;
}
/** 只允许登录用户做的操作（审批工具调用、改自动批准、改资源配置……）：API Key 是给自动化调用 Agent 的，
 * 不能用来批准它自己发起的动作或改 Agent 的权限，否则人工确认形同虚设（安全审查 C2）。 */
export function requireInteractive(ctx: Context) {
  if (ctx.apiKeyId) fail(403, "这个操作需要登录使用，不接受 API Key");
}
/** 本人登录后在 Kumi 里的操作（登录 Cookie，非 GET 已过同源校验）：不是 API Key、不是 MCP 令牌、也不是服务端内部的调用 */
export const isInteractive = (ctx: Context): boolean => !ctx.apiKeyId && !ctx.mcp && !ctx.trusted && !ctx.system;
export async function workspaces(userId: string): Promise<Workspace[]> {
  return (await repo(Memberships)
    .createQueryBuilder("m")
    .innerJoin("workspaces", "w", "w.id = m.workspaceId")
    .select(["w.id AS id", "w.name AS name", "m.role AS role"])
    .where("m.userId = :userId", { userId })
    .orderBy("w.createdAt", "ASC")
    .getRawMany()) as Workspace[];
}
export const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const r = schema.safeParse(value);
  if (!r.success) {
    const issues = r.error.issues;
    // 只有一条、且是我们自己写的中文校验文案（refine 里用 msg() 标记的源文案）：整句按请求语言翻译
    if (issues.length === 1 && /[㐀-鿿]/.test(issues[0].message)) fail(400, issues[0].message);
    // 其余是 zod 生成的字段级说明（英文），原样作为参数
    fail(400, "请求参数不合法：{details}", { details: issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") });
  }
  return r.data!;
};
/** 评估指标配置（docs/superpowers/specs/2026-10-07-agent-eval-design.md §4）；评估任务与 Agent 的自动评估策略共用 */
export const evalMetricSchema = z.object({
  id: z.string().trim().min(1).max(80),
  key: z.enum(["answer_relevancy", "task_completion", "correctness", "faithfulness", "hallucination", "tool_correctness", "ui_choice", "card_grounding", "metric_consistency", "expected_metrics", "expected_action", "asked_first", "sources_cited", "no_fabrication", "build_entry", "write_gate", "reply_language", "custom"]),
  threshold: z.number().min(0).max(1).default(0.5),
  name: z.string().trim().max(80).optional(),
  criteria: z.string().trim().max(4000).optional(),
}).refine((m) => m.key !== "custom" || (!!m.name && !!m.criteria), { message: msg("自定义指标需要名称和评判标准") });
export const evalMetricsSchema = z
  .array(evalMetricSchema)
  .min(1)
  .max(12)
  .refine((ms) => new Set(ms.map((m) => m.id)).size === ms.length, { message: msg("指标 id 不能重复") });

const AVATAR_IMAGE_ERROR = msg("头像只支持 PNG、JPG、WebP 图片，不超过 200 KB");
/** Agent 头像（spec 2026-10-09-agent-create §5.1）：图片按文件头核对类型与宽高（不收 SVG）；表情只收一个；图标只收名单里的 */
export const agentAvatarSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("image"),
    data: z.string().max(300_000).refine((v) => checkAvatarImage(v, AVATAR_DATA_LIMITS).ok, AVATAR_IMAGE_ERROR),
    thumb: z.string().max(40_000).refine((v) => checkAvatarImage(v, AVATAR_THUMB_LIMITS).ok, AVATAR_IMAGE_ERROR),
  }),
  z.object({ type: z.literal("emoji"), value: z.string().refine((v) => isSingleEmoji(v), msg("头像的表情只能是一个表情符号")) }),
  z.object({ type: z.literal("icon"), value: z.string().refine((v) => isAgentIconName(v), msg("头像的图标不在可选范围里")) }),
]);
export const agentSchema = z.object({
  description: z.string().max(600).default(""),
  prompt: z.string().min(1).max(40000),
  color: z.enum(["blue", "violet", "teal"]).default("blue"),
  avatar: agentAvatarSchema.optional(),
  providerId: z.string().max(100).default("demo"),
  model: z.string().max(200).default(""),
  skillIds: z.array(z.string()).max(30).default([]),
  toolIds: z.array(z.string()).max(30).default([]),
  mcpIds: z.array(z.string()).max(10).default([]),
  /** 绑定的系统集成（草稿也能绑定，运行时只提供 status=ready 的） */
  integrationIds: z.array(z.string()).max(10).default([]),
  memoryEnabled: z.boolean().default(true),
  memoryWrite: z.boolean().default(false),
  artifactEnabled: z.boolean().default(true),
  /** Phase 9：给 Agent 装上 harness 内置 bash / read / write / edit（在工作空间配置的执行服务沙箱里跑）。默认关。 */
  sandboxTools: z.boolean().default(false),
  /** 沙箱里的执行命令、写入 / 编辑文件也逐次确认（K-08）。默认关：沙箱是隔离的，发布应用、写外部系统等仍各自确认。 */
  sandboxConfirm: z.boolean().default(false),
  /** 允许 Agent 自己创建技能：带上内置 skill-creator 技能与 create_skill 工具。默认关。 */
  skillCreator: z.boolean().default(false),
  /** 能做应用：带上内置 app-creator 技能与 publish_app 工具；要沙箱（保存时按 shared/agent-sandbox.ts clampApp 夹：沙箱没开就存成关）。默认关。 */
  appCreator: z.boolean().default(false),
  /** 允许 Agent 创建系统集成：带上内置 integration-creator 技能与 save / get / test_integration 工具（server/engine/tools.ts）。默认关。 */
  integrationCreator: z.boolean().default(false),
  /** 本体构建（计划 M2-4 / M2-6）：带上内置 ontology-builder 技能、构建用的只读工具、基准问题与本体检查工具；提问按选择题规则检查。默认关。 */
  ontologyCreator: z.boolean().default(false),
  /** 允许写数据表：会话里 @ 过的数据表可以用 table_insert / table_update 写（每次确认）。默认关。 */
  tableWrite: z.boolean().default(false),
  /** 可以读取工作空间资产：按用户意图检索、读取当前用户有权查看的资产（server/engine/workspace-assets.ts）；关掉后只能读 @ 的内容。默认开。 */
  workspaceAssets: z.boolean().default(true),
  /** Solo 模式：Agent 独立跑完整个任务——需要审批的工具自动放行（留痕），结果未知的重调直接拒绝，系统提示词要求不中途提问。 */
  soloMode: z.boolean().default(false),
  /** 绑定的本体（设计 2026-10-10-ontology §4.1）：ids 是本体资产 id（公共本体或场景），actions 是允许执行的动作全名（默认空） */
  ontology: z
    .object({
      ids: z.array(z.string().max(80)).max(5, "最多绑定 5 个本体").default([]),
      actions: z.array(z.string().max(80)).max(30, "最多选 30 个本体动作").default([]),
    })
    .default({ ids: [], actions: [] }),
  /** 交互卡片：show_card / ask_user 与配套的内置技能（spec 2026-10-08-interactive-ui-design §3.1）。默认开。 */
  interactiveUi: z.boolean().default(true),
  maxTurns: z.number().int().min(RUN_LIMITS.maxTurns.min).max(RUN_LIMITS.maxTurns.max).default(RUN_LIMITS.maxTurns.max),
  maxTokens: z.number().int().min(256).max(32000).default(4096),
  /** 运行时间上限（秒）：只算 Agent 实际在干活的时间，等人确认 / 回答不算（server/engine/human-wait.ts runTimeLeftMs） */
  timeoutSeconds: z.number().int().min(RUN_LIMITS.timeoutSeconds.min).max(RUN_LIMITS.timeoutSeconds.max).default(RUN_LIMITS.timeoutSeconds.max),
  /** 单次审批等不到人就自动拒绝的时限（K-31：默认 30 分钟，业务用户会离开座位；运行时间上限不算等人的时间） */
  approvalTimeoutSeconds: z.number().int().min(30).max(3600).default(1800),
  autoApprove: z.array(z.string().max(80)).max(40).default([]),
  subAgentIds: z.array(z.string()).max(5).default([]),
  reasoningLevel: z
    .enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
    .default("off"),
  /** null = 不设，用模型默认值（server/engine/sampling.ts：新一代 Claude 不接受自定义温度） */
  temperature: z.number().min(0).max(2).nullable().default(null),
  starters: z.array(z.string().trim().min(1).max(120)).max(4).default([]),
  promptTemplates: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "模板名只能用小写字母、数字、- 和 _，不超过 40 个字符"),
        description: z.string().max(200).optional(),
        content: z.string().max(4000).refine((v) => v.trim().length > 0, "模板正文不能为空"),
        /** 参数说明（按位置对应 $1、$2…）：输入框据此弹出参数表单 */
        params: z
          .array(
            z.object({
              name: z.string().trim().max(40),
              description: z.string().max(200).optional(),
              required: z.boolean().optional(),
              options: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
            }),
          )
          .max(20)
          .optional(),
      }),
    )
    .max(20)
    .refine((list) => new Set(list.map((t) => t.name)).size === list.length, "模板名不能重复")
    .default([]),
  status: z.enum(["draft", "ready"]).default("draft"),
});
export const toolSchema = z.object({
  description: z.string().min(1).max(1000),
  type: z.enum(["builtin", "http"]),
  builtin: z.enum(["metrics_demo", "calculator", "current_time"]).optional(),
  url: z.string().max(2048).default(""),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  schema: z.record(z.any()).default({ type: "object", properties: {} }),
  headers: z.record(z.string()).default({}),
  approval: z.boolean().default(true),
  enabled: z.boolean().default(true),
  /** 附带它的技能（一致性审查附录 A-10：工具并进技能；server/engine/tools-to-skills.ts）。内置工具没有 */
  skillId: z.string().max(120).optional(),
});
export const mcpSchema = z.object({
  url: z.string().max(2048),
  auth: z.enum(["none", "bearer", "oauth"]).default("bearer"),
  // 只有 streamable-http（旧的 HTTP+SSE 传输已去掉；库里存着的 sse 读取时归到 streamable-http，见 server/assets/codecs.ts）
  transport: z.literal("streamable-http").default("streamable-http"),
  description: z.string().max(1000).default(""),
  headers: z.record(z.string()).default({}),
  tools: z.array(z.any()).max(MAX_ENABLED_MCP_TOOLS).default([]),
  // 单个服务可勾选的上限与前端共用（shared/mcp-tools.ts）；运行时工具太多时 MCP 工具改为按需加载（server/engine/deferred-tools.ts）
  enabledTools: z.array(z.string()).max(MAX_ENABLED_MCP_TOOLS).default([]),
  approval: z.boolean().default(true),
  /** 按工具的确认方式（shared/mcp-tools.ts）：read = 只读，免确认；ask = 每次确认。没设的按服务声明（readOnlyHint） */
  //（保存时只留服务现有工具的项，server/mcp.ts saveMcpConnection）
  toolApproval: z.record(z.string().max(200), z.enum(MCP_TOOL_APPROVALS)).default({}),
  /** 在会话里显示这个 MCP 服务自带的界面（MCP Apps，交互卡片 §5.7）；平台要配了 MCP_APPS_SANDBOX_DOMAIN 才能开 */
  uiEnabled: z.boolean().default(false),
  status: z.enum(["unverified", "connected", "error"]).default("unverified"),
  lastChecked: z.number().optional(),
});
export const memorySchema = z.object({
  content: z.string().min(1).max(10000),
  scope: z.enum(["workspace", "agent"]),
  agentId: z.string().default(""),
  enabled: z.boolean().default(true),
  source: z.string().max(100).default("manual"),
  // 写入时由模型声明的结构（shared/personal-memory.ts MemoryStructure；remember 工具核对过）：定义的说法、别名、一句话的规则
  structure: z
    .object({
      kind: z.enum(MEMORY_KINDS),
      term: z.string().max(40).optional(),
      aliases: z.array(z.string().max(40)).max(8).optional(),
      rule: z.string().max(200).optional(),
    })
    .optional(),
});
/**
 * 资产（Agent 产出的成品）。content 上限 1MB：HTML 页面带内联样式脚本很容易到
 * 几百 KB，但再大就不该走资源表了——resources.data 会随 bootstrap 全量下发，
 * 放超大正文会拖垮首屏。
 */
const artifactBase = {
  description: z.string().max(500).default(""),
  agentId: z.string().max(100).default(""),
  sessionId: z.string().max(100).default(""),
};
/**
 * 资产两种格式：
 *   html —— 页面正文直接存在 data.content，资产库用沙箱 iframe 预览（create_artifact / 沙箱里的 .html）；
 *   file —— 任意文件（pdf / 图片 / 代码 / 项目 zip……），正文按 sha256 存在 DATA_DIR/artifacts/<ws>/<sha>，
 *           data 只记元数据（server/engine/assets.ts，save_asset 工具产出）。
 */
export const artifactSchema = z.discriminatedUnion("format", [
  z.object({ format: z.literal("html"), content: z.string().min(1).max(1_000_000), ...artifactBase }),
  z.object({
    format: z.literal("file"),
    content: z.literal("").default(""),
    fileName: z.string().min(1).max(200),
    mimeType: z.string().min(1).max(200),
    size: z.number().int().min(0),
    sha: z.string().regex(/^[a-f0-9]{64}$/),
    /** 目录打成的 zip：包内文件清单（最多 2000 条），资产库直接列出 */
    entries: z.array(z.object({ path: z.string().max(500), size: z.number().int().min(0) })).max(2000).optional(),
    ...artifactBase,
  }),
  /** 已发布的应用（Cloudflare Workers for Platforms，server/engine/cloudflare-publish.ts） */
  z.object({
    format: z.literal("app"),
    content: z.literal("").default(""),
    url: z.string().url().max(500),
    scriptName: z.string().regex(/^[a-z0-9-]{1,63}$/),
    provider: z.literal("cloudflare-wfp"),
    namespace: z.string().max(100),
    fileCount: z.number().int().min(0),
    publishedAt: z.number().int(),
    sourceAssetId: z.string().max(100).optional(),
    unpublishedAt: z.number().int().optional(),
    /** 应用即扩展（spec 2026-10-06 §2.1）：manifest 由 server/engine/apps/manifest.ts 在发布时校验 */
    manifest: z.record(z.string(), z.unknown()),
    ownerId: z.string().min(1).max(100),
    visibility: z.enum(["private", "workspace"]),
    version: z.number().int().min(1),
    iconData: z.string().max(100_000).regex(/^data:image\/(svg\+xml|png|jpeg|webp);base64,/).optional(),
    bundleSha: z.string().regex(/^[a-f0-9]{64}$/),
    nameKey: z.string().max(200).optional(),
    /** 改过地址之前用过的标识（K-14）：按旧标识发布仍更新这个应用 */
    formerNameKeys: z.array(z.string().max(200)).max(20).optional(),
    ...artifactBase,
  }),
]);
export const providerSchema = z
  .object({
  protocol: z.enum(["openai", "anthropic", "openrouter", "builtin"]),
  /** protocol=builtin 时：pi-ai 内置目录里的 provider id（anthropic / openai / google …） */
  builtinProvider: z.string().max(80).optional(),
  baseUrl: z.string().max(2048),
  model: z.string().min(1).max(200),
  contextWindow: z.number().int().min(4096).max(2000000).default(128000),
  inputCost: z.number().min(0).max(10000).default(0),
  outputCost: z.number().min(0).max(10000).default(0),
  cacheRetention: z.enum(["none", "short", "long"]).default("short"),
  supportsReasoning: z.boolean().default(false),
  supportsImages: z.boolean().default(false),
  maxRetries: z.number().int().min(0).max(5).default(2),
  /** 能出图（设计 2026-11-19 §1「生图」）：经这条连接的 images 接口出图；imageModel 是出图用的模型 ID（与对话模型分开） */
  imageGeneration: z.boolean().default(false),
  imageModel: z.string().max(200).default(""),
  })
  .refine((d) => d.protocol !== "builtin" || isBuiltinProvider(d.builtinProvider), {
    message: msg("请从内置列表选择一个服务商"),
    path: ["builtinProvider"],
  })
  .refine((d) => !d.imageGeneration || imageGenProtocol(d), { message: msg("这种接口协议不能出图，只有 OpenAI 兼容与 OpenRouter 的连接可以"), path: ["imageGeneration"] })
  .refine((d) => !d.imageGeneration || !!d.imageModel.trim(), { message: msg("请填出图用的模型 ID"), path: ["imageModel"] });
/** 能出图的连接：OpenAI 兼容 / OpenRouter（含内置列表里的这两家）——它们有 images 接口 */
export const imageGenProtocol = (d: { protocol?: string; builtinProvider?: string }): boolean =>
  d.protocol === "openai" || d.protocol === "openrouter" || (d.protocol === "builtin" && (d.builtinProvider === "openai" || d.builtinProvider === "openrouter"));
/** Agent 引用其他配置的几个列表 */
const AGENT_REF_LISTS = [
  ["skillIds", "skill"],
  ["toolIds", "tool"],
  ["mcpIds", "mcp"],
  ["integrationIds", "integration"],
  ["subAgentIds", "agent"],
] as const;
export const agentRefIds = (d: any): string[] => [
  ...AGENT_REF_LISTS.flatMap(([key]) => (Array.isArray(d?.[key]) ? (d[key] as string[]) : [])),
  ...(Array.isArray(d?.ontology?.ids) ? (d.ontology.ids as unknown[]).filter((x): x is string => typeof x === "string") : []),
];

/**
 * 校验配置。Agent 的引用：新加的要求调用者看得到；boundRefs（这个 Agent 原本就绑定着的）只要求还存在——
 * 绑定的技能被别人移进了调用者看不到的目录，改这个 Agent 的提示词时不能因此失败或丢掉绑定（运行时同样不检查，wiring.ts）。
 */
export async function validateResource(ctx: Context, kind: Kind, input: any, boundRefs: Set<string> = new Set()): Promise<any> {
  let data: any;
  if (kind === "agent") {
    // 保存记忆要有记忆（shared/agent-memory.ts）、能做应用要有沙箱（shared/agent-sandbox.ts）：与新建页、编辑页同一条规则
    data = clampApp<any>(clampMemory<any>(parse(agentSchema, input)));
    for (const [key, k] of AGENT_REF_LISTS)
      for (const rid of data[key]) {
        const ref = await resource(boundRefs.has(rid) ? { ...ctx, trusted: true } : ctx, rid, k);
        // 主助手 Kumi 不能当子 Agent（单一主助手设计 §3.4：@ 点名由会话负责，Kumi 不被委派）
        if (k === "agent" && (ref.data as { system?: unknown } | undefined)?.system === "kumi") fail(400, "Kumi 不能当子 Agent");
      }
    data.ontology = await validateOntologyBinding(ctx, data.ontology, boundRefs);
    if (data.providerId !== "demo") {
      const p = await resource(ctx, data.providerId, "provider");
      // Kumi 模型：模型只能从当前可选的托管模型里选（空 = 用默认模型）
      if (p.data?.protocol === "kumi" && data.model && !availableManagedModel(data.model)) fail(400, "Kumi 模型里没有「{model}」，请换一个模型", { model: data.model });
    }
  } else if (kind === "tool") {
    data = parse(toolSchema, input);
    if (data.type === "http" && !data.url) fail(400, "请输入工具 URL");
    if (data.schema.type !== "object")
      fail(400, "工具参数 JSON Schema 的根类型必须是 object");
    if (data.type === "builtin" && !data.builtin) fail(400, "请选择内置工具");
  } else if (kind === "mcp") data = parse(mcpSchema, input);
  else if (kind === "integration") data = await (await import("./integrations/schema.ts")).validateIntegration(input);
  else if (kind === "provider") {
    // 「Kumi 模型」由平台提供（计费 B1，硬约束 2 的例外）：租户不能新建这种连接，也不能把别的连接改成它
    if ((input as { protocol?: unknown } | null)?.protocol === "kumi") fail(403, "Kumi 模型由平台提供，不能新建或修改");
    // 沿用别的空间的模型（server/provider-inherit.ts）只能由系统按所有者身份建：通用接口不能新建或改成它（否则可以指向别人的连接）
    const inp = input as { protocol?: unknown; inherited?: unknown } | null;
    if (inp?.protocol === "inherit" || inp?.inherited) fail(403, "沿用的模型由来源工作空间维护，不能在这里新建或修改");
    data = parse(providerSchema, input);
  }
  else if (kind === "memory") {
    data = parse(memorySchema, input);
    if (data.scope === "agent") await resource(ctx, data.agentId, "agent");
    else data.agentId = "";
  } else if (kind === "artifact") {
    data = parse(artifactSchema, input);
    // 来源可选，但填了就必须真的存在——否则资产详情会指向一个已删除的 Agent。
    // sessionId 不校验：会话可以归档或删除，资产不该因此失效。
    if (data.agentId) await resource(ctx, data.agentId, "agent");
  } else if (kind === "ontology") useOntologyApi();
  else fail(400, "技能请通过「上传技能」管理");
  return data;
}
/**
 * Agent 绑定的本体：「core」换成公共本体的资产 id，去重；新绑定的要调用者看得到（查看权限），已绑定的只要还存在（与其他引用同一规则）。
 * 动作名去重、去空；不校验动作是否还在定义里（定义会变，运行时按已发布版本过滤）。
 */
async function validateOntologyBinding(ctx: Context, raw: { ids: string[]; actions: string[] }, boundRefs: Set<string>): Promise<{ ids: string[]; actions: string[] }> {
  const ids: string[] = [];
  for (const ref of raw.ids) {
    let rid = ref;
    if (ref === "core") {
      const { coreRow } = await import("./ontology/defs.ts");
      const row = await coreRow(ctx);
      if (!row || row.deletedAt) fail(404, "还没有公共本体");
      rid = row!.id;
    }
    if (ids.includes(rid)) continue;
    await resource(boundRefs.has(rid) ? { ...ctx, trusted: true } : ctx, rid, "ontology");
    ids.push(rid);
  }
  const actions = [...new Set(raw.actions.map((a) => a.trim()).filter(Boolean))];
  return { ids, actions };
}
/** 本体的草稿、发布、回滚走 /api/ontology（server/ontology/routes.ts）：通用资源接口不能改它 */
export function useOntologyApi(): never {
  fail(400, "本体请在本体页面里编辑和发布", undefined, { code: "use_ontology_api" });
}

export type ApiKeyRecord = {
  id: string;
  workspaceId: string;
  userId: string;
  name: string;
  role: "owner" | "editor" | "member" | "viewer";
  agentIds: string[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
};
const unpackKey = (row: any): ApiKeyRecord => ({
  id: row.id,
  workspaceId: row.workspaceId,
  userId: row.userId,
  name: row.name,
  role: row.role,
  agentIds: JSON.parse(row.agentIds || "[]"),
  createdAt: Number(row.createdAt),
  lastUsedAt: row.lastUsedAt === null ? null : Number(row.lastUsedAt),
  expiresAt: row.expiresAt === null ? null : Number(row.expiresAt),
  revokedAt: row.revokedAt === null ? null : Number(row.revokedAt),
});
export async function createApiKey(
  ctx: Context,
  name: string,
  role: "owner" | "editor" | "member" | "viewer",
  agentIds: string[],
  expiresAt: number | null,
) {
  requireOwner(ctx);
  if (role === "owner") fail(400, "API Key 不能授予所有者权限");
  // 套餐不含 API Key（免费版、入门版、客户工作空间）→ 402 plan_required；已有的 Key 照常使用（计费 B4）
  await (await import("./billing/subscriptions.ts")).requireEntitlement(ctx, "apiKeys");
  for (const aid of agentIds) await resource(ctx, aid, "agent");
  const secret = "kumi_" + randomBytes(32).toString("base64url");
  const rid = id("key");
  await repo(ApiKeys).insert({
    id: rid,
    workspaceId: ctx.workspaceId,
    userId: ctx.userId,
    name,
    hash: sha(secret),
    role,
    agentIds: JSON.stringify(agentIds),
    createdAt: now(),
    lastUsedAt: null,
    expiresAt,
    revokedAt: null,
  });
  return { key: secret, record: await apiKey(ctx, rid) };
}
export async function apiKey(ctx: Context, rid: string): Promise<ApiKeyRecord> {
  const row = await repo(ApiKeys).findOneBy({ id: rid, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "API Key 不存在");
  return unpackKey(row);
}
export async function apiKeys(ctx: Context): Promise<ApiKeyRecord[]> {
  requireOwner(ctx);
  const rows = await repo(ApiKeys).find({
    where: { workspaceId: ctx.workspaceId },
    order: { createdAt: "DESC" },
  });
  return rows.map(unpackKey);
}
export async function revokeApiKey(ctx: Context, rid: string) {
  requireOwner(ctx);
  await apiKey(ctx, rid);
  await repo(ApiKeys).update({ id: rid, workspaceId: ctx.workspaceId }, { revokedAt: now() });
  return { ok: true };
}
/** Resolves a raw bearer token into a workspace context, or null when unknown. */
export async function contextForApiKey(token: string): Promise<Context | null> {
  const row = await repo(ApiKeys).findOneBy({ hash: sha(token) });
  if (!row) return null;
  if (row.revokedAt) return null;
  if (row.expiresAt && Number(row.expiresAt) < now()) return null;
  // Key 跟着创建者的成员资格走：成员被移出后 Key 失效；有效角色取 Key 的角色与成员当前角色中较低的（成员被降级，Key 同步降级）
  const member = await repo(Memberships).findOneBy({ workspaceId: row.workspaceId, userId: row.userId });
  if (!member) return null;
  const keyRole = row.role as Context["role"];
  const role = (ROLE_RANK[member.role as Context["role"]] ?? 0) < (ROLE_RANK[keyRole] ?? 0) ? (member.role as Context["role"]) : keyRole;
  // 最近使用时间按分钟更新：每个请求都写一次会放大写入、在热点行上争锁
  if (!row.lastUsedAt || now() - Number(row.lastUsedAt) > 60_000) await repo(ApiKeys).update({ id: row.id }, { lastUsedAt: now() });
  return {
    workspaceId: row.workspaceId,
    userId: row.userId,
    role,
    agentScope: JSON.parse(row.agentIds || "[]"),
    apiKeyId: row.id,
  };
}

/** Records an operator action. Never throws: an audit failure must not break the request. */
export async function audit(
  ctx: Context,
  action: string,
  target: string,
  detail: Record<string, any> = {},
): Promise<void> {
  // 与改造前一致：审计失败绝不打断请求。异步化后要捕获的是 rejected Promise，
  // 所以必须 await 在 try 内，不能漏掉 await——否则 rejection 会逃逸成
  // unhandledRejection 并可能终止进程。
  try {
    await repo(Audit).insert({
      id: id("aud"),
      workspaceId: ctx.workspaceId,
      userId: ctx.userId || `api-key:${ctx.apiKeyId || "unknown"}`,
      action, target, detail: JSON.stringify(detail), createdAt: now(),
    } as any);
  } catch {}
}
export async function auditEntries(ctx: Context, limit = 100, before = 0, filter: AuditFilter = {}) {
  requireOwner(ctx);
  // 游标从 sqlite 专有的 rowid 换成 seq（spec §5.2）
  const qb = repo(Audit).createQueryBuilder("a")
    .where("a.workspaceId = :ws", { ws: ctx.workspaceId })
    .orderBy("a.seq", "DESC")
    .limit(limit);
  if (before) qb.andWhere("a.seq < :before", { before });
  // 筛选：时间段 [from, to)、操作人、操作（审计页与 CSV 导出共用）
  if (filter.from) qb.andWhere("a.createdAt >= :from", { from: filter.from });
  if (filter.to) qb.andWhere("a.createdAt < :to", { to: filter.to });
  if (filter.actor) qb.andWhere("a.userId = :actor", { actor: filter.actor });
  if (filter.action) qb.andWhere("a.action = :action", { action: filter.action });
  const rows = await qb.getMany();
  return {
    entries: rows.map((r) => ({
      ...r, seq: Number(r.seq), createdAt: Number(r.createdAt), detail: JSON.parse(r.detail),
    })),
  };
}
