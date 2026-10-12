// 检查变化（计划 M2-7）：假平台模拟字段增加、删除（改名）、类型变化、新取值、接口报错、对账突变，验证三类走向：
// auto → 自动发布新版本（句子写营销人员看得懂的话）；review → 写进草稿、待处理；报错 / 突变 → 待处理或提醒。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
await setupTestDb("ontology-drift");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { checkDrift, driftStatus } = await import("../server/ontology/drift.ts");
const { getOntology, listOntologies } = await import("../server/ontology/defs.ts");
const { noteText } = await import("../shared/ontology/build/profile.ts");
const { dateInZone } = await import("../shared/ontology/expr.ts");
const { addDays } = await import("../shared/ontology/time.ts");
const { addMember } = await import("./helpers/apps.ts");

const { ctx, workspaceId: ws } = await seedWorkspace({ workspaceId: "ws_onto_drift", userId: "u_drift", name: "Drift" });
await addMember(ws, "u_drift_mia", "member");
await addFakeIntegrations(ctx, fake);
seedDouble11(fake);
// 最近几天的花费（对账用同一段时间）
const today = dateInZone(Date.now(), "Asia/Shanghai");
for (const d of [addDays(today, -3), addDays(today, -2)]) fake.meta.insights.push({ campaign_id: metaCampaignId("m1"), campaign_name: "双11 Meta m1", date_start: d, spend: "100", account_currency: "CNY" });
await publishDtcCore(ctx, (d) => {
  const st = d.types.find((t) => t.name === "campaign")!.properties.find((p) => p.name === "status")!;
  st.type = "single_select";
  st.options = [{ value: "active" }, { value: "paused" }, { value: "enabled" }];
});

type Def = { v: number; published: any; draft: any; draftHash: string; publishedHash: string };
const data = async () => (await getOntology(ctx, "core")).data as unknown as Def;
const texts = (r: { items: { text: { message: string; params?: any }; status: string; kind: string }[] }, status?: string) => r.items.filter((i) => !status || i.status === status).map((i) => noteText(i.text, "zh"));
const campaigns = () => fake.meta.campaigns as unknown as Record<string, unknown>[];

test("第一次检查只记基线：没有字段类的发现，不发布", async () => {
  const before = (await data()).v;
  const r = await checkDrift(ctx);
  assert.ok(r.sources >= 8);
  assert.ok(!r.items.some((i) => ["field_added", "field_missing", "field_renamed", "type_changed"].includes(i.kind)), JSON.stringify(texts(r)));
  assert.equal(r.autoApplied, null);
  assert.equal((await data()).v, before);
  const d = await data();
  assert.equal(d.draftHash, d.publishedHash, "结果只记在构建元数据里，不算未发布的修改");
});

test("新字段 + 新取值 → 自动应用（一个新版本），句子写人话", async () => {
  const before = (await data()).v;
  for (const c of campaigns()) c.objective = "OUTCOME_SALES";
  campaigns()[0].status = "ARCHIVED";
  const r = await checkDrift(ctx);
  assert.equal(r.autoApplied?.v, before + 1);
  const applied = texts(r, "applied");
  assert.ok(applied.includes("Meta 新增了「营销目标」字段，已自动加进广告活动"), applied.join("\n"));
  assert.ok(applied.includes("Meta 的广告活动出现了新的「状态」取值：archived，已自动加进选项"), applied.join("\n"));
  const d = await data();
  const camp = d.published.types.find((t: any) => t.name === "campaign");
  assert.ok(camp.properties.some((p: any) => p.name === "objective"));
  assert.equal(camp.sources.find((s: any) => s.id === "meta_campaigns").map.objective, "/objective");
  assert.ok(camp.properties.find((p: any) => p.name === "status").options.some((o: any) => o.value === "archived"));
  assert.equal(d.draftHash, d.publishedHash);
  const st = await driftStatus(ctx);
  assert.equal(st.autoApply?.v, before + 1);
  assert.ok(st.autoApply!.items.length >= 2);
});

test("字段改名 → 改映射的提议写进草稿、待处理；字段类型变化 → 待处理；总览公共本体卡「待处理 N 项」", async () => {
  const before = (await data()).v;
  for (const c of campaigns()) {
    c.campaign_name = c.name;
    delete c.name;
    c.objective = 7;
  }
  const r = await checkDrift(ctx);
  assert.equal(r.autoApplied, null);
  const pending = texts(r, "pending");
  assert.ok(pending.includes("Meta 的「name」字段好像改名成了「campaign_name」：广告活动的「名称」改成取新字段（待评审）"), pending.join("\n"));
  assert.ok(pending.some((t) => t.startsWith("Meta 的「objective」从文字变成了数字")), pending.join("\n"));
  const d = await data();
  assert.equal(d.v, before, "待评审的不发布");
  assert.equal(d.draft.types.find((t: any) => t.name === "campaign").sources.find((s: any) => s.id === "meta_campaigns").map.name, "/campaign_name");
  assert.ok(r.pending >= 2);
  const list = await listOntologies(ctx);
  assert.equal(list.core?.pending, r.pending);
  const st = await driftStatus(ctx);
  assert.equal(st.pending.length, r.pending);
  assert.ok(st.pending.every((i) => i.next?.kind === "assistant"));
});

test("接口报错：404 → 待处理（让助手看看）；401 → 提醒重新连接", async () => {
  fake.fail.meta = { status: 404 };
  const r = await checkDrift(ctx);
  const errs = r.items.filter((i) => i.kind === "source_error" && i.platform === "Meta");
  assert.ok(errs.length >= 3);
  assert.ok(errs.every((i) => i.status === "pending" && i.next?.kind === "assistant"));
  assert.match(noteText(errs[0].text, "zh"), /返回 HTTP 404：平台接口可能改了/);
  fake.fail.meta = { status: 401 };
  const r2 = await checkDrift(ctx);
  const e2 = r2.items.filter((i) => i.kind === "source_error" && i.platform === "Meta");
  assert.ok(e2.every((i) => i.status === "info" && i.next?.kind === "connect"));
  delete fake.fail.meta;
});

test("对账突变：同一段时间的花费变了 > 5% → 待处理", async () => {
  for (const i of fake.meta.insights) if (i.date_start >= addDays(today, -7)) i.spend = "160";
  const r = await checkDrift(ctx);
  const jump = r.items.filter((i) => i.kind === "reconcile_jump");
  assert.ok(jump.length >= 1, JSON.stringify(texts(r)));
  assert.equal(jump[0].status, "pending");
  assert.match(noteText(jump[0].text, "zh"), /和上次检查相比变了 60%/);
});

test("成员不能检查变化", async () => {
  await assert.rejects(checkDrift({ workspaceId: ws, userId: "u_drift_mia", role: "member" }), (e: any) => e.status === 403);
});

test("检查变化也处理改进建议（P1 E1）：结果并进同一份报告与待处理；没配评判模型时交给助手", async () => {
  const { upsertGap } = await import("../server/ontology/gaps.ts");
  const coreId = (await getOntology(ctx, "core")).id;
  for (const u of ["u_drift", "u_drift_mia", "u_drift_x"]) await upsertGap(ws, { ontologyId: coreId, kind: "resolve_none", term: "复购金额", userId: u, runId: "r" });
  const r = await checkDrift(ctx);
  const gap = r.items.find((i) => i.kind === "usage_gap");
  assert.ok(gap, JSON.stringify(texts(r)));
  assert.equal(gap!.status, "pending");
  assert.equal(noteText(gap!.text, "zh"), "「复购金额」在本体里对不上（最近 30 天问到 3 次 · 3 个人），让助手看看要补什么");
  const st = await driftStatus(ctx);
  assert.ok(st.pending.some((i) => i.id === gap!.id), "概览「检查变化」的待处理里有它");
  assert.ok(st.report!.items.some((i) => i.id === gap!.id));
});
