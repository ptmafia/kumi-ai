import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 「能做应用」开关（AgentConfig.appCreator，2026-10-09）：之前内置技能 app-creator 与发布应用的工具由「沙箱工具」决定
 * （有沙箱 + 工作空间开了应用发布就带上），现在由 appCreator 决定。系统没上线、不做兼容，用一次迁移保持已有 Agent 的行为不变：
 *
 * 规则：Agent 的 sandboxTools = true、配置里还没有 appCreator 这个键、且它所在工作空间的 settings.publish.enabled = true
 * → appCreator = true。其余不动（没有这个键读取时按关）。
 * - 只看工作空间存的「应用发布」开关，不看平台 env（迁移时平台是否配好与运行时无关；运行时 builtinNamesFor 仍会检查平台与执行环境，
 *   多开了也不会多给能力）；
 * - 已经有 appCreator 键的（新编辑器存过的）不动，可重复执行；
 * - 只改当前配置（asset_agents.config），历史版本快照不改（与 RunLimitDefaults 一致）。
 */
export class AppCreatorSwitch1758000037000 implements MigrationInterface {
  name = "AppCreatorSwitch1758000037000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const P = (i: number) => (d === "postgres" ? `$${i}` : "?");
    const publishOn = new Set<string>();
    for (const w of (await q.query(`SELECT ${Q("id")}, ${Q("settings")} FROM ${Q("workspaces")}`)) as { id: string; settings: string | null }[]) {
      try {
        if (JSON.parse(w.settings || "{}")?.publish?.enabled === true) publishOn.add(w.id);
      } catch {
        /* 坏 JSON 当没开 */
      }
    }
    if (!publishOn.size) return;
    const rows = (await q.query(
      `SELECT ${Q("g")}.${Q("id")} AS ${Q("id")}, ${Q("g")}.${Q("config")} AS ${Q("config")}, ${Q("a")}.${Q("workspaceId")} AS ${Q("workspaceId")} FROM ${Q("asset_agents")} ${Q("g")} JOIN ${Q("assets")} ${Q("a")} ON ${Q("a")}.${Q("locatorId")} = ${Q("g")}.${Q("id")} AND ${Q("a")}.${Q("kind")} = 'agent'`,
    )) as { id: string; config: string; workspaceId: string }[];
    for (const row of rows) {
      if (!publishOn.has(row.workspaceId)) continue;
      let cfg: Record<string, unknown>;
      try {
        cfg = JSON.parse(row.config);
      } catch {
        continue;
      }
      if (!cfg || typeof cfg !== "object" || cfg.sandboxTools !== true || "appCreator" in cfg) continue;
      cfg.appCreator = true;
      await q.query(`UPDATE ${Q("asset_agents")} SET ${Q("config")} = ${P(1)} WHERE ${Q("id")} = ${P(2)}`, [JSON.stringify(cfg), row.id]);
    }
  }

  public async down(): Promise<void> {
    // 不回退：多出的 appCreator 键在旧代码里不起作用
  }
}
