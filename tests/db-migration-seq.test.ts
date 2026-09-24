import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { testDialect } from "./helpers/db.ts";

// sqlite 专属：本文件直接造旧版 sqlite 库文件、验证 sqlite 存量库的迁移/备份行为，
// pg/mysql 没有对应的存量形态，非 sqlite 方言下整文件跳过（test:pg / test:mysql）。
const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };

const dir = mkdtempSync(join(tmpdir(), "pi-studio-seq-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

// 造旧结构的库：DDL 照抄 store.ts 旧版（messages 带两个级联外键、TEXT 主键、无 seq，
// 顺序权威是 rowid；sessions / actions 早于 addColumn 那 7 列）。
// 三条 createdAt 完全相同——这正是只能靠 rowid 分辨顺序的情形。
// 先插父行（2026-09-24 预检修正，Ruling N）：迁移后外键是开着的，第 4 条用例要用。
//
// 用 better-sqlite3 而不是 node:sqlite 造这个库、且下面 walWriter 也用
// better-sqlite3（2026-09-24 review round 1, finding 3）：initDb() 里
// VACUUM INTO 走的是 TypeORM 的 better-sqlite3 驱动，写入 WAL 的连接如果换
// 成 node:sqlite 内置的另一份 libsqlite3，两个连接虽然操作同一个文件，但
// 底层库不是同一份编译产物，WAL/共享内存索引的实现细节没有保证完全一致；
// 统一用 better-sqlite3，测试里的读写路径与生产代码路径共用同一份库，排除
// 这个变量。
const legacy = new Database(join(dir, "studio.sqlite"));
legacy.exec(`
  PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
  CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,createdAt INTEGER NOT NULL,settings TEXT NOT NULL DEFAULT '{}',secret TEXT);
  CREATE TABLE sessions(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,agentId TEXT NOT NULL,name TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,activeRun TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
  CREATE TABLE runs(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,status TEXT NOT NULL,mode TEXT NOT NULL,snapshot TEXT NOT NULL,inputTokens INTEGER NOT NULL DEFAULT 0,outputTokens INTEGER NOT NULL DEFAULT 0,turns INTEGER NOT NULL DEFAULT 0,toolCalls INTEGER NOT NULL DEFAULT 0,error TEXT,createdAt INTEGER NOT NULL,finishedAt INTEGER);
  CREATE TABLE actions(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,toolCallId TEXT NOT NULL,name TEXT NOT NULL,args TEXT NOT NULL,status TEXT NOT NULL,result TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
  CREATE TABLE messages(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,runId TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,data TEXT NOT NULL,createdAt INTEGER NOT NULL);
  INSERT INTO workspaces(id,name,createdAt) VALUES('ws1','W',1700000000000);
  INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES('s1','ws1','a1','S',1700000000000,1700000000000);
`);
const ins = legacy.prepare(
  "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES(?,?,?,?,?,?,?,?)",
);
for (const [i, id] of ["m_first", "m_second", "m_third"].entries())
  ins.run(id, "ws1", "s1", "r1", "user", `第${i + 1}条`, "{}", 1700000000000);
// 故意不 checkpoint 就关闭之外再留一笔在 WAL 里：用第二个连接写入且不关闭，
// 模拟真实库旁边挂着活 -wal 的情形——VACUUM INTO 出来的备份必须包含这一行
const walWriter = new Database(join(dir, "studio.sqlite"));
walWriter.exec("PRAGMA wal_autocheckpoint=0");
walWriter.prepare(
  "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES(?,?,?,?,?,?,?,?)",
).run("m_wal", "ws1", "s1", "r1", "user", "WAL里的", "{}", 1700000000000);
legacy.close();

const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
await initDb();
walWriter.close();
after(async () => { await closeDb(); });

test("seq 继承原 rowid，同毫秒的历史顺序完全保留", sqliteOnly, async () => {
  const rows: any[] = await getDataSource().query(
    "SELECT id, seq FROM messages ORDER BY seq",
  );
  assert.deepEqual(rows.map((r) => r.id), ["m_first", "m_second", "m_third", "m_wal"]);
  assert.deepEqual(rows.map((r) => Number(r.seq)), [1, 2, 3, 4]);
});

test("正文一字未改", sqliteOnly, async () => {
  const rows: any[] = await getDataSource().query(
    "SELECT content FROM messages ORDER BY seq",
  );
  assert.deepEqual(rows.map((r) => r.content), ["第1条", "第2条", "第3条", "WAL里的"]);
});

test("迁移前自动留了备份（VACUUM INTO），且包含 WAL 里已提交的行", sqliteOnly, () => {
  const bak = join(dir, "studio.sqlite.pre-seq.bak");
  assert.ok(existsSync(bak), "必须有迁移前备份");
  // （2026-09-24 Ruling X）initDb() 用 VACUUM INTO 代替 wal_checkpoint+cp；
  // VACUUM INTO 本身就是内部一致的完整快照，含 WAL 里已提交但未 checkpoint
  // 的 m_wal 这一行。
  const b = new Database(bak, { readonly: true });
  const n = (b.prepare("SELECT COUNT(*) c FROM messages").get() as any).c;
  b.close();
  assert.equal(Number(n), 4, "备份必须包含 WAL 里已提交的数据");
});

test("迁移前备份与库文件同为 0600（含加密后的 secret，不能留成 0644）", sqliteOnly, () => {
  const bak = join(dir, "studio.sqlite.pre-seq.bak");
  assert.equal(statSync(bak).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "studio.sqlite")).mode & 0o777, 0o600);
});

test("重建后的 messages 保留两个级联外键（F4）", sqliteOnly, async () => {
  const fks: any[] = await getDataSource().query("PRAGMA foreign_key_list(messages)");
  assert.equal(fks.length, 2);
  assert.deepEqual(fks.map((f) => `${f.from}->${f.table}:${f.on_delete}`).sort(),
    ["sessionId->sessions:CASCADE", "workspaceId->workspaces:CASCADE"]);
  const bad: any[] = await getDataSource().query("PRAGMA foreign_key_check(messages)");
  assert.equal(bad.length, 0);
});

test("旧库缺的 7 列已幂等补上（原 store.ts addColumn 段，N6）", sqliteOnly, async () => {
  const cols = async (t: string) =>
    ((await getDataSource().query(`PRAGMA table_info(${t})`)) as any[]).map((c) => c.name);
  const actions = await cols("actions"), sessions = await cols("sessions");
  for (const c of ["decidedBy", "reason"]) assert.ok(actions.includes(c), `actions 缺 ${c}`);
  for (const c of ["storagePath", "activeBranch", "lastPreview", "needsResume", "migratedAt"])
    assert.ok(sessions.includes(c), `sessions 缺 ${c}`);
});

test("新插入的行 seq 继续自增且不与历史冲突", sqliteOnly, async () => {
  await getDataSource().query(
    "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES('m_new','ws1','s1','r1','user','新','{}',1700000000001)",
  );
  const rows: any[] = await getDataSource().query("SELECT id,seq FROM messages ORDER BY seq");
  assert.equal(rows.at(-1).id, "m_new");
  assert.ok(Number(rows.at(-1).seq) > 4);
});
