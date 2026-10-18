/**
 * Kumi 思考等级「自动」的迁移（1758000075100-ReasoningAuto，WP21）：WP21 之前没有「自动」，limits.reasoningLevel 存的 off 是默认值
 * （设置页保存时整组运行上限一起写）而不是用户选的，迁移时改成 auto；别的档位、别的设置原样保留；没有 assistant / permissions 的不动；
 * up 可重复执行；down 把 auto 改回 off。sqlite 与 pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("reasoning-auto-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { ReasoningAuto1758000075100 } = await import("../server/db/migrations/1758000075100-ReasoningAuto.ts");

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};
const settingsOf = async (id: string) => JSON.parse((await repo(E.Workspaces).findOneByOrFail({ id })).settings || "{}");
const put = (id: string, s: unknown) => repo(E.Workspaces).update({ id }, { settings: JSON.stringify(s) });

test("off → auto；别的档位、别的键原样；没有 permissions 的不动；up 可重复；down 改回 off", async () => {
  const a = (await seedWorkspace({ workspaceId: "ws_ra_off", userId: "u_ra_off" })).workspaceId;
  const b = (await seedWorkspace({ workspaceId: "ws_ra_high", userId: "u_ra_high" })).workspaceId;
  const c = (await seedWorkspace({ workspaceId: "ws_ra_none", userId: "u_ra_none" })).workspaceId;
  const limits = { maxTurns: 200, timeoutSeconds: 21600, approvalTimeoutSeconds: 1800, parallelSubtasks: 3 };
  await put(a, { theme: "x", assistant: { agentId: "agent_a", teamNote: "n", version: 4, permissions: { approval: "sandbox", limits: { ...limits, reasoningLevel: "off" } } } });
  await put(b, { assistant: { agentId: "agent_b", version: 2, permissions: { limits: { ...limits, reasoningLevel: "high" } } } });
  await put(c, { assistant: { agentId: "agent_c", version: 1 } });
  const before = { b: await settingsOf(b), c: await settingsOf(c) };

  await withRunner((q) => new ReasoningAuto1758000075100().up(q));
  await withRunner((q) => new ReasoningAuto1758000075100().up(q));
  const sa = await settingsOf(a);
  assert.equal(sa.assistant.permissions.limits.reasoningLevel, "auto");
  assert.deepEqual({ ...sa.assistant.permissions.limits, reasoningLevel: "off" }, { ...limits, reasoningLevel: "off" });
  assert.equal(sa.theme, "x");
  assert.equal(sa.assistant.teamNote, "n");
  assert.equal(sa.assistant.permissions.approval, "sandbox");
  assert.deepEqual(await settingsOf(b), before.b);
  assert.deepEqual(await settingsOf(c), before.c);

  await withRunner((q) => new ReasoningAuto1758000075100().down(q));
  assert.equal((await settingsOf(a)).assistant.permissions.limits.reasoningLevel, "off");
  assert.equal((await settingsOf(b)).assistant.permissions.limits.reasoningLevel, "high");
  await withRunner((q) => new ReasoningAuto1758000075100().up(q));
  assert.equal((await settingsOf(a)).assistant.permissions.limits.reasoningLevel, "auto");
});
