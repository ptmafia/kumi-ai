import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 冻结的区块数据（计划 2026-11-22-ptengine-native Task 13；server/landing-pages/block-metrics.ts freezeVersionMetrics）：
 * landing_page_versions 加 blockMetricsSha——这一版的区块数据（各设备每块的曝光、停留、流失）JSON 在对象存储里的 sha。
 * Ptengine 按「当前」的区块配置（坐标）现算区块数据，改版写入新配置后就算不出上一版的了，所以写入前把上一版的冻结一份，供「与上一版对比」用。
 * 没冻结（那一版在线时区块配置没写进 Ptengine）为 NULL。
 * 同时加 liveUrl：这一版最近一次上线的地址（与 publishedAt 同时写）；「与上一版对比」只比同一地址的。写法同 1758000082500：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class LandingPageBlockMetrics1758000082700 implements MigrationInterface {
  name = "LandingPageBlockMetrics1758000082700";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "landing_page_versions", "blockMetricsSha"))) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "blockMetricsSha" VARCHAR(64) NULL`);
    if (!(await this.has(q, "landing_page_versions", "liveUrl"))) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "liveUrl" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "landing_page_versions", "liveUrl")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "liveUrl"`);
    if (await this.has(q, "landing_page_versions", "blockMetricsSha")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "blockMetricsSha"`);
  }
}
