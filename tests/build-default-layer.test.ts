// 本体搭建没说改哪套、也没说层（「+ → 新建本体」+「我想复盘 Meta 广告投放效果」，模型 start_build 不带 layer）：
// 公共本体已发布且有类型时默认新建场景本体；公共本体还是空的时搭公共本体；明说 layer: core 时改公共本体（2026-10-14 走查 P0-3）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("build-default-layer");
await import("../server/assets/hooks");
after(teardownTestDb);
const { startBuild } = await import("../server/engine/build-modes.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");

const def = {
  types: [{ name: "store", title: "门店", description: "一家线下门店", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name", properties: [{ name: "code", title: "门店编号", type: "identifier", required: true, description: "编号" }, { name: "name", title: "门店名", type: "text", required: true, description: "名字" }] }],
  links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [],
};
let n = 0;
/** 一个真的会话行（搭建标记写在 sessions.build 上） */
const session = async (ctx: any, name: string) => {
  const id = `s_dl_${++n}_${name}`;
  await insertRow("sessions", { id, workspaceId: ctx.workspaceId, agentId: "a", name, createdAt: Date.now(), updatedAt: Date.now() });
  return id;
};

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

test("场景还没建时 save_ontology 往公共本体写指标 / 分群：在出确认卡之前退回，写明先 create_scenario；数据源、来自集成的类型照常", async () => {
  const { pendingScenarioCoreRefusal } = await import("../server/ontology/change-tools.ts");
  const { ctx } = await seedWorkspace({ workspaceId: "ws_dl_refuse", userId: "u_dl_refuse" });
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core", { kind: "auto_apply" } as never);
  const sid = await session(ctx, "r");
  await startBuild(ctx, sid, "ontology", { name: "Meta 投放复盘" });
  const tc = { ctx, sessionId: sid } as never;
  const metric = { op: "add", kind: "metric", name: "roas_x", value: { title: "ROAS" } };
  for (const target of [undefined, "core", cur.id]) {
    const r = await pendingScenarioCoreRefusal(tc, { target, changes: [metric] });
    assert.ok(r && /create_scenario/.test(r) && /Meta 投放复盘/.test(r), String(r));
  }
  assert.equal(await pendingScenarioCoreRefusal(tc, { changes: [{ op: "add", kind: "source", name: "meta" }] }), null, "数据源照常写公共本体");
  // 场景建好以后（会话目标带 id）不拦
  const other = await session(ctx, "r2");
  await startBuild(ctx, other, "ontology", { name: "全团队口径", layer: "core" });
  assert.equal(await pendingScenarioCoreRefusal({ ctx, sessionId: other } as never, { changes: [metric] }), null, "明说改公共本体时不拦");
});

test("新建场景时卡片说到已有的同类场景（复测 P1-2）：没有「新开一个场景」选项就退回；有就放行；不在新建场景时不管", async () => {
  const { newScenarioChoiceRefusal } = await import("../server/ontology/scenario-choice.ts");
  const { createScenario } = await import("../server/ontology/defs.ts");
  const { ctx } = await seedWorkspace({ workspaceId: "ws_dl_choice", userId: "u_dl_choice" });
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core", { kind: "auto_apply" } as never);
  await createScenario(ctx, { name: "[走查] Meta 投放复盘", slug: "meta_review" });
  const sid = await session(ctx, "choice");
  await startBuild(ctx, sid, "ontology", { name: "Meta 复盘 1014" });
  const tc = { ctx, sessionId: sid } as never;
  // 3008 上那张卡：只问「这次想补哪些」，说明里写了已有场景
  const extras = {
    title: "这次想补哪些？",
    description: "场景「[走查] Meta 投放复盘」已发布 v1。下面选这次要补的（可多选）。",
    form: { type: "object", properties: { extras: { type: "array", title: "这次想补哪些", items: { oneOf: [{ const: "rule", title: "一条自动提醒" }, { const: "questions", title: "再补几道基准问题" }] } } } },
  };
  const r = await newScenarioChoiceRefusal(tc, extras);
  assert.ok(r && /新开一个场景/.test(r) && /\[走查\] Meta 投放复盘/.test(r) && /new_scenario/.test(r), String(r));
  const { listAssets } = await import("../server/assets/repo.ts");
  const scenId = (await listAssets(ctx, { kinds: ["ontology"] })).find((a) => a.name === "[走查] Meta 投放复盘")!.id;
  // 「新开」看选项声明的角色（WP10，审计 #20）：文字写成韩语也认
  const which = {
    title: "어느 쪽으로 할까요?",
    form: { type: "object", properties: { which: { type: "string", title: "接着哪一套", oneOf: [{ const: "old", title: "기존 시나리오 이어서", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": scenId }, { const: "new", title: "새 시나리오 만들기", "x-kumi-option-role": "new_scenario", "x-kumi-recommended": true }] } } },
  };
  assert.equal(await newScenarioChoiceRefusal(tc, which), null);
  // 场景名翻译了、文字里没原样出现：选项声明了 existing_scenario 就认出说到了已有场景（审计 #55）
  const translated = { title: "보완할 항목", form: { type: "object", properties: { which: { type: "string", title: "x", oneOf: [{ const: "old", title: "Meta 리뷰 이어서", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": scenId }, { const: "more", title: "규칙 추가" }] } } } };
  assert.match(String(await newScenarioChoiceRefusal(tc, translated)), /new_scenario/);
  assert.match(String(await newScenarioChoiceRefusal(tc, { title: "x", form: { type: "object", properties: { which: { type: "string", oneOf: [{ const: "old", title: "x", "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": "ont_nope" }] } } } })), /对不上/);
  // 卡片没提已有场景：不管
  assert.equal(await newScenarioChoiceRefusal(tc, { title: "口径", form: { type: "object", properties: { a: { type: "string", oneOf: [{ const: "x", title: "全渠道购买" }] } } } }), null);
  // 改已有场景的对话（目标带 id）：不管
  const other = await session(ctx, "choice2");
  await startBuild(ctx, other, "ontology", { name: "全团队口径", layer: "core" });
  assert.equal(await newScenarioChoiceRefusal({ ctx, sessionId: other } as never, extras), null);
});
