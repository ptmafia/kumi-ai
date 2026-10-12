import { resolve, join } from "node:path";

export type DbConfig =
  | { type: "better-sqlite3"; database: string }
  | { type: "postgres"; url: string };

/**
 * 方言的唯一判定来源是 DATABASE_URL 的 scheme —— 用单变量实现互斥。不配置即 sqlite。
 * 只支持 sqlite 与 postgres（MySQL 支持已于 2026-10-12 移除）。
 *
 * 认不出的 scheme 一律抛错，绝不回退 sqlite：静默降级会让生产环境误以为在用
 * pg，是比启动失败严重得多的故障模式。
 */
export function resolveDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  const dataDir = resolve(env.DATA_DIR || "./data");
  const url = (env.DATABASE_URL || "").trim();
  if (!url) return { type: "better-sqlite3", database: join(dataDir, "kumi.sqlite") };
  if (url.startsWith("file:"))
    return { type: "better-sqlite3", database: resolve(url.slice("file:".length)) };
  if (url.startsWith("postgres://") || url.startsWith("postgresql://"))
    return { type: "postgres", url };
  const scheme = url.split("://")[0];
  if (/^(mysql|mariadb)$/i.test(scheme))
    throw new Error(
      `DATABASE_URL 配置成了 ${scheme}://…：只支持 sqlite 与 postgres（MySQL 支持已于 2026-10-12 移除）。\n` +
        `改用 postgres://… 或 file:./data/kumi.sqlite；不配置 DATABASE_URL 则默认使用 sqlite。`,
    );
  throw new Error(
    `DATABASE_URL 的协议无法识别：${scheme}://…（只支持 sqlite 与 postgres）\n` +
      `支持的形式：file:./data/kumi.sqlite、postgres://…、postgresql://…\n` +
      `不配置 DATABASE_URL 则默认使用 sqlite。`,
  );
}

/**
 * seq 迁移前备份的固定路径（2026-09-24 Ruling X）。data-source.ts 的
 * initDb() 用它做 VACUUM INTO 的目标，migrations/1758000001000-
 * MessageAuditSeq.ts 的 down() 报错文案引用同一个路径——两处共用这一个
 * 常量来源，不各写一份字面量，改一处忘了改另一处。只对 sqlite 有意义
 * （pg 没有单文件可拷贝）。
 */
export function preSeqBackupPath(database: string): string {
  return `${database}.pre-seq.bak`;
}

/**
 * 迁移前备份的路径，按**待跑迁移**决定（A-2 审查第一轮裁定）：一次迁移一份快照，
 * 后来的迁移永远不覆盖前一次迁移留下的备份。
 *   - MessageAuditSeq 在待跑之列：沿用 preSeqBackupPath（与既有文档/测试兼容）；
 *   - 否则：`${database}.pre-<时间戳>-<迁移名>.bak`，取第一个待跑迁移。
 * 迁移类名形如 `InterruptedEffects1758000002000`，这里还原成文件名习惯的
 * `1758000002000-InterruptedEffects`。同一迁移重试时目标相同，由调用方原子替换。
 */
export function migrationBackupPath(database: string, pendingMigrationNames: string[]): string {
  if (pendingMigrationNames.includes("MessageAuditSeq1758000001000")) return preSeqBackupPath(database);
  const first = pendingMigrationNames[0] ?? "unknown";
  const m = /^(.*?)(\d+)$/.exec(first);
  const tag = m ? `${m[2]}-${m[1]}` : first;
  return `${database}.pre-${tag}.bak`;
}
