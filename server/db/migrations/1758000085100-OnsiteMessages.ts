import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 站内触达（计划 2026-11-22-ptengine-native Task 26；设计 2026-11-22-ptengine-native-design.md §9）：新表 onsite_messages，资产类型 onsite_message 的明细（id = 资产 id）。
 * - profileAssetId / sid：所属档案（属于且只属于一个，建草稿时由页面所在域名或客户站网址推出，之后不变）；engageId / engageVersion（v4 | v5）第一次发布时才有；
 * - form：弹窗 popup / 悬浮条 sticky_bar；status：draft → publishing → scheduled | live → updating → stopped（条件写）；stage / error：进行中的阶段与最近一次错误（JSON）；
 * - start：新建的起点（segment / persona / sentence）；brief：一句话；audience：人群（JSON：来源 + 引用）；personaRef：企划画像（JSON { planId, name }）；
 * - pageRefs：投放的 Kumi 页（JSON 数组）；siteUrl / siteCheck / siteCheckedAt：客户站网址与追踪代码检测（found / missing / manual，Task 28 写）；rules：投放规则（JSON，Task 28）；
 * - creativeSha / creativeRev：创意在对象存储（Task 27）与修订号（0 = 还没有）；publishedRev：已投放的修订号；idemKey：发布的幂等键（资产 id + 修订号，Task 29），唯一。
 * 写法同 1758000083500：建表前查存在、索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class OnsiteMessages1758000085100 implements MigrationInterface {
  name = "OnsiteMessages1758000085100";

  private async hasTable(q: QueryRunner, table: string): Promise<boolean> {
    return q.connection.options.type === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`)).length > 0 : q.hasTable(table);
  }

  public async up(q: QueryRunner): Promise<void> {
    const MS = q.connection.options.type === "postgres" ? "BIGINT" : "INTEGER";
    if (!(await this.hasTable(q, "onsite_messages")))
      await q.query(
        `CREATE TABLE "onsite_messages"("id" VARCHAR(64) NOT NULL PRIMARY KEY, "workspaceId" VARCHAR(64) NOT NULL, "profileAssetId" VARCHAR(64) NOT NULL, "sid" VARCHAR(32) NOT NULL, ` +
          `"engageId" VARCHAR(64) NULL, "engageVersion" VARCHAR(8) NULL, "form" VARCHAR(16) NOT NULL, "status" VARCHAR(16) NOT NULL, "stage" VARCHAR(32) NULL, "error" TEXT NULL, ` +
          `"start" VARCHAR(16) NOT NULL, "brief" TEXT NULL, "audience" TEXT NOT NULL, "personaRef" TEXT NULL, "pageRefs" TEXT NOT NULL, ` +
          `"siteUrl" VARCHAR(2048) NULL, "siteCheck" VARCHAR(16) NULL, "siteCheckedAt" ${MS} NULL, "rules" TEXT NOT NULL, ` +
          `"creativeSha" VARCHAR(64) NULL, "creativeRev" INTEGER NOT NULL DEFAULT 0, "publishedRev" INTEGER NULL, "idemKey" VARCHAR(128) NULL, ` +
          `"createdBy" VARCHAR(64) NOT NULL, "createdAt" ${MS} NOT NULL, "updatedAt" ${MS} NOT NULL, "publishedAt" ${MS} NULL, "stoppedAt" ${MS} NULL)`,
      );
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_onsite_messages_idem ON "onsite_messages"("idemKey")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_onsite_messages_profile ON "onsite_messages"("workspaceId", "profileAssetId")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_onsite_messages_status ON "onsite_messages"("workspaceId", "status")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_onsite_messages_status`);
    await q.query(`DROP INDEX IF EXISTS idx_onsite_messages_profile`);
    await q.query(`DROP INDEX IF EXISTS uq_onsite_messages_idem`);
    await q.query(`DROP TABLE IF EXISTS "onsite_messages"`);
  }
}
