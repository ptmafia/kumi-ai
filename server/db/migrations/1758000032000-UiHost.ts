import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * MCP Apps 宿主（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §5.6、§5.7、§8）：
 *   session_ui_context  界面经 ui/update-model-context 告诉 Agent 的最新状态：一行一个视图（会话 × 步骤），≤ 4 KB 文本，
 *                       一个会话最多保留 4 个视图；运行中经 transform_context 附在下一次模型请求末尾，下一次运行开始时写成隐藏消息并清空。
 *   mcp_ui_resources    外部 MCP 界面的 HTML：按工作空间 × sha256 存（同一 URI 内容变了就是新 sha，审计能查到当时展示的是哪一版），
 *                       meta 是资源元数据里的 csp / domain / prefersBorder。
 * 三方言写法与 1758000028000-SessionReferences.ts 一致，幂等。
 */
export class UiHost1758000032000 implements MigrationInterface {
  name = "UiHost1758000032000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const index = async (name: string, table: string, cols: string[]) => {
      const on = `${Q(table)}(${cols.map(Q).join(", ")})`;
      try {
        await q.query(d === "mysql" ? `CREATE INDEX ${name} ON ${on}` : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    if (!(await exists("session_ui_context")))
      await q.query(
        `CREATE TABLE ${Q("session_ui_context")}(${[
          c("sessionId", `${VC(64)} NOT NULL`),
          c("viewId", `${VC(200)} NOT NULL`),
          c("workspaceId", `${VC(64)} NOT NULL`),
          c("userId", `${VC(64)} NOT NULL`),
          c("viewKind", `${VC(16)} NOT NULL`),
          c("source", `${VC(200)} NOT NULL`),
          c("label", "TEXT NOT NULL"),
          c("content", "TEXT NOT NULL"),
          c("updatedAt", `${MS} NOT NULL`),
          `PRIMARY KEY (${Q("sessionId")}, ${Q("viewId")})`,
        ].join(", ")})`,
      );
    await index("idx_session_ui_context_ws", "session_ui_context", ["workspaceId"]);
    if (!(await exists("mcp_ui_resources")))
      await q.query(
        `CREATE TABLE ${Q("mcp_ui_resources")}(${[
          c("workspaceId", `${VC(64)} NOT NULL`),
          c("sha", `${VC(64)} NOT NULL`),
          c("mcpId", `${VC(64)} NOT NULL`),
          c("uri", `${VC(500)} NOT NULL`),
          c("html", `${BIG} NOT NULL`),
          c("meta", "TEXT NOT NULL"),
          c("createdAt", `${MS} NOT NULL`),
          `PRIMARY KEY (${Q("workspaceId")}, ${Q("sha")})`,
        ].join(", ")})`,
      );
    await index("idx_mcp_ui_resources_uri", "mcp_ui_resources", ["workspaceId", "mcpId", "uri"]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}mcp_ui_resources${QUOTE}`);
    await q.query(`DROP TABLE ${QUOTE}session_ui_context${QUOTE}`);
  }
}
