import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { resolve, join } from "node:path";
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import type { Resource, Kind, Workspace } from "../shared/types";

export const dataDir = resolve(process.env.DATA_DIR || "./data");
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(join(dataDir, "studio.sqlite"));
db.exec(
  "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
);
db.exec(`
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,createdAt INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS auth_sessions(token TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expiresAt INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,createdAt INTEGER NOT NULL,settings TEXT NOT NULL DEFAULT '{}',secret TEXT);
 CREATE TABLE IF NOT EXISTS memberships(workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,role TEXT NOT NULL,PRIMARY KEY(workspaceId,userId));
 CREATE TABLE IF NOT EXISTS resources(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,kind TEXT NOT NULL,name TEXT NOT NULL,data TEXT NOT NULL,secret TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_resources_workspace_kind ON resources(workspaceId,kind);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,agentId TEXT NOT NULL,name TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,activeRun TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspaceId,updatedAt);
 CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,status TEXT NOT NULL,mode TEXT NOT NULL,snapshot TEXT NOT NULL,inputTokens INTEGER NOT NULL DEFAULT 0,outputTokens INTEGER NOT NULL DEFAULT 0,turns INTEGER NOT NULL DEFAULT 0,toolCalls INTEGER NOT NULL DEFAULT 0,error TEXT,createdAt INTEGER NOT NULL,finishedAt INTEGER);
 CREATE INDEX IF NOT EXISTS idx_runs_workspace ON runs(workspaceId,createdAt);
 CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,runId TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,data TEXT NOT NULL,createdAt INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(sessionId,createdAt);
 CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,workspaceId TEXT NOT NULL,runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,type TEXT NOT NULL,data TEXT NOT NULL,createdAt INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_events_run ON events(runId,id);
 CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,toolCallId TEXT NOT NULL,name TEXT NOT NULL,args TEXT NOT NULL,status TEXT NOT NULL,result TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_actions_run ON actions(runId);
 CREATE TABLE IF NOT EXISTS api_keys(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,hash TEXT NOT NULL UNIQUE,role TEXT NOT NULL,agentIds TEXT NOT NULL DEFAULT '[]',createdAt INTEGER NOT NULL,lastUsedAt INTEGER,expiresAt INTEGER,revokedAt INTEGER);
 CREATE INDEX IF NOT EXISTS idx_api_keys_workspace ON api_keys(workspaceId);
 CREATE TABLE IF NOT EXISTS oauth_states(state TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,resourceId TEXT NOT NULL,userId TEXT NOT NULL,expiresAt INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,userId TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '{}',createdAt INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_audit_workspace ON audit(workspaceId,id);
 CREATE TABLE IF NOT EXISTS resource_versions(id TEXT PRIMARY KEY,resourceId TEXT NOT NULL,workspaceId TEXT NOT NULL,version INTEGER NOT NULL,name TEXT NOT NULL,data TEXT NOT NULL,createdAt INTEGER NOT NULL,createdBy TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS idx_resource_versions ON resource_versions(resourceId,version);
 CREATE TABLE IF NOT EXISTS idempotency(key TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,runId TEXT NOT NULL,sessionId TEXT NOT NULL,createdAt INTEGER NOT NULL);
 PRAGMA user_version=1;
`);
function addColumn(table: string, column: string, definition: string) {
  const present = (
    db.prepare(`PRAGMA table_info(${table})`).all() as any[]
  ).some((c) => c.name === column);
  if (!present)
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn("actions", "decidedBy", "TEXT");
addColumn("actions", "reason", "TEXT");
// 会话正文迁往 JSONL（server/studio/sessions.ts），这四列是 SQLite 侧的索引/元数据：
// storagePath 是 jsonl 相对路径，activeBranch/lastPreview/needsResume 都是可从会话
// 正文重建的派生数据，不是权威来源（见 docs/superpowers/specs/2026-09-21-harness-migration-design.md §4.1）。
addColumn("sessions", "storagePath", "TEXT");
addColumn("sessions", "activeBranch", "TEXT");
addColumn("sessions", "lastPreview", "TEXT");
addColumn("sessions", "needsResume", "INTEGER NOT NULL DEFAULT 0");
// migratedAt 不是派生数据，是权威标记：非空表示 scripts/migrate-sessions.ts 已经把
// 这个会话的 messages 表历史整体搬进了 JSONL（同一批数据，不是新增的轮次）。
// server/api.ts 的 GET /sessions/:id 读取会话历史时，靠这一列区分"两边都有数据"
// 的两种场景——历经运行时切换（不同轮次，合并读）与迁移过（同一批数据，只读
// JSONL 一边）——见该文件对应位置的注释。
addColumn("sessions", "migratedAt", "INTEGER");
db.exec("PRAGMA user_version=2;");
try {
  chmodSync(join(dataDir, "studio.sqlite"), 0o600);
} catch {}
const keyPath = join(dataDir, ".encryption-key");
if (!existsSync(keyPath))
  writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: "wx" });
const masterKey = readFileSync(keyPath);
if (masterKey.length !== 32) throw new Error("Invalid encryption key");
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
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}
export function transaction<T>(fn: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export type Context = {
  workspaceId: string;
  userId: string;
  role: "owner" | "editor" | "viewer";
  /** Present only for API-key contexts: an empty array means every agent. */
  agentScope?: string[];
  apiKeyId?: string;
};
export function authorize(userId: string, workspaceId: string): Context {
  const row = db
    .prepare("SELECT role FROM memberships WHERE workspaceId=? AND userId=?")
    .get(workspaceId, userId) as any;
  if (!row) fail(403, "你无权访问这个工作空间");
  return { workspaceId, userId, role: row.role };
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
export function resource(ctx: Context, rid: string, kind?: Kind): Resource {
  const row = db
    .prepare("SELECT * FROM resources WHERE id=? AND workspaceId=?")
    .get(rid, ctx.workspaceId) as any;
  if (!row || (kind && row.kind !== kind))
    fail(404, "找不到资源或资源不属于当前工作空间");
  return unpack(row);
}
export function unpack(row: any): Resource {
  return {
    ...row,
    data: JSON.parse(row.data),
    hasSecret: !!row.secret,
    secret: undefined,
  };
}
export function resources(ctx: Context, kind?: Kind): Resource[] {
  const rows = kind
    ? db
        .prepare(
          "SELECT * FROM resources WHERE workspaceId=? AND kind=? ORDER BY updatedAt DESC",
        )
        .all(ctx.workspaceId, kind)
    : db
        .prepare(
          "SELECT * FROM resources WHERE workspaceId=? ORDER BY updatedAt DESC",
        )
        .all(ctx.workspaceId);
  return rows.map(unpack);
}
export function resourceSecret(ctx: Context, rid: string) {
  const row = db
    .prepare("SELECT secret FROM resources WHERE id=? AND workspaceId=?")
    .get(rid, ctx.workspaceId) as any;
  if (!row) fail(404, "资源不存在");
  return decrypt(row.secret);
}
export function addResource(
  ctx: Context,
  kind: Kind,
  name: string,
  data: any,
  secret = "",
): Resource {
  const rid = id(kind),
    t = now();
  db.prepare("INSERT INTO resources VALUES(?,?,?,?,?,?,?,?)").run(
    rid,
    ctx.workspaceId,
    kind,
    name,
    JSON.stringify(data),
    secret ? encrypt(secret) : null,
    t,
    t,
  );
  return resource(ctx, rid);
}
const VERSION_HISTORY_LIMIT = 20;
export function archiveResource(ctx: Context, r: Resource) {
  const next =
    Number(
      (
        db
          .prepare(
            "SELECT MAX(version) AS v FROM resource_versions WHERE resourceId=?",
          )
          .get(r.id) as any
      )?.v,
    ) + 1 || 1;
  db.prepare(
    "INSERT INTO resource_versions(id,resourceId,workspaceId,version,name,data,createdAt,createdBy) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    id("ver"),
    r.id,
    ctx.workspaceId,
    next,
    r.name,
    JSON.stringify(r.data),
    now(),
    ctx.userId || "api-key",
  );
  db.prepare(
    "DELETE FROM resource_versions WHERE resourceId=? AND version<=?",
  ).run(r.id, next - VERSION_HISTORY_LIMIT);
  return next;
}
export function resourceVersions(ctx: Context, rid: string) {
  resource(ctx, rid);
  return (
    db
      .prepare(
        "SELECT id,version,name,data,createdAt,createdBy FROM resource_versions WHERE resourceId=? AND workspaceId=? ORDER BY version DESC",
      )
      .all(rid, ctx.workspaceId) as any[]
  ).map((row) => ({ ...row, data: JSON.parse(row.data) }));
}
export function rollbackResource(ctx: Context, rid: string, version: number) {
  const current = resource(ctx, rid);
  const target = db
    .prepare(
      "SELECT name,data FROM resource_versions WHERE resourceId=? AND workspaceId=? AND version=?",
    )
    .get(rid, ctx.workspaceId, version) as any;
  if (!target) fail(404, "该版本不存在");
  const data = validateResource(ctx, current.kind, JSON.parse(target.data));
  return updateResource(ctx, rid, target.name, data);
}
export function updateResource(
  ctx: Context,
  rid: string,
  name: string,
  data: any,
  secret?: string,
) {
  const old = resource(ctx, rid);
  archiveResource(ctx, old);
  db.prepare(
    "UPDATE resources SET name=?,data=?,updatedAt=? WHERE id=? AND workspaceId=?",
  ).run(name, JSON.stringify(data), now(), rid, ctx.workspaceId);
  if (secret !== undefined)
    db.prepare(
      "UPDATE resources SET secret=? WHERE id=? AND workspaceId=?",
    ).run(secret ? encrypt(secret) : null, rid, ctx.workspaceId);
  return resource(ctx, rid, old.kind);
}
export function ownSession(ctx: Context, sid: string) {
  const s = db
    .prepare("SELECT * FROM sessions WHERE id=? AND workspaceId=?")
    .get(sid, ctx.workspaceId) as any;
  if (!s) fail(404, "会话不存在");
  return s;
}
export function ownRun(ctx: Context, rid: string) {
  const r = db
    .prepare("SELECT * FROM runs WHERE id=? AND workspaceId=?")
    .get(rid, ctx.workspaceId) as any;
  if (!r) fail(404, "运行不存在");
  return r;
}
export function workspaces(userId: string): Workspace[] {
  return db
    .prepare(
      "SELECT w.id,w.name,m.role FROM workspaces w JOIN memberships m ON m.workspaceId=w.id WHERE m.userId=? ORDER BY w.createdAt",
    )
    .all(userId) as any;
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
  maxTurns: z.number().int().min(1).max(40).default(12),
  maxTokens: z.number().int().min(256).max(32000).default(4096),
  timeoutSeconds: z.number().int().min(15).max(900).default(180),
  approvalTimeoutSeconds: z.number().int().min(30).max(3600).default(300),
  autoApprove: z.array(z.string().max(80)).max(40).default([]),
  subAgentIds: z.array(z.string()).max(5).default([]),
  reasoningLevel: z
    .enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
    .default("off"),
  temperature: z.number().min(0).max(2).default(0.3),
  starters: z.array(z.string().trim().min(1).max(120)).max(4).default([]),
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
export const artifactSchema = z.object({
  format: z.literal("html"),
  content: z.string().min(1).max(1_000_000),
  description: z.string().max(500).default(""),
  agentId: z.string().max(100).default(""),
  sessionId: z.string().max(100).default(""),
});
export const providerSchema = z.object({
  protocol: z.enum(["openai", "anthropic", "openrouter"]),
  baseUrl: z.string().max(2048),
  model: z.string().min(1).max(200),
  contextWindow: z.number().int().min(4096).max(2000000).default(128000),
  inputCost: z.number().min(0).max(10000).default(0),
  outputCost: z.number().min(0).max(10000).default(0),
  cacheRetention: z.enum(["none", "short", "long"]).default("short"),
  supportsReasoning: z.boolean().default(false),
  supportsImages: z.boolean().default(false),
  maxRetries: z.number().int().min(0).max(5).default(2),
});
export function validateResource(ctx: Context, kind: Kind, input: any) {
  let data: any;
  if (kind === "agent") {
    data = parse(agentSchema, input);
    for (const [key, k] of [
      ["skillIds", "skill"],
      ["toolIds", "tool"],
      ["mcpIds", "mcp"],
      ["subAgentIds", "agent"],
    ] as const)
      for (const rid of data[key]) resource(ctx, rid, k);
    if (data.providerId !== "demo") resource(ctx, data.providerId, "provider");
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
    if (data.scope === "agent") resource(ctx, data.agentId, "agent");
    else data.agentId = "";
  } else if (kind === "artifact") {
    data = parse(artifactSchema, input);
    // 来源可选，但填了就必须真的存在——否则资产详情会指向一个已删除的 Agent。
    // sessionId 不校验：会话可以归档或删除，资产不该因此失效。
    if (data.agentId) resource(ctx, data.agentId, "agent");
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
  createdAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
  expiresAt: row.expiresAt,
  revokedAt: row.revokedAt,
});
export function createApiKey(
  ctx: Context,
  name: string,
  role: "owner" | "editor" | "viewer",
  agentIds: string[],
  expiresAt: number | null,
) {
  requireOwner(ctx);
  if (role === "owner") fail(400, "API Key 不能授予所有者权限");
  for (const aid of agentIds) resource(ctx, aid, "agent");
  const secret = "pi_" + randomBytes(32).toString("base64url");
  const rid = id("key");
  db.prepare(
    "INSERT INTO api_keys(id,workspaceId,userId,name,hash,role,agentIds,createdAt,lastUsedAt,expiresAt,revokedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    rid,
    ctx.workspaceId,
    ctx.userId,
    name,
    sha(secret),
    role,
    JSON.stringify(agentIds),
    now(),
    null,
    expiresAt,
    null,
  );
  return { key: secret, record: apiKey(ctx, rid) };
}
export function apiKey(ctx: Context, rid: string): ApiKeyRecord {
  const row = db
    .prepare("SELECT * FROM api_keys WHERE id=? AND workspaceId=?")
    .get(rid, ctx.workspaceId) as any;
  if (!row) fail(404, "API Key 不存在");
  return unpackKey(row);
}
export function apiKeys(ctx: Context): ApiKeyRecord[] {
  requireOwner(ctx);
  return (
    db
      .prepare(
        "SELECT * FROM api_keys WHERE workspaceId=? ORDER BY createdAt DESC",
      )
      .all(ctx.workspaceId) as any[]
  ).map(unpackKey);
}
export function revokeApiKey(ctx: Context, rid: string) {
  requireOwner(ctx);
  apiKey(ctx, rid);
  db.prepare(
    "UPDATE api_keys SET revokedAt=? WHERE id=? AND workspaceId=?",
  ).run(now(), rid, ctx.workspaceId);
  return { ok: true };
}
/** Resolves a raw bearer token into a workspace context, or null when unknown. */
export function contextForApiKey(token: string): Context | null {
  const row = db
    .prepare("SELECT * FROM api_keys WHERE hash=?")
    .get(sha(token)) as any;
  if (!row) return null;
  if (row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt < now()) return null;
  db.prepare("UPDATE api_keys SET lastUsedAt=? WHERE id=?").run(now(), row.id);
  return {
    workspaceId: row.workspaceId,
    userId: row.userId,
    role: row.role,
    agentScope: JSON.parse(row.agentIds || "[]"),
    apiKeyId: row.id,
  };
}

/** Records an operator action. Never throws: an audit failure must not break the request. */
export function audit(
  ctx: Context,
  action: string,
  target: string,
  detail: Record<string, any> = {},
) {
  try {
    db.prepare(
      "INSERT INTO audit(id,workspaceId,userId,action,target,detail,createdAt) VALUES(?,?,?,?,?,?,?)",
    ).run(
      id("aud"),
      ctx.workspaceId,
      ctx.userId || `api-key:${ctx.apiKeyId || "unknown"}`,
      action,
      target,
      JSON.stringify(detail),
      now(),
    );
  } catch {}
}
export function auditEntries(ctx: Context, limit = 100, before = 0) {
  requireOwner(ctx);
  const rows = db
    .prepare(
      before
        ? "SELECT * FROM audit WHERE workspaceId=? AND rowid<? ORDER BY rowid DESC LIMIT ?"
        : "SELECT * FROM audit WHERE workspaceId=? ORDER BY rowid DESC LIMIT ?",
    )
    .all(
      ...(before ? [ctx.workspaceId, before, limit] : [ctx.workspaceId, limit]),
    ) as any[];
  return {
    entries: rows.map((r) => ({ ...r, detail: JSON.parse(r.detail) })),
  };
}
