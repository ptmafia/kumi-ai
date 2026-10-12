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
