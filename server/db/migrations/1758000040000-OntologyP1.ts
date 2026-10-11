import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 本体 P1（设计 docs/superpowers/specs/2026-10-11-ontology-p1-design.md；计划 docs/superpowers/plans/2026-10-11-ontology-p1.md §A.9）：7 张新表、2 张旧表加列。
 *   scheduled_jobs    定时任务（server/engine/scheduler.ts）：(workspaceId, kind, key) 唯一；认领按 (status, nextRunAt) 全局扫描（唯一不以 workspaceId 开头的索引）。
 *   onto_owners       平台对象的手动负责人：每个对象一行，唯一 (ws, objectId)；反查 (ws, userId)。
 *   onto_rules        自动规则（挂在本体下的运行时记录，不进定义）：when / then / limits / pausedReason / followers / muted / snoozes 是 JSON 文本。
 *   onto_rule_states  规则 × 对象的进出状态（防抖、进入 / 离开判断）：唯一 (ws, ruleId, objectId)。
 *   onto_rule_runs    规则每次检查的记录（每条规则保留最近 30 条）。
 *   onto_gaps         使用缺口：唯一 (ws, ontologyId, kind, key)；按 (ws, ontologyId, status, lastSeenAt) 取待处理。
 *   onto_aliases      对象别名：同一本体里规范化后的别名唯一。
 *   actions           加 detached（INT，默认 0：脱离会话等人处理的动作，例如规则准备好的动作）与 expiresAt（毫秒，可空）；索引 (ws, detached, expiresAt)。
 *   memberships       加 ruleMail（INT，默认 1：每日汇总邮件开关）。
 * when / check / key 在 mysql / pg 里是保留字或容易冲突：一律用引号转义。写法同 1758000039000-Ontology：建表前查存在，索引重复（mysql 1061）忽略，
 * 加列前查列，可重复执行。mysql 最长的索引 onto_gaps (workspaceId 64 + ontologyId 64 + kind 24 + key 255) × 4 字节 ≈ 1.6 KB，在 3,072 字节上限内。
 */
export const ONTOLOGY_P1_TABLES = ["scheduled_jobs", "onto_owners", "onto_rules", "onto_rule_states", "onto_rule_runs", "onto_gaps", "onto_aliases"] as const;

const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

export class OntologyP11758000040000 implements MigrationInterface {
  name = "OntologyP11758000040000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const DOUBLE = d === "postgres" ? "DOUBLE PRECISION" : d === "mysql" ? "DOUBLE" : "REAL";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      const on = `${Q(t)}(${cols.map(Q).join(", ")})`;
      const u = unique ? "UNIQUE " : "";
      try {
        await q.query(d === "mysql" ? `CREATE ${u}INDEX ${name} ON ${on}` : `CREATE ${u}INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    const addColumn = async (t: string, col: string, rest: string) => {
      if (!(await hasColumnOf(q, t, col))) await q.query(`ALTER TABLE ${Q(t)} ADD ${Q(col)} ${rest}`);
    };
    const ID = c("id", `${VC(64)} NOT NULL PRIMARY KEY`);
    const WS = c("workspaceId", `${VC(64)} NOT NULL`);
    const ONTO = c("ontologyId", `${VC(64)} NOT NULL`);

    // ---- 定时任务 ----
    await create("scheduled_jobs", [
      ID,
      WS,
      c("kind", `${VC(32)} NOT NULL`),
      c("key", `${VC(120)} NOT NULL`),
      c("nextRunAt", `${MS} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("instanceId", `${VC(64)} NULL`),
      c("heartbeatAt", `${MS} NULL`),
      c("attempts", "INTEGER NOT NULL DEFAULT 0"),
      c("lastRunAt", `${MS} NULL`),
      c("lastError", `${BIG} NULL`),
      c("payload", `${BIG} NOT NULL`),
    ]);
    await index("uq_scheduled_jobs_key", "scheduled_jobs", ["workspaceId", "kind", "key"], true);
    // 全局认领（所有工作空间一起扫）：唯一不以 workspaceId 开头的索引
    await index("idx_scheduled_jobs_claim", "scheduled_jobs", ["status", "nextRunAt"]);

    // ---- 负责人 ----
    await create("onto_owners", [
      ID,
      WS,
      ONTO,
      c("objectId", `${VC(24)} NOT NULL`),
      c("userId", `${VC(64)} NOT NULL`),
      c("by", `${VC(64)} NOT NULL`),
      c("at", `${MS} NOT NULL`),
    ]);
    await index("uq_onto_owners_object", "onto_owners", ["workspaceId", "objectId"], true);
    await index("idx_onto_owners_user", "onto_owners", ["workspaceId", "userId"]);

    // ---- 自动规则 ----
    await create("onto_rules", [
      ID,
      WS,
      ONTO,
      c("createdBy", `${VC(64)} NOT NULL`),
      c("title", `${VC(200)} NOT NULL`),
      c("when", `${BIG} NOT NULL`),
      c("check", `${VC(32)} NOT NULL`),
      c("then", `${BIG} NOT NULL`),
      c("limits", `${BIG} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("snoozedUntil", `${MS} NULL`),
      c("expiresAt", `${MS} NULL`),
      c("pausedReason", `${BIG} NULL`),
      c("failures", "INTEGER NOT NULL DEFAULT 0"),
      c("followers", `${BIG} NOT NULL`),
      c("muted", `${BIG} NOT NULL`),
      c("snoozes", `${BIG} NOT NULL`),
      c("nextCheckAt", `${MS} NOT NULL`),
      c("lastCheckAt", `${MS} NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ]);
    await index("idx_onto_rules_status", "onto_rules", ["workspaceId", "ontologyId", "status"]);
    await index("idx_onto_rules_creator", "onto_rules", ["workspaceId", "createdBy"]);
    await index("idx_onto_rules_next", "onto_rules", ["workspaceId", "nextCheckAt"]);

    await create("onto_rule_states", [
      ID,
      WS,
      c("ruleId", `${VC(64)} NOT NULL`),
      c("objectId", `${VC(64)} NOT NULL`),
      c("inSince", `${MS} NULL`),
      c("leftAt", `${MS} NULL`),
      c("lastFiredAt", `${MS} NULL`),
    ]);
    await index("uq_onto_rule_states_object", "onto_rule_states", ["workspaceId", "ruleId", "objectId"], true);

    await create("onto_rule_runs", [
      ID,
      WS,
      c("ruleId", `${VC(64)} NOT NULL`),
      c("at", `${MS} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("hits", "INTEGER NOT NULL DEFAULT 0"),
      c("fired", `${BIG} NOT NULL`),
      c("actions", `${BIG} NOT NULL`),
      c("sessionId", `${VC(64)} NULL`),
      c("reviewIds", `${BIG} NULL`),
      c("error", `${BIG} NULL`),
      c("cost", `${DOUBLE} NULL`),
    ]);
    await index("idx_onto_rule_runs_rule", "onto_rule_runs", ["workspaceId", "ruleId", "at"]);

    // ---- 使用缺口与别名 ----
    await create("onto_gaps", [
      ID,
      WS,
      ONTO,
      c("kind", `${VC(24)} NOT NULL`),
      c("key", `${VC(255)} NOT NULL`),
      c("term", `${VC(255)} NOT NULL`),
      c("count", "INTEGER NOT NULL DEFAULT 0"),
      c("users", `${BIG} NOT NULL`),
      c("detail", `${BIG} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("firstSeenAt", `${MS} NOT NULL`),
      c("lastSeenAt", `${MS} NOT NULL`),
      c("processedAt", `${MS} NULL`),
      c("proposal", `${BIG} NULL`),
      c("changeIds", `${BIG} NULL`),
    ]);
    await index("uq_onto_gaps_key", "onto_gaps", ["workspaceId", "ontologyId", "kind", "key"], true);
    await index("idx_onto_gaps_status", "onto_gaps", ["workspaceId", "ontologyId", "status", "lastSeenAt"]);

    await create("onto_aliases", [
      ID,
      WS,
      ONTO,
      c("objectId", `${VC(24)} NOT NULL`),
      c("type", `${VC(80)} NOT NULL`),
      c("alias", `${VC(120)} NOT NULL`),
      c("aliasNorm", `${VC(120)} NOT NULL`),
      c("source", `${VC(16)} NOT NULL`),
      c("gapId", `${VC(64)} NULL`),
      c("by", `${VC(64)} NOT NULL`),
      c("at", `${MS} NOT NULL`),
    ]);
    await index("uq_onto_aliases_norm", "onto_aliases", ["workspaceId", "ontologyId", "aliasNorm"], true);
    await index("idx_onto_aliases_object", "onto_aliases", ["workspaceId", "objectId"]);

    // ---- 旧表加列 ----
    await addColumn("actions", "detached", "INTEGER NOT NULL DEFAULT 0");
    await addColumn("actions", "expiresAt", `${MS} NULL`);
    await index("idx_actions_detached", "actions", ["workspaceId", "detached", "expiresAt"]);
    await addColumn("memberships", "ruleMail", "INTEGER NOT NULL DEFAULT 1");
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    // 先删索引再删列（sqlite 不能删带索引的列）；mysql 没有 DROP INDEX IF EXISTS，索引不在时（1091）忽略
    try {
      await q.query(d === "mysql" ? `DROP INDEX idx_actions_detached ON ${Q("actions")}` : "DROP INDEX IF EXISTS idx_actions_detached");
    } catch (e: any) {
      if (!/1091|check that (column\/key|it) exists/i.test(String(e?.message))) throw e;
    }
    for (const [t, col] of [["actions", "detached"], ["actions", "expiresAt"], ["memberships", "ruleMail"]] as const)
      if (await hasColumnOf(q, t, col)) await q.query(`ALTER TABLE ${Q(t)} DROP COLUMN ${Q(col)}`);
    for (const t of [...ONTOLOGY_P1_TABLES].reverse()) await q.query(`DROP TABLE IF EXISTS ${Q(t)}`);
  }
}
