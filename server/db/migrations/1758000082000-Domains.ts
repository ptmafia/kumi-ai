import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 客户自定义域名（设计 docs/superpowers/specs/2026-11-22-domains.md §3.2；计划 2026-11-22-ptengine-native Task 1）：
 * - 新表 domains：资产类型 domain 的明细（id = 资产 id），同一工作空间同一主机名唯一（uq_domains_host）；
 *   第 1 期整改（未上线，直接改本迁移）：verifySince（7 天计时起点，A7）、profileAssignedVia / At / By（档案归属来源，A7）、autoProfileId / autoAssignedAt（初始化自动归属，评审 I-5）、ptengineRegisteredAt（Kumi 登记的时间，与覆盖状态 ptengineReg 分开）、
 *   redirectHost（整域跳转，C2）、notFoundPageId（自己的 404 页，C4）、cfValidation（自定义主机名的验证方式与记录，C3）；
 * - 新表 domain_claims：通过所有权验证的主机名认领（host 主键：谁先证明所有权谁得到）；
 * - landing_pages 加 domainId / path（发到客户域名时的域名与规范化路径；null = Kumi 默认地址），唯一索引 (domainId, path)
 *   （两种库的唯一索引里 NULL 互不相等，没发到域名的页面不冲突）；
 * - landing_page_versions 加 publishedAt（最近一次发布这一版的时间）。
 * 写法同 1758000081900 / 1758000081800：建表前查存在、列已在就跳过、索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class Domains1758000082000 implements MigrationInterface {
  name = "Domains1758000082000";

  private async hasTable(q: QueryRunner, table: string): Promise<boolean> {
    return q.connection.options.type === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`)).length > 0 : q.hasTable(table);
  }

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    const MS = q.connection.options.type === "postgres" ? "BIGINT" : "INTEGER";
    if (!(await this.hasTable(q, "domains")))
      await q.query(
        `CREATE TABLE "domains"("id" VARCHAR(64) NOT NULL PRIMARY KEY, "workspaceId" VARCHAR(64) NOT NULL, "host" VARCHAR(253) NOT NULL, "profileAssetId" VARCHAR(64) NULL, ` +
          `"status" VARCHAR(16) NOT NULL, "ownershipAt" ${MS} NULL, "cfHostnameId" VARCHAR(64) NULL, "cfStatus" VARCHAR(32) NULL, "sslStatus" VARCHAR(32) NULL, ` +
          `"lastCheckAt" ${MS} NULL, "lastCheckCode" VARCHAR(32) NULL, "lastCheckDetail" TEXT NULL, "activeAt" ${MS} NULL, ` +
          `"ptengineReg" VARCHAR(16) NOT NULL DEFAULT 'none', "ptengineRegDomain" VARCHAR(253) NULL, "routesRev" INTEGER NOT NULL DEFAULT 0, ` +
          `"verifySince" ${MS} NOT NULL, "profileAssignedVia" VARCHAR(16) NULL, "profileAssignedAt" ${MS} NULL, "profileAssignedBy" VARCHAR(64) NULL, "autoProfileId" VARCHAR(64) NULL, "autoAssignedAt" ${MS} NULL, "ptengineRegisteredAt" ${MS} NULL, ` +
          `"redirectHost" VARCHAR(253) NULL, "notFoundPageId" VARCHAR(64) NULL, "cfValidation" TEXT NULL, ` +
          `"createdBy" VARCHAR(64) NOT NULL, "createdAt" ${MS} NOT NULL, "updatedAt" ${MS} NOT NULL)`,
      );
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_domains_host ON "domains"("workspaceId", "host")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_domains_profile ON "domains"("workspaceId", "profileAssetId")`);
    if (!(await this.hasTable(q, "domain_claims")))
      await q.query(`CREATE TABLE "domain_claims"("host" VARCHAR(253) NOT NULL PRIMARY KEY, "domainId" VARCHAR(64) NOT NULL, "workspaceId" VARCHAR(64) NOT NULL, "createdAt" ${MS} NOT NULL)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_domain_claims_domain ON "domain_claims"("domainId")`);
    if (!(await this.has(q, "landing_pages", "domainId"))) await q.query(`ALTER TABLE "landing_pages" ADD COLUMN "domainId" VARCHAR(64) NULL`);
    if (!(await this.has(q, "landing_pages", "path"))) await q.query(`ALTER TABLE "landing_pages" ADD COLUMN "path" VARCHAR(255) NULL`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_landing_pages_domain_path ON "landing_pages"("domainId", "path")`);
    if (!(await this.has(q, "landing_page_versions", "publishedAt"))) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "publishedAt" ${MS} NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "landing_page_versions", "publishedAt")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "publishedAt"`);
    await q.query(`DROP INDEX IF EXISTS uq_landing_pages_domain_path`);
    if (await this.has(q, "landing_pages", "path")) await q.query(`ALTER TABLE "landing_pages" DROP COLUMN "path"`);
    if (await this.has(q, "landing_pages", "domainId")) await q.query(`ALTER TABLE "landing_pages" DROP COLUMN "domainId"`);
    await q.query(`DROP INDEX IF EXISTS idx_domain_claims_domain`);
    await q.query(`DROP TABLE IF EXISTS "domain_claims"`);
    await q.query(`DROP INDEX IF EXISTS idx_domains_profile`);
    await q.query(`DROP INDEX IF EXISTS uq_domains_host`);
    await q.query(`DROP TABLE IF EXISTS "domains"`);
  }
}
