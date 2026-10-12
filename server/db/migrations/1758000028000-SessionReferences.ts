import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * session_references：会话的引用范围（用户在会话里 @ 的页面、文件、消息、目录，server/engine/references.ts）。
 * 一行一个被引用的资产；kind / name 是加入时的快照（资产被删除或无权查看后仍能显示成灰色标签）。
 * 两种方言写法与 1758000026000-Integrations.ts 一致，幂等。
 */
export class SessionReferences1758000028000 implements MigrationInterface {
  name = "SessionReferences1758000028000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (_n: number) => "TEXT";
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='session_references'")).length > 0
        : await q.hasTable("session_references");
    if (!exists)
      await q.query(
        `CREATE TABLE ${Q("session_references")}(${[
          c("sessionId", `${VC(64)} NOT NULL`),
          c("assetId", `${VC(64)} NOT NULL`),
          c("workspaceId", `${VC(64)} NOT NULL`),
          c("kind", `${VC(32)} NOT NULL`),
          c("name", "TEXT NOT NULL"),
          c("addedBy", `${VC(64)} NOT NULL`),
          c("createdAt", `${MS} NOT NULL`),
          `PRIMARY KEY (${Q("sessionId")}, ${Q("assetId")})`,
        ].join(", ")})`,
      );
    const on = `${Q("session_references")}(${Q("workspaceId")})`;
    await q.query(`CREATE INDEX IF NOT EXISTS idx_session_references_ws ON ${on}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = '"';
    await q.query(`DROP TABLE ${QUOTE}session_references${QUOTE}`);
  }
}
