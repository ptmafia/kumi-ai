/**
 * 首页「今天」（server/today/）：假平台（Meta + Shopify）+ DTC 公共本体 + 「目标与 KPI」「本月主推」，不调模型。
 *   - 每种检测的正例与反例：指标异常（昨天 vs 前 7 天均值）、目标进度、主推缺货 / 低库存、自动规则提醒、等你处理、连接要重新授权；
 *   - 排序与最多 3 条；降频与「不再提醒这类」（可恢复）；
 *   - 缓存：打开首页不现算、不调平台；同一个整点不重算；整点只做增量；第二天 08:00 后全量；额度用完只做增量；14 天没打开不算；
 *   - 权限：每个人按自己的身份检测；全空间凭据的重新授权只给所有者；读的时候本体看不到了的不给；查看者、API Key 没有；
 *   - 句子里的数字：存之前三语核对，对不上的不存。
 * sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addMember } from "./helpers/apps.ts";

await setupTestDb("home-today");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/jobs.ts");
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { AssetIntegrations, AssetReviews, Assets, HomeToday, Memberships, Notifications, OntoRules, ReviewReviewers } = await import("../server/db/entities.ts");
const { addResource, encrypt } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const { contextTemplateOf, contextTypeFromTemplate } = await import("../server/ontology/context/templates.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const sched = await import("../server/engine/scheduler.ts");
const T = await import("../server/today/service.ts");
const D = await import("../server/today/detect.ts");
const { onMemberRemoved } = await import("../server/ontology/owners.ts");
const { todayView, todayItem } = await import("../shared/today.ts");
const { translate } = await import("../shared/i18n/index.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId;
const owner: Ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const member = await addMember(ws, "u_today_member", "member");
const viewer = await addMember(ws, "u_today_viewer", "viewer");

// 时钟：2026-10-17 09:30（上海）；昨天 = 10-16，前 7 天 = 10-09 … 10-15
let clock = Date.parse("2026-10-17T01:30:00Z");
sched._setSchedulerClock(() => clock);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------- 假平台的数据

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from + "T00:00:00Z") + i * DAY).toISOString().slice(0, 10));
const CAMPAIGN = "238500000001";
fake.meta.campaigns.splice(0, Infinity, { id: CAMPAIGN, name: "春季拉新 A", status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
/** 前 7 天花费 1000 左右、ROAS 2.5 左右；昨天花费照常、转化价值掉到 2100（ROAS 2.1，约 −16%） */
function seedMeta(o: { spend?: number[]; value?: number[] } = {}) {
  const spend = o.spend ?? [1000, 1010, 990, 1005, 995, 1000, 1002, 1000];
  const value = o.value ?? [2500, 2530, 2470, 2510, 2490, 2505, 2495, 2100];
  fake.meta.insights.splice(0, Infinity);
  // 10 月 1–8 日也有数（目标按月算）
  for (const d of days("2026-10-01", 8)) fake.meta.insights.push({ campaign_id: CAMPAIGN, campaign_name: "春季拉新 A", date_start: d, spend: "1000", account_currency: "CNY", action_values: [{ action_type: "purchase", value: "2500" }] });
  days("2026-10-09", 8).forEach((d, i) => fake.meta.insights.push({ campaign_id: CAMPAIGN, campaign_name: "春季拉新 A", date_start: d, spend: String(spend[i]), account_currency: "CNY", action_values: [{ action_type: "purchase", value: String(value[i]) }] }));
}
seedMeta();
const PRODUCTS = [
  { id: "8001", handle: "runner-grey", title: "银灰跑鞋", qty: [0, 0] },
  { id: "8002", handle: "wool-scarf", title: "羊毛围巾", qty: [42] },
  { id: "8003", handle: "silk-dress", title: "真丝连衣裙", qty: [2, 1] },
];
fake.shopify.products.splice(0, Infinity, ...PRODUCTS.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: "鞋服", vendor: "K", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...PRODUCTS.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `款${i}`, displayName: `${p.title} - 款${i}`, sku: null, price: "100.00", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: "鞋服", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);

const defs = fake.integrations();
const metaInt = await addResource(owner, "integration", defs.meta.name, defs.meta.data, defs.meta.secret);
await addResource(owner, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
{
  const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  const has = (t: string) => def.types.some((x) => x.name === t);
  def.types.push(contextTypeFromTemplate(contextTemplateOf("goal")!, { locale: "zh", has }), contextTypeFromTemplate(contextTemplateOf("monthly_featured")!, { locale: "zh", has }));
  const cur = await getOntology(owner, "core");
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await patchOntology(owner, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY", shopify_low_stock_threshold: "5" }, timezone: "Asia/Shanghai", currency: "CNY" } as never });
  await publish(owner, "core");
}
const coreId = (await getOntology(owner, "core")).id;
const irt = await loadInstanceRuntime(ws);
// 目标：ROAS 不低于 3（落后）、Meta 花费不高于 5000（已超出）、ROAS 不低于 2（已达成）、下周才开始的（不提）
for (const g of [
  { name: "10 月 ROAS", metric: "ROAS（平台口径）", target_value: 3, direction: "at_least", start_date: "2026-10-01", end_date: "2026-10-31", channel: "Meta" },
  { name: "10 月 Meta 花费上限", metric: "花费", target_value: 5000, direction: "at_most", start_date: "2026-10-01", end_date: "2026-10-31", channel: "Meta" },
  { name: "下周冲刺", metric: "花费", target_value: 100, direction: "at_most", start_date: "2026-10-20", end_date: "2026-10-26" },
  { name: "10 月 ROAS 底线", metric: "ROAS（平台口径）", target_value: 2, direction: "at_least", start_date: "2026-10-01", end_date: "2026-10-31" },
])
  await insertObject(owner, irt, "goal", { ...g, source: "对话录入" });
// 主推：银灰跑鞋（缺货）、真丝连衣裙（库存低）、羊毛围巾（够）、9 月的（已结束，不提）
for (const f of [
  { product: "银灰跑鞋（链接名 runner-grey）", start_date: "2026-10-01", end_date: "2026-10-31" },
  { product: "真丝连衣裙（链接名 silk-dress）", start_date: "2026-10-01", end_date: "2026-10-31" },
  { product: "羊毛围巾（链接名 wool-scarf）", start_date: "2026-10-01", end_date: "2026-10-31" },
  { product: "银灰跑鞋（链接名 runner-grey）", start_date: "2026-09-01", end_date: "2026-09-30" },
])
  await insertObject(owner, irt, "monthly_featured", { ...f, reason: "主推", source: "对话录入" });

const kinds = (items: { kind: string }[]) => items.map((x) => x.kind);
const rowOf = (userId: string) => repo(HomeToday).findOneBy({ workspaceId: ws, userId });
const platformCalls = () => fake.calls.filter((c) => c.platform !== "token").length;

// ---------------------------------------------------------------- 第一次打开：不现算

test("第一次打开：建行、把检测排到现在、先回「正在看」；打开首页不调平台；后台跑完才有结果，之后打开只读缓存", async () => {
  fake.reset();
  const r = await app.request("/home/today");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, "pending");
  assert.equal(r.body.hasData, true, "有已发布的本体");
  assert.equal(platformCalls(), 0, "打开首页不调平台");
  const job = await sched.getJob(ws, T.TODAY_JOB, "ws");
  assert.ok(job && job.nextRunAt <= clock, "检测排到现在");
  await sched._tickSchedulerOnce(clock);
  assert.ok(platformCalls() > 0, "后台检测取了平台数据");
  fake.reset();
  const r2 = await app.request("/home/today");
  assert.equal(r2.body.status, "ready");
  assert.equal(r2.body.computedAt, clock);
  assert.ok(r2.body.items.length > 0 && r2.body.items.length <= 3, JSON.stringify(r2.body.items));
  assert.equal(platformCalls(), 0, "之后打开只读缓存");
  // 任务排到下一个整点（按工作空间错开 0–9 分钟）
  const next = (await sched.getJob(ws, T.TODAY_JOB, "ws"))!.nextRunAt;
  assert.ok(next > clock && next <= clock + HOUR, String(next - clock));
});

// ---------------------------------------------------------------- 每种检测

test("指标异常（纯函数）：前 7 天稳定、昨天掉 16% → 异常；只差 10%、前 7 天本身波动大（|z| < 2）、有值的不到 5 天、均值为 0 → 不算", () => {
  const base = [2.5, 2.53, 2.47, 2.51, 2.49, 2.505, 2.495];
  const a = D.anomalyOf(base, 2.1)!;
  assert.ok(a && a.change < -0.15 && a.z! < -2, JSON.stringify(a));
  assert.equal(D.anomalyOf(base, 2.25), null, "只差 10%");
  assert.equal(D.anomalyOf([1, 4, 1.5, 3.8, 1.2, 4.2, 2], 2.0 * 1.2), null, "波动大，20% 也不算");
  assert.equal(D.anomalyOf([2.5, null, null, null, 2.5, 2.5, 2.5], 1), null, "只有 4 天有值");
  assert.equal(D.anomalyOf([0, 0, 0, 0, 0, 0, 0], 5), null, "均值为 0");
  const flat = D.anomalyOf([100, 100, 100, 100, 100, 100, 100], 130)!;
  assert.ok(flat && flat.z === null && Math.abs(flat.change - 0.3) < 1e-9, "标准差为 0 时只看变化");
});

test("全量检测：ROAS 异常（花费没变不提）、目标三条（落后 / 超出 / 已达成；没开始的不提）、主推缺货与库存低（库存够的、已结束的不提）", async () => {
  const got = await D.detectData(owner, clock);
  assert.equal(got.partial, false, got.errors.join("; "));
  const anomalies = got.items.filter((x) => x.kind === "anomaly") as any[];
  assert.deepEqual(anomalies.map((x) => x.metric), ["platform_roas"], "花费没变");
  const a = anomalies[0];
  assert.equal(a.day, "2026-10-16");
  assert.equal(a.value, 2.1);
  assert.ok(Math.abs(a.mean - 2.5005) < 0.01, String(a.mean));
  assert.equal(a.better, "up", "目标里的指标按目标方向定好坏");
  assert.equal(a.provenance.title, "ROAS（平台口径）");
  const goals = got.items.filter((x) => x.kind === "goal") as any[];
  assert.deepEqual(goals.map((g) => [g.goal, g.status]).sort(), [["10 月 Meta 花费上限", "exceeded"], ["10 月 ROAS", "behind"], ["10 月 ROAS 底线", "met"]].sort());
  const spendGoal = goals.find((g) => g.goal === "10 月 Meta 花费上限");
  assert.equal(spendGoal.actual, 16002, "10/1–10/16 的 Meta 花费");
  assert.equal(spendGoal.daysLeft, 14);
  const stock = got.items.filter((x) => x.kind === "stock") as any[];
  assert.deepEqual(stock.map((s) => [s.handle, s.level]).sort(), [["runner-grey", "out"], ["silk-dress", "low"]]);
  assert.equal(stock.find((s) => s.handle === "silk-dress").available, 3);
});

test("昨天的数（h 流 2.1）：全量检测把看的关键指标都留下来（不论有没有异常）；存进表、接口带出；整点增量照留", async () => {
  const got = await D.detectData(owner, clock);
  const pulse = got.pulse ?? [];
  assert.deepEqual(pulse.slice(0, 2).map((p) => p.metric), ["platform_roas", "spend"], "目标里的指标优先");
  const roas = pulse[0];
  assert.equal(roas.day, "2026-10-16");
  assert.equal(roas.value, 2.1);
  assert.ok(roas.change! < -0.15, String(roas.change));
  const spend = pulse[1];
  assert.equal(spend.value, 1000);
  assert.ok(Math.abs(spend.change!) < 0.01, "花费没变也在");
  assert.equal(spend.currency, "CNY");
  assert.deepEqual(spend.platforms, ["Meta"]);
  await T.refreshUser(owner, { now: clock, full: true });
  const r = await T.todayFor(owner, { now: clock });
  assert.deepEqual(r.pulse!.slice(0, 2).map((p) => p.metric), ["platform_roas", "spend"]);
  await T.refreshUser(owner, { now: clock + HOUR, full: false });
  const r2 = await T.todayFor(owner, { now: clock + HOUR });
  assert.equal(r2.pulse!.length, r.pulse!.length, "增量不重算、照留");
  // 复核：过了一天、新的全量还没跑（凌晨 0–8 点）时，那一份已经不是「昨天」的了：不给
  const r3 = await T.todayFor(owner, { now: clock + DAY });
  assert.deepEqual(r3.pulse ?? [], []);
});

test("目标的落后要等时间过了 20%：10 月 4 日 ROAS 还没到 3 不提「落后」", async () => {
  const early = Date.parse("2026-10-04T01:30:00Z");
  const got = await D.detectData(owner, early);
  const goals = got.items.filter((x) => x.kind === "goal") as any[];
  assert.ok(!goals.some((g) => g.status === "behind"), JSON.stringify(goals.map((g) => [g.goal, g.status])));
});

test("前 7 天波动大时昨天的变化不算异常；平台报错时这一项不下结论、标「部分」", async () => {
  seedMeta({ value: [1500, 3500, 1800, 3300, 1600, 3600, 2000, 2100] });
  let got = await D.detectData(owner, clock);
  assert.ok(!got.items.some((x) => x.kind === "anomaly"), "波动大");
  seedMeta();
  fake.fail.meta = { status: 500 };
  try {
    got = await D.detectData(owner, clock);
    assert.ok(!got.items.some((x) => x.kind === "anomaly"));
    assert.equal(got.partial, true);
    // 写明哪一类、哪个平台没取到：Meta 的指标数据、目标进度都整类没取到；库存（Shopify）照常
    const gaps = got.gaps.map((x) => `${x.check}|${x.platform}|${x.reason}|${x.whole}`).sort();
    // 指标异常里还有 Shopify 的指标算出来了：这一类不算整个没取到
    assert.ok(gaps.includes("anomaly|Meta|error|false"), gaps.join(" ; "));
    assert.ok(gaps.includes("goal|Meta|error|true"), gaps.join(" ; "));
    assert.ok(!gaps.some((x) => x.startsWith("stock|")), gaps.join(" ; "));
    assert.ok(got.items.some((x) => x.kind === "stock"), "库存不受 Meta 影响");
  } finally {
    fake.reset();
  }
});

test("没取到的写明平台与原因：Shopify 网关超时 → 「Shopify 库存」整类没取到（主推库存这次没法提醒）；Meta 限流 → Meta 指标数据；存进表、接口带出、整点增量沿用", async () => {
  fake.fail.shopify = { status: 504 };
  fake.fail.meta = { status: 429, match: (c) => /insights/.test(c.path) && /"since":"2026-10-09"/.test(String(c.query.time_range ?? "")) };
  try {
    const got = await D.detectData(owner, clock);
    const stock = got.gaps.find((x) => x.check === "stock");
    assert.deepEqual(stock, { check: "stock", platform: "Shopify", reason: "timeout", whole: true }, JSON.stringify({ gaps: got.gaps, items: got.items.map((x) => x.kind), errors: got.errors }));
    assert.ok(!got.items.some((x) => x.kind === "stock"));
    assert.ok(got.gaps.some((x) => x.check === "anomaly" && x.platform === "Meta" && x.reason === "rate_limited"), JSON.stringify(got.gaps));
    // Shopify 的指标（订单金额等）也没取到；ROAS、花费限流 → 指标数据整类没取到
    assert.ok(got.gaps.every((x) => x.check !== "anomaly" || x.whole), JSON.stringify(got.gaps));
    // 存进表、接口带出
    await T.refreshUser(owner, { now: clock, full: true });
    const r = await T.todayFor(owner, { now: clock });
    assert.equal(r.partial, true);
    assert.ok(r.gaps.some((x) => x.check === "stock" && x.platform === "Shopify" && x.reason === "timeout" && x.whole), JSON.stringify(r.gaps));
    // 整点增量：全量那几类的缺口照留（下一次全量才重新算）
    fake.reset();
    await T.refreshUser(owner, { now: clock + HOUR, full: false });
    const inc = await T.todayFor(owner, { now: clock + HOUR });
    assert.ok(inc.gaps.some((x) => x.check === "stock"), JSON.stringify(inc.gaps));
    // 下一次全量取到了：缺口消失
    await T.refreshUser(owner, { now: clock + 2 * HOUR, full: true });
    const ok = await T.todayFor(owner, { now: clock + 2 * HOUR });
    assert.deepEqual([ok.partial, ok.gaps], [false, []]);
  } finally {
    fake.reset();
  }
});

test("Shopify 只是慢（款式超时、商品退回取到了）：库存照常提醒，只记一项「Shopify 库存」超时、不算整类没取到", async () => {
  process.env.INTEGRATION_TIMEOUT_MS = "300";
  fake.delayMs.shopify = 1500;
  try {
    const got = await D.detectData(owner, clock);
    assert.ok(got.items.some((x) => x.kind === "stock"), "库存照常");
    assert.deepEqual(got.gaps.filter((x) => x.check === "stock"), [{ check: "stock", platform: "Shopify", reason: "timeout", whole: false }]);
  } finally {
    process.env.INTEGRATION_TIMEOUT_MS = "5000";
    fake.reset();
  }
});

let ruleId = "";
test("自动规则提醒：最近 24 小时给我的提醒（最新一条），带准备好的动作时是「去确认」；广告活动的给「准备暂停」；别人的、超过 24 小时的、规则删了的不算", async () => {
  const now = clock;
  const rule = (id: string, createdBy: string, title: string) =>
    repo(OntoRules).insert({ id, workspaceId: ws, ontologyId: coreId, createdBy, title, when: JSON.stringify({ type: "campaign", where: "stock() <= 0" }), check: "daily@09:00", then: "[]", limits: "{}", status: "active", snoozedUntil: null, expiresAt: null, pausedReason: null, failures: 0, followers: "[]", muted: "[]", snoozes: "{}", nextCheckAt: now + HOUR, lastCheckAt: null, createdAt: now, updatedAt: now });
  await rule("r_today_1", ownerId, "主推缺货提醒");
  await rule("r_today_2", ownerId, "ROAS 走低");
  ruleId = "r_today_1";
  const notice = (id: string, userId: string, rid: string, at: number, data: Record<string, unknown>) =>
    repo(Notifications).insert({ id, workspaceId: ws, userId, kind: "ontology_rule", actorId: "system", assetId: coreId, data: JSON.stringify({ name: "公共本体", assetKind: "ontology", ruleId: rid, runId: "run1", event: "enter", ...data }), createdAt: at, readAt: null });
  await notice("ntf_t1", ownerId, "r_today_1", now - 2 * HOUR, { title: "主推缺货提醒", typeTitle: "广告活动", count: 3, items: [{ oid: "a", title: "春季拉新 A" }, { oid: "b", title: "品牌词 B" }, { oid: "c", title: "再营销 C" }] });
  await notice("ntf_t2", ownerId, "r_today_1", now - HOUR, { title: "主推缺货提醒", typeTitle: "广告活动", count: 2, items: [{ oid: "a", title: "春季拉新 A" }, { oid: "b", title: "品牌词 B" }], sessionId: "s_rule", response: { prepared: 2, action: "暂停广告活动" } });
  await notice("ntf_t3", ownerId, "r_today_2", now - 30 * HOUR, { title: "ROAS 走低", count: 1, items: [{ oid: "a", title: "春季拉新 A" }] });
  await notice("ntf_t4", member.userId!, "r_today_2", now - HOUR, { title: "ROAS 走低", count: 1, items: [{ oid: "a", title: "春季拉新 A" }] });
  await notice("ntf_t5", ownerId, "r_gone", now - HOUR, { title: "删掉的规则", count: 1, items: [] });
  const got = (await D.detectRules(owner, now)) as any[];
  assert.equal(got.length, 1, JSON.stringify(got));
  assert.deepEqual([got[0].ruleId, got[0].count, got[0].prepared, got[0].sessionId, got[0].typeName], ["r_today_1", 2, 2, "s_rule", "campaign"]);
  const v = todayView(todayItem(got[0]), { tr: (s, p) => translate("zh", s, p), locale: "zh", now });
  assert.deepEqual(v.actions.map((a) => a.label), ["看看", "去确认"]);
  // 只提醒、没准备动作：广告活动给「准备暂停」（进对话出确认卡）
  const plain = todayView(todayItem({ ...got[0], prepared: undefined, sessionId: undefined }), { tr: (s, p) => translate("zh", s, p), locale: "zh", now });
  assert.deepEqual(plain.actions.map((a) => a.label), ["看看", "准备暂停"]);
  // 发给 Kumi 的是一句短话（不带名单），名单与对象编号随消息带上（today：这一条的键）
  assert.equal((plain.actions[1] as any).prompt, "准备暂停「主推缺货提醒」提醒的 2 个广告活动");
  assert.deepEqual((plain.actions[1] as any).today, { key: todayItem({ ...got[0], prepared: undefined, sessionId: undefined }).key, intent: "prepare_pause" });
  // 对象编号连同名字一起存下来
  assert.deepEqual(got[0].objects.map((x: any) => [x.oid, x.title]), [["a", "春季拉新 A"], ["b", "品牌词 B"]]);
  // 成员只看到给他的那条（规则 r_today_2）
  assert.deepEqual(((await D.detectRules(member, now)) as any[]).map((x) => x.ruleId), ["r_today_2"]);
});

test("等你处理：等我评审的（没过截止、还没提交）、我建的最近 14 天里停了的规则；别人的、早就停了的不算", async () => {
  const now = clock;
  const asset = (id: string, name: string) => repo(Assets).insert({ id, workspaceId: ws, kind: "review", locatorId: id, parentId: null, name, description: "", ownerId, visibility: "private", summary: "{}", size: 0, hasSecret: false, version: 1, createdBy: ownerId, updatedBy: ownerId, createdAt: now, updatedAt: now, deletedAt: null });
  const review = (id: string, status: string, dueAt: number) =>
    repo(AssetReviews).insert({ id, workspaceId: ws, sessionId: "s_x", stepId: id, agentId: "a", snapshot: "{}", items: "[]", instructions: "", status, dueAt, continueOnClose: false, closedAt: null, closedBy: null, summary: null, deliveredAt: null, createdBy: ownerId, createdAt: now, updatedAt: now });
  for (const [id, name, status, due] of [
    ["rv_t1", "暂停春季拉新 A", "open", now + DAY],
    ["rv_t2", "已经关了的", "closed", now + DAY],
    ["rv_t3", "过了截止的", "open", now - HOUR],
  ] as const) {
    await asset(id, name);
    await review(id, status, due);
    await repo(ReviewReviewers).insert({ reviewId: id, userId: member.userId!, required: true, respondedAt: null, reviewerKind: "member" });
  }
  const rule = (id: string, createdBy: string, title: string, updatedAt: number) =>
    repo(OntoRules).insert({ id, workspaceId: ws, ontologyId: coreId, createdBy, title, when: "{}", check: "daily@09:00", then: "[]", limits: "{}", status: "paused", snoozedUntil: null, expiresAt: null, pausedReason: null, failures: 3, followers: "[]", muted: "[]", snoozes: "{}", nextCheckAt: now + HOUR, lastCheckAt: null, createdAt: updatedAt, updatedAt });
  await rule("r_today_p1", member.userId!, "库存检查", now - 2 * DAY);
  await rule("r_today_p2", member.userId!, "很久以前停的", now - 20 * DAY);
  await rule("r_today_p3", ownerId, "所有者停的", now - DAY);
  const [p] = (await D.detectPending(member, now)) as any[];
  assert.deepEqual(p.reviews, [{ id: "rv_t1", name: "暂停春季拉新 A" }]);
  assert.deepEqual(p.paused.map((x: any) => x.id), ["r_today_p1"]);
  const v = todayView(todayItem(p), { tr: (s, q) => translate("zh", s, q), locale: "zh", now });
  assert.equal(v.title, "「暂停春季拉新 A」在等你评审；「库存检查」停了");
  assert.deepEqual(v.actions.map((a) => [a.label, (a as any).route?.name]), [["去评审", "review"], ["看看", "rules"]]);
  // 提交了评审就不再提
  await repo(ReviewReviewers).update({ reviewId: "rv_t1", userId: member.userId! }, { respondedAt: now });
  const [p2] = (await D.detectPending(member, now)) as any[];
  assert.deepEqual(p2.reviews, []);
});

test("连接需要重新授权：全空间凭据的授权被拒只给所有者（成员不能修，不给）", async () => {
  assert.deepEqual(await D.detectConnections(owner, clock), []);
  const asset = await repo(Assets).findOneByOrFail({ id: metaInt.id });
  const row = await repo(AssetIntegrations).findOneByOrFail({ id: asset.locatorId! });
  const before = row.secret;
  await repo(AssetIntegrations).update({ id: row.id }, { secret: encrypt(JSON.stringify({ token: "meta-token-x1", needsReauth: true })) });
  try {
    const got = (await D.detectConnections(owner, clock)) as any[];
    assert.deepEqual(got[0].items, [{ id: metaInt.id, name: defs.meta.name, mcp: false }]);
    assert.deepEqual(await D.detectConnections(member, clock), [], "成员不能修全空间凭据");
  } finally {
    await repo(AssetIntegrations).update({ id: row.id }, { secret: before });
  }
});

// ---------------------------------------------------------------- 排序、最多 3 条、出处

test("排序与最多 3 条：所有者今天看到主推缺货（90）、带准备好的动作的规则（88）、目标超出（85）；同一类最多 2 条", async () => {
  await T.refreshUser(owner, { now: clock, full: true });
  const r = await T.todayFor(owner, { now: clock });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.items.map((x) => `${x.kind}:${x.score}`), ["stock:90", "rule:88", "goal:85"]);
  // 候选里都在（库存低、落后、异常、已达成……）：显示时才挑 3 条
  const all = JSON.parse((await rowOf(ownerId))!.items) as any[];
  assert.ok(all.length >= 7, kinds(all).join(","));
  assert.deepEqual(all.map((x) => x.score), [...all.map((x) => x.score)].sort((a, b) => b - a), "存的时候已按重要性排好");
});

test("出处核对：存之前三语各写一遍，句子里出现检测结果里没有的数，那一条不存；名字里本来就有的数不算", () => {
  const goal = { kind: "goal" as const, ontologyId: coreId, goal: "Q4 GMV 1,000 万", metric: "订单金额 2.0", status: "behind" as const, direction: "at_least" as const, target: 10_000_000, actual: 2_345_678.9, projected: 5_123_456, daysLeft: 40, format: "currency" as const, currency: "CNY", at: clock };
  assert.equal(T.verifiedItems([goal], clock).length, 1, "名字里的 1,000 万、2.0 不算编的");
  // 模板写错（多写了一个检测里没有的数）：不存
  const lying = (locale: "zh" | "en" | "ja") => (s: string, p?: Record<string, string | number | null | undefined>) => translate(locale, s, p).replace(/目标 /, "目标 ¥9,999,999 / ");
  assert.equal(T.verifiedItems([goal], clock, lying).length, 0);
});

// ---------------------------------------------------------------- 降频、不再提醒

test("降频：一类连续 3 天出现却没点，之后每 3 天出现一次；点了「看看」恢复每天；「不再提醒这类」立刻不出现，在设置里恢复", async () => {
  const day0 = clock;
  const at = (n: number) => day0 + n * DAY;
  const show = async (n: number) => {
    clock = at(n);
    // 每天的检测照常（这里用增量：全量那几类沿用）
    await T.refreshUser(owner, { now: clock, full: false });
    const r = await T.todayFor(owner, { now: clock });
    await T.todayShown(owner, r.items.map((x) => x.key));
    return r.items;
  };
  try {
    // 第 0–3 天：库存每天都在；第 3 天结算出连续 3 次没点
    for (let n = 0; n <= 3; n++) assert.ok(kinds(await show(n)).includes("stock"), `第 ${n} 天`);
    assert.ok(!kinds(await show(4)).includes("stock"), "第 4 天不出现（每 3 天一次）");
    assert.ok(!kinds(await show(5)).includes("stock"));
    assert.ok(kinds(await show(6)).includes("stock"), "第 6 天出现");
    let prefs = await T.todayPrefsFor(owner);
    assert.equal(prefs.kinds.find((k) => k.kind === "stock")!.cadence, 3);
    // 点了「看看」：恢复每天
    await T.todayFeedbackFor(owner, { action: "open", kind: "stock" });
    assert.ok(kinds(await show(7)).includes("stock"), "点过之后第二天照常");
    // 不再提醒这类
    prefs = await T.todayFeedbackFor(owner, { action: "mute", kind: "stock" });
    assert.equal(prefs.kinds.find((k) => k.kind === "stock")!.muted, true);
    clock = at(7);
    assert.ok(!kinds((await T.todayFor(owner, { now: clock })).items).includes("stock"), "立刻不出现");
    // 撤回 / 在设置里恢复
    await T.todayFeedbackFor(owner, { action: "unmute", kind: "stock" });
    assert.ok(kinds((await T.todayFor(owner, { now: clock })).items).includes("stock"));
    // 今天先不看：这一条今天不出现
    const first = (await T.todayFor(owner, { now: clock })).items[0];
    await T.todayFeedbackFor(owner, { action: "dismiss", kind: first.kind, key: first.key });
    assert.ok(!(await T.todayFor(owner, { now: clock })).items.some((x) => x.key === first.key));
    // 接口：参数不对 400
    const bad = await app.request("/home/today/feedback", "POST", { action: "explode", kind: "stock" });
    assert.equal(bad.status, 400);
    const ok = await app.request("/home/today/prefs");
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.kinds.map((k: any) => k.kind), ["connection", "stock", "site", "rule", "pending", "goal", "anomaly", "onsite"]);
  } finally {
    clock = day0;
    // 清掉偏好，免得影响后面的用例
    await repo(HomeToday).update({ workspaceId: ws, userId: ownerId }, { prefs: "{}" });
  }
});

// ---------------------------------------------------------------- 缓存与节奏

test("节奏：同一个整点不重算；下一个整点只做增量（不调平台，全量那几类照留）；第二天 08:00 后全量；全量额度用完只做增量；14 天没打开的人不算", async () => {
  const t0 = Date.parse("2026-10-18T01:30:00Z"); // 10-18 09:30（上海）
  clock = t0;
  try {
    // 先全量一次（第二天第一次）
    fake.reset();
    await T.runWorkspace(ws, clock);
    assert.ok(platformCalls() > 0, "第二天 08:00 后全量");
    const full = (await rowOf(ownerId))!;
    assert.equal(full.fullAt, t0);
    // 同一个整点：不重算
    fake.reset();
    clock = t0 + 5 * 60_000;
    const r = await T.runWorkspace(ws, clock);
    assert.equal(r.done, 0);
    assert.equal(platformCalls(), 0);
    // 下一个整点：增量，不调平台；异常 / 目标 / 库存照留
    clock = T.nextTick(ws, t0) + 60_000;
    await T.runWorkspace(ws, clock);
    assert.equal(platformCalls(), 0, "整点增量不调平台");
    const inc = (await rowOf(ownerId))!;
    assert.equal(inc.computedAt, clock);
    assert.equal(inc.fullAt, t0, "没做全量");
    assert.ok(kinds(JSON.parse(inc.items)).includes("stock"), "全量那几类照留");
    // 全量额度用完：第三天只做增量
    process.env.HOME_TODAY_FULL_PER_DAY = "0";
    clock = Date.parse("2026-10-19T01:30:00Z");
    fake.reset();
    await T.runWorkspace(ws, clock);
    assert.equal(platformCalls(), 0, "额度用完不取平台数据");
    assert.equal((await rowOf(ownerId))!.fullAt, t0);
    delete process.env.HOME_TODAY_FULL_PER_DAY;
    // 14 天没打开首页的人不算
    await repo(HomeToday).update({ workspaceId: ws, userId: ownerId }, { seenAt: clock - 15 * DAY });
    const before = (await rowOf(ownerId))!.computedAt;
    clock += HOUR;
    await T.runWorkspace(ws, clock);
    assert.equal((await rowOf(ownerId))!.computedAt, before);
    // 没人在用：任务删掉自己（有人打开首页时再建）
    await repo(HomeToday).update({ workspaceId: ws }, { seenAt: clock - 15 * DAY });
    assert.equal(await T.activeTodayUsers(ws, clock), 0);
    await sched.ensureJob(ws, T.TODAY_JOB, "ws", clock);
    await sched._tickSchedulerOnce(clock);
    assert.equal(await sched.getJob(ws, T.TODAY_JOB, "ws"), null, "没人在用，任务删掉了");
    // 15 天后回来：上次的结果已经过时，不给旧的，按「正在看」等这次的，并把检测排到现在
    clock += 15 * DAY;
    const back = await T.todayFor(owner, { now: clock });
    assert.equal(back.status, "pending");
    assert.ok((await sched.getJob(ws, T.TODAY_JOB, "ws"))!.nextRunAt <= clock);
  } finally {
    delete process.env.HOME_TODAY_FULL_PER_DAY;
    clock = Date.parse("2026-10-17T01:30:00Z");
    await repo(HomeToday).update({ workspaceId: ws }, { seenAt: clock });
  }
});

test("lastFullSlot：08:00 前算昨天 08:00，之后算今天 08:00（工作空间时区）", () => {
  const tz = "Asia/Shanghai";
  assert.equal(T.lastFullSlot(Date.parse("2026-10-17T01:30:00Z"), tz), Date.parse("2026-10-17T00:00:00Z"));
  assert.equal(T.lastFullSlot(Date.parse("2026-10-16T23:30:00Z"), tz), Date.parse("2026-10-16T00:00:00Z"));
});

// ---------------------------------------------------------------- 权限

test("权限：成员按自己的身份检测（看不到所有者的规则提醒、全空间连接）；读的时候本体看不到了的不给；查看者不检测不建行；API Key 403；成员离开删行", async () => {
  await T.refreshUser(member, { now: clock, full: true });
  const m = await T.todayFor(member, { now: clock });
  assert.equal(m.status, "ready");
  const all = JSON.parse((await rowOf(member.userId!))!.items) as any[];
  assert.ok(!all.some((x) => x.kind === "rule" && x.data.ruleId === ruleId), "看不到给所有者的提醒");
  assert.ok(!all.some((x) => x.kind === "connection"));
  // 读的时候再滤：本体看不到了（这里换成一个不存在的本体）
  const fakeItem = todayItem({ kind: "stock", ontologyId: "onto_gone", product: "X", handle: "x", level: "out", available: 0, variants: 1, outVariants: 1, threshold: 5, record: "主推", at: clock });
  await repo(HomeToday).update({ workspaceId: ws, userId: member.userId! }, { items: JSON.stringify([fakeItem]) });
  assert.deepEqual((await T.todayFor(member, { now: clock })).items, []);
  // 查看者
  const v = await T.todayFor(viewer, { now: clock });
  assert.deepEqual([v.status, v.items.length, v.hasData], ["ready", 0, false]);
  assert.equal(await rowOf(viewer.userId!), null, "查看者不建行");
  // API Key
  await assert.rejects(() => T.todayFor({ ...owner, apiKeyId: "k1" }, { now: clock }), (e: any) => e.status === 403);
  // 成员离开
  await onMemberRemoved(owner, member.userId!);
  assert.equal(await rowOf(member.userId!), null);
});
