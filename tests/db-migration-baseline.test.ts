import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { testDialect } from "./helpers/db.ts";

// sqlite 专属：本文件直接造旧版 sqlite 库文件、验证 sqlite 存量库的迁移/备份行为，
// pg/mysql 没有对应的存量形态，非 sqlite 方言下整文件跳过（test:pg / test:mysql）。
const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };

const dir = mkdtempSync(join(tmpdir(), "pi-studio-baseline-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

// 预先造一个"存量库"：用旧的建表语句建出 users 表并塞一行，
// 验证基线迁移不会重建它、数据还在。
const legacy = new DatabaseSync(join(dir, "studio.sqlite"));
legacy.exec(
  "CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,createdAt INTEGER NOT NULL)",
);
legacy.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run("u_legacy", "old@x.com", "老用户", "h", 1);
legacy.close();

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
// initDb() 必须在解构实体之前——buildEntities() 在 initDb() 内部才给那些模块级
// 导出赋值，提前解构拿到的是 undefined 快照（见 Global Constraints 的 ESM 那条）。
await initDb();
const { Users, Workspaces } = await import("../server/db/entities.ts");
after(async () => { await closeDb(); });

test("存量库里的行没有被迁移动过", sqliteOnly, async () => {
  const u = await repo(Users).findOneBy({ id: "u_legacy" });
  assert.ok(u, "存量用户必须还在");
  assert.equal(u!.name, "老用户");
});

test("存量库缺的表被补建出来", sqliteOnly, async () => {
  await repo(Workspaces).insert({
    id: "ws_new", name: "N", createdAt: Date.now(), settings: "{}", secret: null,
  });
  assert.ok(await repo(Workspaces).findOneBy({ id: "ws_new" }));
});

test("16 张表全部存在（基线 15 张 + A-2 的 interrupted_effects）", sqliteOnly, async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const rows: any[] = await getDataSource().query(
    "SELECT name FROM sqlite_master WHERE type='table'",
  );
  const names = new Set(rows.map((r) => r.name));
  // 资产模型（2026-10-07）之后 resources / resource_versions 由 assets / asset_versions 取代
  for (const t of ["users", "auth_sessions", "workspaces", "memberships", "assets",
    "sessions", "runs", "messages", "events", "actions", "api_keys", "oauth_states",
    "audit", "asset_versions", "idempotency", "interrupted_effects"])
    assert.ok(names.has(t), `缺表 ${t}`);
  for (const t of ["resources", "resource_versions", "app_data"]) assert.ok(!names.has(t), `旧表 ${t} 应已删除`);
});
