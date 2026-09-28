import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { testDialect } from "./helpers/db.ts";

// sqlite 专属：迁移前备份只对 sqlite 单文件库有意义。
const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };

// 迁移前备份按"待跑迁移"命名，后来的迁移不能覆盖前一次迁移留下的快照：
// 已经跑过 MessageAuditSeq 的库，升级时只剩 InterruptedEffects 待跑——
// pre-seq.bak 必须原封不动，另起一份 pre-1758000002000-InterruptedEffects.bak。
const dir = mkdtempSync(join(tmpdir(), "pi-studio-bak-per-migration-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;
const dbPath = join(dir, "studio.sqlite");
// 库文件预先存在（全新安装不备份），第一次启动会跑全部迁移并留下 pre-seq.bak。
writeFileSync(dbPath, "");

const { initDb, closeDb } = await import("../server/db/data-source.ts");
after(async () => {
  await closeDb();
});

test("只剩后续迁移待跑时，pre-seq.bak 字节不变，新迁移另起一份备份", sqliteOnly, async () => {
  await initDb();
  await closeDb();
  const seqBak = join(dir, "studio.sqlite.pre-seq.bak");
  assert.ok(existsSync(seqBak), "搭场景：第一次启动应留下 pre-seq.bak");
  // 比哈希而不是比 Buffer：失败时 deepEqual 给整份库文件算 diff 要一分多钟。
  const digest = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
  const seqDigest = digest(seqBak);
  const seqMtime = statSync(seqBak).mtimeMs;

  // 把库退回"跑过 MessageAuditSeq、还没跑 InterruptedEffects"的状态
  const raw = new Database(dbPath);
  raw.exec("DROP TABLE interrupted_effects");
  raw.prepare("DELETE FROM migrations WHERE name = ?").run("InterruptedEffects1758000002000");
  raw.close();

  await initDb();
  await closeDb();

  assert.equal(digest(seqBak), seqDigest, "pre-seq.bak 不得被后来的迁移覆盖（字节必须不变）");
  assert.equal(statSync(seqBak).mtimeMs, seqMtime);
  const newBak = join(dir, "studio.sqlite.pre-1758000002000-InterruptedEffects.bak");
  assert.ok(existsSync(newBak), "待跑 InterruptedEffects 时应另起一份备份");
  assert.equal(statSync(newBak).mode & 0o777, 0o600, "备份权限应为 0600");
  // 新备份是迁移前的快照：里面还没有 interrupted_effects 表
  const snap = new Database(newBak, { readonly: true });
  const has = snap
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='interrupted_effects'")
    .all();
  snap.close();
  assert.equal(has.length, 0);
  assert.equal(existsSync(newBak + ".tmp"), false);
});
