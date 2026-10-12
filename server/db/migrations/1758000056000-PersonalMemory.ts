import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 个人记忆（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §3）：
 *   user_memories    「关于你」的条目：一人一个工作空间一组，只给本人看；删用户时级联删除。按 (ws, userId, confirmedAt) 取。
 *   session_digests  对话摘要与整理进度：一段对话一行（主键 sessionId），upTo 是整理到的消息时间、version 是条件更新的版本号；
 *                    删对话时由会话的清理钩子一起删（server/memory/index.ts）。按 (ws, userId, updatedAt) 取往期摘要。
 *   memberships      加 memoryOn / chatRefOn（INT，默认 1）：个性化里的「记忆」「参考聊天记录」开关。
 * 写法同 1758000040000-OntologyP1：建表前查存在，索引重复（mysql 1061）忽略，加列前查列，可重复执行。
 */
export const PERSONAL_MEMORY_TABLES = ["user_memories", "session_digests"] as const;

const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

export class PersonalMemory1758000056000 implements MigrationInterface {
  name = "PersonalMemory1758000056000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const index = async (name: string, t: string, cols: string[]) => {
      const on = `${Q(t)}(${cols.map(Q).join(", ")})`;
      try {
        await q.query(d === "mysql" ? `CREATE INDEX ${name} ON ${on}` : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    const addColumn = async (t: string, col: string, rest: string) => {
      if (!(await hasColumnOf(q, t, col))) await q.query(`ALTER TABLE ${Q(t)} ADD ${Q(col)} ${rest}`);
    };
    // users.id 在 mysql 上是 VARCHAR(255)：外键列与它同类型
    const USER = d === "mysql" ? "VARCHAR(255)" : "TEXT";

    await create("user_memories", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("userId", `${USER} NOT NULL`),
      c("content", "TEXT NOT NULL"),
      c("category", `${VC(16)} NOT NULL`),
      c("sourceSessionId", `${VC(64)} NULL`),
      c("origin", `${VC(16)} NOT NULL`),
      c("confidence", "INTEGER NOT NULL DEFAULT 70"),
      c("createdAt", `${MS} NOT NULL`),
      c("confirmedAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      `FOREIGN KEY (${Q("userId")}) REFERENCES ${Q("users")}(${Q("id")}) ON DELETE CASCADE`,
    ]);
    await index("idx_user_memories_owner", "user_memories", ["workspaceId", "userId", "confirmedAt"]);

    await create("session_digests", [
      c("sessionId", `${VC(64)} NOT NULL PRIMARY KEY`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("userId", `${USER} NOT NULL`),
      c("agentId", `${VC(64)} NOT NULL`),
      c("summary", "TEXT NOT NULL"),
      c("keywords", "TEXT NOT NULL"),
      c("upTo", `${MS} NOT NULL DEFAULT 0`),
      c("version", "INTEGER NOT NULL DEFAULT 0"),
      c("noticeCount", "INTEGER NOT NULL DEFAULT 0"),
      c("noticeAt", `${MS} NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      `FOREIGN KEY (${Q("userId")}) REFERENCES ${Q("users")}(${Q("id")}) ON DELETE CASCADE`,
    ]);
    await index("idx_session_digests_owner", "session_digests", ["workspaceId", "userId", "updatedAt"]);

    await addColumn("memberships", "memoryOn", "INTEGER NOT NULL DEFAULT 1");
    await addColumn("memberships", "chatRefOn", "INTEGER NOT NULL DEFAULT 1");
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    for (const col of ["memoryOn", "chatRefOn"]) if (await hasColumnOf(q, "memberships", col)) await q.query(`ALTER TABLE ${Q("memberships")} DROP COLUMN ${Q(col)}`);
    for (const t of [...PERSONAL_MEMORY_TABLES].reverse()) await q.query(`DROP TABLE IF EXISTS ${Q(t)}`);
  }
}
