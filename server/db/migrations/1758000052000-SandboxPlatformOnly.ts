import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 执行服务只保留平台托管一种（docs/SANDBOX.md）：工作空间不再自己配执行服务。
 *   - 删表 session_sandboxes：只给内置 E2B 记会话沙箱 id 用（平台托管的沙箱由执行服务按 key 复用，Kumi 不记 id）；
 *   - 删列 workspaces.secret：只存过自建执行服务的 Bearer Token / E2B API Key；
 *   - workspaces.settings 里去掉 sandboxMode / sandboxUrl / e2bTemplate 三个键（其余设置原样保留）。
 * 幂等：表 / 列不存在时跳过。down 只把表和列建回来（空的），删掉的值不恢复。
 */
const DROPPED_SETTINGS = ["sandboxMode", "sandboxUrl", "e2bTemplate"];

export class SandboxPlatformOnly1758000052000 implements MigrationInterface {
  name = "SandboxPlatformOnly1758000052000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    if (await hasTable(q, "session_sandboxes")) await q.query(`DROP TABLE ${Q("session_sandboxes")}`);
    if (await hasColumn(q, "workspaces", "secret")) await q.query(`ALTER TABLE ${Q("workspaces")} DROP COLUMN ${Q("secret")}`);
    // settings 是 JSON 文本：逐行解析、去键、写回（三种数据库同一写法；工作空间行数不多）
    const P = d === "postgres" ? (i: number) => `$${i}` : () => "?";
    const rows = (await q.query(`SELECT ${Q("id")}, ${Q("settings")} FROM ${Q("workspaces")}`)) as { id: string; settings: string | null }[];
    for (const r of rows) {
      let s: Record<string, unknown>;
      try {
        s = JSON.parse(r.settings || "{}");
      } catch {
        continue;
      }
      if (!s || typeof s !== "object" || !DROPPED_SETTINGS.some((k) => k in s)) continue;
      for (const k of DROPPED_SETTINGS) delete s[k];
      await q.query(`UPDATE ${Q("workspaces")} SET ${Q("settings")} = ${P(1)} WHERE ${Q("id")} = ${P(2)}`, [JSON.stringify(s), r.id]);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    if (!(await hasColumn(q, "workspaces", "secret"))) await q.query(`ALTER TABLE ${Q("workspaces")} ADD ${Q("secret")} TEXT`);
    if (!(await hasTable(q, "session_sandboxes"))) {
      const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
      await q.query(`CREATE TABLE ${Q("session_sandboxes")}(${[
        c("sessionId", `${KEY} PRIMARY KEY`),
        c("workspaceId", `${KEY} NOT NULL`),
        c("provider", `${KEY} NOT NULL`),
        c("sandboxId", `${KEY} NOT NULL`),
        c("template", `${KEY} NOT NULL`),
        c("updatedAt", `${MS} NOT NULL`),
      ].join(",")})`);
      await q.query(`CREATE INDEX idx_session_sandboxes_ws ON ${Q("session_sandboxes")}(${Q("workspaceId")})`);
    }
  }
}

async function hasTable(q: QueryRunner, table: string): Promise<boolean> {
  return q.connection.options.type === "better-sqlite3"
    ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`)).length > 0
    : q.hasTable(table);
}

async function hasColumn(q: QueryRunner, table: string, column: string): Promise<boolean> {
  return q.connection.options.type === "better-sqlite3"
    ? ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).some((c) => c.name === column)
    : q.hasColumn(table, column);
}
