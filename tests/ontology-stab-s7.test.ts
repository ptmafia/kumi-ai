// 稳定性 S7（docs/product-review/stability-baseline-0932ccb2 #7、#8）：
// - 删掉（进回收站）的场景让出标识：同名重建不再撞「已有标识」；恢复时换回原标识，原标识已被新场景用了时不恢复并说清怎么办；
// - list_rules 写规则句子：运行时里没有这个本体、也没装公共本体时不抛空指针。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";

await setupTestDb("ontology-stab-s7");
await import("../server/assets/hooks");
after(teardownTestDb);
const { createScenario, deleteOntology, getOntology, ontologyData, saveDraft } = await import("../server/ontology/defs.ts");
const { restoreAsset } = await import("../server/assets/repo.ts");
const { ctx } = await seedWorkspace({ workspaceId: "ws_stab_s7", userId: "u_stab_s7", name: "S7" });
const core0 = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });

test("删掉的场景让出标识：同名重建成功；恢复旧的时标识被占用就不恢复并说清；新的删掉后旧的能恢复、换回原标识", async () => {
  const a = await createScenario(ctx, { name: "小红书种草", slug: "xhs_seeding", description: "种草" });
  await deleteOntology(ctx, a.id);
  const b = await createScenario(ctx, { name: "小红书种草（重建）", slug: "xhs_seeding", description: "重建" });
  assert.equal(ontologyData(await getOntology(ctx, b.id)).slug, "xhs_seeding");
  await assert.rejects(restoreAsset(ctx, a.id), /标识「xhs_seeding」已经被新建的场景用了/);
  await deleteOntology(ctx, b.id);
  await restoreAsset(ctx, a.id);
  assert.equal(ontologyData(await getOntology(ctx, a.id)).slug, "xhs_seeding", "恢复后换回原标识");
  // 不该变：还在用（没删）的场景标识照旧不能重复
  await assert.rejects(createScenario(ctx, { name: "又一个", slug: "xhs_seeding", description: "x" }), /已有标识为「xhs_seeding」的场景/);
});

test("list_rules 的规则句子目录：运行时里没有这个本体、也没装公共本体时用本体自己的定义，再没有就空定义，不抛空指针", async () => {
  const { ruleCatalog } = await import("../server/ontology/rule-tools.ts");
  const empty = { core: null, scenarios: [], types: new Map(), links: new Map(), measures: new Map(), metrics: new Map(), actions: new Map() } as never;
  assert.deepEqual(ruleCatalog(empty, "ontology_x").def.types, []);
  assert.equal(ruleCatalog(empty, "ontology_x", baseDef()).def.types[0].name, "initiative");
  const withCore = { ...(empty as object), core: { id: "c", layer: "core", def: baseDef() } } as never;
  assert.equal(ruleCatalog(withCore, "c").def.types[0].name, "initiative", "不该变：有公共本体照旧");
});

test("提示词与技能：只承诺做得到的事——不说「我先联系平台管理员处理」，照实说需要谁来做", async () => {
  const { KUMI_PROMPT } = await import("../server/engine/kumi.ts");
  assert.match(KUMI_PROMPT, /你不能联系任何人[\s\S]*不要说「我去联系」/);
  const { BUILTIN_SKILL_FILES } = await import("../server/engine/builtin-skills.generated.ts");
  assert.match(BUILTIN_SKILL_FILES["app-creator"]["SKILL.md"], /不要说「我先联系平台管理员处理」/);
});
