// 分组规则（计划 M2-7）：预览命中（写成句子）→ 确认后才生效（关联勾选的、规则进草稿）→ 发布后按规则归类新活动；
// 前缀和正则；命中多个营销活动的不建关系；目标不存在 / 写法不对要说清。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
await setupTestDb("ontology-grouping");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { previewGroupingRule, confirmGroupingRule, applyGroupingRules } = await import("../server/ontology/grouping.ts");
const { checkDrift } = await import("../server/ontology/drift.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { linkedIds } = await import("../server/ontology/links.ts");
const { noteText } = await import("../shared/ontology/build/profile.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_group", userId: "u_group", name: "Group" });
await addFakeIntegrations(ctx, fake, ["meta"]);
seedDouble11(fake);
await publishDtcCore(ctx, (d) => {
  // 只用 Meta：别的来源不接
  for (const t of d.types) if (t.sources) t.sources = t.sources.filter((s) => s.integration === "meta-ads");
  d.types = d.types.filter((t) => t.origin === "native" || t.sources?.length);
  const names = new Set(d.types.map((t) => t.name));
  d.links = d.links.filter((l) => names.has(l.from) && names.has(l.to));
  d.measures = d.measures.filter((m) => names.has(m.on));
  const ms = new Set(d.measures.map((m) => m.name));
  d.metrics = d.metrics.filter((m: any) => m.reuse || [m.measure, m.numerator, m.denominator].filter(Boolean).every((x: string) => ms.has(x)));
  d.metrics = d.metrics.filter((m: any) => m.type !== "derived");
  d.constraints = d.constraints.filter((c) => names.has(c.on));
  d.guidance = d.guidance.filter((g) => !g.on || names.has(g.on));
  d.actions = d.actions.filter((a) => !a.on || names.has(a.on));
});
const irt = await loadInstanceRuntime(ctx.workspaceId);
const d11 = (await insertObject(ctx, irt, "marketing_initiative", { code: "d11", name: "双 11" })).object;
await insertObject(ctx, irt, "marketing_initiative", { code: "brand", name: "品牌" });

const linked = async () => [...(await linkedIds(ctx, "initiative_campaigns", [d11._oid as string], "out")).values()].flat();
const rule = { target: { key: "d11" }, match: { property: "name", prefix: "双11 Meta" } };

test("预览：句子 + 命中列表；还没生效", async () => {
  const p = await previewGroupingRule(ctx, rule);
  assert.equal(noteText(p.sentence, "zh"), "名称以「双11 Meta」开头的广告活动 → 归入营销活动「双 11」");
  assert.equal(p.matches.length, 8);
  assert.equal(p.total, 9, "日常拉新没命中");
  assert.equal(p.rule.link, "initiative_campaigns");
  assert.equal(p.rule.target.type, "marketing_initiative");
  assert.deepEqual(await linked(), []);
});

test("确认后才生效：只关联勾选的，规则写进草稿（未发布）", async () => {
  const p = await previewGroupingRule(ctx, rule);
  const pick = p.matches.slice(0, 5).map((m) => m.oid);
  const r = await confirmGroupingRule(ctx, rule, pick);
  assert.equal(r.linked, 5);
  assert.ok(r.ruleSaved);
  assert.equal((await linked()).length, 5);
  const data = (await getOntology(ctx, "core")).data as any;
  assert.equal(data.draft.groupingRules.length, 1);
  assert.equal(data.published.groupingRules?.length ?? 0, 0);
  // 再预览：5 个已归入，3 个待关联
  const again = await previewGroupingRule(ctx, rule);
  assert.equal(again.already.length, 5);
  assert.equal(again.matches.length, 3);
});

test("发布后按规则归类剩下的和新活动；命中多个营销活动的不建", async () => {
  // 发布时就按已发布的规则归类已有的（会话里提的规则不归类已有数据：走查 walk-final3）
  await publish(ctx, "core");
  assert.equal((await linked()).length, 8, "发布即归类剩下的 3 个");
  const g = await applyGroupingRules(ctx);
  assert.equal(g.linked.length, 0, "重复跑不重复建");
  assert.deepEqual(g.unmatched, ["日常拉新"]);
  // 新活动：检查变化里归类，句子写人话
  fake.meta.campaigns.push({ id: "238500000010", name: "双11 Meta m10", status: "ACTIVE" });
  const r = await checkDrift(ctx);
  const grouped = r.items.find((i) => i.kind === "grouped")!;
  assert.equal(grouped.status, "applied");
  assert.equal(noteText(grouped.text, "zh"), "按分组规则把 1 个广告活动归进了营销活动：双 11 1");
  // 冲突：再来一条指向「品牌」的规则也命中新活动
  await confirmGroupingRule(ctx, { target: { key: "brand" }, match: { property: "name", regex: "m11$" } }, []);
  await publish(ctx, "core");
  fake.meta.campaigns.push({ id: "238500000011", name: "双11 Meta m11", status: "ACTIVE" });
  const g2 = await applyGroupingRules(ctx);
  assert.equal(g2.linked.length, 0);
  assert.deepEqual(g2.conflicts, [{ member: "双11 Meta m11", targets: ["双 11", "品牌"] }]);
  const r2 = await checkDrift(ctx);
  assert.ok(r2.items.some((i) => i.kind === "grouping_conflict" && i.status === "pending"));
});

test("目标不存在、写法不对：说清楚", async () => {
  await assert.rejects(previewGroupingRule(ctx, { target: { key: "nope" }, match: { property: "name", prefix: "x" } }), (e: any) => e.code === "target_missing");
  await assert.rejects(previewGroupingRule(ctx, { target: { key: "d11" }, match: { property: "name", regex: "(?<=a)b" } }), (e: any) => e.code === "invalid_rule");
  await assert.rejects(previewGroupingRule(ctx, { target: { key: "d11" }, match: { property: "ghost", prefix: "x" } }), (e: any) => e.code === "unknown_prop");
  await assert.rejects(previewGroupingRule(ctx, { target: { key: "d11" }, match: { property: "name" } }), (e: any) => e.code === "invalid_rule");
});

test("规则先进了已发布的定义、目标后导入：导入营销活动后按规则归类（发布 → 导入 → 马上能按营销活动算）", async () => {
  const { storeAssetBytes } = await import("../server/engine/assets.ts");
  const { startImport, runImport } = await import("../server/ontology/import.ts");
  const { saveDraft } = await import("../server/ontology/defs.ts");
  const cur = await getOntology(ctx, "core");
  const draft = (cur.data as any).draft;
  await saveDraft(ctx, "core", { definition: { ...draft, groupingRules: [...(draft.groupingRules ?? []), { name: "d12_campaigns", title: "双 12 的广告活动", link: "initiative_campaigns", target: { type: "marketing_initiative", key: "d12" }, match: { property: "name", prefix: "双12" } }] }, expectedDraftHash: (cur.data as any).draftHash });
  fake.meta.campaigns.push({ id: "238500000012", name: "双12 Meta a", status: "ACTIVE" }, { id: "238500000013", name: "双12 Meta b", status: "ACTIVE" });
  await publish(ctx, "core");
  const sha = await storeAssetBytes(ctx, new TextEncoder().encode("code,name\nd12,双 12\n"));
  const started = await startImport(ctx, { file: { kind: "stored", sha, name: "营销活动.csv", mimeType: "text/csv" }, type: "marketing_initiative" });
  const done = await runImport(ctx, started.run.id);
  assert.equal(done.status, "done", JSON.stringify(done));
  const irt2 = await loadInstanceRuntime(ctx.workspaceId);
  void irt2;
  const { OntoObjects } = await import("../server/db/entities.ts");
  const { repo } = await import("../server/db/data-source.ts");
  const d12 = (await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, type: "marketing_initiative" } })).find((r) => r.key === "d12")!;
  assert.ok(d12, "导入了双 12");
  const got = [...(await linkedIds(ctx, "initiative_campaigns", [d12.id], "out")).values()].flat();
  assert.equal(got.length, 2, "导入后两个「双12」开头的广告活动归进了双 12");
});
