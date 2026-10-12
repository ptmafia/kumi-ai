/**
 * 执行服务只留平台托管的迁移（1758000052000-SandboxPlatformOnly）：三方言删表 session_sandboxes、删列 workspaces.secret、
 * 去掉 workspaces.settings 里的 sandboxMode / sandboxUrl / e2bTemplate（其余设置原样保留）；可重复执行；down → up 来回。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("sandbox-platform-only-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { SandboxPlatformOnly1758000052000 } = await import("../server/db/migrations/1758000052000-SandboxPlatformOnly.ts");

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};
const dialect = () => getDataSource().options.type;
const Q = (name: string) => (dialect() === "mysql" ? `\`${name}\`` : `"${name}"`);
const P = (i: number) => (dialect() === "postgres" ? `$${i}` : "?");
const hasTable = () =>
  withRunner(async (q) =>
    dialect() === "better-sqlite3" ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='session_sandboxes'")).length > 0 : q.hasTable("session_sandboxes"),
  );
const hasSecret = () =>
  withRunner(async (q) =>
    dialect() === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("workspaces")`)) as { name: string }[]).some((c) => c.name === "secret") : q.hasColumn("workspaces", "secret"),
  );
const run = (dir: "up" | "down") => withRunner((q) => new SandboxPlatformOnly1758000052000()[dir](q));

test("迁移后：没有 session_sandboxes 表、没有 workspaces.secret 列；up 可重复执行", async () => {
  assert.equal(await hasTable(), false);
  assert.equal(await hasSecret(), false);
  await run("up");
  await run("up");
  assert.equal(await hasTable(), false);
  assert.equal(await hasSecret(), false);
});

test("down 把表和列建回来（空的）；再 up：删掉表、列，settings 里只去掉执行服务的三个键，其余设置保留", async () => {
  await seedWorkspace({ workspaceId: "ws_mig_sbx", userId: "u_mig_sbx" });
  await seedWorkspace({ workspaceId: "ws_mig_plain", userId: "u_mig_plain" });
  await run("down");
  assert.equal(await hasTable(), true);
  assert.equal(await hasSecret(), true);
  const old = { sandboxMode: "e2b", sandboxUrl: "https://mine.example.com/execute", e2bTemplate: "base", publish: { enabled: true }, sharing: { publicLinks: false }, appBuilder: { agentId: "agent_x" } };
  await withRunner(async (q) => {
    await q.query(`UPDATE ${Q("workspaces")} SET ${Q("settings")} = ${P(1)}, ${Q("secret")} = ${P(2)} WHERE ${Q("id")} = ${P(3)}`, [JSON.stringify(old), "enc-old-key", "ws_mig_sbx"]);
    await q.query(`UPDATE ${Q("workspaces")} SET ${Q("settings")} = ${P(1)} WHERE ${Q("id")} = ${P(2)}`, ["not json", "ws_mig_plain"]);
    await q.query(`INSERT INTO ${Q("session_sandboxes")} (${["sessionId", "workspaceId", "provider", "sandboxId", "template", "updatedAt"].map(Q).join(",")}) VALUES (${[1, 2, 3, 4, 5, 6].map(P).join(",")})`, ["s1", "ws_mig_sbx", "e2b", "sbx_1", "base", 1]);
  });
  await run("up");
  assert.equal(await hasTable(), false);
  assert.equal(await hasSecret(), false);
  const row = await repo(E.Workspaces).findOneByOrFail({ id: "ws_mig_sbx" });
  assert.deepEqual(JSON.parse(row.settings), { publish: { enabled: true }, sharing: { publicLinks: false }, appBuilder: { agentId: "agent_x" } });
  assert.equal((await repo(E.Workspaces).findOneByOrFail({ id: "ws_mig_plain" })).settings, "not json", "读不懂的 settings 原样不动");
  await run("up");
});
