// 演示主线缺陷 3：首次搭建（公共本体 v0）时数据包的类型、指标、动作都在公共本体草稿里，场景本体还是空的（0 类型 0 引用），
// publish_ontology 只发布了空场景，公共本体仍是 v0，之后问数「没有查数工具」。
// 修：场景为空、公共本体有这次搭的未发布改动时，一张确认卡里写明两者——先发布公共本体，再让场景引用这次搭的类型并发布；发布后问数可用。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import type { ObjectTypeDef } from "../shared/ontology/types.ts";

await setupTestDb("demo-path-publish");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { addResource } = await import("../server/store.ts");
const { applyPackFor } = await import("../server/ontology/packs/sources.ts");
const { mergeFragment } = await import("../shared/ontology/merge.ts");
const { getOntology, createScenario, patchOntology, saveDraft } = await import("../server/ontology/defs.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { coreBundleFor, publishWithCore } = await import("../server/ontology/checks.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_demo_pub", userId: "u_demo_pub", name: "演示" });
const d = fake.integrations().meta;
await addResource(ctx, "integration", "Meta", { ...d.data, slug: "meta-ads-walkthrough8" }, d.secret);

test("公共本体 v0 + 空场景：一起发布（确认卡写明两者），场景引用这次搭的类型；发布后问数能用公共本体的指标", async () => {
  const r = await applyPackFor(ctx, "meta", { integrationId: "meta-ads-walkthrough8", settings: {} });
  const core = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { changes: mergeFragment(core.data.draft, r.fragment) as never });
  const c1 = await getOntology(ctx, "core");
  await patchOntology(ctx, "core", { settings: { ...c1.data.settings, values: { ...r.settings, meta_account_id: "act_1001" } } as never });
  const scn = await createScenario(ctx, { name: "Meta 投放日常监控", slug: "meta_watch", uses: [] });

  const bundle = await coreBundleFor(ctx, scn.id);
  assert.ok(bundle, "场景空、公共本体有未发布的改动：要一起发布");
  assert.equal(bundle!.core.v, 1);
  const typeNames = ((await getOntology(ctx, "core")).data.draft.types as ObjectTypeDef[]).map((t) => t.name).sort();
  assert.deepEqual([...bundle!.uses].sort(), typeNames);
  assert.equal(bundle!.titles.length, typeNames.length);

  const out = await publishWithCore(ctx, scn.id, bundle!, {});
  assert.equal(out.core.v, 1);
  assert.equal(out.scenario?.v, 1, out.scenarioError ?? "");
  const coreAfter = await getOntology(ctx, "core");
  assert.equal(coreAfter.data.v, 1);
  const s = await getOntology(ctx, scn.id);
  assert.deepEqual([...(s.data.published?.uses ?? [])].sort(), typeNames);
  // 问数：场景绑定的运行时里有指标（不是「没有查数工具」）
  const rt = await loadRuntime(ctx, { ids: [scn.id] });
  assert.ok(rt.metrics.size > 0, "场景能用公共本体的指标");
  assert.ok(rt.types.size >= typeNames.length);
  // 发布后没有要一起发布的了
  assert.equal(await coreBundleFor(ctx, scn.id), null);
});

test("公共本体已发布、场景有自己的内容：不捆绑", async () => {
  const scn = await createScenario(ctx, { name: "另一个", slug: "other", uses: ["campaign"] });
  assert.equal(await coreBundleFor(ctx, scn.id), null);
});
