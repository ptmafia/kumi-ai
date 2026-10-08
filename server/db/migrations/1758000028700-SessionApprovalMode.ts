import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 会话的确认方式（docs/superpowers/specs/2026-10-08-composer-design.md §2）：sessions.approvalMode
 *   ask / sandbox / solo（shared/approval-mode.ts）；NULL = 跟随 Agent 的 Solo 与沙箱确认设置。
 * 只加一列可空列，存量会话保持 NULL（行为不变）。幂等：列已存在时跳过。
 */
export class SessionApprovalMode1758000028700 implements MigrationInterface {
  name = "SessionApprovalMode1758000028700";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await hasColumn("sessions", "approvalMode"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD ${Q("approvalMode")} VARCHAR(16) NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}sessions${QUOTE} DROP COLUMN ${QUOTE}approvalMode${QUOTE}`);
  }
}
