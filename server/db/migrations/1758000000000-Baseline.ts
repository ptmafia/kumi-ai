import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 基线迁移。对全新库建出 15 张表；对存量 sqlite（data/studio.sqlite 已有 2.2MB
 * 真实数据）逐表判断是否存在，存在则跳过，一行数据不动（spec §7）。
 *
 * 建表 SQL 按方言分支手写，而不是交给 synchronize —— synchronize 会对存量库做
 * 破坏性重建。列定义与 server/db/entities.ts 必须保持一致，改列时两处同改。
 *
 * 每个标识符（表名、列名、REFERENCES 目标）一律加引号：postgres 对不加引号的
 * 标识符会折叠成小写存储，而 TypeORM 生成的查询永远带引号、保留原始大小写，
 * 建表时若不加引号，camelCase 列（workspaceId/createdAt/...）建出来是全小写，
 * 之后所有读写都会报 "column \"workspaceId\" does not exist"。mysql/sqlite
 * 的标识符比较本来就大小写不敏感，加引号不影响语义，所以三方言统一加引号，
 * 不必对哪列特殊处理（连 idempotency.key 这个保留字也不用单独hack）。
 */
export class Baseline1758000000000 implements MigrationInterface {
  name = "Baseline1758000000000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const TXT = "TEXT";
    const MS = d === "postgres" ? "BIGINT" : d === "mysql" ? "BIGINT" : "INTEGER";
    const INT = "INTEGER";
    const BOOL = d === "postgres" ? "BOOLEAN" : "INTEGER";
    const FALSE = d === "postgres" ? "FALSE" : "0";
    const SEQ =
      d === "postgres" ? "BIGSERIAL PRIMARY KEY"
      : d === "mysql" ? "BIGINT AUTO_INCREMENT PRIMARY KEY"
      : "INTEGER PRIMARY KEY AUTOINCREMENT";

    // 统一的引号：postgres/sqlite 用双引号，mysql 用反引号。
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    // 列定义：`c("workspaceId", "TEXT NOT NULL")` -> `"workspaceId" TEXT NOT NULL`
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    // 外键必须写成表级约束，不能写列内联的 `REFERENCES`——mysql 只解析内联
    // REFERENCES、不建约束，建表不报错，但 information_schema.KEY_COLUMN_USAGE
    // 里什么也没有，级联删除在 mysql 上完全不生效（postgres/sqlite 不受影响，
    // 三方言表现不一致，实测发现）。表级 `FOREIGN KEY(col) REFERENCES t(col)`
    // 三方言语义一致，所以不用按方言分支，作为额外一行拼进 cols 数组里
    // （用法见下方各 table() 调用，跟 memberships 的 PRIMARY KEY 行是同一种手法）。
    const fk = (col: string, refTable: string, refCol = "id") =>
      `FOREIGN KEY(${Q(col)}) REFERENCES ${Q(refTable)}(${Q(refCol)}) ON DELETE CASCADE`;
    // mysql（8.0.13+）不允许 TEXT/BLOB/JSON 列直接 `DEFAULT '字面量'`，报 1101
    // (ER_BLOB_CANT_HAVE_DEFAULT)；必须写成带括号的表达式默认值
    // `DEFAULT ('字面量')` 才被接受。postgres/sqlite 不认这种括号写法对 TEXT
    // 列是必需的，但两者都只接受普通 `DEFAULT '字面量'`，所以按方言分支。
    const txtDefault = (lit: string) => d === "mysql" ? `DEFAULT (${lit})` : `DEFAULT ${lit}`;

    const has = async (t: string) => {
      if (d === "better-sqlite3")
        return (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [t])).length > 0;
      return await q.hasTable(t);
    };
    const table = async (name: string, cols: string[]) => {
      if (await has(name)) return;
      await q.query(`CREATE TABLE ${Q(name)}(${cols.join(",")})`);
    };
    // 注意：这个 helper 只按索引名判断存在与否（sqlite/postgres 靠 IF NOT
    // EXISTS，mysql 靠吞掉 1061），不比较索引定义本身。这意味着：如果以后改了
    // 某个索引覆盖的列（比如把 (a,b) 改成 (a,c)），只要名字没变，存量库上的索引
    // 永远不会被改成新定义——helper 看到名字已存在就跳过，新定义只在全新库上
    // 生效。改索引定义的人必须自己在这里显式 DROP 旧的、再建新的，这里不做
    // 定义级 diff（超出本次范围，风险也大）。
    const index = async (name: string, onTable: string, cols: string[]) => {
      const on = `${Q(onTable)}(${cols.map(Q).join(",")})`;
      const stmt = d === "mysql"
        ? `CREATE INDEX ${name} ON ${on}`
        : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`;
      try { await q.query(stmt); } catch (e: any) {
        // mysql 没有 IF NOT EXISTS，重复建索引报 1061，忽略即可
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };

    await table("users", [
      c("id", `${KEY} PRIMARY KEY`),
      c("email", `${KEY} NOT NULL UNIQUE`),
      c("name", `${TXT} NOT NULL`),
      c("password", `${TXT} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
    ]);
    await table("auth_sessions", [
      c("token", `${KEY} PRIMARY KEY`),
      c("userId", `${KEY} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
      fk("userId", "users"),
    ]);
    await table("workspaces", [
      c("id", `${KEY} PRIMARY KEY`),
      c("name", `${TXT} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("settings", `${TXT} NOT NULL ${txtDefault("'{}'")}`),
      c("secret", `${TXT}`),
    ]);
    await table("memberships", [
      c("workspaceId", `${KEY} NOT NULL`),
      c("userId", `${KEY} NOT NULL`),
      c("role", `${KEY} NOT NULL`),
      `PRIMARY KEY(${Q("workspaceId")},${Q("userId")})`,
      fk("workspaceId", "workspaces"),
      fk("userId", "users"),
    ]);
    await table("resources", [
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("kind", `${KEY} NOT NULL`),
      c("name", `${TXT} NOT NULL`),
      c("data", `${BIG} NOT NULL`),
      c("secret", `${TXT}`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      fk("workspaceId", "workspaces"),
    ]);
    await table("sessions", [
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("agentId", `${KEY} NOT NULL`),
      c("name", `${TXT} NOT NULL`),
      c("archived", `${BOOL} NOT NULL DEFAULT ${FALSE}`),
      c("activeRun", `${KEY}`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      c("storagePath", `${TXT}`),
      c("activeBranch", `${TXT}`),
      c("lastPreview", `${TXT}`),
      c("needsResume", `${BOOL} NOT NULL DEFAULT ${FALSE}`),
      c("migratedAt", `${MS}`),
      fk("workspaceId", "workspaces"),
    ]);
    await table("runs", [
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("sessionId", `${KEY} NOT NULL`),
      c("status", `${KEY} NOT NULL`),
      c("mode", `${KEY} NOT NULL`),
      c("snapshot", `${BIG} NOT NULL`),
      c("inputTokens", `${INT} NOT NULL DEFAULT 0`),
      c("outputTokens", `${INT} NOT NULL DEFAULT 0`),
      c("turns", `${INT} NOT NULL DEFAULT 0`),
      c("toolCalls", `${INT} NOT NULL DEFAULT 0`),
      c("error", `${TXT}`),
      c("createdAt", `${MS} NOT NULL`),
      c("finishedAt", `${MS}`),
      fk("workspaceId", "workspaces"),
      fk("sessionId", "sessions"),
    ]);
    // seq 当主键、id 降为唯一列（spec §5.2），与 entities.ts 的 seqPk() 对应。
    // workspaceId/sessionId 的级联外键对齐 store.ts 存量库的既有约束（Important 2）。
    await table("messages", [
      c("seq", SEQ),
      c("id", `${KEY} NOT NULL UNIQUE`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("sessionId", `${KEY} NOT NULL`),
      c("runId", `${KEY} NOT NULL`),
      c("role", `${KEY} NOT NULL`),
      c("content", `${BIG} NOT NULL`),
      c("data", `${BIG} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      fk("workspaceId", "workspaces"),
      fk("sessionId", "sessions"),
    ]);
    await table("events", [
      c("id", SEQ),
      c("workspaceId", `${KEY} NOT NULL`),
      c("runId", `${KEY} NOT NULL`),
      c("type", `${KEY} NOT NULL`),
      c("data", `${BIG} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      // runId 的级联外键对齐 store.ts 存量库的既有约束（Important 2）。
      fk("runId", "runs"),
    ]);
    await table("actions", [
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("runId", `${KEY} NOT NULL`),
      c("toolCallId", `${KEY} NOT NULL`),
      c("name", `${TXT} NOT NULL`),
      c("args", `${BIG} NOT NULL`),
      c("status", `${KEY} NOT NULL`),
      c("result", `${BIG}`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      c("decidedBy", `${TXT}`),
      c("reason", `${TXT}`),
      // runId 的级联外键对齐 store.ts 存量库的既有约束（Important 2）。
      fk("runId", "runs"),
    ]);
    await table("api_keys", [
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("userId", `${KEY} NOT NULL`),
      c("name", `${TXT} NOT NULL`),
      c("hash", `${KEY} NOT NULL UNIQUE`),
      c("role", `${KEY} NOT NULL`),
      c("agentIds", `${TXT} NOT NULL ${txtDefault("'[]'")}`),
      c("createdAt", `${MS} NOT NULL`),
      c("lastUsedAt", `${MS}`),
      c("expiresAt", `${MS}`),
      c("revokedAt", `${MS}`),
      fk("workspaceId", "workspaces"),
      fk("userId", "users"),
    ]);
    await table("oauth_states", [
      c("state", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("resourceId", `${KEY} NOT NULL`),
      c("userId", `${KEY} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
    ]);
    await table("audit", [
      c("seq", SEQ),
      c("id", `${KEY} NOT NULL UNIQUE`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("userId", `${KEY} NOT NULL`),
      c("action", `${KEY} NOT NULL`),
      c("target", `${KEY} NOT NULL`),
      c("detail", `${TXT} NOT NULL ${txtDefault("'{}'")}`),
      c("createdAt", `${MS} NOT NULL`),
    ]);
    await table("resource_versions", [
      c("id", `${KEY} PRIMARY KEY`),
      c("resourceId", `${KEY} NOT NULL`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("version", `${INT} NOT NULL`),
      c("name", `${TXT} NOT NULL`),
      c("data", `${BIG} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("createdBy", `${KEY} NOT NULL`),
    ]);
    // key 是 SQL 保留字，靠上面统一加引号解决，不需要再单独处理。
    await table("idempotency", [
      c("key", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("runId", `${KEY} NOT NULL`),
      c("sessionId", `${KEY} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
    ]);

    await index("idx_resources_workspace_kind", "resources", ["workspaceId", "kind"]);
    await index("idx_sessions_workspace", "sessions", ["workspaceId", "updatedAt"]);
    await index("idx_runs_workspace", "runs", ["workspaceId", "createdAt"]);
    await index("idx_messages_session", "messages", ["sessionId", "createdAt"]);
    await index("idx_events_run", "events", ["runId", "id"]);
    await index("idx_actions_run", "actions", ["runId"]);
    await index("idx_api_keys_workspace", "api_keys", ["workspaceId"]);
    await index("idx_audit_workspace", "audit", ["workspaceId", "seq"]);
    await index("idx_resource_versions", "resource_versions", ["resourceId", "version"]);
    await index("idx_auth_sessions_user", "auth_sessions", ["userId"]);
  }

  public async down(): Promise<void> {
    // 基线不提供回滚：它可能作用在有真实数据的库上，drop 掉就没了。
    throw new Error("基线迁移不支持回滚，请从备份恢复");
  }
}
