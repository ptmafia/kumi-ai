// 确认卡预览把同一批提交里的设置算进去（走查 walk-final3：套起步模板时，模板带着 meta_account_id，
// 确认卡上「ROAS 连续走低」却写「来源要用设置 meta_account_id，本体设置里还没填」）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-preview-settings");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { changesPreview } = await import("../server/ontology/change-tools.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const { packSettingDefaults } = await import("../server/ontology/packs/index.ts");
const { mergeFragment } = await import("../shared/ontology/merge.ts");
const { emptyDef } = await import("../shared/ontology/types.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { getOntology } = await import("../server/ontology/defs.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_prev_set", userId: "u_prev_set", name: "Prev" });
await addFakeIntegrations(ctx, fake, ["meta"]);
seedDouble11(fake);
const slug = String(fake.integrations().meta.data.slug);

test("loadRuntime：settings 覆盖按本体 id 换掉库里的设置（试算还没保存的设置）", async () => {
  const id = (await getOntology(ctx, "core")).id;
  const rt = await loadRuntime(ctx, { ids: [id] }, { draft: true, settings: { [id]: { values: { meta_account_id: "act_x" } } } });
  assert.equal(rt.settings.values.meta_account_id, "act_x");
});

test("模板变更确认卡：分群预览按同一批提交里的设置算，不再误报「本体设置里还没填」", async () => {
  const settings = { ...packSettingDefaults("meta"), meta_account_id: FAKE_IDS.metaAccount };
  const def = templateCore(templateOf("dtc"), { platforms: { meta: slug }, settings, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  const changes = [
    ...mergeFragment(emptyDef(), def).map(({ id: _i, group: _g, ...c }: any) => c),
    ...Object.entries(settings).map(([k, v]) => ({ op: "update", kind: "setting", name: `values.${k}`, value: v })),
  ];
  const tc = { ctx: { ...ctx, trusted: false }, sessionId: "session_prev_none", runId: "run_prev_none", labels: new Map(), approvalPolicy: new Map() } as any;
  const p = await changesPreview(tc, { changes });
  const segs = (p.data as any).segments as any[];
  assert.ok(segs?.length, "确认卡上有分群预览");
  for (const s of segs) assert.doesNotMatch(JSON.stringify(s.error ?? ""), /还没填/, `${s.title}：${JSON.stringify(s.error)}`);
  const slump = segs.find((s) => s.name === "roas_slump");
  assert.equal(slump.error, undefined, JSON.stringify(slump.error));
  assert.equal(typeof slump.count, "number");
});

const settingItems = async (session: string, changes: unknown[]) => {
  const tc = { ctx: { ...ctx, trusted: false }, sessionId: session, runId: "run_" + session, labels: new Map(), approvalPolicy: new Map() } as any;
  const p = await changesPreview(tc, { changes });
  return ((p.data as any).groups as { section: string; items: any[] }[]).flatMap((g) => g.items.map((i) => ({ ...i, group: g.section })));
};

test("数据包设置的确认卡：显示业务名、技术名收进技术细节；改口径的设置放进「口径」组并写清影响（演示走查）", async () => {
  const all = await settingItems("session_prev_set2", [
    { op: "update", kind: "setting", name: "values.meta_conversion_action", value: "offsite_conversion.fb_pixel_purchase" },
    { op: "update", kind: "setting", name: "values.shopify_low_stock_threshold", value: "3" },
    { op: "update", kind: "setting", name: "values.meta_account_currency", value: "JPY" },
  ]);
  const conv = all.find((i) => i.name === "values.meta_conversion_action");
  assert.equal(conv.group, "metric", "口径改动放进「口径」组");
  assert.equal(conv.title, "Meta 购买转化的统计口径");
  assert.equal(conv.setting.key, "meta_conversion_action");
  assert.match(conv.setting.impact, /ROAS/);
  assert.equal(conv.setting.default, "omni_purchase", "原来没填，按默认值算");
  const business = conv.rows.filter((r: any) => !r.tech);
  assert.deepEqual(business.map((r: any) => r.words?.after), [["Pixel 购买"]]);
  assert.deepEqual(conv.rows.filter((r: any) => r.tech).map((r: any) => [r.field, r.after]), [["meta_conversion_action", "offsite_conversion.fb_pixel_purchase"]]);
  const low = all.find((i) => i.name === "values.shopify_low_stock_threshold");
  assert.equal(low.group, "metric");
  assert.equal(low.title, "低库存阈值");
  assert.match(low.setting.impact, /低库存款数/);
  // 不改口径的设置（账户币种）照旧在「设置」组，也用业务名
  const cur = all.find((i) => i.name === "values.meta_account_currency");
  assert.equal(cur.group, "setting");
  assert.equal(cur.title, "Meta 广告账户币种");
  assert.equal(cur.setting.impact, undefined);
});

test("数据包设置写的就是默认值（空 → 默认）：写明数字不变，不当成口径改动吓人", async () => {
  const all = await settingItems("session_prev_set3", [{ op: "update", kind: "setting", name: "values.meta_conversion_action", value: "omni_purchase" }]);
  const conv = all.find((i) => i.name === "values.meta_conversion_action");
  assert.equal(conv.group, "metric");
  assert.equal(conv.setting.unchanged, true);
  assert.match(conv.setting.impact, /数字不变/);
});
