import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { testDialect } from "./helpers/db.ts";

// sqlite 专属：本文件直接造旧版 sqlite 库文件、验证 sqlite 存量库的迁移/备份行为，
// pg/mysql 没有对应的存量形态，非 sqlite 方言下整文件跳过（test:pg / test:mysql）。
const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };

// review round 2, finding 1：备份轮换必须是原子的。修复前是"存在就先删掉旧备份，
// 再 VACUUM INTO 写目标路径"——如果 VACUUM INTO 失败、或者进程在删除之后、写完
// 之前被杀掉，那一刻就没有任何有效备份，而这恰好是正准备做一次破坏性重建
// （建新表 → DROP 旧表 → RENAME）的时候。修复后：VACUUM INTO 先写到同目录下的
// 临时文件 `<备份路径>.tmp`，只有整个 VACUUM INTO 成功了才 renameSync 原地替换
// 旧备份（同一文件系统内的 rename 是原子操作）；失败时旧备份必须原封不动，
// 临时文件也要被清理掉。
const dir = mkdtempSync(join(tmpdir(), "pi-studio-seq-atomic-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

// 造一个已经有 messages 表的旧库（哪怕结构很简），而不是完全空的新库：VACUUM
// INTO 是在 runMigrations() 之前拍的快照，一个真正全新、一张表都没有的库拍出来
// 的快照本来就不会有 messages 表——那不是这个测试要验证的东西（这个测试要验证
// 的是"备份轮换本身是不是原子的"，不是"备份里有没有 messages"）。用一个已有
// messages 表的库，才能在成功路径上断言"备份快照里确实有 messages 表"。
const seed = new Database(join(dir, "studio.sqlite"));
seed.exec(`
  CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,createdAt INTEGER NOT NULL,settings TEXT NOT NULL DEFAULT '{}',secret TEXT);
  CREATE TABLE sessions(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,agentId TEXT NOT NULL,name TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,activeRun TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
  CREATE TABLE messages(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,sessionId TEXT NOT NULL,runId TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,data TEXT NOT NULL,createdAt INTEGER NOT NULL);
  INSERT INTO workspaces(id,name,createdAt) VALUES('ws1','W',1700000000000);
  INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES('s1','ws1','a1','S',1700000000000,1700000000000);
  INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES('m1','ws1','s1','r1','user','hi','{}',1700000000000);
`);
seed.close();

const bakPath = join(dir, "studio.sqlite.pre-seq.bak");
// 与 data-source.ts 里 `const tmp = \`${bak}.tmp\`;` 的生成规则保持一致——
// 临时路径是确定性的（不带 pid/时间戳），这样测试才能在调用 initDb() 之前
// 精确占住这个路径，制造出确定性的失败，不用碰运气或者依赖注入点。
const tmpPath = `${bakPath}.tmp`;

// 预先放一份"旧备份"：内容是已知的占位字节（不是一份真实的 sqlite 文件），
// 这样才能在失败路径上断言"一个字节都没有被动过"，而不是只看文件还在不在。
const oldBackupBytes = Buffer.from("这是一份已经存在的旧备份，失败时不应该被动过一个字节");
writeFileSync(bakPath, oldBackupBytes);

// 占住临时路径（用一个目录）：VACUUM INTO 写不进一个已经是目录的路径，
// 必然报错，不依赖任何时序。
mkdirSync(tmpPath, { recursive: true });

const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");

test("VACUUM INTO 失败时旧备份原封不动（原子轮换）", sqliteOnly, async () => {
  await assert.rejects(() => initDb());

  const stillThere = readFileSync(bakPath);
  assert.ok(
    stillThere.equals(oldBackupBytes),
    "VACUUM INTO 失败时旧备份必须原封不动，一个字节都不能变",
  );
});

test("移除阻塞后重试成功：旧备份被原子替换成新快照", sqliteOnly, async () => {
  // 我们自己占位用的目录，不是 VACUUM INTO 写坏的半成品，测试夹具自己清理。
  rmSync(tmpPath, { recursive: true, force: true });

  const ds = await initDb();
  assert.ok(ds.isInitialized);

  const newBytes = readFileSync(bakPath);
  assert.ok(
    !newBytes.equals(oldBackupBytes),
    "成功之后旧的占位备份应该被换成真实的 VACUUM INTO 快照",
  );

  // 新快照应该是一份能正常打开的 sqlite 文件（VACUUM INTO 的产物），不是垃圾字节。
  const b = new Database(bakPath, { readonly: true });
  const tables: any[] = b
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all();
  b.close();
  assert.ok(tables.some((t) => t.name === "messages"), "备份应该是一份含 messages 表的有效 sqlite 快照");

  assert.ok(!existsSync(tmpPath), "成功之后临时文件应该已经被 rename 掉，不留残留");

  const rows: any[] = await getDataSource().query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='messages'",
  );
  assert.equal(rows.length, 1, "移除起因后重试应该真的把迁移跑完");
});

after(async () => {
  await closeDb();
});
