// 一键起步（计划 M2-8）端到端：空工作空间 → 选 DTC → 部分平台已接通（Meta + Shopify）→ 从 Meta 账号里点选广告账户 → 起步
// （公共本体草稿 = 模板 + 已就绪平台的数据包、设置预填、12 道基准问题、场景「大促复盘」草稿）→ 发布检查通过 → 发布 → 数据接入清单
// 按「接通后能多回答哪些问题」排序、每项带下一步。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-templates-apply");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { templatesOverview, applyTemplate, settingOptions, dataAccess } = await import("../server/ontology/templates/apply.ts");
const { getOntology, listOntologies } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const { benchmarkStatus } = await import("../server/ontology/benchmark.ts");
await import("../server/ontology/benchmark.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_tpl", userId: "u_tpl", name: "Tpl" });
const code = async (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; status?: number }) => e.code ?? e.status);

test("空工作空间：平台都没有集成，每个都给「用集成构建助手接入」（预填标准读动作）；Ptengine（走 MCP）给「交给 Kumi 接入 MCP」；一个平台都没有时不能起步", async () => {
  const o = await templatesOverview(ctx, "zh");
  assert.deepEqual(o.templates.map((t) => t.id), ["dtc", "b2b"]);
  assert.equal(o.core.empty, true);
  for (const s of o.sources) {
    assert.equal(s.usable, false, s.platform);
    const next = s.problems[0].next!;
    if (s.platform === "ptengine") {
      assert.deepEqual(next, { kind: "build_mcp", integration: "ptengine", platform: "ptengine" });
      continue;
    }
    assert.equal(next.kind, "build_integration");
    assert.ok((next as { actions?: string[] }).actions!.length > 0);
  }
  assert.equal(await code(applyTemplate(ctx, "dtc", {}, "zh")), "no_platform");
});

test("接通 Meta + Shopify：两个平台可用、另两个仍缺集成；Meta 广告账户从账号里点选（带上账户币种），GA4 媒体资源不能点选", async () => {
  await addFakeIntegrations(ctx, fake, ["meta", "shopify"]);
  const o = await templatesOverview(ctx, "zh");
  const by = Object.fromEntries(o.sources.map((s) => [s.platform, s]));
  assert.equal(by.meta.usable, true);
  assert.equal(by.shopify.usable, true);
  assert.equal(by.google_ads.usable, false);
  assert.equal(by.ga4.usable, false);
  assert.ok(by.meta.settings.some((s) => s.key === "meta_account_id" && s.from?.action === "list_ad_accounts"));
  const opts = await settingOptions(ctx, "meta_account_id");
  assert.deepEqual(opts.options, [{ value: FAKE_IDS.metaAccount, label: "Fake Meta", also: { meta_account_currency: "CNY" } }]);
  assert.equal(await code(settingOptions(ctx, "ga4_property_id")), "not_pickable");
  // Google Ads 还没有集成：选不了，下一步是接入
  assert.equal(await code(settingOptions(ctx, "google_customer_id")), "integration_missing");
});

test("起步：公共本体草稿 = 模板 + 已就绪平台的数据包；设置预填；15 道基准问题（12 道问答题 + 3 道动作题，按 Meta 里真实的广告活动生成）；场景「大促复盘」草稿；不发布", async () => {
  fake.meta.campaigns.splice(0, Infinity, { id: "238500000101", name: "秋季拉新", status: "ACTIVE" }, { id: "238500000102", name: "品牌词", status: "ACTIVE" }, { id: "238500000103", name: "清仓", status: "PAUSED" });
  const r = await applyTemplate(ctx, "dtc", { timezone: "Asia/Shanghai", currency: "CNY", settings: { meta_account_id: FAKE_IDS.metaAccount, meta_account_currency: "CNY" } }, "zh");
  assert.deepEqual(r.included.sort(), ["meta", "shopify"]);
  assert.deepEqual(r.missing.map((m) => [m.platform, m.next?.kind]), [["google_ads", "build_integration"], ["ptengine", "build_mcp"]]);
  assert.ok(r.changes > 20);
  assert.deepEqual(r.questions, { added: 15, total: 15 }, "12 道问答题 + 3 道动作题（P1 E2）");
  {
    const { getAsset } = await import("../server/assets/repo");
    const setId = (r.detail.data.settings as { benchmarkSetId?: string }).benchmarkSetId!;
    const acts = ((await getAsset(ctx, setId, { kinds: ["evalset"] })).data as { cases: { input: string; expectedAction?: unknown }[] }).cases.filter((c) => c.expectedAction);
    assert.deepEqual(acts.map((c) => c.input), ["把「秋季拉新」暂停", "把「品牌词」的日预算调到 1.5 万", "把已经暂停的「清仓」再暂停一次"]);
  }
  fake.meta.campaigns.splice(0, Infinity);
  assert.equal(r.scenario?.created, true);
  assert.equal(r.detail.data.v, 0);
  const types = r.detail.data.draft.types.map((t) => t.name);
  for (const n of ["ad_account", "campaign", "ad_spend_daily", "shop", "order", "customer", "marketing_initiative"]) assert.ok(types.includes(n), n);
  assert.ok(!types.includes("session_daily"));
  const s = r.detail.data.settings;
  assert.equal(s.timezone, "Asia/Shanghai");
  assert.equal(s.currency, "CNY");
  assert.equal(s.values.meta_account_id, FAKE_IDS.metaAccount);
  assert.equal(s.values.meta_conversion_action, "omni_purchase");
  const promo = (await listOntologies(ctx, "zh")).scenarios.find((x) => x.slug === "promo");
  assert.equal(promo?.name, "大促复盘");
  const pd = (await getOntology(ctx, promo!.id)).data as { draft: { uses: string[]; types: { name: string }[] } };
  assert.deepEqual(pd.draft.uses.sort(), ["ad_spend_daily", "campaign", "marketing_initiative", "order"]);
  assert.deepEqual(pd.draft.types.map((t) => t.name), ["target"]);
});

test("发布检查通过（Meta + Shopify 时基准问题可答率过 80%，没有缺集成）→ 发布 v1；场景接着发布", async () => {
  const chk = await publishCheck(ctx, "core");
  assert.deepEqual(chk.problems.map((p) => p.code), []);
  const bs = await benchmarkStatus(ctx, "core", { draft: true });
  // Ptengine 还没接入：它的 2 道题「接入 Ptengine 后可答」，和「同意存储后可答」的 1 道一样不计入分母（主会话裁定 2026-10-11）
  assert.equal(bs.answerability.total, 12, "含 3 道动作题（广告活动在）");
  assert.equal(bs.answerability.excluded, 1);
  assert.equal(bs.answerability.awaitingPlatform, 2);
  assert.deepEqual(bs.answerability.byPlatform, [{ platform: "Ptengine", n: 2 }]);
  assert.equal(bs.answerability.answerable, 12);
  assert.ok(chk.warnings.some((w) => w.code === "benchmark_platform" && w.params?.platform === "Ptengine" && w.params?.n === 2));
  const r = await publish(ctx, "core");
  assert.equal(r.v, 1);
  const promo = (await listOntologies(ctx, "zh")).scenarios.find((x) => x.slug === "promo")!;
  const pr = await publish(ctx, promo.id);
  assert.equal(pr.v, 1);
});

test("本体总览的场景行计数与场景详情同一口径：对象类型 = 自己的 + 引用的公共类型，指标 = 自己的 + 引用带来的公共指标（走查 9：列表写 0、概览写 3 / 9）", async () => {
  const { presentOntology } = await import("../server/ontology/defs.ts");
  const promo = (await listOntologies(ctx, "zh")).scenarios.find((x) => x.slug === "promo")!;
  const d = await presentOntology(ctx, await getOntology(ctx, promo.id));
  assert.equal(promo.uses, 4);
  assert.equal(promo.types, d.counts.types + (d.data.draft.uses?.length ?? 0));
  assert.equal(promo.metrics, d.counts.metrics);
  assert.ok(promo.metrics > 0, "引用的公共类型带来了公共指标");
});

test("本体检查卡片：结构检查通过、基准问题达标这类通过项标 ok（显示「通过」、不带采纳 / 忽略），不用 low（走查 10a）", async () => {
  const { ontologyChecks } = await import("../server/ontology/checks.ts");
  const c = await ontologyChecks(ctx, "core", "zh");
  assert.equal(c.items.find((i) => i.id === "structure")?.severity, "ok", JSON.stringify(c.items));
  assert.equal(c.items.find((i) => i.id === "benchmark")?.severity, "ok", JSON.stringify(c.items));
  assert.ok(!c.items.some((i) => i.severity === "low"), JSON.stringify(c.items));
});

test("数据接入清单：按接通后能多回答的题排序——接入 Ptengine（2 道，交给 Kumi 接入 MCP）在前；营销活动还没有数据（上传文件）；Google Ads 多不了题排在后面", async () => {
  const d = await dataAccess(ctx, "zh");
  assert.equal(d.questions, 15);
  const keys = d.items.map((x) => x.key);
  assert.equal(keys[0], "platform:ptengine");
  const pt = d.items[0];
  assert.equal(pt.status, "missing_integration");
  assert.equal(pt.next?.kind, "build_mcp");
  assert.deepEqual(pt.questions, ["上周网站的访问从哪些来源来？", "上周各广告活动带来了多少访问？"]);
  const up = d.items.find((x) => x.key === "upload:marketing_initiative")!;
  assert.equal(up.status, "empty");
  assert.deepEqual(up.next, { kind: "upload", type: "marketing_initiative" });
  assert.ok(up.questions.includes("双 11 各渠道 ROAS（平台口径）"));
  const g = d.items.find((x) => x.key === "platform:google_ads")!;
  assert.deepEqual(g.questions, []);
  assert.ok(g.brings);
  assert.ok(keys.indexOf("platform:google_ads") > keys.indexOf("upload:marketing_initiative"));
  // 已接通的 Shopify 不在清单里；Meta 读数通了、集成里也没有写动作，但还没有哪个 Agent 打开集成动作：不列「能读，不能改」（不给首次使用加噪音）
  assert.ok(!keys.includes("platform:shopify"));
  assert.ok(!keys.includes("platform:meta"));
});

test("能读，不能改：只在有 Agent 打开了（或自动规则用到）要写权限的集成动作时才列，写明补上后哪些打开的动作能改；Agent 删掉后不再列", async () => {
  const { addResource } = await import("../server/store.ts");
  const { trashAsset } = await import("../server/assets/repo.ts");
  const core = (await listOntologies(ctx, "zh")).core!;
  const agent = await addResource(ctx, "agent", "投放助手", { prompt: "x", providerId: "", model: "", memoryEnabled: false, status: "draft", ontology: { ids: [core.id], actions: ["pause_campaign"] } });
  const d = await dataAccess(ctx, "zh");
  const meta = d.items.find((x) => x.key === "platform:meta")!;
  assert.equal(meta.status, "read_only");
  assert.deepEqual(meta.questions, []);
  assert.equal(meta.next?.kind, "add_actions");
  assert.deepEqual((meta.next as { actions: string[]; write?: boolean }).actions, ["update_campaign_status"]);
  assert.equal((meta.next as { write?: boolean }).write, true);
  assert.equal(meta.brings, "补上后，本体动作「暂停广告活动」就能改 Meta 里的设置");
  // 只打开了内部动作 / 没打开任何动作的 Agent 不算
  await trashAsset(ctx, agent.id);
  await addResource(ctx, "agent", "只读助手", { prompt: "x", providerId: "", model: "", memoryEnabled: false, status: "draft", ontology: { ids: [core.id], actions: [] } });
  assert.ok(!(await dataAccess(ctx, "zh")).items.some((x) => x.key === "platform:meta"));
  // 自动规则要准备「恢复广告活动」：同样算在用；规则过期后不算
  const { repo } = await import("../server/db/data-source.ts");
  const { OntoRules } = await import("../server/db/entities.ts");
  const t0 = Date.now();
  await repo(OntoRules).insert({ id: "r_ro", workspaceId: ctx.workspaceId, ontologyId: core.id, createdBy: ctx.userId, title: "ROAS 低就恢复", when: "{}", check: "daily@09:00", then: JSON.stringify([{ action: "resume_campaign", mode: "prepare" }]), limits: "{}", status: "active", snoozedUntil: null, expiresAt: null, pausedReason: null, failures: 0, followers: "[]", muted: "[]", snoozes: "{}", nextCheckAt: t0, lastCheckAt: null, createdAt: t0, updatedAt: t0 });
  const viaRule = (await dataAccess(ctx, "zh")).items.find((x) => x.key === "platform:meta")!;
  assert.equal(viaRule.brings, "补上后，本体动作「恢复广告活动」就能改 Meta 里的设置");
  await repo(OntoRules).update({ id: "r_ro" }, { status: "expired" });
  assert.ok(!(await dataAccess(ctx, "zh")).items.some((x) => x.key === "platform:meta"));
});

test("Ptengine（MCP）接通后清单写「再套一次模板」；再套一次：只补 Ptengine 的部分（含和 Meta、Shopify 之间的关系），已有的题和场景不重复建", async () => {
  const { startFakePtengine } = await import("./helpers/fake-ptengine-mcp.ts");
  const { saveMcpConnection, discoverMcp } = await import("../server/mcp.ts");
  const pt = await startFakePtengine();
  try {
    const m = await saveMcpConnection(ctx, { name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
    await discoverMcp(ctx, m.id);
    const d = await dataAccess(ctx, "zh");
    const item = d.items.find((x) => x.key === "platform:ptengine")!;
    assert.equal(item.status, "not_in_core");
    assert.deepEqual(item.next, { kind: "template", template: "dtc" });
    const r = await applyTemplate(ctx, "dtc", { settings: { ptengine_profile_id: "pt_demo01" } }, "zh");
    assert.deepEqual(r.included.sort(), ["meta", "ptengine", "shopify"]);
    assert.equal(r.questions.added, 0);
    assert.equal(r.scenario?.created, false);
    const draft = r.detail.data.draft;
    assert.ok(draft.types.some((t) => t.name === "site_visit_daily"));
    assert.ok(draft.links.some((l) => l.name === "landing_visit_product"), "落地页访问 → Shopify 商品");
    assert.ok(draft.links.some((l) => l.name === "landing_campaign_param"), "Meta 活动落地页 → 活动参数（UTM）");
    const again = await applyTemplate(ctx, "dtc", {}, "zh");
    assert.equal(again.changes, 0);
  } finally {
    await pt.close();
  }
});

test("DTC 只接 Meta 也能发布：Shopify / GA4 的题「接入后可答」不计入分母，发布确认写清另有几道接入哪个平台后可答", async () => {
  const { ctx: c2 } = await seedWorkspace({ workspaceId: "ws_onto_tpl_meta", userId: "u_tpl_meta", name: "Meta only" });
  await addFakeIntegrations(c2, fake, ["meta"]);
  const r = await applyTemplate(c2, "dtc", { timezone: "Asia/Shanghai", currency: "CNY", settings: { meta_account_id: FAKE_IDS.metaAccount, meta_account_currency: "CNY" } }, "zh");
  assert.deepEqual(r.included, ["meta"]);
  const chk = await publishCheck(c2, "core");
  assert.deepEqual(chk.problems.map((p) => p.code), [], JSON.stringify(chk.problems));
  const bs = await benchmarkStatus(c2, "core", { draft: true });
  const a = bs.answerability;
  assert.ok(a.awaitingPlatform > 0);
  assert.ok(a.byPlatform.some((x) => x.platform === "Shopify"));
  assert.ok(a.rate === null || a.rate >= 0.8, `可答率 ${a.rate}`);
  // 答不了的只剩定义本身的缺口；接入平台后可答的题不出现在「答不了」里
  for (const c of a.cases.filter((x) => x.status === "needs_platform")) assert.equal(c.reasons.length, 0);
  const w = chk.warnings.filter((x) => x.code === "benchmark_platform");
  assert.ok(w.length >= 1);
  assert.ok(w.every((x) => typeof x.params?.platform === "string" && Number(x.params?.n) > 0));
  const pub = await publish(c2, "core");
  assert.equal(pub.v, 1);
});

test("数据接入：之后用构建助手只放进了 Shopify 的数据包——Ptengine / Google Ads 一项不把「上个月净销售额」这类和它们无关的题算在自己头上", async () => {
  const { ctx: c3 } = await seedWorkspace({ workspaceId: "ws_onto_tpl_meta2", userId: "u_tpl_meta2", name: "Meta then Shopify" });
  await addFakeIntegrations(c3, fake, ["meta"]);
  await applyTemplate(c3, "dtc", { timezone: "Asia/Shanghai", currency: "CNY", settings: { meta_account_id: FAKE_IDS.metaAccount, meta_account_currency: "CNY" } }, "zh");
  await publish(c3, "core");
  await addFakeIntegrations(c3, fake, ["shopify"]);
  const { applyPackFor } = await import("../server/ontology/packs/sources.ts");
  const { mergeFragment } = await import("../shared/ontology/merge.ts");
  const { saveDraft } = await import("../server/ontology/defs.ts");
  const core = await getOntology(c3, "core");
  const r = await applyPackFor(c3, "shopify", { locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  await saveDraft(c3, "core", { changes: mergeFragment((core.data as any).draft, r.fragment), expectedDraftHash: (core.data as any).draftHash });
  await publish(c3, "core");
  const d = await dataAccess(c3, "zh");
  for (const p of ["platform:ptengine", "platform:google_ads"]) {
    const it = d.items.find((x) => x.key === p);
    assert.ok(!it || !it.questions.includes("上个月净销售额是多少？"), `${p}：${JSON.stringify(it?.questions)}`);
  }
});

test("从零搭建的本体（只有团队维护的类型）：数据接入不列 Meta、Google Ads 这些没用到的平台，即使工作空间里接了 Meta（走查 8）", async () => {
  const { ctx: c4 } = await seedWorkspace({ workspaceId: "ws_onto_tpl_scratch", userId: "u_tpl_scratch", name: "Scratch" });
  await addFakeIntegrations(c4, fake, ["meta"]);
  const { mergeFragment } = await import("../shared/ontology/merge.ts");
  const { saveDraft } = await import("../server/ontology/defs.ts");
  const { emptyDef } = await import("../shared/ontology/types.ts");
  const core = await getOntology(c4, "core", { need: "edit" });
  const draft = (core.data as any).draft ?? emptyDef();
  const influencer = { name: "influencer", title: "达人", kind: "entity", origin: "native", primaryKey: ["_auto"], titleProperty: "name", properties: [{ name: "name", title: "达人名", type: "text" }], storage: "native" };
  await saveDraft(c4, "core", { changes: mergeFragment(draft, { ...emptyDef(), types: [influencer] } as any), expectedDraftHash: (core.data as any).draftHash });
  const d = await dataAccess(c4, "zh");
  assert.deepEqual(d.items.filter((x) => x.kind === "platform").map((x) => x.key), []);
  // 没有平台来源：检查卡里不提醒「还没和平台对账」（没有可对的）
  const { ontologyChecks } = await import("../server/ontology/checks.ts");
  const chk = await ontologyChecks(c4, "core");
  assert.equal(chk.items.find((x) => x.id === "reconcile"), undefined);
});
