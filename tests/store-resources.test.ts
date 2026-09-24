import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-store-"));
delete process.env.DATABASE_URL;

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
// initDb() 必须在解构实体之前，理由同 Global Constraints 的 ESM 那条。
await initDb();
const { Workspaces, Memberships, Users } = await import("../server/db/entities.ts");
const store = await import("../server/store.ts");

before(async () => {
  // memberships.userId 有表级 FK REFERENCES users(id)（Baseline 迁移），先插 users
  // 行，否则下面的 memberships insert 会因 FOREIGN KEY constraint failed 而失败
  // ——这是测试夹具本身缺的一步，与 store.ts 的同步/异步改造无关。
  await repo(Users).insert({
    id: "u1", email: "u1@example.com", name: "u1", password: "x", createdAt: store.now(),
  });
  await repo(Workspaces).insert({
    id: "ws1", name: "W", createdAt: store.now(), settings: "{}", secret: null,
  });
  await repo(Memberships).insert({ workspaceId: "ws1", userId: "u1", role: "owner" });
});
after(async () => { await closeDb(); });

const ctx = { workspaceId: "ws1", userId: "u1", role: "owner" as const };

test("authorize 返回成员角色", async () => {
  assert.equal((await store.authorize("u1", "ws1")).role, "owner");
});

test("authorize 对非成员抛 403，文案保持中文", async () => {
  await assert.rejects(store.authorize("u_none", "ws1"), (e: any) => {
    assert.equal(e.status, 403);
    assert.equal(e.message, "你无权访问这个工作空间");
    return true;
  });
});

test("addResource 落库后能读回，data 已解析为对象", async () => {
  const r = await store.addResource(ctx, "tool" as any, "T", { description: "d", type: "builtin" });
  const back = await store.resource(ctx, r.id);
  assert.equal(back.name, "T");
  assert.equal(back.data.description, "d");
});

test("资源不属于当前工作空间时抛 404", async () => {
  const r = await store.addResource(ctx, "tool" as any, "T2", {});
  await assert.rejects(
    store.resource({ ...ctx, workspaceId: "ws_other" }, r.id),
    (e: any) => e.status === 404,
  );
});

test("密钥加密落库，resourceSecret 能原样取回且 hasSecret 为真", async () => {
  const r = await store.addResource(ctx, "provider" as any, "P", {}, "sk-secret");
  assert.equal(r.hasSecret, true);
  assert.equal((r as any).secret, undefined, "密钥不得随资源返回");
  assert.equal(await store.resourceSecret(ctx, r.id), "sk-secret");
});

test("updateResource 归档旧版本，可回滚", async () => {
  // rollbackResource 内部会用 validateResource 校验旧版本数据；toolSchema 里
  // type==="builtin" 时要求 builtin 字段非空，否则 rollback 会先被 400 挡住
  // ——这与本任务的 ORM 改造无关，是测试数据本身要满足 schema。
  const r = await store.addResource(ctx, "tool" as any, "V", { description: "v1", type: "builtin", builtin: "calculator" });
  await store.updateResource(ctx, r.id, "V", { description: "v2", type: "builtin", builtin: "calculator" });
  const versions = await store.resourceVersions(ctx, r.id);
  assert.ok(versions.length >= 1);
  assert.equal(versions[0].data.description, "v1");
  // 真的回滚，并断言内容恢复（2026-09-24 预检修正，Ruling S / N9）
  const back = await store.rollbackResource(ctx, r.id, versions[0].version);
  assert.equal(back.data.description, "v1");
  assert.equal((await store.resource(ctx, r.id)).data.description, "v1");
});

test("并发 updateResource 同一资源，版本号不重复", async () => {
  // archiveResource 的 MAX(version)+1 再 INSERT 是 check-then-act；updateResource
  // 包进 transaction 后由 Task 4B 保证串行（Ruling S / N5）
  const r = await store.addResource(ctx, "tool" as any, "C", { description: "c0", type: "builtin" });
  await Promise.all([1, 2, 3].map((i) =>
    store.updateResource(ctx, r.id, "C", { description: `c${i}`, type: "builtin" })));
  const vs = (await store.resourceVersions(ctx, r.id)).map((v) => v.version);
  assert.equal(new Set(vs).size, vs.length, `版本号重复：${vs}`);
});

test("transaction 抛错时整体回滚", async () => {
  await assert.rejects(
    store.transaction(async () => {
      await store.addResource(ctx, "tool" as any, "ROLLBACK_ME", {});
      throw new Error("boom");
    }),
    /boom/,
  );
  const all = await store.resources(ctx, "tool" as any);
  assert.equal(all.filter((x) => x.name === "ROLLBACK_ME").length, 0);
});
