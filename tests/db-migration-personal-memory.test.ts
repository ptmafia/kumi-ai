/**
 * 个人记忆迁移（1758000056000-PersonalMemory）：三方言建表、索引与 memberships 两列；可重复执行；up → down → up；
 * 时间列读回 number；删用户时级联删掉他的记忆与对话摘要；memberships 新列默认 1。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("personal-memory-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { PersonalMemory1758000056000, PERSONAL_MEMORY_TABLES } = await import("../server/db/migrations/1758000056000-PersonalMemory.ts");
const { MemoryStructure1758000074400 } = await import("../server/db/migrations/1758000074400-MemoryStructure.ts");

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};
const hasAll = () => withRunner(async (q) => (await Promise.all(PERSONAL_MEMORY_TABLES.map((t) => q.hasTable(t)))).every(Boolean));
const hasCols = () => withRunner(async (q) => (await q.hasColumn("memberships", "memoryOn")) && (await q.hasColumn("memberships", "chatRefOn")));

test("建好两张表与 memberships 两列；up 可重复执行；down 后再 up", async () => {
  assert.ok(await hasAll());
  assert.ok(await hasCols());
  await withRunner((q) => new PersonalMemory1758000056000().up(q));
  await withRunner((q) => new PersonalMemory1758000056000().down(q));
  assert.equal(await withRunner((q) => q.hasTable("user_memories")), false);
  assert.equal(await withRunner((q) => q.hasTable("session_digests")), false);
  assert.equal(await withRunner((q) => q.hasColumn("memberships", "memoryOn")), false);
  await withRunner((q) => new PersonalMemory1758000056000().up(q));
  await withRunner((q) => new PersonalMemory1758000056000().up(q));
  assert.ok(await hasAll());
  assert.ok(await hasCols());
  // 重建的表补上后来的迁移加的列（1758000074400-MemoryStructure）
  await withRunner((q) => new MemoryStructure1758000074400().up(q));
});

test("记忆的结构两列（1758000074400-MemoryStructure）：可为空、能写能读；up 可重复执行；down 撤掉再 up 回来", async () => {
  const has = () => withRunner(async (q) => (await q.hasColumn("user_memories", "kind")) && (await q.hasColumn("user_memories", "structure")));
  assert.ok(await has());
  await withRunner((q) => new MemoryStructure1758000074400().up(q));
  await withRunner((q) => new MemoryStructure1758000074400().down(q));
  assert.equal(await withRunner((q) => q.hasColumn("user_memories", "kind")), false);
  await withRunner((q) => new MemoryStructure1758000074400().up(q));
  assert.ok(await has());
  const { workspaceId: ws, userId } = await seedWorkspace({ workspaceId: "ws_pm_struct", userId: "u_pm_struct" });
  const t0 = 1_760_000_000_000;
  await repo(E.UserMemories).insert({ id: "um_s1", workspaceId: ws, userId, content: "我们说新客指 90 天内首单", category: "other", origin: "agent", confidence: 90, createdAt: t0, confirmedAt: t0, updatedAt: t0, kind: "definition", structure: JSON.stringify({ term: "新客", aliases: ["new customer"] }) });
  await repo(E.UserMemories).insert({ id: "um_s2", workspaceId: ws, userId, content: "旧的", category: "other", origin: "user", confidence: 100, createdAt: t0, confirmedAt: t0, updatedAt: t0 });
  const a = await repo(E.UserMemories).findOneByOrFail({ id: "um_s1" });
  assert.equal(a.kind, "definition");
  assert.deepEqual(JSON.parse(a.structure!), { term: "新客", aliases: ["new customer"] });
  const b = await repo(E.UserMemories).findOneByOrFail({ id: "um_s2" });
  assert.equal(b.kind ?? null, null);
  assert.equal(b.structure ?? null, null);
});

test("读写：时间列读回 number，默认值生效；memberships 新列默认 1；删用户级联", async () => {
  const { workspaceId: ws, userId } = await seedWorkspace({ workspaceId: "ws_pm_mig", userId: "u_pm_mig" });
  const m = await repo(E.Memberships).findOneByOrFail({ workspaceId: ws, userId });
  assert.equal(Number(m.memoryOn), 1);
  assert.equal(Number(m.chatRefOn), 1);
  const t0 = 1_760_000_000_000;
  await repo(E.UserMemories).insert({ id: "um_1", workspaceId: ws, userId, content: "用户负责小红书投放", category: "role", sourceSessionId: "session_x", origin: "auto", confidence: 80, createdAt: t0, confirmedAt: t0 + 1, updatedAt: t0 + 2 });
  const row = await repo(E.UserMemories).findOneByOrFail({ id: "um_1" });
  assert.equal(row.confirmedAt, t0 + 1);
  assert.equal(typeof row.createdAt, "number");
  assert.equal(row.confidence, 80);
  await repo(E.SessionDigests).insert({ sessionId: "session_x", workspaceId: ws, userId, agentId: "agent_x", summary: "讨论周报", keywords: "周报 投放", upTo: t0, updatedAt: t0 });
  const d = await repo(E.SessionDigests).findOneByOrFail({ sessionId: "session_x" });
  assert.equal(d.upTo, t0);
  assert.equal(d.version, 0);
  assert.equal(d.noticeCount, 0);
  assert.equal(d.noticeAt ?? null, null);
  await repo(E.Memberships).delete({ workspaceId: ws, userId });
  await repo(E.Users).delete({ id: userId });
  assert.equal(await repo(E.UserMemories).countBy({ workspaceId: ws }), 0, "记忆随用户删除");
  assert.equal(await repo(E.SessionDigests).countBy({ workspaceId: ws }), 0, "摘要随用户删除");
});
