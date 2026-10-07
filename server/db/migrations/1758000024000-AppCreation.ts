import type { MigrationInterface, QueryRunner } from "typeorm";

/** 应用创建与迭代（docs/superpowers/specs/2026-10-07-app-creation-design.md §4、§5）：团队模板明细表、制作中记录。新增表，幂等。 */
export class AppCreation1758000024000 implements MigrationInterface {
  name = "AppCreation1758000024000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const index = async (name: string, t: string, cols: string[]) => {
      const on = `${Q(t)}(${cols.map(Q).join(",")})`;
      try {
        await q.query(d === "mysql" ? `CREATE INDEX ${name} ON ${on}` : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    if (!(await exists("asset_templates")))
      await q.query(
        `CREATE TABLE ${Q("asset_templates")}(${Q("id")} ${VC(64)} PRIMARY KEY, ${Q("prompt")} ${BIG} NOT NULL, ${Q("sourceSha")} ${VC(64)} NOT NULL, ${Q("sourceAppId")} ${VC(64)} NOT NULL, ${Q("sourceVersion")} INTEGER NOT NULL DEFAULT 0, ${Q("iconData")} ${BIG} NOT NULL)`,
      );
    if (!(await exists("app_builds")))
      await q.query(
        `CREATE TABLE ${Q("app_builds")}(${Q("sessionId")} ${VC(64)} PRIMARY KEY, ${Q("workspaceId")} ${VC(64)} NOT NULL, ${Q("userId")} ${VC(64)} NOT NULL, ${Q("title")} TEXT NOT NULL, ${Q("mode")} ${VC(16)} NOT NULL, ${Q("appId")} ${VC(64)}, ${Q("publishedAt")} ${MS}, ${Q("createdAt")} ${MS} NOT NULL, ${Q("updatedAt")} ${MS} NOT NULL)`,
      );
    await index("idx_app_builds_user", "app_builds", ["workspaceId", "userId", "updatedAt"]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}app_builds${QUOTE}`);
    await q.query(`DROP TABLE ${QUOTE}asset_templates${QUOTE}`);
  }
}
