// 本体搭建没说改哪套、也没说层（「+ → 新建本体」+「我想复盘 Meta 广告投放效果」，模型 start_build 不带 layer）：
// 公共本体已发布且有类型时默认新建场景本体；公共本体还是空的时搭公共本体；明说 layer: core 时改公共本体（2026-10-14 走查 P0-3）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("build-default-layer");
await import("../server/assets/hooks");
after(teardownTestDb);
const { startBuild } = await import("../server/engine/build-modes.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");

const def = {
  types: [{ name: "store", title: "门店", description: "一家线下门店", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name", properties: [{ name: "code", title: "门店编号", type: "identifier", required: true, description: "编号" }, { name: "name", title: "门店名", type: "text", required: true, description: "名字" }] }],
  links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [],
};
const session = async (ctx: any, name: string) => (await addResource(ctx, "conversation" as never, name, {} as never)).id as string;

test("公共本体还是空的：不带层的本体搭建搭公共本体", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_dl_empty", userId: "u_dl_empty" });
  const b = await startBuild(ctx, await session(ctx, "s"), "ontology", { name: "DTC 投放" });
  assert.equal(b.target?.layer, "core");
});

test("公共本体已发布：不带层的本体搭建默认新建场景本体；明说 core 时改公共本体；带 id 的不动", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_dl_pub", userId: "u_dl_pub" });
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core", { kind: "auto_apply" } as never);
  const a = await startBuild(ctx, await session(ctx, "a"), "ontology", { name: "Meta 投放复盘" });
  assert.equal(a.target?.layer, "scenario");
  assert.equal(a.target?.id, undefined);
  // 「+ → 新建本体」先建会话（不带目标），模型再 start_build 不带层：仍是场景
  const s2 = await session(ctx, "b");
  await startBuild(ctx, s2, "ontology", null);
  const b2 = await startBuild(ctx, s2, "ontology", { name: "Meta 投放复盘" });
  assert.equal(b2.target?.layer, "scenario");
  const c = await startBuild(ctx, await session(ctx, "c"), "ontology", { name: "全团队口径", layer: "core" });
  assert.equal(c.target?.layer, "core");
  const d = await startBuild(ctx, await session(ctx, "d"), "ontology", { id: cur.id });
  assert.equal(d.target?.layer, undefined);
});
