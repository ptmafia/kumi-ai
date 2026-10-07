/**
 * 迁移锁（滚动发布时多个新实例同时启动）：pg / mysql 上几个进程同时对一个空库迁移，全部成功，每个迁移只记一次。
 * sqlite 是单进程形态，跳过。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";

const dialect = testDialect();

test("多个进程同时迁移同一个空库：都成功，迁移表里每个迁移只有一行", { skip: dialect === "sqlite" ? "sqlite 是单进程形态" : false, timeout: 180_000 }, async () => {
  const url = testDbUrl()!;
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mig-lock-"));
  const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
  await initDb({ dropSchema: true });
  // 清空到「全新数据库」：把迁移建的表全删掉
  await getDataSource().dropDatabase();
  await closeDb();
  const script = `const { initDb, closeDb } = await import("./server/db/data-source.ts"); await initDb(); await closeDb();`;
  const run = () =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const c = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: url, DATA_DIR: mkdtempSync(join(tmpdir(), "mig-lock-c-")) },
      });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.stderr.on("data", (d) => (out += d));
      c.on("exit", (code) => resolve({ code, out }));
    });
  const results = await Promise.all([run(), run(), run()]);
  for (const r of results) assert.equal(r.code, 0, r.out);
  await initDb();
  const rows = (await getDataSource().query(`SELECT name FROM ${dialect === "mysql" ? "`migrations`" : '"migrations"'}`)) as { name: string }[];
  const names = rows.map((r) => r.name);
  assert.equal(new Set(names).size, names.length, "没有重复记录：" + names.join(","));
  assert.ok(names.includes("HotIndexes1758000014000"));
  await closeDb();
});

test("MIGRATE_ON_START=false：有待执行迁移时实例拒绝启动并说清原因；npm run migrate 之后正常启动", { timeout: 120_000 }, async () => {
  if (dialect !== "sqlite") return; // pg / mysql 的库是共享的，这里只在 sqlite 临时目录上验证流程
  const dataDir = mkdtempSync(join(tmpdir(), "mig-flag-"));
  const env = { ...process.env, DATA_DIR: dataDir };
  delete (env as any).DATABASE_URL;
  const exec = (args: string[], extra: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const c = spawn(process.execPath, ["--import", "tsx", ...args], { cwd: process.cwd(), env: { ...env, ...extra } });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.stderr.on("data", (d) => (out += d));
      c.on("exit", (code) => resolve({ code, out }));
    });
  const boot = ["--input-type=module", "-e", `const { initDb, closeDb } = await import("./server/db/data-source.ts"); await initDb(); await closeDb();`];
  const refused = await exec(boot, { MIGRATE_ON_START: "false" });
  assert.notEqual(refused.code, 0);
  assert.match(refused.out, /npm run migrate/);
  const migrated = await exec(["server/migrate.ts"]);
  assert.equal(migrated.code, 0, migrated.out);
  const ok = await exec(boot, { MIGRATE_ON_START: "false" });
  assert.equal(ok.code, 0, ok.out);
});
