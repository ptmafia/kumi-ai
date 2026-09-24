import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// review round 1, finding 2：initDb() 失败后不能污染进程。修复前，`initializing`
// 变量只在成功路径上被清空；一旦异步 IIFE 抛错，`initializing` 会一直指向那个
// 已经 reject 的 promise，后续任何一次 initDb() 调用都会命中
// `if (initializing) return initializing;`，永远重放同一个错误——即便起因已经
// 排除也没法重试；而且已经 initialize() 成功的 DataSource 连接也从未被销毁，
// 每次失败重试都会再泄漏一个连接。
//
// 这里用"备份路径被一个同名目录占住"来确定性触发失败：VACUUM INTO 写不进一个
// 已经是目录的路径，必然报错，不依赖任何时序或外部状态。
const dir = mkdtempSync(join(tmpdir(), "pi-studio-seq-retry-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

const bakPath = join(dir, "studio.sqlite.pre-seq.bak");
mkdirSync(bakPath, { recursive: true });

const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");

test("initDb() 第一次因备份失败被拒绝后不会污染进程：移除起因后重试能成功", async () => {
  // 全新库，baseline + seq 都待跑，会走到 VACUUM INTO 这一步——目标路径被占用，
  // 必然失败。
  await assert.rejects(() => initDb());

  // 关键验证：如果 `initializing` 没有被清空，这里会一直复现同一个错误。
  rmSync(bakPath, { recursive: true, force: true });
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
