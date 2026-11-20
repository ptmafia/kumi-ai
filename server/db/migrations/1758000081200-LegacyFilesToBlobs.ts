import type { MigrationInterface, QueryRunner } from "typeorm";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * 把 DATA_DIR 里的旧文件搬进对象存储（Task 3C 评审：会话附件与技能包文件不再读本机磁盘之后，已有数据要能接着用）：
 *   ① 技能：asset_skills.config.files 里缺 sha 的文件，从 DATA_DIR/skills/<工作空间>/<技能资产 id>/<路径> 读字节 putBlob，回填 sha；
 *   ② 附件：DATA_DIR/uploads/<工作空间>/<会话>/index.json 与 …/.pending/<用户>/index.json（首页附件）的每条记录导入 session_uploads，字节 putBlob。
 * 读不到的文件跳过并记日志（技能的那个文件之后读不到，附件不导入）；会话已经不在的附件不导入。
 * 幂等：已有 sha 的文件、已在表里的附件 id 不再处理，可重跑。旧目录不删（down 什么都不做：表里的登记与配置里的 sha 留着无害）。只写 sqlite 与 pg。
 */
const SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;
const UPLOAD_ID = /^up_[a-f0-9]{20}$/;

type Meta = { id: string; name?: string; sandboxName?: string; mimeType?: string; createdAt?: number; pending?: boolean };

export async function moveLegacyFiles(q: QueryRunner, dataDir = resolve(process.env.DATA_DIR || "./data")): Promise<{ skillFiles: number; uploads: number; skipped: number }> {
  const { putBlob } = await import("../../blobs/store.ts");
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const warn = (msg: string) => console.warn(`[migrate] ${msg}`);
  let skillFiles = 0;
  let uploads = 0;
  let skipped = 0;

  // ① 技能包文件
  const skills = (await q.query(
    `SELECT a."id" AS "assetId", a."workspaceId" AS "ws", s."id" AS "id", s."config" AS "config" FROM "assets" a JOIN "asset_skills" s ON s."id" = a."locatorId" WHERE a."kind" = 'skill'`,
  )) as { assetId: string; ws: string; id: string; config: unknown }[];
  for (const r of skills) {
    let cfg: { files?: { path: string; sha?: string }[] } & Record<string, unknown>;
    try {
      cfg = typeof r.config === "string" ? JSON.parse(r.config) : (r.config as typeof cfg);
    } catch {
      continue;
    }
    const files = Array.isArray(cfg?.files) ? cfg.files : [];
    let changed = false;
    for (const f of files) {
      if (f.sha || typeof f.path !== "string" || f.path.split("/").some((x) => x === ".." || x === "." || !x)) continue;
      const file = join(dataDir, "skills", r.ws, r.assetId, f.path);
      if (!existsSync(file)) {
        skipped++;
        warn(`技能文件读不到，跳过：${r.ws}/${r.assetId}/${f.path}`);
        continue;
      }
      f.sha = (await putBlob(r.ws, readFileSync(file))).sha;
      changed = true;
      skillFiles++;
    }
    if (changed) await q.query(`UPDATE "asset_skills" SET "config" = ${p(1)} WHERE "id" = ${p(2)}`, [JSON.stringify(cfg), r.id]);
  }

  // ② 会话附件与首页附件
  const root = join(dataDir, "uploads");
  const dirs = (d: string) => (existsSync(d) ? readdirSync(d).filter((x) => SEGMENT.test(x) && statSync(join(d, x)).isDirectory()) : []);
  const readIndex = (dir: string): Meta[] => {
    try {
      const v = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const importDir = async (ws: string, dir: string, sessionId: string | null, userId: string) => {
    for (const [i, m] of readIndex(dir).entries()) {
      if (!m || !UPLOAD_ID.test(String(m.id))) continue;
      if (((await q.query(`SELECT "id" FROM "session_uploads" WHERE "id" = ${p(1)}`, [m.id])) as unknown[]).length) continue;
      const file = join(dir, m.id);
      if (!existsSync(file)) {
        skipped++;
        warn(`附件文件读不到，跳过：${ws}/${sessionId ?? `.pending/${userId}`}/${m.id}`);
        continue;
      }
      const bytes = readFileSync(file);
      const { sha } = await putBlob(ws, bytes);
      await q.query(
        `INSERT INTO "session_uploads" ("id", "workspaceId", "sessionId", "userId", "name", "sandboxName", "mimeType", "size", "sha", "pending", "seq", "createdAt") VALUES (${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(p).join(", ")})`,
        [m.id, ws, sessionId, userId, String(m.name ?? "file"), String(m.sandboxName ?? m.name ?? "file"), String(m.mimeType || "application/octet-stream").slice(0, 200), bytes.length, sha, m.pending ? 1 : 0, i + 1, Number(m.createdAt) || Date.now()],
      );
      uploads++;
    }
  };
  for (const ws of dirs(root)) {
    for (const user of dirs(join(root, ws, ".pending"))) await importDir(ws, join(root, ws, ".pending", user), null, user);
    for (const sid of dirs(join(root, ws))) {
      const owner = (await q.query(`SELECT "createdBy" FROM "sessions" WHERE "id" = ${p(1)} AND "workspaceId" = ${p(2)}`, [sid, ws])) as { createdBy: string | null }[];
      if (!owner.length) continue; // 会话已经不在了：附件没人能读，不导入
      await importDir(ws, join(root, ws, sid), sid, owner[0]!.createdBy ?? "");
    }
  }
  return { skillFiles, uploads, skipped };
}

export class LegacyFilesToBlobs1758000081200 implements MigrationInterface {
  name = "LegacyFilesToBlobs1758000081200";

  public async up(q: QueryRunner): Promise<void> {
    const r = await moveLegacyFiles(q);
    if (r.skillFiles || r.uploads || r.skipped) console.log(`[migrate] 旧文件搬进对象存储：技能文件 ${r.skillFiles} 个、附件 ${r.uploads} 个，读不到跳过 ${r.skipped} 个`);
  }

  public async down(): Promise<void> {
    // 旧目录没删、表里的登记与配置里的 sha 留着无害：不用回退
  }
}
