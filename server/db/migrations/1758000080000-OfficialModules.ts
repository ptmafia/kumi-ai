import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Kumi 官方模块（表单、落地页；设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §5）：九张业务表——
 * forms、form_versions、form_responses、form_reports、landing_pages、landing_page_versions、landing_page_stats、module_media、module_revisions。
 * 资产行在 assets（明细为 null）。写法同 1758000079000-DecisionReceipts：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class OfficialModules1758000080000 implements MigrationInterface {
  name = "OfficialModules1758000080000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = async (t: string) => (d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t));
    const table = async (t: string, cols: string) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE "${t}"(${cols})`);
    };
    await table(
      "forms",
      `"id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "draft" TEXT NOT NULL, "draftRev" INTEGER NOT NULL DEFAULT 0, "code" TEXT NOT NULL, "status" TEXT NOT NULL, ` +
        `"publishedVersion" INTEGER NULL, "settings" TEXT NOT NULL, "submitKeyHash" TEXT NULL, "previewToken" TEXT NULL, "updatedAt" ${MS} NOT NULL`,
    );
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_forms_code ON "forms"("code")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_forms_ws ON "forms"("workspaceId")`);
    await table(
      "form_versions",
      `"formId" TEXT NOT NULL, "version" INTEGER NOT NULL, "workspaceId" TEXT NOT NULL, "def" TEXT NOT NULL, "publishedBy" TEXT NOT NULL, "publishedAt" ${MS} NOT NULL, "note" TEXT NULL, PRIMARY KEY ("formId", "version")`,
    );
    await table(
      "form_responses",
      `"id" TEXT NOT NULL PRIMARY KEY, "formId" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "version" INTEGER NOT NULL, "answers" TEXT NOT NULL, "locale" TEXT NOT NULL, "status" TEXT NOT NULL, ` +
        `"endingId" TEXT NULL, "durationMs" ${MS} NOT NULL DEFAULT 0, "source" TEXT NOT NULL, "clientId" TEXT NOT NULL, "meta" TEXT NOT NULL, "objectId" TEXT NULL, "createdAt" ${MS} NOT NULL, "updatedAt" ${MS} NOT NULL`,
    );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_form_responses_form ON "form_responses"("formId", "createdAt")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_form_responses_client ON "form_responses"("formId", "clientId")`);
    await table(
      "form_reports",
      `"id" TEXT NOT NULL PRIMARY KEY, "formId" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "title" TEXT NOT NULL, "spec" TEXT NOT NULL, "result" TEXT NOT NULL, "markdown" TEXT NOT NULL, "createdAt" ${MS} NOT NULL`,
    );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_form_reports_form ON "form_reports"("formId", "createdAt")`);
    await table(
      "landing_pages",
      `"id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "draft" TEXT NOT NULL, "draftRev" INTEGER NOT NULL DEFAULT 0, "slug" TEXT NOT NULL, "publishedVersion" INTEGER NULL, ` +
        `"publishedUrl" TEXT NULL, "host" TEXT NOT NULL, "settings" TEXT NOT NULL, "updatedAt" ${MS} NOT NULL`,
    );
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_landing_pages_slug ON "landing_pages"("slug")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_landing_pages_ws ON "landing_pages"("workspaceId")`);
    await table(
      "landing_page_versions",
      `"pageId" TEXT NOT NULL, "version" INTEGER NOT NULL, "workspaceId" TEXT NOT NULL, "source" TEXT NOT NULL, "compiled" TEXT NULL, "compilerVersion" TEXT NOT NULL, "issues" TEXT NOT NULL, ` +
        `"note" TEXT NULL, "createdBy" TEXT NOT NULL, "createdAt" ${MS} NOT NULL, "published" INTEGER NOT NULL DEFAULT 0, PRIMARY KEY ("pageId", "version")`,
    );
    await table(
      "landing_page_stats",
      `"pageId" TEXT NOT NULL, "day" TEXT NOT NULL, "kind" TEXT NOT NULL, "key" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "count" INTEGER NOT NULL DEFAULT 0, PRIMARY KEY ("pageId", "day", "kind", "key")`,
    );
    await table(
      "module_media",
      `"id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "ownerAssetId" TEXT NOT NULL, "sha256" TEXT NOT NULL, "mime" TEXT NOT NULL, "bytes" INTEGER NOT NULL, "createdAt" ${MS} NOT NULL`,
    );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_module_media_owner ON "module_media"("ownerAssetId")`);
    await table(
      "module_revisions",
      `"assetId" TEXT NOT NULL, "rev" INTEGER NOT NULL, "workspaceId" TEXT NOT NULL, "label" TEXT NOT NULL, "source" TEXT NOT NULL, "snapshot" TEXT NOT NULL, "sessionId" TEXT NULL, "createdAt" ${MS} NOT NULL, PRIMARY KEY ("assetId", "rev")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const t of ["module_revisions", "module_media", "landing_page_stats", "landing_page_versions", "landing_pages", "form_reports", "form_responses", "form_versions", "forms"]) await q.query(`DROP TABLE IF EXISTS "${t}"`);
  }
}
