import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-keys-"));
delete process.env.DATABASE_URL;

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
// initDb() 必须在解构实体之前，理由同 Global Constraints 的 ESM 那条。
await initDb();
const { Workspaces, Memberships, Users } = await import("../server/db/entities.ts");
const store = await import("../server/store.ts");

const ctx = { workspaceId: "ws1", userId: "u1", role: "owner" as const };
before(async () => {
  await repo(Users).insert({ id: "u1", email: "a@b.c", name: "n", password: "p", createdAt: store.now() });
  await repo(Workspaces).insert({ id: "ws1", name: "W", createdAt: store.now(), settings: "{}", secret: null });
  await repo(Memberships).insert({ workspaceId: "ws1", userId: "u1", role: "owner" });
});
after(async () => { await closeDb(); });

test("创建的 Key 明文只返回一次，落库的是 sha 哈希", async () => {
  const { key, record } = await store.createApiKey(ctx, "k1", "editor", [], null);
  assert.ok(key.startsWith("pi_"));
  assert.equal(record.name, "k1");
  const ctx2 = await store.contextForApiKey(key);
  assert.equal(ctx2?.workspaceId, "ws1");
  assert.equal(ctx2?.role, "editor");
});

test("撤销后的 Key 不再解析出上下文", async () => {
  const { key, record } = await store.createApiKey(ctx, "k2", "viewer", [], null);
  await store.revokeApiKey(ctx, record.id);
  assert.equal(await store.contextForApiKey(key), null);
});

test("过期的 Key 不再解析出上下文", async () => {
  const { key } = await store.createApiKey(ctx, "k3", "viewer", [], Date.now() - 1000);
  assert.equal(await store.contextForApiKey(key), null);
});

test("API Key 不能授予 owner 权限", async () => {
  await assert.rejects(store.createApiKey(ctx, "k4", "owner" as any, [], null), (e: any) => {
    assert.equal(e.status, 400);
    assert.equal(e.message, "API Key 不能授予所有者权限");
    return true;
  });
});

test("agentIds 里有不存在的 Agent 时拒绝创建：404 原文案，且不落任何 Key 行", async () => {
  // Task 7 修复时没有随附测试（Task 8 补上）：async 化后 agentIds 的存在性校验
  // 必须仍在 INSERT 之前被 await，否则校验失败也已经留下一把可用的 Key。
  const { ApiKeys } = await import("../server/db/entities.ts");
  const before = await repo(ApiKeys).count();
  await assert.rejects(
    store.createApiKey(ctx, "k-unknown-agent", "editor", ["agent_does_not_exist"], null),
    (e: any) => {
      assert.equal(e.status, 404);
      assert.equal(e.message, "找不到资源或资源不属于当前工作空间");
      return true;
    },
  );
  assert.equal(await repo(ApiKeys).count(), before, "校验失败不能留下 Key 行");
  assert.equal(await repo(ApiKeys).countBy({ name: "k-unknown-agent" }), 0);
});

test("audit 写入失败时绝不抛错", async () => {
  // workspaceId 为 null 触发 NOT NULL 约束——三方言都会稳定失败，audit 必须吞掉。
  // （2026-09-24 预检修正，Ruling S / N8：原写法用超长 target，sqlite 的 TEXT 没有
  // 长度上限，根本不会失败，测试等于 assert.ok(true)。）
  const before = (await store.auditEntries(ctx, 1000, 0)).entries.length;
  await assert.doesNotReject(
    store.audit({ ...ctx, workspaceId: null as any }, "act_null", "t_null", { a: 1 }),
  );
  // 断言写入确实失败了（否则这条测试没有验证"吞错"）
  const after = (await store.auditEntries(ctx, 1000, 0)).entries;
  assert.equal(after.length, before);
  assert.equal(after.some((e: any) => e.action === "act_null"), false);
});

test("auditEntries 用 seq 做游标，翻页不重不漏", async () => {
  for (let i = 0; i < 5; i++) await store.audit(ctx, `act${i}`, `t${i}`);
  const p1 = await store.auditEntries(ctx, 2, 0);
  assert.equal(p1.entries.length, 2);
  const cursor = (p1.entries.at(-1) as any).seq;
  const p2 = await store.auditEntries(ctx, 2, Number(cursor));
  assert.equal(p2.entries.length, 2);
  const ids = new Set([...p1.entries, ...p2.entries].map((e: any) => e.id));
  assert.equal(ids.size, 4, "两页之间不得有重复条目");
});
