import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { testDialect } from "./helpers/db.ts";

// sqlite 专属：本文件直接造旧版 sqlite 库文件、验证 sqlite 存量库的迁移/备份行为，
// pg/mysql 没有对应的存量形态，非 sqlite 方言下整文件跳过（test:pg / test:mysql）。
const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };

// review round 1, finding 1：原来的 wal_checkpoint(TRUNCATE) 在每次启动时都会跑，
// 且会被别的连接持有的只读事务卡住/拒绝启动（reviewer 实测复现）。Ruling X 把它
// 换成"只有存在待跑迁移时才 VACUUM INTO"；这个测试证明第二次启动（迁移都已经跑
// 完、没有待跑迁移）不会再碰备份文件，也不会被另一个连接的只读事务卡住。
const dir = mkdtempSync(join(tmpdir(), "pi-studio-seq-idle-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

// 预先放一个空库文件（0 字节即合法的空 sqlite 库）：全新安装（库文件原本不存在）
// 不做迁移前备份（final review batch 2, Minor 4），本文件要验证的是"已有库、有待跑
// 迁移"时的备份行为，所以让库文件在 initDb() 之前就存在。
writeFileSync(join(dir, "studio.sqlite"), "");

const { initDb, closeDb } = await import("../server/db/data-source.ts");

test("第二次启动时若无待跑迁移，不做备份，也不会被其他连接的只读事务卡住", sqliteOnly, async () => {
  // 第一次：空库（文件已存在），baseline + seq 都要跑，会做一次 VACUUM INTO 备份。
  await initDb();
  await closeDb();

  const bakPath = join(dir, "studio.sqlite.pre-seq.bak");
  const before = statSync(bakPath);
  const beforeBytes = readFileSync(bakPath);

  // 模拟另一个连接持有只读事务未提交——旧的 wal_checkpoint(TRUNCATE) 方案会被
  // 这种情形卡住（因为 TRUNCATE 需要没有其他连接持有旧快照）。换成"没有待跑
  // 迁移就完全跳过"之后，这里不应该再受影响。
  const reader = new Database(join(dir, "studio.sqlite"));
  reader.pragma("journal_mode = WAL");
  reader.exec("BEGIN");
  reader.prepare("SELECT COUNT(*) AS c FROM sqlite_master").get();

  const ds = await initDb(); // 第二次：没有待跑迁移，不应该卡住、也不应该报错
  assert.ok(ds.isInitialized);

  reader.exec("COMMIT");
  reader.close();

  const afterStat = statSync(bakPath);
  const afterBytes = readFileSync(bakPath);
  assert.equal(afterStat.mtimeMs, before.mtimeMs, "没有待跑迁移时不应该重新生成备份");
  assert.deepEqual(afterBytes, beforeBytes, "备份内容不应该被覆盖");
});

after(async () => {
  await closeDb();
});
