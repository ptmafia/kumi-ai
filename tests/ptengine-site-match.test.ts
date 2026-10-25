// Ptengine 站点按广告落地页自动对上（P 流 §二 C）：假 Meta（活动落地页）+ 假 Ptengine MCP（两个站点）。三库都跑。
// - 纯函数：落地页链接里的主机、站点推荐（同域名优先，子域名其次；对上几个就不推荐）；
// - 「从账号里选」：候选带上站点域名，恰好一个对上广告落地页时给出推荐；没接 Meta / 对上两个时不推荐；
// - 先答后建：两个站点里有推荐时直接用，不停下来问；口径说明写站点域名；「接着问」带上广告 × 网站的问题。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { startFakePtengine } from "./helpers/fake-ptengine-mcp.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";

await setupTestDb("ptengine-site-match");
await import("../server/assets/hooks");
await import("../server/ontology/benchmark.ts");
await import("../server/ontology/change-review.ts");
const fake = await startFakePlatforms();
const pt = await startFakePtengine();
after(async () => {
  await fake.close();
  await pt.close();
  await teardownTestDb();
});
const { hostsIn, suggestSite } = await import("../server/ontology/landing-hosts.ts");
const { settingOptions } = await import("../server/ontology/templates/apply.ts");
const { answerFirst, followUps, basisDecisions } = await import("../server/ontology/default-core.ts");
const { getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { saveMcpConnection, discoverMcp } = await import("../server/mcp.ts");
const { setStoredWorkspaceTimezone } = await import("../server/workspace-timezone.ts");

const creative = (link: string) => ({ data: [{ id: "ad1", creative: { object_story_spec: { link_data: { link } } } }] });
fake.meta.campaigns.splice(
  0,
  Infinity,
  { id: "238500000301", name: "秋季拉新", status: "ACTIVE", ads: creative("https://www.kumi.example/products/kumi-tee?utm_campaign=autumn") },
  { id: "238500000302", name: "品牌词", status: "ACTIVE", ads: creative("https://kumi.example/") },
);
const ymd = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 86_400_000));
fake.meta.insights.push({ campaign_id: "238500000301", campaign_name: "秋季拉新", date_start: ymd(-1), date_stop: ymd(-1), spend: "1200.50", account_currency: "CNY" });

const A = await seedWorkspace({ workspaceId: "ws_ps_a", userId: "u_ps_a", name: "PS A" });
await setStoredWorkspaceTimezone(A.workspaceId, "Asia/Shanghai");
await addFakeIntegrations(A.ctx, fake, ["meta"]);
const mcp = await saveMcpConnection(A.ctx, { name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
await discoverMcp(A.ctx, mcp.id);

test("纯函数：落地页链接里的主机（去掉 www.）；同域名优先、子域名其次；对上几个就不推荐", () => {
  assert.deepEqual(hostsIn({ ads: { data: [{ creative: { link: "https://www.Kumi.example/a?b=1" } }, { creative: { website_url: "http://shop.kumi.example/x" } }] } }), ["kumi.example", "shop.kumi.example"]);
  const opts = [
    { value: "p1", label: "旗舰站", also: { ptengine_site_domain: "kumi.example" } },
    { value: "p2", label: "JP", also: { ptengine_site_domain: "jp.kumi.example" } },
  ];
  assert.deepEqual(suggestSite(opts, "ptengine_site_domain", ["kumi.example"]), { value: "p1", domain: "kumi.example" }, "同域名优先（JP 是子域名，排后）");
  assert.deepEqual(suggestSite(opts, "ptengine_site_domain", ["shop.jp.kumi.example"]), { value: "p2", domain: "jp.kumi.example" }, "落地页在站点的子域名上");
  assert.equal(suggestSite(opts, "ptengine_site_domain", ["other.example"]), null);
  assert.equal(suggestSite([...opts, { value: "p3", label: "旗舰站副本", also: { ptengine_site_domain: "https://kumi.example/" } }], "ptengine_site_domain", ["kumi.example"]), null, "两个站点都是这个域名：不推荐");
  assert.equal(suggestSite(opts, "ptengine_site_domain", []), null);
});

test("「从账号里选」Ptengine 站点：候选带上站点域名；广告落地页在 kumi.example → 推荐「Kumi 旗舰站」", async () => {
  const r = await settingOptions(A.ctx, "ptengine_profile_id", { meta_account_id: FAKE_IDS.metaAccount });
  assert.deepEqual(r.options.map((o) => [o.value, o.also?.ptengine_site_domain]), [["pt_demo01", "kumi.example"], ["pt_demo02", "jp.kumi.example"]]);
  assert.deepEqual(r.suggested, { value: "pt_demo01", domain: "kumi.example" });
  // 下拉里能核对域名（设计复核 I13）
  assert.deepEqual(r.options.map((o) => o.detail), ["kumi.example", "jp.kumi.example"]);
  // 没有 Meta 广告账户可看（还没选账户）：不推荐，照旧让人选
  const none = await settingOptions(A.ctx, "ptengine_profile_id", {});
  assert.equal(none.suggested, undefined);
});

test("先答后建：两个站点里有推荐 → 直接用，不停下来问；口径说明写站点域名；「接着问」有广告 × 网站的问题", async () => {
  const s = await answerFirst(A.ctx, "zh", { ensure: true });
  assert.equal(s.state, "default", JSON.stringify(s).slice(0, 400));
  assert.equal(s.choices, undefined, "不用人选站点");
  const d = ontologyData(await getOntology(A.ctx, "core"));
  assert.equal(d.settings.values.ptengine_profile_id, "pt_demo01");
  assert.equal(d.settings.values.ptengine_site_domain, "kumi.example");
  assert.ok(s.decisions!.some((x) => x.text === "网站访问按 Ptengine 站点 kumi.example 统计的访问次数"), JSON.stringify(s.decisions));
  assert.ok(s.questions!.includes("上周各广告活动带来的访问，跳出率多少？"), JSON.stringify(s.questions));
});

test("接着问与口径说明（纯函数）：只接 Ptengine 不出联合问题；没有域名时照旧写", () => {
  assert.ok(!followUps(["ptengine"], "zh").includes("上周各广告活动带来的访问，跳出率多少？"));
  assert.equal(followUps(["meta", "ptengine"], "zh")[1], "上周各广告活动带来的访问，跳出率多少？");
  assert.deepEqual(followUps(["meta", "shopify", "ptengine"], "zh"), ["上周哪些活动在亏？", "上周各广告活动带来的访问，跳出率多少？", "上周卖了多少，客单价多少？"], "三个平台都接时店铺的问题留得下");
  assert.equal(followUps(["meta", "ptengine"], "en")[1], "Last week, what was the bounce rate of visits from each ad campaign?");
  const o = { timezone: "Asia/Shanghai", currency: "CNY" };
  assert.ok(basisDecisions(["ptengine"], {}, o, "zh").some((x) => x.text === "网站访问按 Ptengine 统计的访问次数"));
  assert.ok(basisDecisions(["ptengine"], { ptengine_site_domain: "kumi.example" }, o, "en").some((x) => /kumi\.example/.test(x.text)));
});

test("两个站点都和落地页同域名：不推荐，先答后建照旧停下来让人选", async () => {
  const B = await seedWorkspace({ workspaceId: "ws_ps_b", userId: "u_ps_b", name: "PS B" });
  await addFakeIntegrations(B.ctx, fake, ["meta"]);
  const m = await saveMcpConnection(B.ctx, { name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
  await discoverMcp(B.ctx, m.id);
  const saved = pt.profiles[1].domain;
  pt.profiles[1].domain = "www.kumi.example";
  try {
    const r = await settingOptions(B.ctx, "ptengine_profile_id", { meta_account_id: FAKE_IDS.metaAccount });
    assert.equal(r.suggested, undefined);
    const s = await answerFirst(B.ctx, "zh", { ensure: true });
    assert.ok(s.choices?.some((c) => c.key === "ptengine_profile_id"), JSON.stringify(s).slice(0, 400));
  } finally {
    pt.profiles[1].domain = saved;
  }
});

test("本体设置：站点域名是跟着站点带上的，不单独列成一项（不写「可以清空」）；手改站点编号时清掉旧的域名", async () => {
  const { settingFields, companionsOf } = await import("../src/features/ontology/settingsModel.ts");
  const f = settingFields([], { ptengine_profile_id: "pt_demo01", ptengine_site_domain: "kumi.example" });
  assert.deepEqual(f.map((x) => x.key), ["ptengine_profile_id"]);
  assert.deepEqual(companionsOf("ptengine_profile_id"), ["ptengine_site_domain"]);
  assert.deepEqual(companionsOf("meta_account_id"), []);
});
