/**
 * 首页「今天」的「广告落地页」（P 流）端到端：假 Meta（花费、点击、活动落地页）+ 假 Ptengine MCP（活动参数 × 天的访问与跳出）+ DTC 公共本体，不调模型。
 *   - 检测：跳出率飙升（按名称对上）、点了没到站（按落地页实际带的活动参数对上）；对不上的活动不提；
 *   - Ptengine 出错：缺数据行写「Ptengine 落地页数据」，不下结论；
 *   - 对话：首页按钮的那句话认得出来（看看 / 准备暂停）；「看看」的表；准备暂停用广告活动的暂停动作；
 *   - 接上新平台发布后「今天」马上排重算；同样的平台再发布不动。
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
import { startFakePtengine, type PtRow } from "./helpers/fake-ptengine-mcp.ts";

await setupTestDb("today-site");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/jobs.ts");
const app = await startApp();
const fake = await startFakePlatforms();
const pt = await startFakePtengine({ today: "2026-10-17" });
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await pt.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { HomeToday, Memberships } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveMcpConnection, discoverMcp } = await import("../server/mcp.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const sched = await import("../server/engine/scheduler.ts");
const D = await import("../server/today/detect.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId;
const owner: Ctx = { workspaceId: ws, userId: ownerId, role: "owner" };

// 时钟：2026-10-17 09:30（上海）；昨天 = 10-16，前 7 天 = 10-09 … 10-15
const clock = Date.parse("2026-10-17T01:30:00Z");
sched._setSchedulerClock(() => clock);
const DAYS = Array.from({ length: 8 }, (_, i) => `2026-10-${String(9 + i).padStart(2, "0")}`);
const Y = "2026-10-16";

// Meta：三个活动。2611_retarget 名字就是活动参数；Brand Always On 的落地页带 utm_campaign=brand_ao；日常拉新网站上没有
const ACC = FAKE_IDS.metaAccount.slice(4);
const creative = (link: string) => ({ data: [{ id: "ad1", creative: { object_story_spec: { link_data: { link } }, url_tags: link.split("?")[1] ?? "" } }] });
fake.meta.campaigns.splice(
  0,
  Infinity,
  { id: "238500000001", name: "2611_retarget", status: "ACTIVE", account_id: ACC, daily_budget: "100000", ads: creative("https://kumi.example/products/kumi-tee?utm_campaign=2611_retarget") },
  { id: "238500000002", name: "Brand Always On", status: "ACTIVE", account_id: ACC, daily_budget: "50000", ads: creative("https://kumi.example/lp/brand?utm_source=facebook&utm_campaign=brand_ao") },
  { id: "238500000003", name: "日常拉新", status: "ACTIVE", account_id: ACC, daily_budget: "50000", ads: creative("https://kumi.example/") },
);
fake.meta.insights.splice(0, Infinity);
for (const d of DAYS) {
  fake.meta.insights.push({ campaign_id: "238500000001", campaign_name: "2611_retarget", date_start: d, spend: "1000", clicks: "200", account_currency: "CNY" } as never);
  fake.meta.insights.push({ campaign_id: "238500000002", campaign_name: "Brand Always On", date_start: d, spend: "500", clicks: "100", account_currency: "CNY" } as never);
  fake.meta.insights.push({ campaign_id: "238500000003", campaign_name: "日常拉新", date_start: d, spend: "300", clicks: "80", account_currency: "CNY" } as never);
}
// Ptengine：2611_retarget 平时每天 160 次访问跳出一半，昨天跳出 80%；brand_ao 平时每 100 次点击 90 次访问，昨天只有 20 次
const row = (date: string, campaign: string, sessions: number, bounced: number): PtRow => ({ date, source_channel: "Campaign $$ facebook", campaign, landing_page: "/", sessions, users: sessions, bounced, durationMs: 30_000 });
function seedPt() {
  pt.rows.length = 0;
  for (const d of DAYS) {
    pt.rows.push(row(d, "2611_retarget", 160, d === Y ? 128 : 80));
    pt.rows.push(row(d, "brand_ao", d === Y ? 20 : 90, d === Y ? 5 : 30));
  }
}
seedPt();

const defs = fake.integrations();
await addResource(owner, "integration", defs.meta.name, defs.meta.data, defs.meta.secret);
const mcp = await saveMcpConnection(owner, { name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
await discoverMcp(owner, mcp.id);
const settings = { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY", ptengine_profile_id: "pt_demo01" };
{
  const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", ptengine: "ptengine" }, settings, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  const cur = await getOntology(owner, "core");
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await patchOntology(owner, "core", { settings: { values: settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
  await publish(owner, "core");
}

const siteItems = (items: { kind: string }[]) => items.filter((x) => x.kind === "site") as Extract<import("../shared/today.ts").TodayData, { kind: "site" }>[];

test("检测：点了没到站（按落地页的活动参数对上 Brand Always On）、跳出率飙升（按名称对上 2611_retarget）；网站上没有的活动不提", async () => {
  const got = await D.detectData(owner, clock);
  const site = siteItems(got.items);
  assert.deepEqual(got.gaps.filter((g) => g.check === "site"), []);
  assert.deepEqual(site.map((x) => [x.signal, x.day, x.count, x.currency, x.platforms]), [
    ["arrival", Y, 1, "CNY", ["Meta", "Ptengine"]],
    ["bounce", Y, 1, "CNY", ["Meta", "Ptengine"]],
  ]);
  const [arrival, bounce] = site;
  assert.deepEqual(
    arrival.objects.map((o) => [o.title, o.utm, o.spend, o.clicks, o.visits, o.per100, o.basePer100]),
    [["Brand Always On", "brand_ao", 500, 100, 20, 20, 90]],
  );
  assert.deepEqual(bounce.objects.map((o) => [o.title, o.utm, o.spend, o.visits, o.bounceRate, o.baseBounceRate]), [["2611_retarget", "2611_retarget", 1000, 160, 0.8, 0.5]]);
  assert.ok(bounce.objects[0].oid.length > 0, "带广告活动的对象编号（准备暂停用）");
});

test("Ptengine 出错：不下结论，缺数据那一行写 Ptengine 落地页数据；别的检测照常", async () => {
  pt.fail = { text: "INTERNAL_ERROR upstream timeout" };
  try {
    const got = await D.detectData(owner, clock);
    assert.deepEqual(siteItems(got.items), []);
    const gap = got.gaps.find((g) => g.check === "site");
    assert.ok(gap, JSON.stringify(got.gaps));
    assert.equal(gap!.platform, "Ptengine");
    assert.equal(gap!.whole, true);
  } finally {
    pt.fail = null;
  }
});
