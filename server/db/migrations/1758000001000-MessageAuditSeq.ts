import type { MigrationInterface, QueryRunner } from "typeorm";
import { copyFileSync, existsSync } from "node:fs";
import { resolveDbConfig } from "../config.ts";

/**
 * 给存量 sqlite 的 messages / audit 加自增 seq 主键，值继承原 rowid（spec §5.2、§7）。
 *
 * sqlite 不允许 ALTER TABLE ADD COLUMN 带 AUTOINCREMENT，所以走标准的
 * 建新表 → INSERT…SELECT rowid AS seq → DROP → RENAME，在单事务里完成。
 *
 * 新库（含 pg / mysql）的这两张表在基线里已是新结构，本迁移直接跳过。
 */
export class MessageAuditSeq1758000001000 implements MigrationInterface {
  name = "MessageAuditSeq1758000001000";

  public async up(q: QueryRunner): Promise<void> {
    if (q.connection.options.type !== "better-sqlite3") return;

    // 原 store.ts:55-77 的 addColumn 旧库升级段，移到这里（2026-09-24 预检修正，
    // Ruling N / N6）。基线只建缺失的表、从不给已存在的表加列，Task 6 删掉 store.ts
    // 那一段之后，早于这 7 列的存量库全靠这里接住。幂等：列已存在则跳过；
    // 表不存在（新库，基线刚按新结构建好）时 table_info 为空，也跳过。
    // 必须放在下面 `if (!todo.length) return` 之前——不需要 seq 重建的库也可能缺列。
    const addColumn = async (table: string, column: string, definition: string) => {
      const cols: any[] = await q.query(`PRAGMA table_info(${table})`);
      if (cols.length > 0 && !cols.some((c) => c.name === column))
        await q.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    await addColumn("actions", "decidedBy", "TEXT");
    await addColumn("actions", "reason", "TEXT");
    await addColumn("sessions", "storagePath", "TEXT");
    await addColumn("sessions", "activeBranch", "TEXT");
    await addColumn("sessions", "lastPreview", "TEXT");
    await addColumn("sessions", "needsResume", "INTEGER NOT NULL DEFAULT 0");
    await addColumn("sessions", "migratedAt", "INTEGER");

    const needs = async (t: string) => {
      const cols: any[] = await q.query(`PRAGMA table_info(${t})`);
      return cols.length > 0 && !cols.some((c) => c.name === "seq");
    };
    const todo = (await Promise.all([
      (await needs("messages")) ? "messages" : null,
      (await needs("audit")) ? "audit" : null,
    ])).filter(Boolean) as string[];
    if (!todo.length) return;

    // 重建表是不可逆操作，动手前留一份完整备份（data/ 下已有 .bak 先例）。
    // 只拷主文件是安全的，前提是 initDb() 已在 runMigrations() 之前做过
    // PRAGMA wal_checkpoint(TRUNCATE)（见下方 data-source.ts 改动）：WAL 里已提交的
    // 数据此时已并入主文件；本事务自己的未提交改动在 WAL / 页缓存里，不在主文件。
    const cfg = resolveDbConfig();
    if (cfg.type === "better-sqlite3" && existsSync(cfg.database))
      copyFileSync(cfg.database, `${cfg.database}.pre-seq.bak`);

    if (todo.includes("messages")) {
      await q.query(`CREATE TABLE messages_new(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE, workspaceId TEXT NOT NULL, sessionId TEXT NOT NULL,
        runId TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
        data TEXT NOT NULL, createdAt INTEGER NOT NULL,
        FOREIGN KEY(workspaceId) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY(sessionId) REFERENCES sessions(id) ON DELETE CASCADE)`);
      // ↑ 两个级联外键与存量表（store.ts:39）、基线（Baseline.ts:163-164）一致（Ruling N / F4）。
      // 迁移期间 TypeORM 已把 foreign_keys 关掉（beforeMigration），DROP/RENAME 不触发级联。
      // seq 直接取原 rowid：历史排序与迁移前逐条一致
      await q.query(`INSERT INTO messages_new(seq,id,workspaceId,sessionId,runId,role,content,data,createdAt)
        SELECT rowid,id,workspaceId,sessionId,runId,role,content,data,createdAt FROM messages ORDER BY rowid`);
      await q.query("DROP TABLE messages");
      await q.query("ALTER TABLE messages_new RENAME TO messages");
      await q.query("CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(sessionId,createdAt)");
    }

    if (todo.includes("audit")) {
      await q.query(`CREATE TABLE audit_new(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE, workspaceId TEXT NOT NULL, userId TEXT NOT NULL,
        action TEXT NOT NULL, target TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '{}', createdAt INTEGER NOT NULL)`);
      await q.query(`INSERT INTO audit_new(seq,id,workspaceId,userId,action,target,detail,createdAt)
        SELECT rowid,id,workspaceId,userId,action,target,detail,createdAt FROM audit ORDER BY rowid`);
      await q.query("DROP TABLE audit");
      await q.query("ALTER TABLE audit_new RENAME TO audit");
      await q.query("CREATE INDEX IF NOT EXISTS idx_audit_workspace ON audit(workspaceId,seq)");
    }
  }

  public async down(): Promise<void> {
    throw new Error("seq 迁移不支持回滚，请从 studio.sqlite.pre-seq.bak 恢复");
  }
}
