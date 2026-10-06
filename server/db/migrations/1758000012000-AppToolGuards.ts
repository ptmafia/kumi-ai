import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 应用工具的两道闸（第二轮审查 I4 / I5）：
 *   - app_installs.toolsDigest：安装者确认时的「工具 + 出网主机」指纹，新版本一变就暂停工具，等重新确认；
 *   - app_tokens.readOnly：只读工具拿到的令牌不能调写入类能力。
 * 幂等。
 */
export class AppToolGuards1758000012000 implements MigrationInterface {
  name = "AppToolGuards1758000012000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const BOOL = d === "postgres" ? "BOOLEAN NOT NULL DEFAULT FALSE" : d === "mysql" ? "TINYINT(1) NOT NULL DEFAULT 0" : "INTEGER NOT NULL DEFAULT 0";
    const has = async (table: string, col: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info(${table})`)) as any[]).some((c) => c.name === col) : await q.hasColumn(table, col);
    if (!(await has("app_installs", "toolsDigest"))) await q.query(`ALTER TABLE ${Q("app_installs")} ADD COLUMN ${Q("toolsDigest")} TEXT`);
    if (!(await has("app_tokens", "readOnly"))) await q.query(`ALTER TABLE ${Q("app_tokens")} ADD COLUMN ${Q("readOnly")} ${BOOL}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}app_tokens${QUOTE} DROP COLUMN ${QUOTE}readOnly${QUOTE}`);
    await q.query(`ALTER TABLE ${QUOTE}app_installs${QUOTE} DROP COLUMN ${QUOTE}toolsDigest${QUOTE}`);
  }
}
