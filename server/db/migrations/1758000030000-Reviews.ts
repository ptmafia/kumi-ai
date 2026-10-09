import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 评审单（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §6.1、§8）：资产类型 review 的明细，由评审模块
 * （server/engine/reviews.ts）自己读写，id 就是资产 id。
 *   asset_reviews     来源会话 / 卡片、卡片快照（big）、评审项、说明、状态（open / closed / cancelled）、截止时间、
 *                     评审结束后是否让 Agent 接着改、关闭时间与关闭人、结论汇总（big）、写回会话的时间（deliveredAt，
 *                     会话正在别的实例上运行时先空着，运行结束后补写）；索引 (sessionId)、(status, dueAt)。
 *   review_reviewers  评审人：必须评审、提交时间、reviewerKind（现在只有 member；link 预留给以后的外部评审人）；
 *                     主键 (reviewId, userId)，索引 (userId, reviewId)。
 *   review_responses  每人每项一条：verdict（approve / reject / abstain）、打星（可空）、批注；itemId 为空串是整体意见；
 *                     主键 (reviewId, userId, itemId)。
 * 三方言写法与 1758000028000-SessionReferences.ts 一致：建表前先查存在，索引重复（mysql 1061）忽略，可重复执行。
 */
export class Reviews1758000030000 implements MigrationInterface {
  name = "Reviews1758000030000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const BOOL = d === "postgres" ? "BOOLEAN" : d === "mysql" ? "TINYINT(1)" : "INTEGER";
    const FALSE = d === "postgres" ? "FALSE" : "0";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const index = async (name: string, t: string, cols: string[]) => {
      const on = `${Q(t)}(${cols.map(Q).join(", ")})`;
      try {
        await q.query(d === "mysql" ? `CREATE INDEX ${name} ON ${on}` : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };

    await create("asset_reviews", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("sessionId", `${VC(64)} NOT NULL`),
      c("stepId", `${VC(128)} NOT NULL`),
      c("agentId", `${VC(64)} NOT NULL`),
      c("snapshot", `${BIG} NOT NULL`),
      c("items", `${BIG} NOT NULL`),
      c("instructions", "TEXT NOT NULL"),
      c("status", `${VC(16)} NOT NULL DEFAULT 'open'`),
      c("dueAt", `${MS} NOT NULL`),
      c("continueOnClose", `${BOOL} NOT NULL DEFAULT ${FALSE}`),
      c("closedAt", `${MS} NULL`),
      c("closedBy", `${VC(64)} NULL`),
      c("summary", `${BIG} NULL`),
      c("deliveredAt", `${MS} NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ]);
    await index("idx_asset_reviews_session", "asset_reviews", ["sessionId"]);
    await index("idx_asset_reviews_due", "asset_reviews", ["status", "dueAt"]);

    await create("review_reviewers", [
      c("reviewId", `${VC(64)} NOT NULL`),
      c("userId", `${VC(64)} NOT NULL`),
      c("required", `${BOOL} NOT NULL DEFAULT ${FALSE}`),
      c("respondedAt", `${MS} NULL`),
      c("reviewerKind", `${VC(16)} NOT NULL DEFAULT 'member'`),
      `PRIMARY KEY (${Q("reviewId")}, ${Q("userId")})`,
    ]);
    await index("idx_review_reviewers_user", "review_reviewers", ["userId", "reviewId"]);

    await create("review_responses", [
      c("reviewId", `${VC(64)} NOT NULL`),
      c("userId", `${VC(64)} NOT NULL`),
      c("itemId", `${VC(64)} NOT NULL`),
      c("verdict", `${VC(16)} NOT NULL`),
      c("score", "INTEGER NULL"),
      c("comment", "TEXT NOT NULL"),
      c("updatedAt", `${MS} NOT NULL`),
      `PRIMARY KEY (${Q("reviewId")}, ${Q("userId")}, ${Q("itemId")})`,
    ]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    for (const t of ["review_responses", "review_reviewers", "asset_reviews"]) await q.query(`DROP TABLE ${QUOTE}${t}${QUOTE}`);
  }
}
