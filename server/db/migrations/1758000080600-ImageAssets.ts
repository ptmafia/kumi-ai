import type { MigrationInterface, QueryRunner } from "typeorm";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 图片 = file 资产（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3、§10-2）：
 *   - asset_files.image：图片资产的附加属性 JSON（宽高、替代文字、标签、来源；shared/images.ts ImageMeta），不是图片为空；
 *   - module_media.seenAt：引用在源里最后一次出现的时间（按源重算引用时删除的余地按它算）；
 *   - 旧的页面媒体库（module_media 里 fileAssetId 为空的行）转成图片资产：归引用它的资产的所有者、私有、来源 migrated；
 *     同一所有者同一份字节只建一个资产；字节不动（内容寻址，已经在了），记上所有者为持有人；回填 fileAssetId；
 *   - 草稿、各版本（源与成品）、修订快照里的旧地址 /api/landing-pages/<页面>/media/<sha>.<ext> 改写成 /api/files/<图片资产>/<sha>.<ext>。
 *     只改写这份页面自己的旧地址（别的页面的媒体地址原本就读不到，保持原样，页面检查报找不到）。
 * 可重复执行（加列前查列；只处理 fileAssetId 为空的行）。只写 sqlite 与 pg。
 */
export class ImageAssets1758000080600 implements MigrationInterface {
  name = "ImageAssets1758000080600";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const pg = d === "postgres";
    const cols = pg ? ((await q.getTable("asset_files"))?.columns.map((c) => c.name) ?? []) : ((await q.query(`PRAGMA table_info("asset_files")`)) as { name: string }[]).map((c) => c.name);
    if (!cols.includes("image")) await q.query(`ALTER TABLE "asset_files" ADD COLUMN "image" TEXT NULL`);
    const mm = pg ? ((await q.getTable("module_media"))?.columns.map((c) => c.name) ?? []) : ((await q.query(`PRAGMA table_info("module_media")`)) as { name: string }[]).map((c) => c.name);
    if (!mm.includes("seenAt")) await q.query(`ALTER TABLE "module_media" ADD COLUMN "seenAt" ${pg ? "BIGINT" : "INTEGER"} NULL`);
    await migrateLegacyMedia(q);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "module_media" DROP COLUMN "seenAt"`);
    await q.query(`ALTER TABLE "asset_files" DROP COLUMN "image"`);
  }
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Legacy = { id: string; workspaceId: string; ownerAssetId: string; sha256: string; mime: string; bytes: number; ownerId: string | null };

/** 旧 module_media 行 → 图片资产，并改写地址（见文件头）。导出给测试 */
export async function migrateLegacyMedia(q: QueryRunner): Promise<number> {
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const ps = (n: number) => Array.from({ length: n }, (_, i) => p(i + 1)).join(", ");
  const rows = (await q.query(
    `SELECT m."id" AS "id", m."workspaceId" AS "workspaceId", m."ownerAssetId" AS "ownerAssetId", m."sha256" AS "sha256", m."mime" AS "mime", m."bytes" AS "bytes", a."ownerId" AS "ownerId"
     FROM "module_media" m LEFT JOIN "assets" a ON a."id" = m."ownerAssetId" AND a."workspaceId" = m."workspaceId"
     WHERE m."fileAssetId" IS NULL ORDER BY m."createdAt" ASC`,
  )) as Legacy[];
  if (!rows.length) return 0;
  const { dataDir } = await import("../../store.ts");
  const { imageSize } = await import("../../../shared/images.ts");
  const made = new Map<string, string>(); // workspace / 所有者 / sha → 图片资产
  const urlMap = new Map<string, Map<string, string>>(); // 页面 → (sha.ext → 图片资产)
  const t = Date.now();
  let count = 0;
  for (const r of rows) {
    // 引用它的资产已经没了（孤儿行）：不建资产，留给保留期回收
    if (!r.ownerId || !EXT[r.mime]) continue;
    const ext = EXT[r.mime]!;
    const key = `${r.workspaceId}\n${r.ownerId}\n${r.sha256}`;
    let assetId = made.get(key);
    if (!assetId) {
      const existing = (await q.query(
        `SELECT a."id" AS "id" FROM "assets" a JOIN "asset_files" f ON f."id" = a."locatorId"
         WHERE a."workspaceId" = ${p(1)} AND a."ownerId" = ${p(2)} AND a."kind" = 'file' AND a."deletedAt" IS NULL AND f."sha" = ${p(3)} AND f."mimeType" = ${p(4)} LIMIT 1`,
        [r.workspaceId, r.ownerId, r.sha256, r.mime],
      )) as { id: string }[];
      assetId = existing[0]?.id;
      if (!assetId) {
        assetId = `artifact_${randomUUID().replaceAll("-", "")}`;
        const loc = `filed_${randomUUID().replaceAll("-", "")}`;
        const head = await readFile(join(dataDir, "artifacts", r.workspaceId, r.sha256)).catch(() => null);
        const size = head ? imageSize(new Uint8Array(head)) : null;
        const image = { width: size?.width ?? 0, height: size?.height ?? 0, alt: "", tags: [] as string[], origin: "migrated" };
        const fileName = `image-${r.sha256.slice(0, 8)}.${ext}`;
        const bytes = Number(r.bytes) || 0;
        const summary = { format: "file", fileName, mimeType: r.mime, size: bytes, agentId: "", sessionId: "", entryCount: 0, ...image };
        await q.query(`INSERT INTO "asset_files"("id", "fileName", "mimeType", "size", "sha", "entries", "agentId", "sessionId", "image") VALUES (${ps(9)})`, [loc, fileName, r.mime, bytes, r.sha256, null, "", "", JSON.stringify(image)]);
        await q.query(
          `INSERT INTO "assets"("id", "workspaceId", "kind", "locatorId", "parentId", "name", "description", "ownerId", "visibility", "summary", "size", "hasSecret", "version", "createdBy", "updatedBy", "createdAt", "updatedAt", "deletedAt")
           VALUES (${p(1)}, ${p(2)}, 'file', ${p(3)}, NULL, ${p(4)}, '', ${p(5)}, 'private', ${p(6)}, ${p(7)}, ${pg ? "false" : "0"}, 0, ${p(8)}, ${p(9)}, ${p(10)}, ${p(11)}, NULL)`,
          [assetId, r.workspaceId, loc, fileName, r.ownerId, JSON.stringify(summary), bytes, r.ownerId, r.ownerId, t, t],
        );
        await q.query(`INSERT INTO "asset_paths"("ancestorId", "assetId", "depth") VALUES (${p(1)}, ${p(2)}, 0)`, [assetId, assetId]);
        // 所有者成为这份字节的持有人（读文件时按资产作者查持有人，server/assets/blobs.ts）
        await q.query(`INSERT INTO "blob_holders"("workspaceId", "sha", "userId", "createdAt") VALUES (${ps(4)}) ON CONFLICT DO NOTHING`, [r.workspaceId, r.sha256, r.ownerId, t]);
        count++;
      }
      made.set(key, assetId);
    }
    await q.query(`UPDATE "module_media" SET "fileAssetId" = ${p(1)} WHERE "id" = ${p(2)}`, [assetId, r.id]);
    const m = urlMap.get(r.ownerAssetId) ?? new Map<string, string>();
    m.set(`${r.sha256}.${ext}`, assetId);
    urlMap.set(r.ownerAssetId, m);
  }
  for (const [pageId, files] of urlMap) {
    // 旧地址（可带协议与主机前缀）→ 图片资产地址；没登记的文件保持原样（页面检查会报找不到）
    const re = new RegExp(`(?:https?://[^\\s"'()<>]*?)?/api/landing-pages/${escapeRe(encodeURIComponent(pageId))}/media/([a-f0-9]{64}\\.(?:png|jpg|gif|webp|avif))`, "g");
    const rewrite = (s: string | null) => (s ? s.replace(re, (all, file: string) => (files.has(file) ? `/api/files/${files.get(file)}/${file}` : all)) : s);
    for (const row of (await q.query(`SELECT "id", "draft" FROM "landing_pages" WHERE "id" = ${p(1)}`, [pageId])) as { id: string; draft: string }[]) {
      const next = rewrite(row.draft);
      if (next !== row.draft) await q.query(`UPDATE "landing_pages" SET "draft" = ${p(1)} WHERE "id" = ${p(2)}`, [next, row.id]);
    }
    for (const v of (await q.query(`SELECT "version", "source", "compiled" FROM "landing_page_versions" WHERE "pageId" = ${p(1)}`, [pageId])) as { version: number; source: string; compiled: string | null }[]) {
      const source = rewrite(v.source);
      const compiled = rewrite(v.compiled);
      if (source !== v.source || compiled !== v.compiled) await q.query(`UPDATE "landing_page_versions" SET "source" = ${p(1)}, "compiled" = ${p(2)} WHERE "pageId" = ${p(3)} AND "version" = ${p(4)}`, [source, compiled, pageId, v.version]);
    }
    for (const r of (await q.query(`SELECT "rev", "snapshot" FROM "module_revisions" WHERE "assetId" = ${p(1)}`, [pageId])) as { rev: number; snapshot: string }[]) {
      const next = rewrite(r.snapshot);
      if (next !== r.snapshot) await q.query(`UPDATE "module_revisions" SET "snapshot" = ${p(1)} WHERE "assetId" = ${p(2)} AND "rev" = ${p(3)}`, [next, pageId, r.rev]);
    }
  }
  return count;
}
