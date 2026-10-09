import type { MigrationInterface, QueryRunner } from "typeorm";
import { EVAL_SESSION_PREFIX } from "../../../shared/session-kind.ts";

/** 迁移写好的那一刻调试会话的默认名前缀（三种语言）。2026-10-09 起新会话叫「试用 · 」，迁移只认旧数据，固定写死 */
const LEGACY_DEBUG_PREFIXES = ["调试 · ", "Debug · ", "デバッグ · "]; // i18n-ignore：旧数据的名字前缀，不是界面文案

/**
 * 会话类型与发起人（规模化审查 S-05，docs/product-review/2026-10-08-scale-review.md）：
 *   sessions.kind       conversation / debug / eval / app / api（shared/session-kind.ts），建会话时写入；
 *   sessions.createdBy  发起人（会话资产的所有者；应用发起的是使用者）。
 * 以前类型靠名称前缀与 appRef 推断，评估会话一多，「最近」和会话列表里就只剩评估会话（S-04 / S-10）。
 *
 * 回填只动迁移前的旧行（createdBy 为空）：appRef → app；名称以三种语言的「调试 · 」开头 → debug；以「[评估]」开头 → eval；
 * 其余保持默认 conversation。之后再用发起人补上 createdBy。重复执行不会把新会话按名字改类型。
 * 索引：(workspaceId, kind, archived, updatedAt) 给会话列表与「最近」；(workspaceId, createdBy, kind, updatedAt) 给「我发起的」。
 */
export class SessionKind1758000028500 implements MigrationInterface {
  name = "SessionKind1758000028500";
  // pg 上建索引用 CONCURRENTLY（不锁写，docs/DEPLOY.md 第 5 节），不能放在事务里；各步都幂等，中途失败重跑即可
  transaction = false as const;

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const P = (i: number) => (d === "postgres" ? `$${i}` : "?");
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await hasColumn("sessions", "kind"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD ${Q("kind")} VARCHAR(16) NOT NULL DEFAULT 'conversation'`);
    if (!(await hasColumn("sessions", "createdBy"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD ${Q("createdBy")} VARCHAR(64) NULL`);

    const legacy = `${Q("createdBy")} IS NULL AND ${Q("kind")} = 'conversation'`;
    // LIKE 转义：转义符用 !（三种数据库写法一致）
    const prefix = (s: string) => s.replace(/[!%_]/g, (c) => "!" + c) + "%";
    await q.query(`UPDATE ${Q("sessions")} SET ${Q("kind")} = 'app' WHERE ${legacy} AND ${Q("appRef")} IS NOT NULL`);
    for (const p of LEGACY_DEBUG_PREFIXES)
      await q.query(`UPDATE ${Q("sessions")} SET ${Q("kind")} = 'debug' WHERE ${legacy} AND ${Q("name")} LIKE ${P(1)} ESCAPE '!'`, [prefix(p)]);
    await q.query(`UPDATE ${Q("sessions")} SET ${Q("kind")} = 'eval' WHERE ${legacy} AND ${Q("name")} LIKE ${P(1)} ESCAPE '!'`, [prefix(EVAL_SESSION_PREFIX.trim())]);
    // 发起人：会话资产的所有者（应用会话的资产归使用者）；资产没了的退回 appUserId
    await q.query(
      `UPDATE ${Q("sessions")} SET ${Q("createdBy")} = COALESCE((SELECT a.${Q("ownerId")} FROM ${Q("assets")} a WHERE a.${Q("id")} = ${Q("sessions")}.${Q("id")}), ${Q("appUserId")}) WHERE ${Q("createdBy")} IS NULL`,
    );

    const index = async (name: string, cols: string[]) => {
      const on = `${Q("sessions")}(${cols.map(Q).join(",")})`;
      // pg：上次 CONCURRENTLY 建到一半失败会留下 INVALID 索引，IF NOT EXISTS 会把它当成已建好——先删掉无效的再建
      if (d === "postgres") {
        const bad = await q.query(`SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1 AND NOT i.indisvalid`, [name]);
        if (bad.length) await q.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
      }
      try {
        await q.query(d === "mysql" ? `CREATE INDEX ${name} ON ${on}` : d === "postgres" ? `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON ${on}` : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        // mysql 没有 IF NOT EXISTS，重复建索引报 1061，忽略即可
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    await index("idx_sessions_kind", ["workspaceId", "kind", "archived", "updatedAt"]);
    await index("idx_sessions_creator", ["workspaceId", "createdBy", "kind", "updatedAt"]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    for (const n of ["idx_sessions_creator", "idx_sessions_kind"]) await q.query(d === "mysql" ? `DROP INDEX ${n} ON \`sessions\`` : `DROP INDEX IF EXISTS ${n}`);
    for (const c of ["createdBy", "kind"]) await q.query(`ALTER TABLE ${QUOTE}sessions${QUOTE} DROP COLUMN ${QUOTE}${c}${QUOTE}`);
  }
}
