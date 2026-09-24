import { resolve, join } from "node:path";

export type DbConfig =
  | { type: "better-sqlite3"; database: string }
  | { type: "mysql"; url: string }
  | { type: "postgres"; url: string };

/**
 * 方言的唯一判定来源是 DATABASE_URL 的 scheme —— 用单变量实现互斥，配不出
 * "声明 mysql 却填了 pg 参数" 的矛盾状态。不配置即 sqlite。
 *
 * 认不出的 scheme 一律抛错，绝不回退 sqlite：静默降级会让生产环境误以为在用
 * pg，是比启动失败严重得多的故障模式。
 */
export function resolveDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  const dataDir = resolve(env.DATA_DIR || "./data");
  const url = (env.DATABASE_URL || "").trim();
  if (!url) return { type: "better-sqlite3", database: join(dataDir, "studio.sqlite") };
  if (url.startsWith("file:"))
    return { type: "better-sqlite3", database: resolve(url.slice("file:".length)) };
  if (url.startsWith("postgres://") || url.startsWith("postgresql://"))
    return { type: "postgres", url };
  if (url.startsWith("mysql://")) return { type: "mysql", url };
  throw new Error(
    `DATABASE_URL 的协议无法识别：${url.split("://")[0]}://…\n` +
      `支持的形式：file:./data/studio.sqlite、postgres://…、postgresql://…、mysql://…\n` +
      `不配置 DATABASE_URL 则默认使用 sqlite。`,
  );
}

/**
 * seq 迁移前备份的固定路径（2026-09-24 Ruling X）。data-source.ts 的
 * initDb() 用它做 VACUUM INTO 的目标，migrations/1758000001000-
 * MessageAuditSeq.ts 的 down() 报错文案引用同一个路径——两处共用这一个
 * 常量来源，不各写一份字面量，改一处忘了改另一处。只对 sqlite 有意义
 * （pg/mysql 没有单文件可拷贝）。
 */
export function preSeqBackupPath(database: string): string {
  return `${database}.pre-seq.bak`;
}
