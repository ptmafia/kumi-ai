/** Agent 级记忆按用户隔离（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.4）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("memory-per-user");
after(teardownTestDb);
const { addResource, resources } = await import("../server/store");
const { agentMemories } = await import("../server/runtime");
const { removeMember } = await import("../server/assets/ownership");
const { defaultAgent } = await import("../shared/types");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_mem";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_mem_owner", name: "M" });
const alice = await addMember(ws, "u_mem_alice", "editor");
const bob = await addMember(ws, "u_mem_bob", "editor");
const agent = await addResource(owner, "agent", "助手", { ...defaultAgent, providerId: "demo" });
const mem = (ctx: any, name: string, scope: "agent" | "workspace") => addResource(ctx, "memory", name, { content: name, scope, agentId: scope === "agent" ? agent.id : "", enabled: true, source: "agent" } as any);

test("Agent 级记忆归写入的用户、私有；运行时只注入自己的与工作空间级的", async () => {
  const a = await mem(alice, "alice 偏好", "agent");
  await mem(bob, "bob 偏好", "agent");
  await mem(owner, "团队约定", "workspace");
  assert.equal(a.visibility, "private");
  assert.equal(a.ownerId, "u_mem_alice");
  const forAlice = (await agentMemories({ ...alice, trusted: true }, agent.id)).map((m) => m.name).sort();
  assert.deepEqual(forAlice, ["alice 偏好", "团队约定"]);
  const forBob = (await agentMemories({ ...bob, trusted: true }, agent.id)).map((m) => m.name).sort();
  assert.deepEqual(forBob, ["bob 偏好", "团队约定"]);
});

test("记忆列表：只看到自己的 Agent 级记忆；工作空间所有者也看不到别人的", async () => {
  const names = async (ctx: any) => (await resources(ctx, "memory")).map((m) => m.name).sort();
  assert.deepEqual(await names(alice), ["alice 偏好", "团队约定"]);
  assert.deepEqual(await names(owner), ["团队约定"]);
});

test("移出成员：他的个人 Agent 记忆删除、不交接给接收人", async () => {
  const carol = await addMember(ws, "u_mem_carol", "editor");
  const m = await mem(carol, "carol 偏好", "agent");
  await mem(carol, "carol 写的团队约定", "workspace");
  await removeMember(owner, "u_mem_carol", "u_mem_bob");
  assert.equal(await countRows("assets", { id: m.id }), 0);
  const forBob = (await agentMemories({ ...bob, trusted: true }, agent.id)).map((x) => x.name);
  assert.ok(!forBob.includes("carol 偏好"));
  assert.ok(forBob.includes("carol 写的团队约定"), "工作空间级记忆交接给接收人、仍然生效");
});
