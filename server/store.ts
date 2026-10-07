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
import { isBuiltinProvider } from "./studio/catalog";
import { LessThanOrEqual } from "typeorm";
import type { Resource, Kind, Workspace } from "../shared/types";
import { repo, tx, initDb, getDataSource } from "./db/data-source.ts";
import { invalidateWorkspaceSecrets } from "./redact.ts";
import {
  Resources,
  Memberships,
  Sessions,
  Runs,
  ResourceVersions,
  ApiKeys,
  Audit,
} from "./db/entities.ts";

export { initDb };

export const dataDir = resolve(process.env.DATA_DIR || "./data");
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
/** STUDIO_ENCRYPTION_KEY：32 字节密钥的 base64（生产建议放在密钥管理服务里注入，而不是依赖数据卷上的文件）。 */
export function parseKeyFromEnv(v: string | undefined): Buffer | undefined {
  const raw = String(v ?? "").trim();
  if (!raw) return undefined;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("STUDIO_ENCRYPTION_KEY 必须是 32 字节密钥的 base64（例如 openssl rand -base64 32 的输出）");
  return key;
}
/**
 * 主密钥：优先 STUDIO_ENCRYPTION_KEY；否则 DATA_DIR/.encryption-key（没有就生成）。
 * 多个实例同时首次启动、共享卷时可能读到正在写的文件：短暂重试；换了密钥由 server/key-check.ts 在启动时用库里的指纹拦下。
 */
function loadMasterKey(): Buffer {
  const fromEnv = parseKeyFromEnv(process.env.STUDIO_ENCRYPTION_KEY);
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
export const encryptionKeyFingerprint = () => createHmac("sha256", masterKey).update("pi-studio-encryption-key-check").digest("hex");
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
export class ApiError extends Error {
  /** 503 / 429 时告诉客户端多少秒后重试（Retry-After 头） */
  public retryAfter?: number;
  constructor(
    public status: number,
    message: string,
    extra: { retryAfter?: number } = {},
  ) {
    super(message);
    if (extra.retryAfter) this.retryAfter = extra.retryAfter;
  }
}
export function fail(status: number, message: string): never {
  throw new ApiError(status, message);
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
  role: "owner" | "editor" | "viewer";
  /** Present only for API-key contexts: an empty array means every agent. */
  agentScope?: string[];
  apiKeyId?: string;
};
export async function authorize(userId: string, workspaceId: string): Promise<Context> {
  const row = await repo(Memberships).findOneBy({ workspaceId, userId });
  if (!row) fail(403, "你无权访问这个工作空间");
  return { workspaceId, userId, role: row.role as Context["role"] };
}
export function requireEdit(ctx: Context) {
  if (ctx.role === "viewer") fail(403, "当前成员只有查看权限");
}
export function requireOwner(ctx: Context) {
  if (ctx.role !== "owner") fail(403, "此操作需要工作空间所有者权限");
}
export function requireAgentScope(ctx: Context, agentId: string) {
  if (
    ctx.agentScope &&
    ctx.agentScope.length &&
    !ctx.agentScope.includes(agentId)
  )
    fail(403, "此 API Key 无权访问该 Agent");
}
/**
 * 应用（artifact / format:"app"）有所有者：只对作者与已分享到空间时可见（spec 2026-10-06 §2.1）。
 * 其他资源在空间内都可见。
 */
export function isAppVisible(ctx: Pick<Context, "userId">, r: Pick<Resource, "kind" | "data">): boolean {
  const d = r.data as { format?: string; ownerId?: string; visibility?: string } | undefined;
  if (r.kind !== "artifact" || d?.format !== "app") return true;
  return d.ownerId === ctx.userId || d.visibility === "workspace";
}
/** includeHidden：应用模块自己判断可用性时用（例如告诉安装者「已不再分享」而不是 404）。 */
export async function resource(ctx: Context, rid: string, kind?: Kind, o: { includeHidden?: boolean } = {}): Promise<Resource> {
  const row = await repo(Resources).findOneBy({ id: rid, workspaceId: ctx.workspaceId });
  if (!row || (kind && row.kind !== kind))
    fail(404, "找不到资源或资源不属于当前工作空间");
  const r = unpack(row);
  if (!o.includeHidden && !isAppVisible(ctx, r)) fail(404, "找不到资源或资源不属于当前工作空间");
  return r;
}
export function unpack(row: any): Resource {
  // bigint 列（createdAt/updatedAt 等）已经在 entities.ts 的 bigintToNumber
  // transformer 里转回 number，repo() 读回的行不需要再转一次（Task 3）。
  return {
    ...row,
    data: JSON.parse(row.data),
    hasSecret: !!row.secret,
    secret: undefined,
  };
}
export async function resources(ctx: Context, kind?: Kind, o: { includeHidden?: boolean } = {}): Promise<Resource[]> {
  const rows = await repo(Resources).find({
    where: kind ? { workspaceId: ctx.workspaceId, kind } : { workspaceId: ctx.workspaceId },
    order: { updatedAt: "DESC" },
  });
  const all = rows.map(unpack);
  return o.includeHidden ? all : all.filter((r) => isAppVisible(ctx, r));
}
export async function resourceSecret(ctx: Context, rid: string): Promise<string> {
  const row = await repo(Resources).findOneBy({ id: rid, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "资源不存在");
  return decrypt(row.secret);
}
export async function addResource(
  ctx: Context,
  kind: Kind,
  name: string,
  data: any,
  secret = "",
): Promise<Resource> {
  const rid = id(kind),
    t = now();
  await repo(Resources).insert({
    id: rid,
    workspaceId: ctx.workspaceId,
    kind,
    name,
    data: JSON.stringify(data),
    secret: secret ? encrypt(secret) : null,
    createdAt: t,
    updatedAt: t,
  });
  // 限制 F：新资源可能带新密钥或 header 字面值，展示层脱敏缓存重载
  invalidateWorkspaceSecrets(ctx.workspaceId);
  return resource(ctx, rid);
}
const VERSION_HISTORY_LIMIT = 20;
export async function archiveResource(ctx: Context, r: Resource): Promise<number> {
  const maxRow = await repo(ResourceVersions)
    .createQueryBuilder("rv")
    .select("MAX(rv.version)", "v")
    .where("rv.resourceId = :rid", { rid: r.id })
    .getRawOne();
  const next = Number(maxRow?.v) + 1 || 1;
  await repo(ResourceVersions).insert({
    id: id("ver"),
    resourceId: r.id,
    workspaceId: ctx.workspaceId,
    version: next,
    name: r.name,
    data: JSON.stringify(r.data),
    createdAt: now(),
    createdBy: ctx.userId || "api-key",
  });
  await repo(ResourceVersions).delete({
    resourceId: r.id,
    version: LessThanOrEqual(next - VERSION_HISTORY_LIMIT),
  });
  return next;
}
export async function resourceVersions(ctx: Context, rid: string) {
  await resource(ctx, rid);
  const rows = await repo(ResourceVersions).find({
    where: { resourceId: rid, workspaceId: ctx.workspaceId },
    order: { version: "DESC" },
  });
  return rows.map((row) => ({ ...row, data: JSON.parse(row.data) }));
}
export async function rollbackResource(ctx: Context, rid: string, version: number): Promise<Resource> {
  const current = await resource(ctx, rid);
  if (current.kind === "artifact" && current.data?.format === "app") fail(400, "应用的版本靠重新发布产生，不能回滚");
  const target = await repo(ResourceVersions).findOneBy({
    resourceId: rid,
    workspaceId: ctx.workspaceId,
    version,
  });
  if (!target) fail(404, "该版本不存在");
  const data = await validateResource(ctx, current.kind, JSON.parse(target.data));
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
  if (!wasApp) fail(400, "应用要通过发布产生");
  if (old.data.ownerId !== ctx.userId) fail(403, "只有应用作者可以修改这个应用");
  if (!isApp) fail(400, "应用不能改成其他类型的资产");
  if (data.scriptName !== old.data.scriptName || data.ownerId !== old.data.ownerId) fail(400, "应用的脚本名与作者不能修改");
}
export async function updateResource(
  ctx: Context,
  rid: string,
  name: string,
  data: any,
  secret?: string,
): Promise<Resource> {
  // archiveResource 的 MAX(version)+1 再 INSERT 是 check-then-act，并发更新同一
  // 资源会产生重复版本号；整体包进 transaction，sqlite 下由 Task 4B 的进程内锁
  // 串行（Ruling S / N5）。pg/mysql 的事务本身不串行（默认 READ COMMITTED /
  // REPEATABLE READ），Task 12 的三方言测试实测会出现重复版本号：事务一开始先对
  // 资源行加写锁（SELECT … FOR UPDATE），并发更新同一资源在这里排队，之后读旧值与
  // MAX(version) 都看到前一个事务已提交的结果（mysql 的一致性快照在第一条普通
  // SELECT 才建立，晚于拿到锁）。sqlite 已由进程锁串行，TypeORM 的 sqlite 驱动也
  // 不支持悲观锁，跳过。
  const updated = await transaction(async () => {
    if (getDataSource().options.type !== "better-sqlite3")
      await repo(Resources)
        .createQueryBuilder("r")
        .setLock("pessimistic_write")
        .where("r.id = :rid AND r.workspaceId = :ws", { rid, ws: ctx.workspaceId })
        .getOne();
    const old = await resource(ctx, rid);
    guardAppUpdate(ctx, old, data);
    await archiveResource(ctx, old);
    await repo(Resources).update(
      { id: rid, workspaceId: ctx.workspaceId },
      { name, data: JSON.stringify(data), updatedAt: now() },
    );
    if (secret !== undefined)
      await repo(Resources).update(
        { id: rid, workspaceId: ctx.workspaceId },
        { secret: secret ? encrypt(secret) : null },
      );
    return resource(ctx, rid, old.kind);
  });
  // 限制 F：事务提交之后再让展示层脱敏缓存重载（headers / 密钥可能变了）
  invalidateWorkspaceSecrets(ctx.workspaceId);
  return updated;
}
/** 限定了 Agent 的 API Key 是否能碰这个 Agent 的东西（不在范围内的会话 / 运行一律当作不存在） */
export const inAgentScope = (ctx: Context, agentId: string) => !ctx.agentScope?.length || ctx.agentScope.includes(agentId);
export async function ownSession(ctx: Context, sid: string) {
  const s = await repo(Sessions).findOneBy({ id: sid, workspaceId: ctx.workspaceId });
  if (!s || !inAgentScope(ctx, s.agentId)) fail(404, "会话不存在");
  return s!;
}
export async function ownRun(ctx: Context, rid: string) {
  const r = await repo(Runs).findOneBy({ id: rid, workspaceId: ctx.workspaceId });
  if (!r) fail(404, "运行不存在");
  if (ctx.agentScope?.length) {
    const s = await repo(Sessions).findOne({ where: { id: r!.sessionId, workspaceId: ctx.workspaceId }, select: { id: true, agentId: true } });
    if (!s || !inAgentScope(ctx, s.agentId)) fail(404, "运行不存在");
  }
  return r!;
}
/** 只允许登录用户做的操作（审批工具调用、改自动批准、改资源配置……）：API Key 是给自动化调用 Agent 的，
 * 不能用来批准它自己发起的动作或改 Agent 的权限，否则人工确认形同虚设（安全审查 C2）。 */
export function requireInteractive(ctx: Context) {
  if (ctx.apiKeyId) fail(403, "此操作需要登录使用，不接受 API Key");
}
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
  if (!r.success)
    fail(
      400,
      r.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; "),
    );
  return r.data!;
};
export const agentSchema = z.object({
  description: z.string().max(600).default(""),
  prompt: z.string().min(1).max(40000),
  color: z.enum(["blue", "violet", "teal"]).default("blue"),
  providerId: z.string().max(100).default("demo"),
  model: z.string().max(200).default(""),
  skillIds: z.array(z.string()).max(30).default([]),
  toolIds: z.array(z.string()).max(30).default([]),
  mcpIds: z.array(z.string()).max(10).default([]),
  memoryEnabled: z.boolean().default(true),
  memoryWrite: z.boolean().default(false),
  artifactEnabled: z.boolean().default(true),
  /** Phase 9：给 Agent 装上 harness 内置 bash / read / write / edit（在工作空间配置的执行服务沙箱里跑）。默认关。 */
  sandboxTools: z.boolean().default(false),
  /** 允许 Agent 自己创建技能：带上内置 skill-creator 技能与 create_skill 工具。默认关。 */
  skillCreator: z.boolean().default(false),
  /** Solo 模式：Agent 独立跑完整个任务——需要审批的工具自动放行（留痕），结果未知的重调直接拒绝，系统提示词要求不中途提问。 */
  soloMode: z.boolean().default(false),
  maxTurns: z.number().int().min(1).max(200).default(12),
  maxTokens: z.number().int().min(256).max(32000).default(4096),
  timeoutSeconds: z.number().int().min(15).max(7200).default(180),
  approvalTimeoutSeconds: z.number().int().min(30).max(3600).default(300),
  autoApprove: z.array(z.string().max(80)).max(40).default([]),
  subAgentIds: z.array(z.string()).max(5).default([]),
  reasoningLevel: z
    .enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
    .default("off"),
  temperature: z.number().min(0).max(2).default(0.3),
  starters: z.array(z.string().trim().min(1).max(120)).max(4).default([]),
  promptTemplates: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "模板名只能用小写字母、数字、- 和 _，不超过 40 个字符"),
        description: z.string().max(200).optional(),
        content: z.string().max(4000).refine((v) => v.trim().length > 0, "模板正文不能为空"),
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
});
export const mcpSchema = z.object({
  url: z.string().max(2048),
  auth: z.enum(["none", "bearer", "oauth"]).default("bearer"),
  transport: z.enum(["streamable-http", "sse"]).default("streamable-http"),
  description: z.string().max(1000).default(""),
  headers: z.record(z.string()).default({}),
  tools: z.array(z.any()).max(200).default([]),
  enabledTools: z.array(z.string()).max(60).default([]),
  approval: z.boolean().default(true),
  status: z.enum(["unverified", "connected", "error"]).default("unverified"),
  lastChecked: z.number().optional(),
});
export const memorySchema = z.object({
  content: z.string().min(1).max(10000),
  scope: z.enum(["workspace", "agent"]),
  agentId: z.string().default(""),
  enabled: z.boolean().default(true),
  source: z.string().max(100).default("manual"),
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
 *           data 只记元数据（server/studio/assets.ts，save_asset 工具产出）。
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
  /** 已发布的应用（Cloudflare Workers for Platforms，server/studio/cloudflare-publish.ts） */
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
    /** 应用即扩展（spec 2026-10-06 §2.1）：manifest 由 server/studio/apps/manifest.ts 在发布时校验 */
    manifest: z.record(z.string(), z.unknown()),
    ownerId: z.string().min(1).max(100),
    visibility: z.enum(["private", "workspace"]),
    version: z.number().int().min(1),
    iconData: z.string().max(100_000).regex(/^data:image\/(svg\+xml|png|jpeg|webp);base64,/).optional(),
    bundleSha: z.string().regex(/^[a-f0-9]{64}$/),
    nameKey: z.string().max(200).optional(),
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
  })
  .refine((d) => d.protocol !== "builtin" || isBuiltinProvider(d.builtinProvider), {
    message: "内置目录模式必须选择一个存在的内置 provider",
    path: ["builtinProvider"],
  });
export async function validateResource(ctx: Context, kind: Kind, input: any): Promise<any> {
  let data: any;
  if (kind === "agent") {
    data = parse(agentSchema, input);
    for (const [key, k] of [
      ["skillIds", "skill"],
      ["toolIds", "tool"],
      ["mcpIds", "mcp"],
      ["subAgentIds", "agent"],
    ] as const)
      for (const rid of data[key]) await resource(ctx, rid, k);
    if (data.providerId !== "demo") await resource(ctx, data.providerId, "provider");
  } else if (kind === "tool") {
    data = parse(toolSchema, input);
    if (data.type === "http" && !data.url) fail(400, "请输入工具 URL");
    if (data.schema.type !== "object")
      fail(400, "工具参数 JSON Schema 的根类型必须是 object");
    if (data.type === "builtin" && !data.builtin) fail(400, "请选择内置工具");
  } else if (kind === "mcp") data = parse(mcpSchema, input);
  else if (kind === "provider") data = parse(providerSchema, input);
  else if (kind === "memory") {
    data = parse(memorySchema, input);
    if (data.scope === "agent") await resource(ctx, data.agentId, "agent");
    else data.agentId = "";
  } else if (kind === "artifact") {
    data = parse(artifactSchema, input);
    // 来源可选，但填了就必须真的存在——否则资产详情会指向一个已删除的 Agent。
    // sessionId 不校验：会话可以归档或删除，资产不该因此失效。
    if (data.agentId) await resource(ctx, data.agentId, "agent");
  } else fail(400, "Skills 请通过技能上传接口管理");
  return data;
}

export type ApiKeyRecord = {
  id: string;
  workspaceId: string;
  userId: string;
  name: string;
  role: "owner" | "editor" | "viewer";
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
  role: "owner" | "editor" | "viewer",
  agentIds: string[],
  expiresAt: number | null,
) {
  requireOwner(ctx);
  if (role === "owner") fail(400, "API Key 不能授予所有者权限");
  for (const aid of agentIds) await resource(ctx, aid, "agent");
  const secret = "pi_" + randomBytes(32).toString("base64url");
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
  // 最近使用时间按分钟更新：每个请求都写一次会放大写入、在热点行上争锁
  if (!row.lastUsedAt || now() - Number(row.lastUsedAt) > 60_000) await repo(ApiKeys).update({ id: row.id }, { lastUsedAt: now() });
  return {
    workspaceId: row.workspaceId,
    userId: row.userId,
    role: row.role as Context["role"],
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
export async function auditEntries(ctx: Context, limit = 100, before = 0) {
  requireOwner(ctx);
  // 游标从 sqlite 专有的 rowid 换成 seq（spec §5.2）
  const qb = repo(Audit).createQueryBuilder("a")
    .where("a.workspaceId = :ws", { ws: ctx.workspaceId })
    .orderBy("a.seq", "DESC")
    .limit(limit);
  if (before) qb.andWhere("a.seq < :before", { before });
  const rows = await qb.getMany();
  return {
    entries: rows.map((r) => ({
      ...r, seq: Number(r.seq), createdAt: Number(r.createdAt), detail: JSON.parse(r.detail),
    })),
  };
}
