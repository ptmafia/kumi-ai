import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect } from "./helpers/db.ts";

// sqlite 专属：本文件直接造旧版 sqlite 库文件、验证 sqlite 存量库的迁移/备份行为，
// pg/mysql 没有对应的存量形态，非 sqlite 方言下整文件跳过（test:pg / test:mysql）。
const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };

// review round 1, finding 2：initDb() 失败后不能污染进程。修复前，`initializing`
// 变量只在成功路径上被清空；一旦异步 IIFE 抛错，`initializing` 会一直指向那个
// 已经 reject 的 promise，后续任何一次 initDb() 调用都会命中
// `if (initializing) return initializing;`，永远重放同一个错误——即便起因已经
// 排除也没法重试；而且已经 initialize() 成功的 DataSource 连接也从未被销毁，
// 每次失败重试都会再泄漏一个连接。
//
// 这里用"VACUUM INTO 的临时目标路径被一个同名目录占住"来确定性触发失败：
// VACUUM INTO 写不进一个已经是目录的路径，必然报错，不依赖任何时序或外部状态。
// （2026-09-24 review round 2, finding 1 之后：VACUUM INTO 先写临时文件
// `<备份路径>.tmp`、成功了才 rename 到最终备份路径，所以要占住的是临时路径，
// 不是最终备份路径本身——占住最终路径现在已经不会再影响 VACUUM INTO 了。）
const dir = mkdtempSync(join(tmpdir(), "pi-studio-seq-retry-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

const bakPath = join(dir, "studio.sqlite.pre-seq.bak");
const tmpPath = `${bakPath}.tmp`;
mkdirSync(tmpPath, { recursive: true });

// 预先放一个空库文件（0 字节即合法的空 sqlite 库）：全新安装（库文件原本不存在）
// 不做迁移前备份（final review batch 2, Minor 4），本文件要验证的是"已有库、有待跑
// 迁移"时的备份行为，所以让库文件在 initDb() 之前就存在。
writeFileSync(join(dir, "studio.sqlite"), "");

const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");

test("initDb() 第一次因备份失败被拒绝后不会污染进程：移除起因后重试能成功", sqliteOnly, async () => {
  // 空库（文件已存在），baseline + seq 都待跑，会走到 VACUUM INTO 这一步——临时目标路径被
  // 占用，必然失败。
  await assert.rejects(() => initDb());

  // 关键验证：如果 `initializing` 没有被清空，这里会一直复现同一个错误。
  rmSync(tmpPath, { recursive: true, force: true });
  const ds = await initDb();
  assert.ok(ds.isInitialized);

  const rows: any[] = await getDataSource().query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='messages'",
  );
  assert.equal(rows.length, 1, "移除起因后重试应该真的把迁移跑完，而不是卡在旧错误上");
});

after(async () => {
  await closeDb();
});
