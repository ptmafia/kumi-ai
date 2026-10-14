import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 按时间的自动化（设计 docs/superpowers/specs/2026-10-15-automations-design.md）：两张新表，不动已有的表（onto_rules 等照旧）。
 *   automations      定义：id = 资产 id（资产类型 automation，名字 / 所有者 / 可见范围在 assets 表）；schedule / recipients / pausedReason 是 JSON 文本。
 *   automation_runs  每次运行：(automationId, slotAt) 唯一——同一次到点只跑一次（多实例、重启、重试都撞同一行）；
 *                    (workspaceId, automationId, slotAt) 列最近运行；(workspaceId, runId) 运行结束时找回这一行。
 * 写法同 1758000040000-OntologyP1：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export const AUTOMATION_TABLES = ["automations", "automation_runs"] as const;

export class Automations1758000060000 implements MigrationInterface {
  name = "Automations1758000060000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const Q = (name: string) => `"${name}"`;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const DOUBLE = d === "postgres" ? "DOUBLE PRECISION" : "REAL";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      await q.query(`CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${Q(t)}(${cols.map(Q).join(", ")})`);
    };
    const ID = c("id", "TEXT NOT NULL PRIMARY KEY");
    const WS = c("workspaceId", "TEXT NOT NULL");

    await create("automations", [
      ID,
      WS,
      c("createdBy", "TEXT NOT NULL"),
      c("instruction", "TEXT NOT NULL"),
      c("schedule", "TEXT NOT NULL"),
      c("timezone", "TEXT NOT NULL"),
      c("recipients", "TEXT NOT NULL"),
      c("saveToLibrary", "INTEGER NOT NULL DEFAULT 0"),
      c("writes", "INTEGER NOT NULL DEFAULT 0"),
      c("status", "TEXT NOT NULL"),
      c("pausedReason", "TEXT NULL"),
      c("failures", "INTEGER NOT NULL DEFAULT 0"),
      c("startsAt", `${MS} NULL`),
      c("endsAt", `${MS} NULL`),
      c("nextRunAt", `${MS} NULL`),
      c("lastRunAt", `${MS} NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ]);
    await index("idx_automations_ws", "automations", ["workspaceId", "createdBy"]);

    await create("automation_runs", [
      ID,
      WS,
      c("automationId", "TEXT NOT NULL"),
      c("slotAt", `${MS} NOT NULL`),
      c("manual", "INTEGER NOT NULL DEFAULT 0"),
      c("status", "TEXT NOT NULL"),
      c("startedAt", `${MS} NULL`),
      c("finishedAt", `${MS} NULL`),
      c("sessionId", "TEXT NULL"),
      c("runId", "TEXT NULL"),
      c("summary", "TEXT NULL"),
      c("recipients", "TEXT NULL"),
      c("assetId", "TEXT NULL"),
      c("note", "TEXT NULL"),
      c("missed", "INTEGER NOT NULL DEFAULT 0"),
      c("cost", `${DOUBLE} NULL`),
      c("createdAt", `${MS} NOT NULL`),
    ]);
    await index("uq_automation_runs_slot", "automation_runs", ["automationId", "slotAt"], true);
    await index("idx_automation_runs_list", "automation_runs", ["workspaceId", "automationId", "slotAt"]);
    await index("idx_automation_runs_run", "automation_runs", ["workspaceId", "runId"]);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const t of [...AUTOMATION_TABLES].reverse()) await q.query(`DROP TABLE IF EXISTS "${t}"`);
  }
}
