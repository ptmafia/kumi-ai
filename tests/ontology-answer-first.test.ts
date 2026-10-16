// 先答后建（docs/ARCHITECTURE.md「默认本体」）：空工作空间接好 Meta → 自动按数据包的默认口径生成公共本体并发布（kind = default）→
// 马上能问数（第一个数：昨天花费，出处写「默认口径」）→ 能发布的人确认后不再写；多个广告账户时让人选一次；
// 评审规则不被绕过（确认过 / 人搭过的不碰，助手提出、没评审的口径改动照样拦）；原来的一键起步与正常发布照常。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-answer-first");
await import("../server/assets/hooks");
await import("../server/ontology/benchmark.ts");
await import("../server/ontology/change-review.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { answerFirst, confirmDefaultBasis, ensureDefaultQuietly, basisDecisions } = await import("../server/ontology/default-core.ts");
const { getOntology, ontologyData, saveDraft, patchOntology } = await import("../server/ontology/defs.ts");
const { publish, publishDefault, versions } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { metricSourceLabel } = await import("../shared/ontology/labels.ts");
const { setStoredWorkspaceTimezone } = await import("../server/workspace-timezone.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");

const code = async (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; status?: number }) => e.code ?? e.status);
const ymd = (offsetDays: number, tz = "Asia/Shanghai") => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 86_400_000));

// 昨天、前天各有花费（按北京时间的日期）
fake.meta.campaigns.splice(0, Infinity, { id: "238500000201", name: "秋季拉新", status: "ACTIVE" });
fake.meta.insights.push(
  { campaign_id: "238500000201", campaign_name: "秋季拉新", date_start: ymd(-1), date_stop: ymd(-1), spend: "1200.50", account_currency: "CNY", action_values: [{ action_type: "omni_purchase", value: "3000" }] },
  { campaign_id: "238500000201", campaign_name: "秋季拉新", date_start: ymd(-2), date_stop: ymd(-2), spend: "1000.00", account_currency: "CNY", action_values: [{ action_type: "omni_purchase", value: "2000" }] },
);

const A = await seedWorkspace({ workspaceId: "ws_af_a", userId: "u_af_a", name: "AF A" });
await setStoredWorkspaceTimezone(A.workspaceId, "Asia/Shanghai");

test("空工作空间、还没接平台：no_platform，不生成", async () => {
  const s = await answerFirst(A.ctx, "zh", { ensure: true });
  assert.equal(s.state, "no_platform");
  assert.equal((await getOntology(A.ctx, "core")).data.v, 0);
});

test("接好 Meta（唯一的广告账户）→ 自动生成并发布默认本体：账户直接用、时区取创建者的、币种取平台返回的；马上能问数，第一个数是昨天花费，出处写「默认口径」", async () => {
  await addFakeIntegrations(A.ctx, fake, ["meta"]);
  const s = await answerFirst(A.ctx, "zh", { ensure: true });
  assert.equal(s.state, "default", JSON.stringify(s));
  assert.deepEqual(s.published, { v: 1, created: true });
  assert.deepEqual(s.platforms.map((p) => p.platform), ["meta"]);
  assert.equal(s.canConfirm, true);
  const d = ontologyData(await getOntology(A.ctx, "core"));
  assert.equal(d.v, 1);
  assert.equal(d.settings.values.meta_account_id, FAKE_IDS.metaAccount);
  assert.equal(d.settings.values.meta_account_currency, "CNY");
  assert.equal(d.settings.values.meta_conversion_action, "omni_purchase");
  assert.equal(d.settings.timezone, "Asia/Shanghai");
  assert.equal(d.settings.currency, "CNY");
  assert.equal(d.settings.defaultBasis?.state, "default");
  assert.equal(d.draftHash, d.publishedHash, "草稿和发布的一样：没有「未发布的改动」");
  const vs = await versions(A.ctx, "core");
  assert.equal(vs[0].kind, "default");
  // 第一个数
  assert.equal(s.answer?.metric, "spend");
  assert.equal(s.answer?.value, 1200.5);
  assert.equal(s.answer?.previous, 1000);
  assert.ok(Math.abs((s.answer?.change ?? 0) - 0.2005) < 1e-9);
  assert.equal(s.answer?.currency, "CNY");
  assert.equal(s.answer?.provenance.defaultBasis, true);
  assert.match(metricSourceLabel(s.answer!.provenance, "zh"), /花费 · 平台口径 v1 · 默认口径 · 实时 · 只含 Meta/);
  assert.ok((s.questions ?? []).length >= 2);
  // 要人定的口径：平台口径、购买转化口径、时区、币种
  const ids = (s.decisions ?? []).map((x) => x.id);
  for (const id of ["roas", "setting:meta_conversion_action", "timezone", "currency"]) assert.ok(ids.includes(id), id);
  assert.match(s.decisions!.find((x) => x.id === "setting:meta_conversion_action")!.text, /全渠道购买/);
  // 运行时（Kumi 问数用的就是已发布版本）照常能算
  const rt = await loadRuntime(A.ctx, { ids: ["core"] });
  const r = await computeMetric(A.ctx, rt, { metric: "ROAS（平台口径）", period: "yesterday" });
  assert.ok(Math.abs((r.total.value ?? 0) - 3000 / 1200.5) < 1e-6);
  assert.equal(r.provenance.defaultBasis, true);
});

test("再打开一次：平台、设置都没变，不再发新版本", async () => {
  const s = await answerFirst(A.ctx, "zh", { ensure: true, answer: false });
  assert.equal(s.state, "default");
  assert.equal(s.published, undefined);
  assert.equal((await getOntology(A.ctx, "core")).data.v, 1);
});

test("不能发布公共本体的成员：看得到默认口径的数，不能确认、不能触发生成", async () => {
  await seedUser("u_af_member");
  await repo(Memberships).insert({ workspaceId: A.workspaceId, userId: "u_af_member", role: "member" });
  const m = { workspaceId: A.workspaceId, userId: "u_af_member", role: "member" as const };
  const s = await answerFirst(m, "zh", { ensure: true, answer: false });
  assert.equal(s.state, "default");
  assert.equal(s.canConfirm, false);
  assert.equal(await code(confirmDefaultBasis(m, "zh")), 403);
});

test("确认口径：能发布的人点确认 → confirmed（定义、版本都不变），之后算的数出处不再写「默认口径」；确认过的公共本体不再按默认口径自动发布", async () => {
  const s = await confirmDefaultBasis(A.ctx, "zh");
  assert.equal(s.state, "confirmed");
  const d = ontologyData(await getOntology(A.ctx, "core"));
  assert.equal(d.v, 1);
  assert.equal(d.settings.defaultBasis?.state, "confirmed");
  assert.equal(d.settings.defaultBasis?.confirmedVia, "confirm");
  const rt = await loadRuntime(A.ctx, { ids: ["core"] });
  const r = await computeMetric(A.ctx, rt, { metric: "spend", period: "yesterday" });
  assert.equal(r.provenance.defaultBasis, undefined);
  assert.doesNotMatch(metricSourceLabel(r.provenance, "zh"), /默认口径/);
  assert.equal(await code(confirmDefaultBasis(A.ctx, "zh")), "basis_not_default");
  // 评审规则不绕过：确认过以后不能再走 default 发布
  assert.equal(await code(publishDefault(A.ctx, d.draft, { platforms: ["meta"], expectV: 1 })), "default_not_allowed");
});

test("多个广告账户：首屏让人选一次（不自动挑）；选了就生成，币种跟着选的账户", async () => {
  const B = await seedWorkspace({ workspaceId: "ws_af_b", userId: "u_af_b", name: "AF B" });
  await setStoredWorkspaceTimezone(B.workspaceId, "Asia/Tokyo");
  fake.meta.accounts = [
    { id: FAKE_IDS.metaAccount, account_id: FAKE_IDS.metaAccount.slice(4), name: "国内", currency: "CNY", timezone_name: "Asia/Shanghai", account_status: 1 },
    { id: "act_2002", account_id: "2002", name: "日本", currency: "JPY", timezone_name: "Asia/Tokyo", account_status: 1 },
  ];
  try {
    await addFakeIntegrations(B.ctx, fake, ["meta"]);
    const s = await answerFirst(B.ctx, "zh", { ensure: true });
    assert.equal(s.state, "choose");
    assert.equal(s.choices?.length, 1);
    assert.equal(s.choices![0].key, "meta_account_id");
    assert.deepEqual(s.choices![0].options.map((o) => o.label), ["国内", "日本"]);
    assert.equal((await getOntology(B.ctx, "core")).data.v, 0, "没选之前不发布");
    // 后台（接好平台、Kumi 运行开始前）也不替人挑
    await ensureDefaultQuietly(B.ctx);
    assert.equal((await getOntology(B.ctx, "core")).data.v, 0);
    const s2 = await answerFirst(B.ctx, "zh", { ensure: true, picks: { meta_account_id: "act_2002" }, answer: false });
    assert.equal(s2.state, "default");
    const d = ontologyData(await getOntology(B.ctx, "core"));
    assert.equal(d.settings.values.meta_account_id, "act_2002");
    assert.equal(d.settings.currency, "JPY");
    assert.equal(d.settings.timezone, "Asia/Tokyo");
  } finally {
    fake.meta.accounts = undefined;
  }
});

test("公共本体已经有人在搭（草稿里有东西、没发布）：不自动生成、不打断（building）", async () => {
  const C = await seedWorkspace({ workspaceId: "ws_af_c", userId: "u_af_c", name: "AF C" });
  await addFakeIntegrations(C.ctx, fake, ["meta"]);
  const cur = await getOntology(C.ctx, "core");
  const { dtcCore } = await import("./helpers/ontology-live.ts");
  await saveDraft(C.ctx, "core", { definition: dtcCore(), expectedDraftHash: cur.data.draftHash });
  const s = await answerFirst(C.ctx, "zh", { ensure: true });
  assert.equal(s.state, "building");
  assert.equal((await getOntology(C.ctx, "core")).data.v, 0);
});

test("评审规则不绕过：默认本体的草稿里有助手提出、必须评审的口径改动时，正常发布照样拦下；默认发布也不会把它带出去；人正常发布一版后口径算确认过", async () => {
  const D = await seedWorkspace({ workspaceId: "ws_af_d", userId: "u_af_d", name: "AF D" });
  await setStoredWorkspaceTimezone(D.workspaceId, "Asia/Shanghai");
  await addFakeIntegrations(D.ctx, fake, ["meta"]);
  assert.equal((await answerFirst(D.ctx, "zh", { ensure: true, answer: false })).state, "default");
  // 助手在会话里提出改 ROAS 的口径（草稿 build.proposed 记着）
  const a = await getOntology(D.ctx, "core");
  const draft = structuredClone(ontologyData(a).draft);
  const m = draft.metrics.find((x) => (x as { name: string }).name === "platform_roas") as { description: string };
  m.description = "改过的说明：转化价值 ÷ 花费，只算网站购买";
  const { changeHash } = await import("../shared/ontology/changes.ts");
  const { diffDefs } = await import("../shared/ontology/diff.ts");
  const ops = diffDefs(ontologyData(a).published, draft);
  assert.ok(ops.length > 0);
  draft.build = { proposed: Object.fromEntries(ops.map((c) => [c.id, { sessionId: "sess_x", by: "u_af_d", at: Date.now(), via: "assistant", hash: changeHash(c) }])) } as never;
  await saveDraft(D.ctx, "core", { definition: draft, expectedDraftHash: ontologyData(a).draftHash });
  // 草稿有未发布的改动：不再按默认口径重新生成
  const s = await answerFirst(D.ctx, "zh", { ensure: true, answer: false });
  assert.equal(s.state, "default");
  assert.equal(s.published, undefined);
  assert.equal((await getOntology(D.ctx, "core")).data.v, 1);
  // 正常发布：被评审检查拦下
  assert.equal(await code(publish(D.ctx, "core")), "publish_blocked");
  // 直接拿这份草稿走默认发布：同样被评审检查拦下（v 还是 1）
  assert.equal(await code(publishDefault(D.ctx, ontologyData(await getOntology(D.ctx, "core")).draft, { platforms: ["meta"], expectV: 1 })), "publish_blocked");
  assert.equal((await getOntology(D.ctx, "core")).data.v, 1);
  // 人撤回改动、自己改一处说明再正常发布：口径算确认过（confirmedVia publish）
  const b = await getOntology(D.ctx, "core");
  const human = structuredClone(ontologyData(b).published!);
  (human.metrics.find((x) => (x as { name: string }).name === "spend") as { description: string }).description = "广告平台自报的花费";
  await saveDraft(D.ctx, "core", { definition: human, expectedDraftHash: ontologyData(b).draftHash });
  const r = await publish(D.ctx, "core");
  assert.equal(r.v, 2);
  const d = ontologyData(await getOntology(D.ctx, "core"));
  assert.equal(d.settings.defaultBasis?.state, "confirmed");
  assert.equal(d.settings.defaultBasis?.confirmedVia, "publish");
});

test("人搭过、正常发布的公共本体（没有默认口径记录）：custom，不碰", async () => {
  const E = await seedWorkspace({ workspaceId: "ws_af_e", userId: "u_af_e", name: "AF E" });
  await addFakeIntegrations(E.ctx, fake, ["meta"]);
  const { publishDtcCore } = await import("./helpers/ontology-live.ts");
  await addFakeIntegrations(E.ctx, fake, ["google_ads", "shopify", "ga4"]);
  await publishDtcCore(E.ctx);
  const s = await answerFirst(E.ctx, "zh", { ensure: true });
  assert.equal(s.state, "custom");
  assert.equal(await code(publishDefault(E.ctx, ontologyData(await getOntology(E.ctx, "core")).draft, { platforms: ["meta"], expectV: 1 })), "default_not_allowed");
});

test("原来的一键起步照常：默认本体上再套 DTC 模板，只增不删、进草稿，正常发布", async () => {
  const F = await seedWorkspace({ workspaceId: "ws_af_f", userId: "u_af_f", name: "AF F" });
  await addFakeIntegrations(F.ctx, fake, ["meta", "shopify"]);
  const s = await answerFirst(F.ctx, "zh", { ensure: true, answer: false });
  assert.equal(s.state, "default");
  assert.deepEqual(s.platforms.map((p) => p.platform), ["meta", "shopify"]);
  const { applyTemplate } = await import("../server/ontology/templates/apply.ts");
  const r = await applyTemplate(F.ctx, "dtc", {}, "zh");
  assert.ok(r.changes > 0);
  const types = r.detail.data.draft.types.map((t) => t.name);
  for (const n of ["ad_account", "campaign", "ad_spend_daily", "shop", "order", "marketing_initiative"]) assert.ok(types.includes(n), n);
  assert.equal(r.detail.data.v, 1, "模板只进草稿");
  const p = await publish(F.ctx, "core");
  assert.equal(p.v, 2);
});

test("确认提示的口径说法：英文、日文按语言写", () => {
  const en = basisDecisions(["meta", "shopify"], { meta_conversion_action: "omni_purchase" }, { timezone: "Asia/Shanghai", currency: "CNY" }, "en");
  assert.ok(en.every((d) => !/[一-鿿]/.test(d.text)), JSON.stringify(en));
  const ja = basisDecisions(["meta"], {}, { timezone: "Asia/Tokyo", currency: "JPY" }, "ja");
  assert.ok(ja.some((d) => d.id === "currency" && d.text.includes("JPY")));
  void patchOntology;
});

test("KUMI_ANSWER_FIRST=off：接好平台也不自动生成（老的「先搭后答」走查与演示用）", async () => {
  const H = await seedWorkspace({ workspaceId: "ws_af_h", userId: "u_af_h", name: "AF H" });
  await addFakeIntegrations(H.ctx, fake, ["meta"]);
  process.env.KUMI_ANSWER_FIRST = "off";
  try {
    assert.equal((await answerFirst(H.ctx, "zh", { ensure: true })).state, "unavailable");
    await ensureDefaultQuietly(H.ctx);
    assert.equal((await getOntology(H.ctx, "core")).data.v, 0);
  } finally {
    delete process.env.KUMI_ANSWER_FIRST;
  }
  assert.equal((await answerFirst(H.ctx, "zh", { ensure: true, answer: false })).state, "default");
});

test("第一个数的指标名按看的人的语言写；接入收尾：集成已发布、已连接时，还在接它的会话退出搭建模式", async () => {
  const G = await seedWorkspace({ workspaceId: "ws_af_g", userId: "u_af_g", name: "AF G" });
  await setStoredWorkspaceTimezone(G.workspaceId, "Asia/Shanghai");
  const ids = await addFakeIntegrations(G.ctx, fake, ["meta"]);
  const en = await answerFirst(G.ctx, "en", { ensure: true });
  assert.equal(en.state, "default");
  assert.equal(en.answer?.title, "Spend");
  assert.equal(en.answer?.provenance.title, "Spend");
  assert.match(metricSourceLabel(en.answer!.provenance, "en"), /Default definition/);
  // 会话在接这个集成（kind integration、target 是它）
  const { insertRow } = await import("./helpers/db.ts");
  await insertRow("sessions", { id: "sess_af_g", workspaceId: G.workspaceId, agentId: "agent_x", name: "接 Meta", createdAt: Date.now(), updatedAt: Date.now(), build: JSON.stringify({ kind: "integration", target: { id: ids.meta, name: "Meta Ads" }, active: true, startedAt: Date.now() }) });
  const { finishIntegrationBuilds } = await import("../server/integrations/finish-builds.ts");
  assert.deepEqual(await finishIntegrationBuilds(G.ctx, ids.meta), ["sess_af_g"]);
  const { readSessionBuild } = await import("../server/engine/build-modes.ts");
  const b = await readSessionBuild(G.workspaceId, "sess_af_g");
  assert.equal(b?.active, false);
  assert.equal(b?.outcome, "published");
});
