/**
 * 删除三个构建助手（单一主助手计划 S2-6，设计 §3.7；server/engine/kumi-migrate.ts retireBuilderAgents）：
 *   - 会话先改归 Kumi（会话、消息保留），标成已结束的搭建（会话列表「搭建 · …」），再删 Agent 行；
 *   - 工作空间设置里的 appBuilder / integrationBuilder / ontologyBuilder 键清掉；评估抽样策略删除；
 *   - 记着、但行已经不在的键也清掉；再跑一次什么都不做。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("kumi-migrate");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Sessions, Workspaces, Assets, EvalPolicies } = await import("../server/db/entities.ts");
const { migrateWorkspaceToKumi, RETIRED_BUILDER_KEYS } = await import("../server/engine/kumi-migrate.ts");
const ws = app.workspace;
const kumiId: string = (await app.request("/bootstrap")).body.assistant.agentId;

const setSettings = async (patch: Record<string, unknown>) => {
  const row = await repo(Workspaces).findOneByOrFail({ id: ws });
  await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...JSON.parse(row.settings || "{}"), ...patch }) });
};

test("构建助手：会话改归 Kumi 并标成搭建，评估策略删除，删行、清设置键；幂等", async () => {
  const made: Record<string, { agentId: string; sessionId: string }> = {};
  for (const key of Object.keys(RETIRED_BUILDER_KEYS)) {
    const a = await app.request("/resources", "POST", { kind: "agent", name: `旧助手 ${key}`, data: { prompt: "旧的" } });
    assert.equal(a.status, 201, a.text);
    const s = await app.request("/sessions", "POST", { agentId: a.body.id });
    assert.equal(s.status, 201, s.text);
    made[key] = { agentId: a.body.id, sessionId: s.body.id };
  }
  await setSettings(Object.fromEntries(Object.entries(made).map(([k, v]) => [k, { agentId: v.agentId }])));
  await repo(EvalPolicies).insert({ agentId: made.ontologyBuilder.agentId, workspaceId: ws, enabled: true, samplePercent: 10, metrics: "[]", judge: "{}", updatedBy: "x", updatedAt: Date.now() } as never);

  const r = await migrateWorkspaceToKumi(ws);
  assert.equal(r.builders, 3);
  for (const [key, v] of Object.entries(made)) {
    const row = await repo(Sessions).findOneByOrFail({ id: v.sessionId });
    assert.equal(row.agentId, kumiId, `${key} 的会话改归 Kumi`);
    assert.deepEqual(JSON.parse(String((row as { build?: string }).build)), { kind: RETIRED_BUILDER_KEYS[key], active: false });
    assert.equal(await repo(Assets).countBy({ id: v.agentId }), 0, `${key} 删掉了`);
    assert.equal((await app.request(`/sessions/${v.sessionId}`)).status, 200, "会话还能打开");
  }
  const settings = JSON.parse((await repo(Workspaces).findOneByOrFail({ id: ws })).settings || "{}");
  for (const key of Object.keys(RETIRED_BUILDER_KEYS)) assert.ok(!(key in settings), `设置键 ${key} 清掉了`);
  assert.equal(settings.assistant?.agentId, kumiId, "Kumi 设置还在");
  assert.equal(await repo(EvalPolicies).countBy({ workspaceId: ws, agentId: made.ontologyBuilder.agentId }), 0);
  const list = await app.request("/sessions");
  assert.equal(list.body.items.find((s: any) => s.id === made.appBuilder.sessionId)?.build?.kind, "app", "会话列表带搭建标记");

  assert.equal((await migrateWorkspaceToKumi(ws)).builders, 0, "幂等");
  // 记着、但行已经不在的键：也清掉
  await setSettings({ ontologyBuilder: { agentId: "agent_gone" } });
  assert.equal((await migrateWorkspaceToKumi(ws)).builders, 0);
  assert.ok(!("ontologyBuilder" in JSON.parse((await repo(Workspaces).findOneByOrFail({ id: ws })).settings || "{}")));
});

// 运行时审查第 10 条：清设置键的读改写在工作空间锁内，不覆盖同时写进来的别的设置
test("清构建助手设置键：与同时进行的别的设置写入不互相覆盖（工作空间锁内读改写）", async () => {
  const { tx } = await import("../server/db/data-source.ts");
  const { lockTree } = await import("../server/assets/paths.ts");
  const { retireBuilderAgents } = await import("../server/engine/kumi-migrate.ts");
  await setSettings({ ontologyBuilder: { agentId: "agent_gone_2" } });
  let started!: () => void;
  const startedP = new Promise<void>((r) => (started = r));
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  // 别的设置写入：先锁住工作空间行、读到旧设置，等一会儿再写（模拟同时进行的设置保存）
  const other = tx(async () => {
    await lockTree(ws);
    const row = await repo(Workspaces).findOneByOrFail({ id: ws });
    started();
    await gate;
    await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...JSON.parse(row.settings || "{}"), concurrentKey: true }) });
  });
  await startedP;
  const retiring = retireBuilderAgents(ws, kumiId);
  await new Promise((r) => setTimeout(r, 150));
  go();
  await other;
  await retiring;
  const settings = JSON.parse((await repo(Workspaces).findOneByOrFail({ id: ws })).settings || "{}");
  assert.equal(settings.concurrentKey, true, "同时写进来的设置没被覆盖");
  assert.ok(!("ontologyBuilder" in settings), "设置键清掉了");
});

test("应用插槽（2026-10-14 走查 VIVAIA）：绑着原搭建 Agent、或指向已删除 Agent 的插槽改绑 Kumi，toolAgents 去掉；绑着还在的 Agent 不动；幂等", async () => {
  const { AppInstalls } = await import("../server/db/entities.ts");
  const { rebindAppSlotsToKumi } = await import("../server/engine/kumi-migrate.ts");
  const keep = await app.request("/resources", "POST", { kind: "agent", name: "还在的助手", data: { prompt: "x" } });
  const builder = await app.request("/resources", "POST", { kind: "agent", name: "旧搭建助手", data: { prompt: "x" } });
  await setSettings({ appBuilder: { agentId: builder.body.id } });
  const userId = (await app.request("/bootstrap")).body.user.id;
  const row = (appRef: string, bindings: Record<string, string>, toolAgents: string[]) => ({
    id: `appinst_${appRef}`, workspaceId: ws, userId, appRef, pinned: true, position: 0, grantedScopes: "[]", revokedScopes: "[]", grantedVersion: 1,
    toolsDigest: "", agentBindings: JSON.stringify(bindings), toolAgents: JSON.stringify(toolAgents), createdAt: 1, updatedAt: 1,
  });
  await repo(AppInstalls).insert([
    row("res:mig_a", { writer: builder.body.id, reader: keep.body.id }, [builder.body.id, keep.body.id]),
    row("res:mig_b", { analyst: "agent_deleted_long_ago" }, ["agent_deleted_long_ago"]),
  ] as never);
  await migrateWorkspaceToKumi(ws);
  const a = await repo(AppInstalls).findOneByOrFail({ id: "appinst_res:mig_a" });
  const b = await repo(AppInstalls).findOneByOrFail({ id: "appinst_res:mig_b" });
  assert.deepEqual(JSON.parse(a.agentBindings), { writer: kumiId, reader: keep.body.id }, "原搭建 Agent 的插槽改绑 Kumi，别的不动");
  assert.deepEqual(JSON.parse(a.toolAgents), [keep.body.id]);
  assert.deepEqual(JSON.parse(b.agentBindings), { analyst: kumiId }, "指向已删除 Agent 的插槽改绑 Kumi");
  assert.deepEqual(JSON.parse(b.toolAgents), []);
  assert.equal(await rebindAppSlotsToKumi(ws, kumiId), 0, "幂等");
});
