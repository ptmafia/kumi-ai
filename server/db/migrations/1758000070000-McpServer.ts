import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Kumi 作为 MCP 服务端（设计 docs/superpowers/specs/2026-10-16-kumi-mcp-server-design.md §4、§7）：六张新表 + sessions 加一列。
 *   oauth_clients      外部客户端（DCR 注册 / CIMD 文档缓存）
 *   oauth_requests     同意请求（10 分钟，一次性，绑定浏览器）
 *   oauth_codes        授权码（只存哈希，60 秒，一次性）
 *   oauth_grants       一次授权 = 用户 × 工作空间 × 客户端（唯一），scope、180 天绝对寿命、撤销
 *   oauth_tokens       访问 / 刷新令牌（只存哈希）
 *   mcp_confirmations  MCP Apps 确认卡的一次性确认凭据（只存哈希）
 *   sessions.source    会话从哪来（mcp = 外部 AI 客户端）
 * 工作空间的两个开关（允许外部 AI 客户端连接、在外部客户端里直接确认）放在 workspaces.settings 的 JSON 里（mcp.enabled / mcp.inlineConfirm，缺省开），不改表。
 * 写法同 1758000060000-Automations：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export const MCP_SERVER_TABLES = ["oauth_clients", "oauth_requests", "oauth_codes", "oauth_grants", "oauth_tokens", "mcp_confirmations"] as const;

export class McpServer1758000070000 implements MigrationInterface {
  name = "McpServer1758000070000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const Q = (name: string) => `"${name}"`;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      await q.query(`CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${Q(t)}(${cols.map(Q).join(", ")})`);
    };
    const hasColumn = async (t: string, col: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === col) : await q.hasColumn(t, col);

    await create("oauth_clients", [
      c("id", "TEXT NOT NULL PRIMARY KEY"),
      c("kind", "TEXT NOT NULL"),
      c("clientUrl", "TEXT NULL"),
      c("name", "TEXT NOT NULL"),
      c("redirectUris", "TEXT NOT NULL"),
      c("applicationType", "TEXT NOT NULL"),
      c("metadata", "TEXT NOT NULL"),
      c("registrationIp", "TEXT NULL"),
      c("createdAt", `${MS} NOT NULL`),
      c("fetchedAt", `${MS} NULL`),
      c("expiresAt", `${MS} NULL`),
      c("lastUsedAt", `${MS} NULL`),
    ]);
    await create("oauth_requests", [
      c("id", "TEXT NOT NULL PRIMARY KEY"),
      c("clientId", "TEXT NOT NULL"),
      c("redirectUri", "TEXT NOT NULL"),
      c("state", "TEXT NULL"),
      c("codeChallenge", "TEXT NOT NULL"),
      c("scope", "TEXT NOT NULL"),
      c("resource", "TEXT NOT NULL"),
      c("browserHash", "TEXT NOT NULL"),
      c("createdAt", `${MS} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
      c("usedAt", `${MS} NULL`),
      c("userId", "TEXT NULL"),
    ]);
    await index("idx_oauth_requests_expires", "oauth_requests", ["expiresAt"]);
    await create("oauth_codes", [
      c("hash", "TEXT NOT NULL PRIMARY KEY"),
      c("grantId", "TEXT NOT NULL"),
      c("clientId", "TEXT NOT NULL"),
      c("userId", "TEXT NOT NULL"),
      c("workspaceId", "TEXT NOT NULL"),
      c("redirectUri", "TEXT NOT NULL"),
      c("codeChallenge", "TEXT NOT NULL"),
      c("scope", "TEXT NOT NULL"),
      c("resource", "TEXT NOT NULL"),
      c("createdAt", `${MS} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
      c("usedAt", `${MS} NULL`),
    ]);
    await index("idx_oauth_codes_expires", "oauth_codes", ["expiresAt"]);
    await create("oauth_grants", [
      c("id", "TEXT NOT NULL PRIMARY KEY"),
      c("workspaceId", "TEXT NOT NULL"),
      c("userId", "TEXT NOT NULL"),
      c("clientId", "TEXT NOT NULL"),
      c("clientName", "TEXT NOT NULL"),
      c("scopes", "TEXT NOT NULL"),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
      c("lastUsedAt", `${MS} NULL`),
      c("revokedAt", `${MS} NULL`),
      c("revokedBy", "TEXT NULL"),
    ]);
    await index("uq_oauth_grants_user_ws_client", "oauth_grants", ["userId", "workspaceId", "clientId"], true);
    await index("idx_oauth_grants_ws", "oauth_grants", ["workspaceId"]);
    await create("oauth_tokens", [
      c("hash", "TEXT NOT NULL PRIMARY KEY"),
      c("grantId", "TEXT NOT NULL"),
      c("kind", "TEXT NOT NULL"),
      c("clientId", "TEXT NOT NULL"),
      c("resource", "TEXT NOT NULL"),
      c("createdAt", `${MS} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
      c("usedAt", `${MS} NULL`),
      c("lastUsedAt", `${MS} NULL`),
      c("revokedAt", `${MS} NULL`),
    ]);
    await index("idx_oauth_tokens_grant", "oauth_tokens", ["grantId"]);
    await index("idx_oauth_tokens_expires", "oauth_tokens", ["expiresAt"]);
    await create("mcp_confirmations", [
      c("actionId", "TEXT NOT NULL PRIMARY KEY"),
      c("grantId", "TEXT NOT NULL"),
      c("tokenHash", "TEXT NOT NULL"),
      c("argsHash", "TEXT NOT NULL"),
      c("createdAt", `${MS} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
      c("usedAt", `${MS} NULL`),
    ]);
    if (!(await hasColumn("sessions", "source"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD ${Q("source")} TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const t of [...MCP_SERVER_TABLES].reverse()) await q.query(`DROP TABLE IF EXISTS "${t}"`);
    const d = q.connection.options.type;
    const has = d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("sessions")`)) as { name: string }[]).some((x) => x.name === "source") : await q.hasColumn("sessions", "source");
    if (has) await q.query(`ALTER TABLE "sessions" DROP COLUMN "source"`);
  }
}
