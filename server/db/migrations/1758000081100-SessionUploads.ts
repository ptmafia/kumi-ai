import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 会话附件进库 + 对象存储（多节点就绪，Task 3C 评审第 1 轮）：session_uploads 一行一个附件，替代原来 DATA_DIR/uploads/<工作空间>/<会话>/ 下的
 * index.json 与文件锁；字节按 sha 在对象存储（server/blobs/store.ts）。sessionId 为 NULL 的是首页附件（还没有会话，只属于上传人，24 小时有效）。
 * 系统未上线：不迁移旧目录里的文件。可重复执行（IF NOT EXISTS）。只写 sqlite 与 pg。
 */
export class SessionUploads1758000081100 implements MigrationInterface {
  name = "SessionUploads1758000081100";

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE IF NOT EXISTS "session_uploads" ("id" varchar(64) PRIMARY KEY NOT NULL, "workspaceId" varchar(128) NOT NULL, "sessionId" varchar(128), "userId" varchar(255) NOT NULL, ` +
        `"name" text NOT NULL, "sandboxName" text NOT NULL, "mimeType" varchar(255) NOT NULL, "size" integer NOT NULL, "sha" varchar(64) NOT NULL, ` +
        `"pending" integer NOT NULL DEFAULT 0, "seq" integer NOT NULL DEFAULT 0, "createdAt" bigint NOT NULL)`,
    );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_session_uploads_session ON "session_uploads"("workspaceId", "sessionId", "seq")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_session_uploads_home ON "session_uploads"("workspaceId", "userId", "createdAt")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "session_uploads"`);
  }
}
