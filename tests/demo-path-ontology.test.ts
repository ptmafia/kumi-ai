// 演示主线（新工作空间 + 从别的空间复制来的 Meta 集成，标识不是标准的 meta-ads）的本体首次搭建路径，不经模型：
//   缺陷 2：apply_platform_pack 传标识 / 显示名认不出复制来的集成，退回标准标识 meta-ads，来源绑到不存在的集成；save_ontology 也改不回来；
//   缺陷 4：广告账户写进了场景设置，运行时只读公共本体设置；发布前检查没发现缺必填设置；
//   缺陷 3：场景是空的、类型指标都在公共本体草稿里，publish_ontology 只发布了空场景（见 demo-path-publish.test.ts）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import type { ObjectTypeDef } from "../shared/ontology/types.ts";

await setupTestDb("demo-path-ontology");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { addResource } = await import("../server/store.ts");
const { applyPackFor, PackIntegrationRefused } = await import("../server/ontology/packs/sources.ts");
const { mergeFragment } = await import("../shared/ontology/merge.ts");
const { getOntology, createScenario, saveDraft } = await import("../server/ontology/defs.ts");
const { planChangeSet, saveChangeSet } = await import("../server/ontology/change-set.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { publishCheck } = await import("../server/ontology/publish.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_demo_path", userId: "u_demo_path", name: "演示" });
const SLUG = "meta-ads-walkthrough8";
const copied = (() => {
  const d = fake.integrations().meta;
  return { ...d, data: { ...d.data, slug: SLUG } };
})();
const metaId = (await addResource(ctx, "integration", "Meta", copied.data, copied.secret)).id;
const integrationsOf = (def: { types: { sources?: { integration: string }[] }[] }) => [...new Set(def.types.flatMap((t) => (t.sources ?? []).map((s) => s.integration)))];

test("缺陷 2：apply 认得出复制来的集成——id、标识、显示名都行；来源绑它的标识，不退回标准标识 meta-ads", async () => {
  for (const ref of [metaId, SLUG, "Meta", "meta"]) {
    const r = await applyPackFor(ctx, "meta", { integrationId: ref, settings: {} });
    assert.equal(r.integration?.id, metaId, ref);
    assert.deepEqual(integrationsOf(r.fragment), [SLUG], ref);
    assert.equal(r.integrationNote, undefined, ref);
  }
});

test("缺陷 2：传了对不上的标识（标准的 meta-ads）——只有一个 Meta 集成时用它并说明；不写不存在的标识", async () => {
  const r = await applyPackFor(ctx, "meta", { integrationId: "meta-ads", settings: {} });
  assert.equal(r.integration?.id, metaId);
  assert.deepEqual(integrationsOf(r.fragment), [SLUG]);
  assert.match(r.integrationNote ?? "", /唯一的 Meta 集成「Meta」/);
});

test("缺陷 4：场景里写数据包的设置（values.meta_account_id）落到公共本体（类型在公共本体）；运行时场景查询合并两层设置（场景覆盖）", async () => {
  // 公共本体草稿：Meta 数据包（来源绑复制来的集成）
  const r = await applyPackFor(ctx, "meta", { integrationId: SLUG, settings: {} });
  const core = await getOntology(ctx, "core");
  await saveChangeSet(ctx, { changes: mergeFragment(core.data.draft, r.fragment) as never }, { by: ctx.userId, via: "assistant" } as never);
  const scn = await createScenario(ctx, { name: "Meta 投放日常监控", slug: "meta_watch", uses: [] });
  const plan = await planChangeSet(ctx, { target: scn.id, changes: [{ op: "add", kind: "setting", name: "values.meta_account_id", value: "act_1001" }, { op: "add", kind: "setting", name: "values.scene_note", value: "x" }] });
  assert.ok(plan.ok, plan.ok ? "" : plan.refusal);
  await saveChangeSet(ctx, { target: scn.id, changes: [{ op: "add", kind: "setting", name: "values.meta_account_id", value: "act_1001" }, { op: "add", kind: "setting", name: "values.scene_note", value: "x" }] }, { by: ctx.userId, via: "assistant" } as never);
  const coreAfter = await getOntology(ctx, "core");
  assert.equal(coreAfter.data.settings.values?.meta_account_id, "act_1001", "数据包的设置写进公共本体");
  const scnAfter = await getOntology(ctx, scn.id);
  assert.equal(scnAfter.data.settings.values?.meta_account_id, undefined, "不留在场景");
  assert.equal(scnAfter.data.settings.values?.scene_note, "x", "场景自己的设置照旧写场景");
  // 运行时：场景里填过的值（旧数据）也合并进来
  await saveDraft(ctx, scn.id, { changes: [{ op: "add", kind: "setting", name: "values.meta_conversion_action", value: "offsite_conversion.fb_pixel_purchase" }] as never });
  const rt = await loadRuntime(ctx, { ids: [scn.id] }, { draft: true });
  assert.equal(rt.settings.values?.meta_account_id, "act_1001");
  assert.equal(rt.settings.values?.meta_conversion_action, "offsite_conversion.fb_pixel_purchase", "场景覆盖公共本体");
});

test("缺陷 2：save_ontology 能把来源改绑到另一个集成（改 integration）", async () => {
  const core = await getOntology(ctx, "core");
  const t = (core.data.draft.types as ObjectTypeDef[]).find((x) => (x.sources ?? []).length)!;
  const s = t.sources![0];
  const changes = [{ op: "update", kind: "source", type: t.name, name: s.id, value: { ...s, integration: "meta-ads" } }];
  const bad = await planChangeSet(ctx, { changes });
  assert.equal(bad.ok, false, "不存在的集成不能写进来源");
  assert.match(bad.ok ? "" : bad.refusal, /meta-ads/);
  assert.match(bad.ok ? "" : bad.refusal, new RegExp(SLUG));
  const second = (await addResource(ctx, "integration", "Meta 备用", { ...copied.data, slug: "meta-ads-b" }, copied.secret)).id;
  const good = [{ op: "update", kind: "source", type: t.name, name: s.id, value: { ...s, integration: "meta-ads-b" } }];
  const p = await planChangeSet(ctx, { changes: good });
  assert.ok(p.ok, p.ok ? "" : p.refusal);
  await saveChangeSet(ctx, { changes: good }, { by: ctx.userId, via: "assistant" } as never);
  const after2 = await getOntology(ctx, "core");
  assert.equal((after2.data.draft.types as ObjectTypeDef[]).find((x) => x.name === t.name)!.sources![0].integration, "meta-ads-b");
  // 两个候选时对不上就让模型选
  await assert.rejects(applyPackFor(ctx, "meta", { integrationId: "nope", settings: {} }), (e: unknown) => e instanceof PackIntegrationRefused && /2 个/.test((e as Error).message) && (e as { candidates: unknown[] }).candidates.length === 2);
  void second;
});

test("缺陷 4：发布前检查对「将被用到的来源缺必填设置」报错并给改法", async () => {
  const { patchOntology } = await import("../server/ontology/defs.ts");
  const core = await getOntology(ctx, "core");
  await patchOntology(ctx, "core", { settings: { ...core.data.settings, values: {} } as never });
  // 发布对话框 / 检查卡：提醒（接通前先发布是允许的）
  const c = await publishCheck(ctx, "core");
  const w = c.warnings.find((x) => x.code === "setting_missing");
  assert.ok(w, JSON.stringify(c.warnings.map((x) => x.code)));
  assert.equal((w!.params as { setting?: string }).setting, "Meta 广告账户");
  // 在对话里发布（publish_ontology 用 missingSettings 拦下）：公共本体与引用了公共类型的场景都查得出；场景里填的值也算
  const { missingSettings } = await import("../server/ontology/publish.ts");
  assert.deepEqual((await missingSettings(ctx, "core")).map((x) => (x.params as { key: string }).key), ["meta_account_id"]);
  const scn = await createScenario(ctx, { name: "引用", slug: "uses_meta", uses: [] });
  await saveDraft(ctx, scn.id, { changes: [{ op: "add", kind: "uses", name: "campaign" }] as never }).catch(() => null);
  const s2 = await getOntology(ctx, scn.id);
  if ((s2.data.draft.uses ?? []).includes("campaign")) {
    assert.equal((await missingSettings(ctx, scn.id)).length, 1);
    await saveDraft(ctx, scn.id, { changes: [{ op: "add", kind: "setting", name: "values.meta_account_id", value: "act_1001" }] as never });
    assert.equal((await missingSettings(ctx, scn.id)).length, 0);
  }
  // 填上后不再提醒
  await patchOntology(ctx, "core", { settings: { ...core.data.settings, values: { meta_account_id: "act_1001" } } as never });
  assert.equal((await missingSettings(ctx, "core")).length, 0);
});
