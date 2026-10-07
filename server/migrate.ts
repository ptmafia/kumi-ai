// 单独执行数据库迁移（多实例部署：在滚动发布前作为一步运行，例如 Kubernetes Job；实例设 MIGRATE_ON_START=false）。
//   开发：npm run migrate        生产：node dist/migrate.js
// 迁移持有跨实例锁（server/db/data-source.ts 的 runMigrationsLocked），重复执行是安全的。
import { existsSync } from "node:fs";
if (existsSync(".env")) process.loadEnvFile(".env");
process.env.MIGRATE_ON_START = "true";
const { log } = await import("./log");
const { initDb, closeDb } = await import("./db/data-source.ts");
try {
  await initDb();
  log.info("数据库迁移完成");
  await closeDb();
  process.exit(0);
} catch (e) {
  log.error("数据库迁移失败", { err: e });
  process.exit(1);
}
