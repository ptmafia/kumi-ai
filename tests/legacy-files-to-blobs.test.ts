/**
 * 迁移 1758000081200-LegacyFilesToBlobs：DATA_DIR 里的旧技能包文件、旧会话附件 / 首页附件搬进对象存储（sqlite 与 pg）。
 * 缺 sha 的技能文件回填 sha、skillFile 读得到；index.json 里的附件导入 session_uploads、readUpload / listHomeUploads 读得到；
 * 读不到的文件跳过、会话已不在的不导入；重跑不重复。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("legacy-files-to-blobs");
after(teardownTestDb);
const { ctx, workspaceId: ws } = await seedWorkspace({ workspaceId: "ws_legacy", userId: "u_legacy" });
const { dataDir, addResource } = await import("../server/store.ts");
const { skillFile } = await import("../server/skills.ts");
const { readUpload, listUploads, listHomeUploads } = await import("../server/engine/uploads.ts");
const { moveLegacyFiles } = await import("../server/db/migrations/1758000081200-LegacyFilesToBlobs.ts");
const { getDataSource, repo } = await import("../server/db/data-source.ts");
const { SessionUploads, Sessions } = await import("../server/db/entities.ts");

const run = async () => {
  const qr = getDataSource().createQueryRunner();
  try {
    return await moveLegacyFiles(qr, dataDir);
  } finally {
    await qr.release();
  }
};

test("old skill files and uploads move into the blob store (idempotent)", async () => {
  // 旧技能：配置里的文件没有 sha，内容在 DATA_DIR/skills/<ws>/<资产 id>/
  const skill = await addResource(ctx, "skill", "old-skill", {
    description: "旧技能",
    body: "旧技能正文",
    frontmatter: { name: "old-skill", description: "旧技能" },
    files: [
      { path: "SKILL.md", size: 10, type: "text/markdown" },
      { path: "references/a.md", size: 4, type: "text/markdown" },
      { path: "references/missing.md", size: 4, type: "text/markdown" },
    ],
    version: "1.0",
    digest: "x",
  } as never);
  const sdir = join(dataDir, "skills", ws, skill.id);
  mkdirSync(join(sdir, "references"), { recursive: true });
  writeFileSync(join(sdir, "SKILL.md"), "旧技能的 SKILL 正文");
  writeFileSync(join(sdir, "references", "a.md"), "参考 A");
  await assert.rejects(skillFile(ctx, skill.id, "SKILL.md"), (e: any) => e.status === 404, "搬之前读不到");

  // 旧附件：一个会话的、一个首页的、一个会话已不在的；会话里有一条文件丢了
  const now = Date.now();
  await repo(Sessions).insert({ id: "sess_legacy", workspaceId: ws, agentId: "agent_x", name: "旧会话", archived: false, activeRun: null, createdAt: now, updatedAt: now, storagePath: null, activeBranch: null, lastPreview: null, needsResume: false, migratedAt: null, appRef: null, appUserId: null, kind: "chat", createdBy: "u_legacy", approvalMode: null, lastFinishedAt: null } as never);
  const up = (n: string) => "up_" + n.repeat(20).slice(0, 20);
  const sess = join(dataDir, "uploads", ws, "sess_legacy");
  mkdirSync(sess, { recursive: true });
  writeFileSync(join(sess, up("a")), "会话附件内容");
  writeFileSync(
    join(sess, "index.json"),
    JSON.stringify([
      { id: up("a"), name: "a.txt", sandboxName: "a.txt", mimeType: "text/plain", size: 18, createdAt: now - 1000 },
      { id: up("b"), name: "lost.txt", sandboxName: "lost.txt", mimeType: "text/plain", size: 3, createdAt: now - 500 },
    ]),
  );
  const home = join(dataDir, "uploads", ws, ".pending", "u_legacy");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, up("c")), "首页附件");
  writeFileSync(join(home, "index.json"), JSON.stringify([{ id: up("c"), name: "h.txt", sandboxName: "h.txt", mimeType: "text/plain", size: 12, createdAt: now, pending: true }]));
  const gone = join(dataDir, "uploads", ws, "sess_gone");
  mkdirSync(gone, { recursive: true });
  writeFileSync(join(gone, up("d")), "x");
  writeFileSync(join(gone, "index.json"), JSON.stringify([{ id: up("d"), name: "d.txt", createdAt: now }]));

  const r1 = await run();
  assert.deepEqual(r1, { skillFiles: 2, uploads: 2, skipped: 2 });
  assert.equal((await skillFile(ctx, skill.id, "SKILL.md")).bytes.toString("utf8"), "旧技能的 SKILL 正文");
  assert.equal((await skillFile(ctx, skill.id, "references/a.md")).bytes.toString("utf8"), "参考 A");
  await assert.rejects(skillFile(ctx, skill.id, "references/missing.md"), (e: any) => e.status === 404, "读不到的文件跳过");
  const sessionCtx = { ...ctx, userId: "u_legacy" };
  assert.deepEqual((await listUploads(sessionCtx, "sess_legacy")).map((u) => u.id), [up("a")]);
  assert.equal((await readUpload(sessionCtx, "sess_legacy", up("a"))).bytes.toString("utf8"), "会话附件内容");
  assert.deepEqual((await listHomeUploads(sessionCtx)).map((u) => [u.id, u.pending]), [[up("c"), true]]);
  assert.equal(await repo(SessionUploads).countBy({ id: up("d") }), 0, "会话已不在的不导入");

  // 重跑：不重复
  const r2 = await run();
  assert.deepEqual(r2, { skillFiles: 0, uploads: 0, skipped: 2 });
  assert.equal(await repo(SessionUploads).countBy({ workspaceId: ws }), 2);
});
