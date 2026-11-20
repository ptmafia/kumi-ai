/**
 * 本体发布（计划 M1-4「发布流程」，设计 §1.9 每一行）：加可选属性通过、改主键拒绝、去掉属性 = 停用、
 * 公共本体删掉被场景引用的属性被拒并列出场景、同名指标没声明被拒、stored / 含个人信息的团队维护类型被拒、
 * 指标版本 2 → 3、回滚后 v 递增、来源集成要存在且已发布、注册的检查、权限与乐观锁、已发布定义缓存。三库都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows, countRows } from "./helpers/db.ts";
import { coreDef, scenarioDef, mut, prop } from "./helpers/ontology-defs.ts";
import type { MetricDef, OntologyAssetData, OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-publish");
after(teardownTestDb);
const { addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const { saveDraft, getOntology, createScenario } = await import("../server/ontology/defs.ts");
const { publish, publishCheck, rollback, versions, registerPublishCheck, STORAGE_REASON, ATTRIBUTION_REASON } = await import("../server/ontology/publish.ts");
const { currentPublished, clearRuntimeCache, runtimeCacheSize } = await import("../server/ontology/runtime-cache.ts");

const ws = "ws_onto_pub";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_op_owner", name: "OP" });
const editor = await addMember(ws, "u_op_editor", "editor");
// 来源用的系统集成（已发布、有标准读动作）
await addResource(owner, "integration", "Meta Ads", { slug: "meta-ads", status: "ready", actions: [{ name: "list_campaigns" }, { name: "get_insights" }] });

const data = async (ref: string): Promise<OntologyAssetData> => (await getOntology(owner, ref)).data;
const put = async (ref: string, def: OntologyDef) => saveDraft(owner, ref, { definition: def, expectedDraftHash: (await data(ref)).draftHash });
const blocked = async (fn: () => Promise<unknown>, pred: (p: any) => boolean, label: string) => {
  await assert.rejects(fn, (e: any) => {
    assert.equal(e.status, 409, `${label}：${e.message}`);
    assert.equal(e.code, "publish_blocked");
    assert.ok(e.details.problems.some(pred), `${label}：${JSON.stringify(e.details.problems)}`);
    return true;
  });
};
const metric = (d: OntologyDef | null, name: string) => d?.metrics.find((m) => "name" in m && m.name === name) as MetricDef;
/** 公共本体：DTC 示例 + 一个自有口径的 ROAS（带归因 → 暂不可算） */
const core1 = (): OntologyDef =>
  mut(coreDef(), (d) => {
    d.metrics.push({ name: "roas", title: "ROAS", description: "自有口径", type: "ratio", numerator: "conversion_value", denominator: "spend", dimensions: ["platform"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "ratio", attribution: { window: "7d_click" } });
  });

test("公共本体 v1：通过发布检查；槽位、指标版本 1、可算性（带归因的暂不可算）", async () => {
  await put("core", core1());
  const check = await publishCheck(owner, "core");
  assert.deepEqual(check.problems, []);
  assert.equal(check.v, 1);
  assert.equal(check.plan.metricVersions.platform_roas.from, null);
  assert.equal(check.plan.metricVersions.platform_roas.to, 1);
  const r = await publish(owner, "core", { expectedDraftHash: (await data("core")).draftHash });
  assert.equal(r.v, 1);
  const d = await data("core");
  assert.equal(d.v, 1);
  assert.equal(d.draftHash, d.publishedHash, "发布后没有未发布的改动");
  const campaign = d.published!.types.find((t) => t.name === "campaign")!;
  assert.ok(campaign.properties.find((p) => p.name === "name")!.slot, "索引属性分配了槽位");
  assert.equal(metric(d.published, "platform_roas").version, 1);
  assert.deepEqual(metric(d.published, "platform_roas").availability, { live: true });
  // 分子分母都在花费上（conversion_value ÷ spend）：没有订单可归因，同步也算不了（S 按需同步）
  assert.deepEqual(metric(d.published, "roas").availability, { live: false, reason: ATTRIBUTION_REASON });
  assert.equal(await countRows("onto_versions", { workspaceId: ws, v: 1 }), 1);
});

test("加可选属性：自动类，发布通过；没有改动时不能发布", async () => {
  await put("core", mut((await data("core")).draft, (d) => d.types[0].properties.push(prop("objective", "text"))));
  const check = await publishCheck(owner, "core");
  assert.deepEqual(check.problems, []);
  const add = check.plan.changes.find((c) => c.kind === "property" && c.name === "objective")!;
  assert.equal(add.class, "auto");
  const r = await publish(owner, "core");
  assert.equal(r.v, 2);
  await assert.rejects(() => publish(owner, "core"), (e: any) => e.status === 400);
});

test("改主键拒绝；改回来就好", async () => {
  const good = (await data("core")).draft;
  await put("core", mut(good, (d) => (d.types.find((t) => t.name === "marketing_initiative")!.primaryKey = ["key", "name"])));
  await blocked(() => publish(owner, "core"), (p) => p.code === "pk_changed", "改主键");
  await put("core", good);
});

test("去掉属性 = 停用：数据保留、槽位不变", async () => {
  const before = (await data("core")).published!.types.find((t) => t.name === "campaign")!.properties.find((p) => p.name === "utm_campaign")!;
  await put("core", mut((await data("core")).draft, (d) => (d.types[0].properties = d.types[0].properties.filter((p) => p.name !== "utm_campaign"))));
  const r = await publish(owner, "core");
  assert.equal(r.v, 3);
  const after1 = (await data("core")).published!.types.find((t) => t.name === "campaign")!.properties.find((p) => p.name === "utm_campaign")!;
  assert.equal(after1.retired, true);
  assert.equal(after1.slot, before.slot);
});

test("场景：引用公共本体发布；同名指标没声明被拒，复用或声明场景口径就好", async () => {
  const s = await createScenario(editor, { name: "大促", slug: "big_promo", uses: ["campaign"] });
  const def = mut(scenarioDef(), (d) => {
    d.measures.push({ name: "objective_count", on: "campaign", agg: "count_distinct", property: "objective", title: "有目标的活动" });
    d.metrics.push({ name: "objective_total", title: "目标数", description: "", type: "simple", measure: "objective_count", dimensions: ["platform"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" });
  });
  await saveDraft(editor, s.id, { definition: def, expectedDraftHash: (await getOntology(editor, s.id)).data.draftHash });
  const r = await publish(editor, s.id);
  assert.equal(r.v, 1, "场景所有者能发布场景");
  // 和公共指标同名、没声明
  const clash = mut(def, (d) => d.metrics.push({ ...metric(coreDef(), "spend_total"), name: "spend_total" }));
  await saveDraft(editor, s.id, { definition: clash, expectedDraftHash: (await getOntology(editor, s.id)).data.draftHash });
  await blocked(() => publish(editor, s.id), (p) => p.code === "metric_clash", "同名指标");
  const declared = mut(def, (d) => d.metrics.push({ ...metric(coreDef(), "spend_total"), name: "spend_total", overrides: "spend_total", reason: "大促按自然日" }));
  await saveDraft(editor, s.id, { definition: declared, expectedDraftHash: (await getOntology(editor, s.id)).data.draftHash });
  assert.deepEqual((await publishCheck(editor, s.id)).problems, []);
  await saveDraft(editor, s.id, { definition: def, expectedDraftHash: (await getOntology(editor, s.id)).data.draftHash });
});

test("公共本体删掉被场景引用的属性：拒绝，列出场景与引用处", async () => {
  await put("core", mut((await data("core")).draft, (d) => (d.types[0].properties = d.types[0].properties.filter((p) => p.name !== "objective"))));
  const check = await publishCheck(owner, "core");
  assert.equal(check.ok, false);
  assert.equal(check.plan.affectedScenarios.length, 1);
  assert.equal(check.plan.affectedScenarios[0].name, "大促");
  assert.ok(check.plan.affectedScenarios[0].issues.some((i) => i.path.startsWith("measures.")));
  await blocked(() => publish(owner, "core"), (p) => p.code === "breaks_scenario" && p.params.scenario === "大促", "公共本体删属性");
  await put("core", (await data("core")).published!);
});

test("stored 来源类型、含个人信息的团队维护类型：拒绝（同步与存储同意还没开放）", async () => {
  const base = (await data("core")).draft;
  await put("core", mut(base, (d) => (d.types[0].storage = "stored")));
  let check = await publishCheck(owner, "core");
  assert.ok(check.problems.some((p) => p.message === "来源类型保持实时查询；要存进 Kumi 时在对话里确认同步就行，不用改定义"), JSON.stringify(check.problems));
  assert.equal(check.plan.needsOwner, true);
  await put("core", mut(base, (d) => d.types.find((t) => t.name === "marketing_initiative")!.properties.push(prop("owner_email", "email", { pii: "contact" }))));
  check = await publishCheck(owner, "core");
  assert.equal(check.plan.needsOwner, true);
  assert.equal(check.ok, false);
  await blocked(() => publish(owner, "core"), (p) => p.code === "native_pii" || p.code === "needs_owner", "含个人信息");
  await put("core", base);
});

test("指标版本：口径变了 +1（2 → 3），只改标题不变", async () => {
  const bump = async (fn: (d: OntologyDef) => void) => {
    await put("core", mut((await data("core")).draft, fn));
    return publish(owner, "core");
  };
  const v0 = metric((await data("core")).published, "spend_total").version;
  assert.equal(v0, 1);
  await bump((d) => (d.measures.find((m) => m.name === "spend")!.filter = "spend > 0"));
  assert.equal(metric((await data("core")).published, "spend_total").version, 2);
  await put("core", mut((await data("core")).draft, (d) => (metric(d, "spend_total").dimensions = ["platform"])));
  const check = await publishCheck(owner, "core");
  assert.deepEqual(check.plan.metricVersions.spend_total, { from: 2, to: 3 });
  await publish(owner, "core");
  assert.equal(metric((await data("core")).published, "spend_total").version, 3);
  await bump((d) => (metric(d, "spend_total").title = "广告花费"));
  assert.equal(metric((await data("core")).published, "spend_total").version, 3);
  const list = await versions(owner, "core");
  assert.equal(list[0].metricVersions.spend_total, 3);
});

test("回滚：旧版本复制成草稿再发布，v 继续递增，记审计；会弄坏场景的版本回滚不了", async () => {
  const cur = await data("core");
  // v1 还没有场景用到的 objective：回滚会弄坏场景，拒绝
  await blocked(() => rollback(owner, "core", 1), (p) => p.code === "breaks_scenario", "回滚到 v1");
  const r = await rollback(owner, "core", 2);
  assert.equal(r.v, cur.v + 1);
  const d = await data("core");
  assert.equal(d.v, cur.v + 1);
  const v2 = (await findRows("onto_versions", { workspaceId: ws, v: 2 }))[0];
  const names = (def: OntologyDef) => def.types.map((t) => [t.name, t.properties.filter((p) => !p.retired).map((p) => p.name)]);
  // 版本定义在对象存储里（迁移 1758000080900）
  const { getBlobText } = await import("../server/blobs/store.ts");
  assert.deepEqual(names(d.published!), names(JSON.parse(await getBlobText(ws, v2.definitionSha))));
  const list = await versions(owner, "core");
  assert.equal(list[0].kind, "rollback");
  assert.equal(list[0].v, cur.v + 1);
  assert.ok((await findRows("audit", { workspaceId: ws, action: "ontology.rollback" })).length === 1);
  await assert.rejects(() => rollback(owner, "core", 99), (e: any) => e.status === 404);
});

test("来源的系统集成要存在、已发布、有这个动作", async () => {
  const base = (await data("core")).draft;
  await put("core", mut(base, (d) => (d.types[0].sources![0].integration = "google-ads")));
  assert.ok((await publishCheck(owner, "core")).problems.some((p) => p.code === "integration_missing"));
  await put("core", mut(base, (d) => (d.types[0].sources![0].action = "list_everything")));
  assert.ok((await publishCheck(owner, "core")).problems.some((p) => p.code === "integration_action"));
  await addResource(owner, "integration", "Draft Ads", { slug: "draft-ads", status: "draft", actions: [] });
  await put("core", mut(base, (d) => (d.types[0].sources![0].integration = "draft-ads")));
  assert.ok((await publishCheck(owner, "core")).problems.some((p) => p.code === "integration_draft"));
  await put("core", base);
});

test("注册的检查：problem 拒绝发布、warning 进检查结果", async () => {
  registerPublishCheck(async (input) => {
    if (input.next.description !== "门槛没过") return { warnings: [{ code: "gate", severity: "warn", path: "", message: "可答率 90%" }] };
    return { problems: [{ code: "gate", severity: "error", path: "", message: "可答率低于 80%" }] };
  });
  const base = (await data("core")).draft;
  await put("core", mut(base, (d) => (d.description = "门槛没过")));
  await blocked(() => publish(owner, "core"), (p) => p.code === "gate", "门槛");
  await put("core", mut(base, (d) => (d.description = "门槛过了")));
  const check = await publishCheck(owner, "core");
  assert.ok(check.warnings.some((w) => w.code === "gate"));
  await publish(owner, "core");
});

test("权限与乐观锁：编辑者能检查不能发布公共本体；草稿哈希对不上 409", async () => {
  await put("core", mut((await data("core")).draft, (d) => (d.description = "再改一次")));
  assert.ok((await publishCheck(editor, "core")).ok);
  await assert.rejects(() => publish(editor, "core"), (e: any) => e.status === 403);
  await assert.rejects(() => publish(owner, "core", { expectedDraftHash: "stale" }), (e: any) => e.status === 409 && e.code === "conflict" && !!e.details.draftHash);
  await publish(owner, "core", { expectedDraftHash: (await data("core")).draftHash });
});

test("已发布定义缓存：按 (本体, v) 取，命中后不重复读", async () => {
  clearRuntimeCache();
  const coreId = (await getOntology(owner, "core")).id;
  const cur = await currentPublished(ws, coreId);
  assert.equal(cur!.v, (await data("core")).v);
  assert.equal(cur!.definitionHash, (await data("core")).publishedHash);
  assert.equal(runtimeCacheSize(), 1);
  const again = await currentPublished(ws, coreId);
  assert.equal(again, cur, "同一个对象（缓存命中）");
  assert.equal(await currentPublished(ws, "ontology_nope"), null);
});
