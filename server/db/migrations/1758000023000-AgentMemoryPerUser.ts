import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Agent 级记忆按用户隔离（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.4）：已有的 Agent 级记忆
 * 归创建者（createdBy，仍是成员时）、设为私有。工作空间级记忆不动。数据迁移，幂等。
 */
export class AgentMemoryPerUser1758000023000 implements MigrationInterface {
  name = "AgentMemoryPerUser1758000023000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const P = (i: number) => (d === "postgres" ? `$${i}` : "?");
    const rows: { id: string; workspaceId: string; createdBy: string; summary: string }[] = await q.query(
      `SELECT ${Q("id")}, ${Q("workspaceId")}, ${Q("createdBy")}, ${Q("summary")} FROM ${Q("assets")} WHERE ${Q("kind")} = 'memory'`,
    );
    for (const r of rows) {
      let scope = "";
      try {
        scope = JSON.parse(r.summary || "{}").scope ?? "";
      } catch {
        /* 坏数据跳过 */
      }
      if (scope !== "agent") continue;
      const member = await q.query(`SELECT 1 FROM ${Q("memberships")} WHERE ${Q("workspaceId")} = ${P(1)} AND ${Q("userId")} = ${P(2)}`, [r.workspaceId, r.createdBy]);
      if (member.length) await q.query(`UPDATE ${Q("assets")} SET ${Q("ownerId")} = ${P(1)}, ${Q("visibility")} = 'private' WHERE ${Q("id")} = ${P(2)}`, [r.createdBy, r.id]);
      else await q.query(`UPDATE ${Q("assets")} SET ${Q("visibility")} = 'private' WHERE ${Q("id")} = ${P(1)}`, [r.id]);
    }
  }

  public async down(): Promise<void> {
    // 数据迁移：不回退
  }
}
