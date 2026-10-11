// 夹具 dtc-core（计划 M1-11）：走查与测试共用的 DTC 公共本体。8 个对象类型、9 个指标；
// 验证规则「营销活动最多包含 50 个广告活动」：第 51 个关联被拒绝。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, dtcCore, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-fixture-dtc");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { link } = await import("../server/ontology/links.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_fixture", userId: "u_fixture", name: "Fixture" });

test("夹具的规模：8 个对象类型、9 个指标，营销活动带「最多包含 50 个广告活动」验证规则", () => {
  const def = dtcCore();
  assert.equal(def.types.length, 8);
  assert.equal(def.metrics.length, 9);
  const c = def.constraints.find((x) => x.name === "max_campaigns");
  assert.ok(c, "缺少 max_campaigns 验证规则");
  assert.equal(c.on, "marketing_initiative");
  assert.equal(c.severity, "error");
  assert.equal(c.check, "count(link.initiative_campaigns) <= 50");
});

test("一个营销活动关联到第 51 个广告活动时被验证规则拒绝，前 50 个照常", async () => {
  await addFakeIntegrations(ctx, fake);
  const coreId = await publishDtcCore(ctx);
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11" });
  const campaign = (i: number) => objectId(ctx.workspaceId, "campaign", `meta|c${i}`);
  for (let i = 1; i <= 50; i++) await link(ctx, rt, "initiative_campaigns", d11._oid, campaign(i));
  await assert.rejects(
    () => link(ctx, rt, "initiative_campaigns", d11._oid, campaign(51)),
    (e: Error & { status?: number }) => {
      assert.match(e.message, /最多包含 50 个广告活动/);
      return true;
    },
  );
});
