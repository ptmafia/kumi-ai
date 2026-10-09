import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 运行限制的新默认值（2026-10-09 用户裁定：长任务多）：新建 Agent 默认最多 200 轮、运行时间 6 小时（21600 秒）。
 * 系统没上线、不做兼容：已有的 Agent 里还是旧默认值的改成新默认值，用户自己改过的不动。
 *
 * 怎么区分「旧默认值」与「用户改过」：配置里的值恰好等于旧默认值（maxTurns = 12、timeoutSeconds = 180）就当作默认值，
 * 两个字段各自判断；其他任何值都是用户设的，原样保留。代价：有人特意填了 12 或 180 也会被改成新默认值——
 * 旧编辑器里这两个数就是默认填好的，特意改成同一个数的情况可以忽略。没有这两个键的老配置读取时本来就走默认值（现在是新的）。
 * 只改当前配置（asset_agents.config），历史版本快照不改（回滚到旧版本时用的是当时的值）。可重复执行。
 */
export class RunLimitDefaults1758000034600 implements MigrationInterface {
  name = "RunLimitDefaults1758000034600";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const P = (i: number) => (d === "postgres" ? `$${i}` : "?");
    const rows = (await q.query(`SELECT ${Q("id")}, ${Q("config")} FROM ${Q("asset_agents")}`)) as { id: string; config: string }[];
    for (const row of rows) {
      let cfg: Record<string, unknown>;
      try {
        cfg = JSON.parse(row.config);
      } catch {
        continue;
      }
      if (!cfg || typeof cfg !== "object") continue;
      let changed = false;
      if (cfg.maxTurns === 12) {
        cfg.maxTurns = 200;
        changed = true;
      }
      if (cfg.timeoutSeconds === 180) {
        cfg.timeoutSeconds = 21_600;
        changed = true;
      }
      if (changed) await q.query(`UPDATE ${Q("asset_agents")} SET ${Q("config")} = ${P(1)} WHERE ${Q("id")} = ${P(2)}`, [JSON.stringify(cfg), row.id]);
    }
  }

  public async down(): Promise<void> {
    // 不回退：改过的行分不出原来是不是默认值
  }
}
