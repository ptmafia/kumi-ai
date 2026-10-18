import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Kumi 思考等级「自动」（计划 WP21，docs/product-review/stability-lang-wp21/report.md）：workspaces.settings 里
 * assistant.permissions.limits.reasoningLevel 为 off 的改成 auto。WP21 之前没有「自动」，off 是默认值——设置页保存时整组运行上限一起写进去，
 * 并不是用户选的；要一直不思考的，在「工作空间设置 → Kumi 助手 → 运行上限」重新选「关闭」。其余档位与其余设置原样保留。
 * 写法同 1758000052000-SandboxPlatformOnly：逐行解析 JSON、改、写回（两种数据库同一写法）；可重复执行。down 把 auto 改回 off。
 */
async function rewrite(q: QueryRunner, from: string, to: string): Promise<void> {
  const Q = (name: string) => `"${name}"`;
  const P = q.connection.options.type === "postgres" ? (i: number) => `$${i}` : () => "?";
  const rows = (await q.query(`SELECT ${Q("id")}, ${Q("settings")} FROM ${Q("workspaces")}`)) as { id: string; settings: string | null }[];
  for (const r of rows) {
    let s: { assistant?: { permissions?: { limits?: { reasoningLevel?: unknown } } } };
    try {
      s = JSON.parse(r.settings || "{}");
    } catch {
      continue;
    }
    const limits = s?.assistant?.permissions?.limits;
    if (!limits || typeof limits !== "object" || limits.reasoningLevel !== from) continue;
    limits.reasoningLevel = to;
    await q.query(`UPDATE ${Q("workspaces")} SET ${Q("settings")} = ${P(1)} WHERE ${Q("id")} = ${P(2)}`, [JSON.stringify(s), r.id]);
  }
}

export class ReasoningAuto1758000075100 implements MigrationInterface {
  name = "ReasoningAuto1758000075100";

  public async up(q: QueryRunner): Promise<void> {
    await rewrite(q, "off", "auto");
  }

  public async down(q: QueryRunner): Promise<void> {
    await rewrite(q, "auto", "off");
  }
}
