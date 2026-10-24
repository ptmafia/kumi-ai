import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 界面配置资产（feat/ui-config-asset，shared/ui-config.ts）：资产类型 ui_config 的明细表。
 *   asset_ui_configs  一行一份界面：scope = team（工作空间的团队默认，userId 空串）/ personal（某人的个人补丁）；
 *                     content 是 JSON（团队默认的完整配置或个人补丁）；noticeAck 是已经提示过的失效项签名
 * 版本历史沿用资产版本（asset_versions）。写法同 1758000076000-SkillEnv：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class UiConfigs1758000076600 implements MigrationInterface {
  name = "UiConfigs1758000076600";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    if (!(await exists("asset_ui_configs")))
      await q.query(
        `CREATE TABLE "asset_ui_configs"("id" VARCHAR(64) PRIMARY KEY, "workspaceId" VARCHAR(64) NOT NULL, "scope" VARCHAR(16) NOT NULL, "userId" VARCHAR(64) NOT NULL, "content" TEXT NOT NULL, "noticeAck" TEXT)`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_asset_ui_configs_owner ON "asset_ui_configs"("workspaceId", "scope", "userId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "asset_ui_configs"`);
  }
}
