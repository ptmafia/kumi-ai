import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect } from "./helpers/db.ts";

// sqlite 专属：迁移前备份只对 sqlite 单文件库有意义。
const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };

// final review batch 2, Minor 4：全新安装（本次启动前库文件还不存在）没有任何
// 可丢的数据，不该留一份空库的 .pre-seq.bak——否则用户会以为那是一份可用的备份。
const dir = mkdtempSync(join(tmpdir(), "pi-studio-seq-fresh-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

const { initDb, closeDb } = await import("../server/db/data-source.ts");
after(async () => { await closeDb(); });

test("全新安装跑完迁移，但不生成迁移前备份", sqliteOnly, async () => {
  assert.equal(existsSync(join(dir, "studio.sqlite")), false, "前置：库文件本不存在");
  await initDb();
  assert.equal(existsSync(join(dir, "studio.sqlite")), true);
  assert.equal(existsSync(join(dir, "studio.sqlite.pre-seq.bak")), false);
  assert.equal(existsSync(join(dir, "studio.sqlite.pre-seq.bak.tmp")), false);
});
