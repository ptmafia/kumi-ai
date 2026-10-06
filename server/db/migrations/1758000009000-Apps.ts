import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 应用即扩展（docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md §2.2 / §2.3）：
 *   - app_installs：谁在哪个空间装了哪个应用（菜单固定、已授权权限、Agent 插槽绑定）；
 *   - app_data：应用自己的键值数据，按 (应用, 安装空间, 用户) 隔离，userId 为空串表示空间共享；
 *   - sessions.appRef / appUserId：由应用发起的会话记下来源应用与发起人（续聊只能续自己的）。
 * 三方言写法与 1758000006000-RunCommands.ts 一致，幂等。
 */
export class Apps1758000009000 implements MigrationInterface {
  name = "Apps1758000009000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    // 复合键列在 mysql 下要短：utf8mb4 每字符 4 字节，InnoDB 索引上限 3072 字节（实测 4×VARCHAR(255) 建表失败）
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const BOOL = d === "postgres" ? "BOOLEAN" : d === "mysql" ? "TINYINT(1)" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const tableExists = async (t: string) =>
      d === "better-sqlite3"
        ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0
        : await q.hasTable(t);
    const index = async (name: string, on: string, unique = false) =>
      q.query(d === "mysql" ? `CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON ${on}` : `CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${on}`);

    if (!(await tableExists("app_installs"))) {
      await q.query(`CREATE TABLE ${Q("app_installs")}(${[
        c("id", `${KEY} PRIMARY KEY`),
        c("workspaceId", `${VC(64)} NOT NULL`),
        c("userId", `${VC(64)} NOT NULL`),
        c("appRef", `${VC(128)} NOT NULL`),
        c("pinned", `${BOOL} NOT NULL DEFAULT ${d === "postgres" ? "FALSE" : "0"}`),
        c("position", "INTEGER NOT NULL DEFAULT 0"),
        c("grantedScopes", "TEXT NOT NULL"),
        c("revokedScopes", "TEXT NOT NULL"),
        c("grantedVersion", "INTEGER NOT NULL DEFAULT 0"),
        c("agentBindings", "TEXT NOT NULL"),
        c("toolAgents", "TEXT NOT NULL"),
        c("createdAt", `${MS} NOT NULL`),
        c("updatedAt", `${MS} NOT NULL`),
      ].join(",")})`);
      await index("uq_app_installs_user_app", `${Q("app_installs")}(${Q("workspaceId")}, ${Q("userId")}, ${Q("appRef")})`, true);
      await index("idx_app_installs_app", `${Q("app_installs")}(${Q("appRef")})`);
    }
    if (!(await tableExists("app_data"))) {
      await q.query(`CREATE TABLE ${Q("app_data")}(${[
        c("appRef", `${VC(128)} NOT NULL`),
        c("workspaceId", `${VC(64)} NOT NULL`),
        c("userId", `${VC(64)} NOT NULL`),
        c("key", `${VC(200)} NOT NULL`),
        c("value", `${BIG} NOT NULL`),
        c("size", "INTEGER NOT NULL"),
        c("updatedAt", `${MS} NOT NULL`),
        `PRIMARY KEY (${["appRef", "workspaceId", "userId", "key"].map(Q).join(", ")})`,
      ].join(",")})`);
    }
    const sessionHas = async (col: string) =>
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info(sessions)`)) as any[]).some((x) => x.name === col)
        : await q.hasColumn("sessions", col);
    if (!(await sessionHas("appRef"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD COLUMN ${Q("appRef")} ${KEY}`);
    // 由应用发起的会话属于哪个用户：续聊只能续自己的
    if (!(await sessionHas("appUserId"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD COLUMN ${Q("appUserId")} ${KEY}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}sessions${QUOTE} DROP COLUMN ${QUOTE}appUserId${QUOTE}`);
    await q.query(`ALTER TABLE ${QUOTE}sessions${QUOTE} DROP COLUMN ${QUOTE}appRef${QUOTE}`);
    await q.query(`DROP TABLE ${QUOTE}app_data${QUOTE}`);
    await q.query(`DROP TABLE ${QUOTE}app_installs${QUOTE}`);
  }
}
