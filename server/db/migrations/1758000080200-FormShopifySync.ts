import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 表单「推送到 Shopify」的推送记录（server/forms/shopify.ts；照 survey-form 0006_shopify.sql 的 shopify_sync）：一份完整答卷一行（responseId 唯一 = 同一份不推两次）。
 * plan 是入队那一刻算好的推送计划快照（之后改配置不影响已入队的）；state = pending / sent / skipped / failed；nextAt（毫秒）= 最早什么时候再试，也当认领的租约。
 * 店铺连接不另存：用工作空间里已有的 Shopify 集成（凭据走集成那一套）。写法同 1758000079000-DecisionReceipts：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class FormShopifySync1758000080200 implements MigrationInterface {
  name = "FormShopifySync1758000080200";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const BOOL = d === "postgres" ? "BOOLEAN" : "INTEGER";
    const F = d === "postgres" ? "false" : "0";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='form_shopify_sync'`)).length > 0 : await q.hasTable("form_shopify_sync");
    if (!exists)
      await q.query(
        `CREATE TABLE "form_shopify_sync"("id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "formId" TEXT NOT NULL, "responseId" TEXT NOT NULL UNIQUE, "integrationId" TEXT NULL, ` +
          `"email" TEXT NULL, "plan" TEXT NOT NULL, "state" TEXT NOT NULL, "attempts" INTEGER NOT NULL DEFAULT 0, "lastError" TEXT NULL, "customerId" TEXT NULL, ` +
          `"createdCustomer" ${BOOL} NOT NULL DEFAULT ${F}, "test" ${BOOL} NOT NULL DEFAULT ${F}, "nextAt" ${MS} NULL, "createdAt" ${MS} NOT NULL, "updatedAt" ${MS} NOT NULL, "sentAt" ${MS} NULL)`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_form_shopify_sync_form ON "form_shopify_sync"("formId", "createdAt")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_form_shopify_sync_due ON "form_shopify_sync"("workspaceId", "state", "nextAt")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "form_shopify_sync"`);
  }
}
