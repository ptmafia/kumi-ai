// 应用读本体（P1 设计 §5；计划 N8）：kumi.ontology 的能力（server/engine/apps/ontology-capability.ts）。三库都跑。
// - describe 按授权裁剪（只看声明并授权的本体；动作只有声明的）；本体没发布 / 被删 → 空和原因；
// - query：where 用 kumi.tables 写法、segment、mine（= 我负责的）；出处文字；
// - metric 与 Agent 的 compute_metric（同一个 metricResult）同参数结果与出处逐字相同；mine；
// - 使用者看不到声明的本体 → 403「你还不能查看本体…，请找它的负责人」；没授权 → 403 permission_denied；
// - action：不带 confirmed 只返回确认卡（不执行），带了才执行；审计 via app:<ref>；要评审时提交评审（不执行）；成员不能执行；
// - 限流沿用每个应用每人每分钟 120 次。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.APP_INVOKE_PER_MINUTE;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, META_PROMO, GOOGLE_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("apps-ontology-capability");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/action-review.ts");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const fake = await startFakePlatforms();
after(async () => {
  await platform.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Assets, Audit, AssetReviews, Users } = await import("../server/db/entities.ts");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability, _resetInvokeRateForTests, isConfirmationRequired, capabilityNames } = await import("../server/engine/apps/capabilities");
const { appDetail } = await import("../server/engine/apps/routes");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { metricResult } = await import("../server/ontology/tools.ts");
const { insertObject, getObject } = await import("../server/ontology/objects.ts");
const { link } = await import("../server/ontology/links.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { metricSourceLabel } = await import("../shared/ontology/labels.ts");
const { segmentUsage } = await import("../server/ontology/segments.ts");

const ws = "ws_apps_onto";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_ao_own", name: "Apps Onto" });
const editor = await addMember(ws, "u_ao_boss", "editor");
await repo(Users).update({ id: "u_ao_boss" }, { name: "王主管", email: "boss@example.com" });
const member = await addMember(ws, "u_ao_mem", "member");
await addFakeIntegrations(owner, fake);

const withOwnersAndActions = (d: OntologyDef) => {
  const ini = d.types.find((t) => t.name === "marketing_initiative")!;
  ini.properties.push({ name: "owner", title: "负责人", type: "user" } as never);
  ini.owner = { property: "owner" };
  d.types.find((t) => t.name === "campaign")!.owner = { from: "link.initiative_campaigns.owner" };
  d.segments = [{ name: "big_budget", title: "大预算营销活动", on: "marketing_initiative", where: "budget >= 4000" }];
  d.actions = [
    {
      name: "set_budget",
      title: "改预算",
      on: "marketing_initiative",
      kind: "internal",
      op: "update",
      parameters: { type: "object", properties: { amount: { type: "number", title: "预算" } }, required: ["amount"] },
      effects: [{ set: { budget: "{{params.amount}}" } }],
      review: { when: "params.amount > 9000", note: "预算超过 9,000 先请主管评审", reviewers: ["boss@example.com"] },
    },
    { name: "rename", title: "改名", on: "marketing_initiative", kind: "internal", op: "update", parameters: { type: "object", properties: { name: { type: "string", title: "名称" } }, required: ["name"] }, effects: [{ set: { name: "{{params.name}}" } }] },
  ] as never;
};
const coreId = await publishDtcCore(owner, withOwnersAndActions);
const promoId = await publishPromo(owner);
seedDouble11(fake);
const rt = await loadRuntime(owner, { ids: [coreId] });
const { object: d11 } = await insertObject(owner, rt, "marketing_initiative", { code: "d11", name: "双 11 大促", start_date: "2026-11-01", end_date: "2026-11-11", budget: 5000, owner: "u_ao_own" });
const { object: x12 } = await insertObject(owner, rt, "marketing_initiative", { code: "x12", name: "双 12", start_date: "2026-12-01", budget: 3000, owner: "u_ao_mem" });
const campaignOid = (platform: string, id: string) => objectId(ws, "campaign", `${platform}|${id}`);
for (const m of META_PROMO) await link(owner, rt, "initiative_campaigns", d11._oid, campaignOid("meta", metaCampaignId(m)));
for (const g of GOOGLE_PROMO) await link(owner, rt, "initiative_campaigns", d11._oid, campaignOid("google_ads", googleCampaignId(g)));
const NOV = { from: "2026-11-01", to: "2026-11-11" };

async function appWith(name: string, ontology: Record<string, unknown>, permissions: string[] = []) {
  const app = await publishTestApp(owner, name, { permissions, ontology } as never);
  const ref = apps.refOf(app.id);
  await apps.setVisibility(owner, ref, "workspace");
  return ref;
}
const call = (ctx: any, ref: string, cap: string, args: unknown = {}, o: { confirmed?: boolean; locale?: "zh" | "en" | "ja" } = {}) => invokeCapability(ctx, ref as any, cap, args, () => {}, undefined, undefined, o);

const coreApp = await appWith("onto-board", { use: ["core"], actions: ["set_budget", "rename"], segments: ["big_budget"] });
await apps.install(owner, coreApp, {});
await apps.install(member, coreApp, {});

test("注册了 kumi.ontology 的能力；授权页多两行：读取本体「…」、执行本体动作「…」（每次会先请你确认）", async () => {
  for (const n of ["ontology.describe", "ontology.query", "ontology.metric", "ontology.resolve", "ontology.action"]) assert.ok(capabilityNames().includes(n), n);
  const d = await appDetail(owner, coreApp, "zh");
  const labels = d.permissions.map((p: any) => p.label);
  assert.ok(labels.includes("读取公共本体（指标、对象）"), labels.join(" | "));
  assert.ok(labels.includes("执行本体动作「改预算」（每次会先请你确认）"), labels.join(" | "));
  const en = await appDetail(owner, coreApp, "en");
  assert.ok(en.permissions.some((p: any) => p.label === 'Run the ontology action "改预算" (asks you to confirm every time)'));
});

test("describe：只看声明并授权的本体（场景只带它用到的公共类型）；动作只有声明的", async () => {
  const all: any = await call(owner, coreApp, "ontology.describe");
  assert.equal(all.available, true);
  assert.ok(all.types.some((t: any) => t.name === "marketing_initiative"));
  assert.ok(all.types.some((t: any) => t.name === "customer"));
  assert.deepEqual(all.actions.map((a: any) => a.name).sort(), ["rename", "set_budget"]);
  assert.deepEqual(all.segments.map((s: any) => s.name), ["big_budget"]);
  // 只声明场景：公共本体只按场景依赖装进来，看不到公共本体的动作
  const promoApp = await appWith("onto-promo", { use: ["promo"] });
  await apps.install(owner, promoApp, {});
  const p: any = await call(owner, promoApp, "ontology.describe");
  // 场景看得到的公共指标和绑场景的 Agent 同一套范围（shared/ontology/scope.ts）：显式复用的 platform_roas、spend，
  // 加上度量全落在场景引用的公共类型上的（走查 10 阻断 2）
  assert.deepEqual(p.metrics.map((m: any) => m.name).sort(), ["net_sales", "orders", "platform_conversion_value", "platform_roas", "roas", "spend"], "场景复用的 + 引用的公共类型上的公共指标");
  assert.ok(!p.types.some((t: any) => t.name === "customer"), "场景没用到的公共类型看不到");
  assert.deepEqual(p.actions, []);
  // 带 type 看细节（与 Agent 的 describe_ontology 同一函数）
  const t: any = await call(owner, coreApp, "ontology.describe", { type: "marketing_initiative" });
  assert.equal(t.type.name, "marketing_initiative");
  assert.match(t.type.owner, /负责人/);
});

test("没授权：403 permission_denied；本体没发布 / 被删：describe 空和原因，读 409 ontology_unavailable", async () => {
  await apps.updateInstall(member, coreApp, { revoke: ["ontology.read:core"] });
  await assert.rejects(call(member, coreApp, "ontology.describe"), (e: any) => e.status === 403 && e.code === "permission_denied" && e.localized("zh") === "应用没有获得「读取公共本体（指标、对象）」权限");
  // 英文 / 日文界面：权限名跟着请求语言，不夹中文（稳定性走查 P3-3）
  await assert.rejects(call(member, coreApp, "ontology.describe", {}, { locale: "en" }), (e: any) => e.localized("en") === 'The app hasn\'t been granted the "Read the shared ontology (metrics, objects)" permission' && e.details?.label === "Read the shared ontology (metrics, objects)");
  await assert.rejects(call(member, coreApp, "ontology.describe", {}, { locale: "ja" }), (e: any) => e.localized("ja") === "アプリには「共通オントロジーを読み取る（指標、オブジェクト）」の権限が付与されていません");
  await apps.updateInstall(member, coreApp, { grant: ["ontology.read:core"] });
  const gone = await appWith("onto-gone", { use: ["nope_scene"] });
  await apps.install(owner, gone, {});
  const d: any = await call(owner, gone, "ontology.describe");
  assert.equal(d.available, false);
  assert.deepEqual(d.types, []);
  assert.match(d.reason, /nope_scene.*已经不在了/);
  await assert.rejects(call(owner, gone, "ontology.query", { type: "campaign" }), (e: any) => e.status === 409 && e.code === "ontology_unavailable");
  // 建了但没发布
  const { createScenario } = await import("../server/ontology/defs.ts");
  await createScenario(owner, { name: "草稿场景", slug: "draft_scene" });
  const draftApp = await appWith("onto-draft", { use: ["draft_scene"] });
  await apps.install(owner, draftApp, {});
  const dd: any = await call(owner, draftApp, "ontology.describe");
  assert.equal(dd.available, false);
  assert.match(dd.reason, /「草稿场景」还没有发布/);
  const en: any = await call(owner, draftApp, "ontology.describe", {}, { locale: "en" });
  assert.doesNotMatch(en.reason, /还没有发布/);
});

test("使用者看不到声明的本体：403「你还不能查看本体…，请找它的负责人」", async () => {
  const promoApp = await appWith("onto-private", { use: ["promo"] });
  await apps.install(member, promoApp, {});
  await repo(Assets).update({ id: promoId }, { visibility: "private" });
  try {
    await assert.rejects(call(member, promoApp, "ontology.describe"), (e: any) => e.status === 403 && e.code === "ontology_forbidden" && /你还不能查看本体「大促复盘」，请找它的负责人/.test(e.message));
    await assert.rejects(call(member, promoApp, "ontology.metric", { metric: "spend", period: NOV }), (e: any) => e.status === 403 && e.code === "ontology_forbidden");
  } finally {
    await repo(Assets).update({ id: promoId }, { visibility: "workspace" });
  }
});

test("query：where 用 kumi.tables 写法；segment；mine（我负责的）；出处文字", async () => {
  const r: any = await call(owner, coreApp, "ontology.query", { type: "marketing_initiative", where: { budget: { gte: 4000 } } });
  assert.deepEqual(r.rows.map((x: any) => x.code), ["d11"]);
  assert.equal(r.mode, "stored");
  assert.equal(r.source, "营销活动 · 团队维护");
  assert.equal(r.answerNotes, undefined, "给模型的说明不给应用");
  const eq: any = await call(owner, coreApp, "ontology.query", { type: "marketing_initiative", where: { code: "x12" } });
  assert.deepEqual(eq.rows.map((x: any) => x.code), ["x12"]);
  const seg: any = await call(owner, coreApp, "ontology.query", { type: "marketing_initiative", segment: "big_budget" });
  assert.deepEqual(seg.rows.map((x: any) => x.code), ["d11"]);
  assert.equal(seg.segment.title, "大预算营销活动");
  assert.match(seg.source, /^营销活动 · 分群：大预算营销活动 v\d+ · 团队维护$/);
  const mine: any = await call(member, coreApp, "ontology.query", { type: "marketing_initiative", mine: true });
  assert.deepEqual(mine.rows.map((x: any) => x.code), ["x12"]);
  // 实时类型：广告活动跟着营销活动的负责人；来源写「实时 · 含 …」
  const camp: any = await call(owner, coreApp, "ontology.query", { type: "campaign", mine: true, limit: 200 });
  assert.equal(camp.mode, "live");
  assert.equal(camp.rows.length, META_PROMO.length + GOOGLE_PROMO.length);
  assert.match(camp.source, /^广告活动 · 实时 · 含 /);
  const en: any = await call(owner, coreApp, "ontology.query", { type: "marketing_initiative" }, { locale: "en" });
  assert.equal(en.source, "Marketing initiative · Maintained in Kumi".replace("Marketing initiative", en.typeTitle));
  await assert.rejects(call(owner, coreApp, "ontology.query", { type: "nope" }), (e: any) => e.status === 400 && e.code === "unknown_type");
});

test("metric：与 Agent 的 compute_metric 同参数结果与出处逐字相同；按界面语言写出处；mine", async () => {
  const args = { metric: "platform_roas", period: NOV, groupBy: ["platform"], filters: { marketing_initiative: d11._oid } };
  const agentSide: any = await metricResult(owner, await loadRuntime(owner, { ids: [coreId] }), args);
  const appSide: any = await call(owner, coreApp, "ontology.metric", args);
  assert.deepEqual(appSide.rows, agentSide.rows);
  assert.deepEqual(appSide.total, agentSide.total);
  assert.equal(appSide.source, agentSide.source);
  assert.deepEqual({ ...appSide.provenance, fetchedAt: 0 }, { ...agentSide.provenance, fetchedAt: 0 });
  assert.equal(appSide.v, agentSide.ontology.v);
  assert.equal(appSide.answerNotes, undefined);
  // 来源行不写版本号；标题里已有「平台口径」时不重复（乔布斯评审 P2-3）
  assert.match(appSide.source, /^ROAS（平台口径） · 实时 · 含 /);
  const en: any = await call(owner, coreApp, "ontology.metric", args, { locale: "en" });
  assert.equal(en.source, metricSourceLabel(en.provenance, "en"));
  assert.match(en.source, /Platform/);
  // 我负责的：成员负责的「双 12」没有广告活动 → 合计为空；所有者负责的「双 11」= 指定双 11
  const mineOwner: any = await call(owner, coreApp, "ontology.metric", { metric: "spend", period: NOV, mine: true });
  const d11Spend: any = await call(owner, coreApp, "ontology.metric", { metric: "spend", period: NOV, filters: { marketing_initiative: d11._oid } });
  assert.equal(mineOwner.total.value, d11Spend.total.value);
  const mineMember: any = await call(member, coreApp, "ontology.metric", { metric: "spend", period: NOV, mine: true });
  assert.ok(!mineMember.total.value, JSON.stringify(mineMember.total));
  // 分群：出处写分群名（版本号不进来源行，乔布斯评审 P2-3）
  const seg: any = await call(owner, coreApp, "ontology.metric", { metric: "spend", period: NOV, segment: "big_budget" });
  assert.match(seg.source, /分群：大预算营销活动 · /);
});

test("resolve：候选列表", async () => {
  const c: any = await call(owner, coreApp, "ontology.resolve", { text: "双 11", type: "marketing_initiative" });
  assert.ok(Array.isArray(c));
  assert.equal(c[0]._oid, d11._oid);
});

test("action：不带 confirmed 只返回确认卡（同一张动作确认卡），不执行；带了才执行，审计 via app:<ref>", async () => {
  const args = { name: "rename", object: d11._oid, params: { name: "双 11 大促（新）" } };
  let confirm: any;
  await assert.rejects(call(owner, coreApp, "ontology.action", args), (e: any) => (isConfirmationRequired(e) ? ((confirm = e.details.confirm), true) : false));
  assert.equal(confirm.preview.component, "diff");
  assert.equal(confirm.preview.data.ontologyAction.name, "rename");
  assert.deepEqual(confirm.preview.editable, ["/params/name"]);
  assert.deepEqual(confirm.args, args);
  assert.match(confirm.label, /onto-board · 本体动作 · 改名/);
  assert.equal((await getObject(owner, rt, d11._oid))!.name, "双 11 大促", "没确认不执行");
  const done: any = await call(owner, coreApp, "ontology.action", { ...args, params: { name: "双 11 大促（改过）" } }, { confirmed: true });
  assert.equal(done.ok, true);
  assert.deepEqual(done.object, { _oid: d11._oid, title: "双 11 大促（改过）" }, "结果里是改完之后的名字（P1 走查：改名后应用显示的还是旧名字）");
  assert.equal((await getObject(owner, rt, d11._oid))!.name, "双 11 大促（改过）");
  const row = (await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.action" } })).map((r) => JSON.parse(r.detail)).pop();
  assert.equal(row.via, `app:${coreApp}`);
  assert.equal(row.action, "rename");
  await call(owner, coreApp, "ontology.action", { ...args, params: { name: "双 11 大促" } }, { confirmed: true });
});

test("action：要评审时确认后提交评审，不执行；违反检查 400；成员不能执行；没声明的动作 403", async () => {
  const big = { name: "set_budget", object: d11._oid, params: { amount: 12000 } };
  let confirm: any;
  await assert.rejects(call(owner, coreApp, "ontology.action", big), (e: any) => (isConfirmationRequired(e) ? ((confirm = e.details.confirm), true) : false));
  assert.ok(confirm.preview.data.ontologyAction.warnings.some((w: any) => /评审/.test(w.message) && w.params.names === "王主管"));
  const r: any = await call(owner, coreApp, "ontology.action", big, { confirmed: true });
  assert.equal(r.submitted, true);
  assert.deepEqual(r.reviewers, ["王主管"]);
  assert.match(r.message, /已提交「王主管」评审/);
  assert.equal((await getObject(owner, rt, d11._oid))!.budget, 5000, "评审前不执行");
  const review = await repo(AssetReviews).findOneBy({ id: r.reviewId });
  assert.ok(review);
  const audit = (await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.action.review" } })).map((x) => JSON.parse(x.detail));
  assert.ok(audit.some((x) => x.via === `app:${coreApp}` && x.phase === "submit"));
  // 不要评审的金额：直接执行
  await call(owner, coreApp, "ontology.action", { ...big, params: { amount: 6000 } }, { confirmed: true });
  assert.equal((await getObject(owner, rt, d11._oid))!.budget, 6000);
  await assert.rejects(call(owner, coreApp, "ontology.action", { name: "rename", object: "o_nope", params: { name: "x" } }), (e: any) => e.status === 400 && e.code === "action_check");
  await assert.rejects(call(member, coreApp, "ontology.action", { name: "rename", object: d11._oid, params: { name: "x" } }), (e: any) => e.status === 403 && /编辑本体的权限/.test(e.message));
  await assert.rejects(call(owner, coreApp, "ontology.action", { name: "remove_all", object: d11._oid }), (e: any) => e.status === 403 && e.code === "permission_denied");
  void editor;
});

test("segmentUsage：声明了 ontology.use 且用到这个分群的已发布应用（约）", async () => {
  const u = await segmentUsage(owner, coreId, "big_budget");
  assert.equal(u.apps, 1);
  assert.equal((await segmentUsage(owner, coreId, "other")).apps, 0);
});

test("做应用的 Agent：工作空间有已发布本体时多一个只读的 describe_ontology（全部已发布本体，按使用者权限裁剪）；Agent 已绑定本体时不另加", async () => {
  const { compileAppBuilderOntologyTool } = await import("../server/engine/apps/ontology-capability");
  const kit = { check: async () => {}, markReadOnly: (tc: any, n: string, k: string) => tc.readOnly.set(n, k), markIdempotent: () => {}, textResult: (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v) }], details: {} }) } as any;
  const tcOf = (ctx: any, ontology: any = null) => ({ ctx, ontology, labels: new Map(), approvalPolicy: new Map(), readOnly: new Map() }) as any;
  const tc = tcOf(owner);
  const tool: any = await compileAppBuilderOntologyTool(tc, kit);
  assert.equal(tool.name, "describe_ontology");
  assert.equal(tc.approvalPolicy.get("describe_ontology")(), false);
  assert.equal(tc.readOnly.get("describe_ontology"), "local");
  assert.match(tool.description, /kumi\.ontology\.metric/);
  const out = JSON.parse((await tool.execute("c1", {}, undefined, tc, undefined, {})).content[0].text);
  assert.ok(out.types.some((t: any) => t.name === "marketing_initiative"));
  assert.ok(out.ontology.scenarios.some((x: any) => x.slug === "promo"));
  assert.match(out.appNote, /ontology\.use/);
  // 成员看不到私有场景：裁掉
  await repo(Assets).update({ id: promoId }, { visibility: "private" });
  try {
    const mt = tcOf(member);
    const m: any = await compileAppBuilderOntologyTool(mt, kit);
    const o = JSON.parse((await m.execute("c2", {}, undefined, mt, undefined, {})).content[0].text);
    assert.ok(!o.ontology.scenarios.some((x: any) => x.slug === "promo"));
  } finally {
    await repo(Assets).update({ id: promoId }, { visibility: "workspace" });
  }
  // 已绑定本体（已有 describe_ontology）：不另加
  assert.equal(await compileAppBuilderOntologyTool(tcOf(owner, rt), kit), null);
  // 没有已发布本体的工作空间：没有这个工具
  const { ctx: empty } = await seedWorkspace({ workspaceId: "ws_apps_onto_empty", userId: "u_ao_empty", name: "Empty" });
  assert.equal(await compileAppBuilderOntologyTool(tcOf(empty), kit), null);
});

test("限流沿用每个应用每人每分钟 120 次", async () => {
  await _resetInvokeRateForTests();
  for (let i = 0; i < 120; i++) await call(owner, coreApp, "ontology.describe", { action: "rename" });
  await assert.rejects(call(owner, coreApp, "ontology.describe", { action: "rename" }), (e: any) => e.status === 429);
  await _resetInvokeRateForTests();
});

void x12;
