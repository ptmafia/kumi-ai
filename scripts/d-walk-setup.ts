export {};
// d 流走查（scripts/d-walkthrough.mjs）的准备：服务起来、注册好以后，以所有者身份接上假 Meta（带写回动作）、发布 DTC 公共本体，
// 建一条「落地页跳出率升高」自动规则并让它准备好暂停 2 个活动（挂起的确认）；首页「今天」的落地页检测里写这 2 个活动昨天的花费（还在花钱）；
// 建一个自动化再停掉（有空再看）；成员请所有者开通 TikTok Ads（成员请你开通）。
// 用法：node --import tsx scripts/d-walk-setup.ts（环境变量由走查传入：DATA_DIR、D_WORKSPACE、D_OWNER、D_MEMBER、D_FAKE）。
const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
env.ALLOW_PRIVATE_INTEGRATIONS ??= "true";
env.PRIVATE_INTEGRATION_HOSTS ??= "127.0.0.1";

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { addResource, authorize } = await import("../server/store.ts");
const { STANDARD_WRITE_ACTIONS } = await import("../shared/ontology/standard-actions.ts");
const { publishDtcCore } = await import("../tests/helpers/ontology-live.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const R = await import("../server/ontology/rules.ts");
const RR = await import("../server/ontology/rule-respond.ts");
const { HomeToday, OntoRuleRuns } = await import("../server/db/entities.ts");
const A = await import("../server/automations/service.ts");
const { requestOwnerSetup } = await import("../server/assets/notifications.ts");

const ws = env.D_WORKSPACE!;
const owner = { workspaceId: ws, userId: env.D_OWNER!, role: "owner" as const };
const fake = JSON.parse(env.D_FAKE!) as Record<"meta" | "google_ads" | "shopify" | "ga4", { name: string; data: Record<string, unknown>; secret: string }>;
const camps = JSON.parse(env.D_CAMPAIGNS!) as { id: string; name: string }[];

const writes = (p: "meta" | "google_ads") => STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(owner, "integration", fake.meta.name, { ...fake.meta.data, actions: [...(fake.meta.data.actions as unknown[]), ...writes("meta")] }, fake.meta.secret);
for (const p of ["shopify", "ga4"] as const) await addResource(owner, "integration", fake[p].name, fake[p].data, fake[p].secret);
await addResource(owner, "integration", fake.google_ads.name, { ...fake.google_ads.data, actions: [...(fake.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, fake.google_ads.secret);

const coreId = await publishDtcCore(owner, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" }, { name: "budget_id", title: "预算编号", type: "identifier" });
  const [meta, google] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  google.input.query = "SELECT customer.id, campaign.id, campaign.name, campaign.status, campaign_budget.id, campaign_budget.amount_micros FROM campaign";
  Object.assign(google.map, { account_id: "/customer/id", daily_budget: { path: "/campaignBudget/amountMicros", scale: 1e-6 }, budget_id: "/campaignBudget/id" });
  const tx = txOf("zh");
  const m = adActions(tx, "meta");
  const g = adActions(tx, "google_ads");
  def.actions = m.map((a, i) => ({ ...a, integration: [...a.integration!, ...g[i].integration!] }));
});

// 先列一次广告活动（对象编号与平台编号的对应要先登记，计划动作时才找得到对象）
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
await fetchLive(owner, await loadRuntime(owner, { ids: [coreId] }), "campaign", {});

// 自动规则：准备好暂停跳出率飙升的 2 个活动
const rule = await R.createRule(owner, coreId, { title: "落地页跳出率升高", when: { where: "status == 'active'", type: "campaign" }, then: [{ action: "pause_campaign", mode: "prepare" }] }, { mode: "api", baseline: [], now: Date.now() - 2 * 3_600_000 });
const runId = `rrun_dwalk${Date.now()}`;
const at = Date.now() - 2 * 3_600_000;
await repo(OntoRuleRuns).insert({ id: runId, workspaceId: ws, ruleId: rule.id, at, status: "ok", hits: 2, fired: JSON.stringify({ objects: [], count: 2, debounced: 0, recipients: {}, notes: [] }), actions: "[]", sessionId: null, reviewIds: null, error: null, cost: null });
const oid = (c: { id: string }) => objectId(ws, "campaign", `meta|${c.id}`);
const hot = camps.slice(0, 2);
await RR.respondToRule(await authorize(owner.userId, ws), await R.getRule({ ...owner, system: true } as never, rule.id), hot.map((c) => ({ oid: oid(c), title: c.name })), { id: runId, at });

// 首页「今天」的落地页检测：这 2 个活动昨天还在花钱（跳出率升高）
const spend = [3100, 2200];
const objects = hot.map((c, i) => ({ oid: oid(c), title: c.name, utm: c.name, spend: spend[i], clicks: 820 - i * 200, visits: 640 - i * 150, bounceRate: [0.781, 0.71][i], baseBounceRate: [0.519, 0.44][i], per100: 78, basePer100: 85 }));
const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const items = [{ key: `site:${coreId}:bounce:${day}`, kind: "site", score: 80, tone: "bad", data: { kind: "site", ontologyId: coreId, signal: "bounce", day, count: 2, objects, currency: "CNY", platforms: ["Meta"], at: Date.now() } }];
await repo(HomeToday).delete({ workspaceId: ws, userId: owner.userId });
await repo(HomeToday).insert({ workspaceId: ws, userId: owner.userId, items: JSON.stringify(items), prefs: "{}", partial: 0, computedAt: Date.now(), fullAt: Date.now(), seenAt: Date.now(), createdAt: Date.now() });

// 停了的自动化（有空再看）
const auto = await A.createAutomation(owner, { title: "每周一投放复盘", instruction: "算上周各渠道花费与 ROAS，给下周预算建议", schedule: { freq: "weekly", days: [1], time: "10:00" } });
await A.setAutomationStatus(owner, auto.id, "paused");

// 成员请所有者开通 TikTok Ads
if (env.D_MEMBER) await requestOwnerSetup({ workspaceId: ws, userId: env.D_MEMBER, role: "member" }, { assetId: "int_tiktok_walk", data: { name: "TikTok Ads", assetKind: "integration" } });

await closeDb();
process.stdout.write(JSON.stringify({ coreId, ruleId: rule.id }) + "\n");
process.exit(0);
