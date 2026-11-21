import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 企划的内容与候选（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5.4、§11；概念 2026-11-20-kikaku-concept.md §5）：
 *   - plans.draft（整份企划草稿 JSON）→ draftSha + draftSize，正文按工作空间 + sha256 进对象存储（大内容放对象存储）；
 *   - plan_versions 删掉：§5.4-5 不要「存为版本」，AI 采用与手改都是 module_revisions 里的自动修订，「回到某版」= 再写一笔；
 *   - plan_candidates：每份企划每一幕（messaging | outline | wireframe）最多一份「待采用候选」（AI 产出的提案，人采用后才成为定稿）。
 *     正文在对象存储（contentSha），baseKey = 生成时这一幕的定稿 + 输入的摘要（审阅期间定稿或输入变了 → 作废），hash = 候选正文的哈希（采用必须带它）。
 * 可重复执行：列已加就跳过、已有 sha 的行不再搬、旧列不在就不搬；表与索引查存在再建。只写 sqlite 与 pg。
 */
async function columnsOf(q: QueryRunner, table: string): Promise<string[]> {
  return q.connection.options.type === "postgres"
    ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
    : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
}

export class PlanContent1758000081500 implements MigrationInterface {
  name = "PlanContent1758000081500";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const pg = d === "postgres";
    const p = (i: number) => (pg ? `$${i}` : "?");
    const MS = pg ? "BIGINT" : "INTEGER";
    const exists = async (t: string) => (!pg ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t));
    // 1. plans.draft → 对象存储
    let cols = await columnsOf(q, "plans");
    if (!cols.includes("draftSha")) await q.query(`ALTER TABLE "plans" ADD COLUMN "draftSha" TEXT NOT NULL DEFAULT ''`);
    if (!cols.includes("draftSize")) await q.query(`ALTER TABLE "plans" ADD COLUMN "draftSize" INTEGER NOT NULL DEFAULT 0`);
    cols = await columnsOf(q, "plans");
    if (cols.includes("draft")) {
      const { putBlob, hasBlob } = await import("../../blobs/store.ts");
      const rows = (await q.query(`SELECT "id", "workspaceId", "draft" FROM "plans" WHERE "draftSha" = '' OR "draftSha" IS NULL`)) as { id: string; workspaceId: string; draft: string }[];
      for (const r of rows) {
        const ref = await putBlob(String(r.workspaceId), String(r.draft ?? "{}"));
        await q.query(`UPDATE "plans" SET "draftSha" = ${p(1)}, "draftSize" = ${p(2)} WHERE "id" = ${p(3)}`, [ref.sha, ref.size, r.id]);
      }
      // 核对：每行都有 sha 且内容真的在对象存储里，才删旧列
      for (const r of (await q.query(`SELECT "workspaceId", "draftSha" FROM "plans"`)) as { workspaceId: string; draftSha: string }[])
        if (!r.draftSha || !(await hasBlob(r.workspaceId, r.draftSha))) throw new Error(`迁移 PlanContent：企划草稿 ${r.workspaceId}/${r.draftSha} 不在对象存储里`);
      await q.query(`ALTER TABLE "plans" DROP COLUMN "draft"`);
    }
    // 2. 不再有「存为版本」
    await q.query(`DROP TABLE IF EXISTS "plan_versions"`);
    // 3. 待采用候选
    if (!(await exists("plan_candidates")))
      await q.query(
        `CREATE TABLE "plan_candidates"("planId" TEXT NOT NULL, "act" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "contentSha" TEXT NOT NULL, "contentSize" INTEGER NOT NULL DEFAULT 0, ` +
          `"baseRev" INTEGER NOT NULL, "baseKey" TEXT NOT NULL, "hash" TEXT NOT NULL, "inputDigest" TEXT NULL, "label" TEXT NOT NULL, "trigger" TEXT NOT NULL, "prompt" TEXT NULL, ` +
          `"sessionId" TEXT NULL, "createdBy" TEXT NOT NULL, "createdAt" ${MS} NOT NULL, PRIMARY KEY ("planId", "act"))`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_plan_candidates_ws ON "plan_candidates"("workspaceId")`);
  }

  /** 回退：草稿列加回来、按 sha 取回内容；候选表删掉；版本表重建为空表（对象存储里的内容不删） */
  public async down(q: QueryRunner): Promise<void> {
    const pg = q.connection.options.type === "postgres";
    const p = (i: number) => (pg ? `$${i}` : "?");
    const MS = pg ? "BIGINT" : "INTEGER";
    await q.query(`DROP INDEX IF EXISTS idx_plan_candidates_ws`);
    await q.query(`DROP TABLE IF EXISTS "plan_candidates"`);
    await q.query(
      `CREATE TABLE IF NOT EXISTS "plan_versions"("planId" TEXT NOT NULL, "version" INTEGER NOT NULL, "workspaceId" TEXT NOT NULL, "draft" TEXT NOT NULL, "note" TEXT NULL, "createdBy" TEXT NOT NULL, "createdAt" ${MS} NOT NULL, PRIMARY KEY ("planId", "version"))`,
    );
    const cols = await columnsOf(q, "plans");
    if (!cols.includes("draft")) {
      await q.query(`ALTER TABLE "plans" ADD COLUMN "draft" TEXT NOT NULL DEFAULT '{}'`);
      const { getBlobText } = await import("../../blobs/store.ts");
      for (const r of (await q.query(`SELECT "id", "workspaceId", "draftSha" FROM "plans"`)) as { id: string; workspaceId: string; draftSha: string }[])
        if (r.draftSha) await q.query(`UPDATE "plans" SET "draft" = ${p(1)} WHERE "id" = ${p(2)}`, [await getBlobText(r.workspaceId, r.draftSha), r.id]);
    }
    if (cols.includes("draftSha")) await q.query(`ALTER TABLE "plans" DROP COLUMN "draftSha"`);
    if (cols.includes("draftSize")) await q.query(`ALTER TABLE "plans" DROP COLUMN "draftSize"`);
  }
}
