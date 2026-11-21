import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Ptengine 档案（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §14、§15、§15.1、§15.2）：
 * 资产类型 ptengine_profile 的明细表 ptengine_profiles（id = 资产 id）。一个工作空间同一个 Ptengine 档案（sid）只导入一次（唯一索引）；
 * secret 是档案连接凭证（主密钥加密的 JWT），tokenVer / renewingUntil 给续期做多节点条件更新与认领。
 * 写法同 1758000080500：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class PtengineProfiles1758000081900 implements MigrationInterface {
  name = "PtengineProfiles1758000081900";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='ptengine_profiles'`)).length > 0 : await q.hasTable("ptengine_profiles");
    if (!exists)
      await q.query(
        `CREATE TABLE "ptengine_profiles"("id" VARCHAR(64) NOT NULL PRIMARY KEY, "workspaceId" VARCHAR(64) NOT NULL, "sid" VARCHAR(32) NOT NULL, "area" VARCHAR(8) NOT NULL, ` +
          `"accountId" VARCHAR(64) NOT NULL, "accountUid" VARCHAR(64) NOT NULL, "accountEmail" TEXT NOT NULL, "timeZone" VARCHAR(64) NOT NULL, "domains" TEXT NOT NULL, ` +
          `"status" VARCHAR(16) NOT NULL, "statusReason" VARCHAR(64) NULL, "secret" TEXT NULL, "tokenVer" INTEGER NOT NULL DEFAULT 0, "tokenIssuedAt" ${MS} NOT NULL, "tokenExpiresAt" ${MS} NOT NULL, ` +
          `"renewingUntil" ${MS} NULL, "importedBy" VARCHAR(64) NOT NULL, "importedAt" ${MS} NOT NULL, "connectedBy" VARCHAR(64) NOT NULL, "connectedAt" ${MS} NOT NULL, "updatedAt" ${MS} NOT NULL)`,
      );
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ptengine_profiles_sid ON "ptengine_profiles"("workspaceId", "sid")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_ptengine_profiles_renew ON "ptengine_profiles"("status", "tokenExpiresAt")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_ptengine_profiles_renew`);
    await q.query(`DROP INDEX IF EXISTS uq_ptengine_profiles_sid`);
    await q.query(`DROP TABLE IF EXISTS "ptengine_profiles"`);
  }
}
