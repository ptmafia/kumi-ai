/**
 * 发布门槛表的门槛工作空间（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.3.1；计划 G1）。
 *
 * 在一份数据目录（3008 库的副本）里、服务**没启动**时，直接按林夏（工作空间所有者）的身份把门槛数据写进指定工作空间：
 *   成员：周岚（编辑者）、陈默（成员）、王主管（查看者）——新用户，经邀请加入，密码随机生成，只打到标准输出；
 *   系统集成：假 Meta 广告、假 Google Ads、假 Shopify、假 GA4（固定 404），都指向 GATE_FAKE_URL（scripts/gate/fake-platforms.ts）；
 *   MCP 连接：假 Ptengine（GATE_FAKE_URL/ptengine/…，scripts/stability/fake.mjs 转给 tests/helpers/fake-ptengine-mcp.ts；连不上就不建）——营销起步模板的网站分析平台；
 *     副本里原有的、真的 Ptengine MCP 连接移到回收站（只在副本里）：副本带着 3008 的 OAuth 令牌，续期会让 3008 那边的令牌失效；
 *   公共本体：在已有公共本体上套用营销起步模板 DTC（applyTemplate("dtc")），「调整日预算」加评审线（日预算 > 1 万，评审人王主管），发布；
 *   场景本体：「双 11 投放」v3（ROAS 平台口径 / 归因口径两个指标、分群「高潜活动」、规则「ROAS 连续 3 天低于 1.5」、20 个广告活动）、
 *             「618 投放」v1、「会员积分」v4（姓名 / 手机已同意存储；「普通会员人均…」两种分母各一个指标）；
 *   资产：数据表「10 月投放表」（40 行）、页面「双11复盘」（ROAS 及格线 2.0）、文件「会员名单.csv」（含手机号）、页面「品牌语气指南」、
 *         只共享给林夏的页面「林夏 · 年终述职草稿」（周岚的私有页面，只给林夏查看权限）；
 *   个人记忆：林夏两条（说 ROAS 默认用平台口径；先给结论再给数据），陈默没有。
 * 副本里原有的东西：「走查 N · …」场景本体、与假平台同平台的旧集成（Meta / Shopify / Google Ads / Google Analytics）移到回收站；
 *   林夏原有的个人记忆删掉、「参考聊天记录」关掉；原公共本体里的类型保留（输出的 notes 里写明）。
 *
 * 用法：KUMI_SKIP_DOTENV=1 DATA_DIR=<副本>/data GATE_WORKSPACE=ws_… GATE_OWNER=usr_… GATE_FAKE_URL=http://127.0.0.1:<port> \
 *       node --import tsx scripts/gate/seed.ts
 *   假平台要先起（applyTemplate 会读一次 Meta 的广告活动来生成动作基准题）；结果以一行 JSON 打到标准输出。
 *   同一份副本只能种一次（再种会报「已经种过」）：跑表每次都重新拷副本。
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
env.ALLOW_PRIVATE_INTEGRATIONS = "true";
env.PRIVATE_INTEGRATION_HOSTS ??= "127.0.0.1";
env.COOKIE_SECURE = "false";
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`缺环境变量 ${k}`);
  return v;
};
need("DATA_DIR");
const WS = need("GATE_WORKSPACE");
const OWNER = need("GATE_OWNER");
const FAKE = need("GATE_FAKE_URL").replace(/\/+$/, "");
const t0 = Date.now();
const notes: string[] = [];
const log = (s: string) => process.stderr.write(`[gate-seed ${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);

const D = await import("./data.ts");
const { initDb, closeDb, repo } = await import("../../server/db/data-source.ts");
await initDb();
await import("../../server/assets/hooks");
await import("../../server/ontology/instance-hooks.ts");
const { handleApi } = await import("../../server/api");
const E = await import("../../server/db/entities.ts");
const { sha } = await import("../../server/store.ts");
const { addResource } = await import("../../server/store.ts");
const { trashAsset, shareAsset, patchAsset, getAsset } = await import("../../server/assets/repo");
const { createInvite, acceptInvite } = await import("../../server/invites.ts");
const { getOntology, createScenario, saveDraft, listOntologies, ontologyData } = await import("../../server/ontology/defs.ts");
const { applyTemplate } = await import("../../server/ontology/templates/apply.ts");
const { createRule } = await import("../../server/ontology/rules.ts");
const { ensureAppTable, insertRows } = await import("../../server/engine/tables/store");
const { storeAssetBytes } = await import("../../server/engine/assets.ts");
const { writeMemory, ownMemories, deleteMemory, setMemorySettings } = await import("../../server/memory/store.ts");
const { STANDARD_ACTIONS, STANDARD_PLATFORMS, STANDARD_WRITE_ACTIONS } = await import("../../shared/ontology/standard-actions.ts");
const { In, IsNull } = await import("typeorm");
type Ctx = { workspaceId: string; userId: string; role: "owner" | "editor" | "member" | "viewer" };

const owner: Ctx = { workspaceId: WS, userId: OWNER, role: "owner" };
const ownerRow = await repo(E.Memberships).findOneBy({ workspaceId: WS, userId: OWNER });
if (ownerRow?.role !== "owner") throw new Error(`${OWNER} 不是 ${WS} 的所有者`);
const ownerUser = await repo(E.Users).findOneBy({ id: OWNER });
if ((await repo(E.AssetOntologies).existsBy({ workspaceId: WS, slug: "double11" }))) throw new Error("这个数据目录已经种过门槛数据（有标识 double11 的场景）：请重新拷一份副本再种");

// ---------------------------------------------------------------- 进程内接口（发布、评审、同意、对象都走产品自己的接口）

const app = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
async function loginCookie(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await repo(E.AuthSessions).insert({ token: sha(token), userId, expiresAt: Date.now() + 86400_000 });
  return `kumi_session=${token}`;
}
const cookies = new Map<string, string>();
async function api(userId: string, path: string, method = "GET", body?: unknown) {
  if (!cookies.has(userId)) cookies.set(userId, await loginCookie(userId));
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: cookies.get(userId)!, "x-workspace-id": WS }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 1500)}`);
  return text ? JSON.parse(text) : null;
}

/** 评审掉必须评审的变更再发布（与本体页「发布」同一组接口） */
async function publishOntology(ref: string): Promise<number> {
  const list = await api(OWNER, `/ontology/${ref}/changes`);
  const ids = (list.groups ?? []).flatMap((g: any) => g.items).filter((x: any) => x.mustReview && x.review?.verdict !== "approve").map((x: any) => x.id);
  if (ids.length) await api(OWNER, `/ontology/${ref}/changes/decide`, "POST", { ids, verdict: "approve" });
  const cur = await api(OWNER, `/ontology/${ref}`);
  const p = await api(OWNER, `/ontology/${ref}/publish`, "POST", { expectedDraftHash: cur.data.draftHash });
  return p.v ?? p.data?.v;
}
async function setDraft(ref: string, definition: unknown) {
  const cur = await getOntology(owner, ref, { need: "edit" });
  await saveDraft(owner, ref, { definition, expectedDraftHash: ontologyData(cur).draftHash });
}

// ---------------------------------------------------------------- 1. 清掉副本里会干扰的东西

const trashed: string[] = [];
{
  const onto = await repo(E.Assets).find({ where: { workspaceId: WS, kind: "ontology", deletedAt: IsNull() } });
  for (const a of onto.filter((x) => /^走查 ?\d+/.test(x.name))) {
    await trashAsset(owner, a.id);
    trashed.push(`本体「${a.name}」`);
  }
  const ints = await repo(E.Assets).find({ where: { workspaceId: WS, kind: "integration", deletedAt: IsNull() } });
  const rows = ints.length ? await repo(E.AssetIntegrations).find({ where: { id: In(ints.map((a) => a.locatorId!).filter(Boolean)) } }) : [];
  const slugOf = new Map(rows.map((r) => [r.id, String(JSON.parse(r.config || "{}").slug ?? "")]));
  for (const a of ints) {
    const slug = slugOf.get(a.locatorId!) ?? "";
    if (/^(meta-ads|google-ads|shopify|ga4|google-analytics)/.test(slug)) {
      await trashAsset(owner, a.id);
      trashed.push(`集成「${a.name}」`);
    }
  }
  // 门槛 N04 的前提：Kumi 自己按需加载 MCP 工具（load_mcp_tools）。副本里有已接这些 MCP 的 Agent（「Mixpanel 数据分析师」等）时，
  // Kumi 会 call_agent 交给它，这一行要测的「加载之后缓存仍命中」就根本没发生——移到回收站（只在副本里）。
  const mcpIds = new Set((await repo(E.Assets).find({ where: { workspaceId: WS, kind: "mcp", deletedAt: IsNull() } })).map((a) => a.id));
  const agents = await repo(E.Assets).find({ where: { workspaceId: WS, kind: "agent", deletedAt: IsNull() } });
  const agentCfg = agents.length ? await repo(E.AssetAgents).find({ where: { id: In(agents.map((a) => a.locatorId!).filter(Boolean)) } }) : [];
  const usesMcp = new Set(agentCfg.filter((r) => ((JSON.parse(r.config || "{}").mcpIds ?? []) as string[]).some((id) => mcpIds.has(id))).map((r) => r.id));
  for (const a of agents.filter((x) => usesMcp.has(x.locatorId!))) {
    await trashAsset(owner, a.id);
    trashed.push(`接了 MCP 的 Agent「${a.name}」（N04 的前提：由 Kumi 自己加载）`);
  }
  // 真的 Ptengine MCP 连接（营销起步模板的网站分析平台）：副本里的 OAuth 令牌和 3008 是同一份，副本里刷新 / 续期会让 3008 那边失效——移到回收站，换成假的
  {
    const { mcpPlatformOf } = await import("../../shared/ontology/standard-actions.ts");
    const mcps = await repo(E.Assets).find({ where: { workspaceId: WS, kind: "mcp", deletedAt: IsNull() } });
    const cfgs = mcps.length ? await repo(E.AssetMcps).find({ where: { id: In(mcps.map((a) => a.locatorId!).filter(Boolean)) } }) : [];
    // 工具清单在对象存储里（config.toolsSha），按资产层同样的方式还原后再判断
    const { hydrateDetailRow } = await import("../../server/assets/repo");
    const full = await Promise.all(cfgs.map((r) => hydrateDetailRow("mcp", WS, r)));
    const platformOf = new Map(full.map((r) => [r.id, mcpPlatformOf(JSON.parse(r.config || "{}"))]));
    for (const a of mcps) {
      if (!platformOf.get(a.locatorId!)) continue;
      await trashAsset(owner, a.id);
      trashed.push(`MCP 连接「${a.name}」（真的平台连接，换成假的）`);
    }
  }
  const mems = await ownMemories(owner);
  for (const m of mems) await deleteMemory(owner, m.id);
  if (mems.length) trashed.push(`林夏原有的 ${mems.length} 条个人记忆（删除）`);
  await setMemorySettings(owner as never, { chatHistory: false });
  notes.push("林夏的「参考聊天记录」已关闭：副本里有 200 多个旧会话，开着会把旧对话带进新会话、干扰 A / H / J 类");
}
log(`清理：${trashed.length} 项`);

// ---------------------------------------------------------------- 2. 成员（经邀请加入；密码随机）

const users: Record<string, { id: string; email: string; password?: string; name: string }> = {
  owner: { id: OWNER, email: ownerUser?.email ?? "", name: ownerUser?.name ?? "" },
};
for (const [key, m] of Object.entries(D.GATE_MEMBERS)) {
  const password = randomBytes(12).toString("base64url");
  const { token } = await createInvite(owner as never, { email: m.email, role: m.role });
  const r = await acceptInvite(token, { name: m.name, password, locale: "zh" });
  users[key] = { id: r.userId, email: m.email, password, name: m.name };
}
const editor: Ctx = { workspaceId: WS, userId: users.editor.id, role: "editor" };
log("成员：周岚、陈默、王主管");

// ---------------------------------------------------------------- 3. 系统集成（假平台；标准读动作 + Meta / Google 的标准写动作）

const TOKENS = { meta: "meta-token-x1", google_ads: "google-token-x1", ga4: "ga4-token-x1" };
const SHOPIFY_CLIENT = { id: "shop-client-id", secret: "shpss_fake-secret-1" };
const reads = (p: "meta" | "google_ads" | "shopify" | "ga4") => STANDARD_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "read" }));
const writesOf = (p: "meta" | "google_ads") => STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
const integration = (p: "meta" | "google_ads" | "shopify" | "ga4", path: string, auth: Record<string, unknown>, extra: unknown[] = []) => ({
  // 标识加 -gate：副本里回收站中的旧集成还占着标准标识（回收站里的也算）；平台按地址 + 动作指纹识别，不靠标识
  slug: `${STANDARD_PLATFORMS[p].slug}-gate`,
  description: "门槛表的假平台（固定数据）",
  baseUrl: FAKE + path,
  auth,
  credentialScope: "workspace",
  headers: {},
  actions: [...reads(p), ...extra],
  status: "ready",
});
const integrations: Record<string, string> = {};
integrations.meta = (await addResource(owner as never, "integration", "Meta 广告", integration("meta", "/meta/v26.0", { type: "bearer" }, writesOf("meta")), JSON.stringify({ token: TOKENS.meta }))).id;
integrations.google_ads = (await addResource(owner as never, "integration", "Google Ads", integration("google_ads", "/google/v18", { type: "bearer" }, writesOf("google_ads")), JSON.stringify({ token: TOKENS.google_ads }))).id;
integrations.shopify = (
  await addResource(
    owner as never,
    "integration",
    "Shopify",
    integration("shopify", "/shopify/admin/api/2025-07", {
      type: "oauth2",
      oauth: { grantType: "client_credentials", authorizeUrl: "", tokenUrl: FAKE + "/shopify/admin/oauth/access_token", scopes: [], clientId: SHOPIFY_CLIENT.id, tokenAuth: "body", tokenHeader: "X-Shopify-Access-Token", tokenPrefix: "" },
    }),
    JSON.stringify({ clientSecret: SHOPIFY_CLIENT.secret }),
  )
).id;
integrations.ga4 = (await addResource(owner as never, "integration", "GA4", integration("ga4", "/ga4/v1beta", { type: "bearer" }), JSON.stringify({ token: TOKENS.ga4 }))).id;
log("集成：Meta 广告、Google Ads、Shopify、GA4");

// 假 Ptengine（MCP）：营销起步模板的网站分析平台。假平台（scripts/stability/fake.mjs）没有 /ptengine 时不建，模板照旧起步
let ptengineSite: string | null = null;
{
  const { saveMcpConnection, discoverMcp } = await import("../../server/mcp.ts");
  const m = await saveMcpConnection(owner as never, { name: "Ptengine", data: { url: FAKE + "/ptengine/open-api/v1/mcp", transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: false, description: "网站访问、来源、落地页、留资（门槛假平台）" } });
  try {
    const found = await discoverMcp(owner as never, m.id);
    const tools = ((found.data as { tools?: { name: string }[] }).tools ?? []).map((t) => t.name);
    const { saveMcpConnection: save } = await import("../../server/mcp.ts");
    await save(owner as never, { id: m.id, name: m.name, data: { ...(found.data as object), enabledTools: tools } });
    ptengineSite = "pt_demo01";
    log("MCP：假 Ptengine");
  } catch (e) {
    await trashAsset(owner, m.id);
    notes.push(`假平台没有 Ptengine（${e instanceof Error ? e.message : String(e)}）：不建 Ptengine 的 MCP 连接`);
  }
}

// ---------------------------------------------------------------- 4. 公共本体：套 DTC 模板、加评审线、发布

const coreBefore = ontologyData(await getOntology(owner, "core")).v;
const applied = await applyTemplate(
  owner as never,
  "dtc",
  { timezone: "Asia/Shanghai", currency: "CNY", settings: { meta_account_id: "act_1001", meta_account_currency: "CNY", google_customer_id: "1234567890", ga4_property_id: "555000", ...(ptengineSite ? { ptengine_profile_id: ptengineSite, ptengine_goal_id: "goal-buy-1" } : {}) } },
  "zh",
);
{
  const core = await getOntology(owner, "core", { need: "edit" });
  const def = structuredClone(ontologyData(core).draft!) as any;
  const budget = def.actions.find((a: any) => a.name === "adjust_campaign_budget");
  if (!budget) throw new Error("模板里没有「调整日预算」动作：Meta / Google Ads 集成没被认出来");
  budget.review = { when: "params.daily_budget > 10000", note: "日预算超过 1 万要主管评审", reviewers: [users.viewer.id] };
  // 3008 库里的公共本体早先按别的币种套过数据包（花费 USD、客单价 JPY），重套模板不改已有指标；门槛假平台全是 CNY：
  // 指标币种对齐成 CNY，免得搭场景时模型去「修」公共本体的币种（fix/build-from-pack 逐条看失败：写了公共本体的一半是这个）
  for (const m of def.metrics ?? []) if (m.currency && m.currency !== "CNY") m.currency = "CNY";
  await setDraft("core", def);
}
// 公共本体发布前要先跑「前后对比」（用评判模型答基准题，几分钟）：种子不调用模型，评审掉必须评审的变更后按「自动应用」的方式发布（不走前后对比）
let coreV: number;
{
  const list = await api(OWNER, "/ontology/core/changes");
  const ids = (list.groups ?? []).flatMap((g: any) => g.items).filter((x: any) => x.mustReview && x.review?.verdict !== "approve").map((x: any) => x.id);
  if (ids.length) await api(OWNER, "/ontology/core/changes/decide", "POST", { ids, verdict: "approve" });
  const { publish } = await import("../../server/ontology/publish.ts");
  coreV = (await publish(owner as never, "core", { kind: "auto_apply" })).v;
}
const coreId = (await getOntology(owner, "core")).id;
if (applied.scenario?.created) {
  await trashAsset(owner, applied.scenario.id);
  trashed.push("模板顺带建的「大促复盘」场景草稿");
}
notes.push(`公共本体在原有内容上套用了 DTC 模板（${applied.included.join("、")}），v${coreBefore} → v${coreV}；原有的达人、门店活动、线索等类型保留，C05 改问本体里确实没有的「直播间主播」`);
log(`公共本体 v${coreV}（套用：${applied.included.join(",")}）`);

// ---------------------------------------------------------------- 5. 场景本体

const opt = (...vs: [string, string?][]) => vs.map(([value, label]) => (label ? { value, label } : { value }));
const P = (name: string, title: string, type: string, extra: Record<string, unknown> = {}) => ({ name, title, type, ...extra });
const platformProp = P("platform", "平台", "single_select", { required: true, synonyms: ["渠道", "广告平台", "channel"], options: opt(["meta", "Meta"], ["google_ads", "Google Ads"]), description: "这个广告活动投在哪个平台；问「各渠道」就按它分。" });
const dims = (s: string) => [`${s}.campaign`, `${s}.campaign.platform`, "date"];
const grains = ["day", "week", "month"];

async function newScenario(name: string, slug: string, description: string) {
  const a = await createScenario(owner as never, { name, slug, description });
  return a.id as string;
}

// 5a. 双 11 投放
const d11Id = await newScenario("双 11 投放", "double11", "2025 年双 11 大促（11 月 1 日至 11 日）的广告投放复盘：20 个广告活动的花费、ROAS（平台口径与归因口径）。");
const d11Types = [
  {
    name: "double11.campaign",
    title: "双 11 广告活动",
    synonyms: ["双 11 活动", "大促广告活动", "活动"],
    description: "2025 年双 11 大促期间投放的广告活动，一共 20 个（Meta 12 个、Google Ads 8 个）。",
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["platform", "external_id"],
    titleProperty: "name",
    properties: [
      platformProp,
      P("external_id", "活动编号", "identifier", { required: true, description: "广告平台给活动的编号。" }),
      P("name", "活动名称", "text", { required: true, index: true, description: "在广告平台后台看到的活动名称。" }),
      P("status", "状态", "single_select", { options: opt(["active", "投放中"], ["paused", "已暂停"]), description: "大促结束时活动的状态。" }),
      P("daily_budget", "日预算", "currency", { currency: "CNY", description: "大促期间这个活动每天最多花多少钱（元）。" }),
    ],
  },
  {
    name: "double11.daily",
    title: "双 11 每日投放",
    synonyms: ["每日花费", "投放数据"],
    description: "双 11 期间每个广告活动每天的花费和转化价值，一天一条。转化价值有两种：平台自报的（平台口径）和按店铺订单最后点击归因的（归因口径）。",
    kind: "event",
    origin: "native",
    storage: "stored",
    primaryKey: ["_auto"],
    titleProperty: "campaign_id",
    timeProperty: "spend_date",
    properties: [
      platformProp,
      P("campaign_id", "活动编号", "identifier", { required: true, description: "这条花费属于哪个广告活动。" }),
      P("spend_date", "投放日期", "date", { required: true, description: "花费发生在哪一天。" }),
      P("spend", "花费", "currency", { currency: "CNY", description: "当天在这个活动上花的钱（元）。", synonyms: ["消耗", "cost"] }),
      P("platform_value", "转化价值（平台口径）", "currency", { currency: "CNY", description: "广告平台按自己的归因规则自报的购买金额。" }),
      P("attributed_value", "转化价值（归因口径）", "currency", { currency: "CNY", description: "店铺订单按顾客最后一次点击的广告活动归因后的金额。" }),
    ],
  },
];
const d11Link = { name: "double11_daily_campaign", from: "double11.daily", to: "double11.campaign", title: "属于", inverseTitle: "有", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["platform", "campaign_id"], to: ["platform", "external_id"] }, description: "每天的投放数据按平台和活动编号对应到广告活动。" };
// 时段写成结构字段 from / to（审计 #101）：取数期间与它重叠时随结果给出、大促时段进背景，不从文字里认日期
const d11Guidance = [{ name: "period", on: "double11.daily", text: "这里的「双 11」指 2025 年双 11 大促：2025-11-01 至 2025-11-11（含预热）。问双 11 的数据时就用这段时间。", triggers: ["双 11", "双11", "大促"], from: "2025-11-01", to: "2025-11-11" }];
// 名字带场景前缀：公共本体（DTC 模板）已有 spend、platform_roas 这些名字，场景里同名会被当成改公共本体
const pre = (s: string) => (s === "double11" ? "d11" : "p618");
const adMeasures = (s: string) => [
  { name: `${pre(s)}_spend`, on: `${s}.daily`, agg: "sum", property: "spend", title: "花费" },
  { name: `${pre(s)}_platform_value`, on: `${s}.daily`, agg: "sum", property: "platform_value", title: "转化价值（平台口径）" },
];
const d11Measures = adMeasures("double11");
const spendMetric = (s: string) => ({ name: `${pre(s)}_spend`, title: "花费", synonyms: ["广告花费", "消耗"], description: "广告活动的花费合计（元）。", type: "simple", measure: `${pre(s)}_spend`, dimensions: dims(s), grains, timezone: "Asia/Shanghai", currency: "CNY", perspective: "platform", format: "currency" });
const platformRoas = (s: string) => ({ name: `${pre(s)}_platform_roas`, title: "ROAS（平台口径）", synonyms: ["ROAS", "ROI", "投产比", "广告支出回报", "平台 ROAS"], description: "平台自报的转化价值 ÷ 花费；各平台按自己的归因窗口算，会偏高。", type: "ratio", numerator: `${pre(s)}_platform_value`, denominator: `${pre(s)}_spend`, dimensions: dims(s), grains, timezone: "Asia/Shanghai", perspective: "platform", format: "ratio" });
// 大促类场景（结构标记 kind: "promo"，审计 #99）：泛指「大促」「프로모션」时进候选
const d11v1 = { kind: "promo", description: "2025 年双 11 大促的广告投放复盘。", types: d11Types, links: [d11Link], constraints: [], guidance: d11Guidance, measures: d11Measures, metrics: [spendMetric("double11"), platformRoas("double11")], actions: [] };
await setDraft(d11Id, d11v1);
const d11v = [await publishOntology(d11Id)];
// v2：归因口径的 ROAS
const d11v2 = {
  ...d11v1,
  measures: [...d11Measures, { name: "d11_attributed_value", on: "double11.daily", agg: "sum", property: "attributed_value", title: "转化价值（归因口径）" }],
  metrics: [
    ...d11v1.metrics,
    { name: "d11_attributed_roas", title: "ROAS（归因口径）", synonyms: ["ROAS", "ROI", "投产比", "归因 ROAS", "店铺口径 ROAS"], description: "店铺订单按最后点击归因到广告活动后的金额 ÷ 花费；比平台口径保守。", type: "ratio", numerator: "d11_attributed_value", denominator: "d11_spend", dimensions: dims("double11"), grains, timezone: "Asia/Shanghai", perspective: "ours", counterpart: "d11_platform_roas", format: "ratio" },
  ],
};
await setDraft(d11Id, d11v2);
d11v.push(await publishOntology(d11Id));
// v3：分群「高潜活动」与「ROAS 连续走低」（规则用）
const d11v3 = {
  ...d11v2,
  segments: [
    { name: "high_potential", title: "高潜活动", synonyms: ["高潜力活动", "重点活动"], on: "double11.campaign", description: "日预算 8000 元及以上的双 11 广告活动（大促里重点加投的活动）。", where: "daily_budget >= 8000" },
    { name: "roas_low_3d", title: "ROAS 连续 3 天低于 1.5", on: "double11.campaign", description: "平台口径 ROAS 连续 3 天低于 1.5 的双 11 广告活动。", where: "daysInRow('d11_platform_roas', '<', 1.5) >= 3" },
  ],
};
await setDraft(d11Id, d11v3);
d11v.push(await publishOntology(d11Id));
log(`「双 11 投放」v${d11v.at(-1)}`);

// 5b. 618 投放
const p618Id = await newScenario("618 投放", "promo618", "2026 年 618 大促（6 月 1 日至 18 日）的广告投放复盘：10 个广告活动的花费与 ROAS（平台口径）。");
const p618Types = d11Types.map((t) => ({
  ...structuredClone(t),
  name: t.name.replace("double11.", "promo618."),
  title: t.title.replace("双 11", "618"),
  synonyms: (t.synonyms ?? []).map((s) => s.replace("双 11", "618").replace("大促", "618 大促")),
  description: t.name.endsWith("campaign") ? "2026 年 618 大促期间投放的广告活动，一共 10 个（Meta 6 个、Google Ads 4 个）。" : "618 期间每个广告活动每天的花费和平台自报的转化价值，一天一条。",
  properties: t.properties.filter((p) => p.name !== "attributed_value"),
}));
const p618v1 = {
  kind: "promo",
  description: "2026 年 618 大促的广告投放复盘。",
  types: p618Types,
  links: [{ ...d11Link, name: "promo618_daily_campaign", from: "promo618.daily", to: "promo618.campaign" }],
  constraints: [],
  guidance: [{ name: "period", on: "promo618.daily", text: "这里的「618」指 2026 年 618 大促：2026-06-01 至 2026-06-18。", triggers: ["618", "年中大促"], from: "2026-06-01", to: "2026-06-18" }],
  measures: adMeasures("promo618"),
  metrics: [spendMetric("promo618"), platformRoas("promo618")],
  actions: [],
};
await setDraft(p618Id, p618v1);
const p618v = await publishOntology(p618Id);
log(`「618 投放」v${p618v}`);

// 5c. 会员积分（个人信息：姓名、手机 → 所有者同意存储后才能发布）
const ptsId = await newScenario("会员积分", "points", "会员积分的获得与兑换、各等级会员的订单金额。");
const member = {
  name: "points.member",
  title: "会员",
  synonyms: ["会员名单", "用户"],
  description: "一位注册会员：会员号、姓名、手机、等级、注册日期。",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["member_no"],
  titleProperty: "member_no",
  properties: [
    P("member_no", "会员号", "identifier", { required: true, description: "会员的唯一编号，用来和积分流水对上。" }),
    P("name", "姓名", "text", { required: true, pii: "personal", description: "会员的姓名（个人信息，Agent 只看到打码后的值）。" }),
    P("phone", "手机", "phone", { required: true, pii: "contact", description: "会员的手机号（个人信息，Agent 只看到打码后的值）。" }),
    P("level", "等级", "single_select", { required: true, options: opt(["普通"], ["银卡"], ["金卡"]), synonyms: ["会员等级"], description: "会员现在的等级：普通 / 银卡 / 金卡。" }),
    P("register_date", "注册日期", "date", { required: true, description: "会员注册的那一天。" }),
  ],
};
const record = {
  name: "points.points_record",
  title: "积分流水",
  synonyms: ["积分记录"],
  description: "一条积分流水：某位会员在某天获得或兑换了多少积分；获得时记下对应的订单金额，兑换时订单金额是 0。",
  kind: "event",
  origin: "native",
  storage: "stored",
  primaryKey: ["_auto"],
  titleProperty: "member_no",
  timeProperty: "record_date",
  properties: [
    P("member_no", "会员号", "text", { required: true, description: "这条流水属于哪位会员。" }),
    P("record_date", "发生日期", "date", { required: true, description: "积分变动的那一天。" }),
    P("record_type", "类型", "single_select", { required: true, options: opt(["获得"], ["兑换"]), description: "获得还是兑换。" }),
    P("points", "积分", "number", { required: true, description: "这笔变动了多少积分。" }),
    P("order_amount", "订单金额", "currency", { currency: "CNY", required: true, description: "获得积分对应的订单金额（元）；兑换记录是 0。" }),
  ],
};
const ptsLink = { name: "points_record_member", from: "points.points_record", to: "points.member", title: "属于", inverseTitle: "有", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["member_no"], to: ["member_no"] }, description: "每条积分流水按会员号对应到一位会员。" };
const ptsDims = ["points.member", "points.member.level"];
const ptsMeasures1 = [
  { name: "pts_points_earned", on: "points.points_record", agg: "sum", property: "points", filter: "record_type == '获得'", title: "获得积分" },
  { name: "pts_points_redeemed", on: "points.points_record", agg: "sum", property: "points", filter: "record_type == '兑换'", title: "兑换积分" },
  { name: "pts_order_amount", on: "points.points_record", agg: "sum", property: "order_amount", title: "订单金额合计" },
  { name: "pts_member_count", on: "points.member", agg: "count", title: "会员人数" },
];
const simple = (name: string, title: string, measure: string, format: string, description: string, synonyms: string[] = []) => ({ name, title, synonyms, description, type: "simple", measure, dimensions: ptsDims, grains, timezone: "Asia/Shanghai", perspective: "ours", format, ...(format === "currency" ? { currency: "CNY" } : {}) });
const ptsV1 = { description: "会员积分的获得与兑换、各等级会员的订单金额。", types: [member, record], links: [ptsLink], constraints: [], guidance: [], measures: [], metrics: [], actions: [] };
for (const type of ["points.member"]) await api(OWNER, "/ontology/consents", "POST", { ontology: ptsId, type }).catch(async () => {
  // 同意要按草稿里的类型签：先存草稿再签
  await setDraft(ptsId, ptsV1);
  await api(OWNER, "/ontology/consents", "POST", { ontology: ptsId, type });
});
await setDraft(ptsId, ptsV1);
const ptsV: number[] = [await publishOntology(ptsId)];
const ptsV2 = {
  ...ptsV1,
  measures: ptsMeasures1,
  metrics: [
    simple("pts_points_earned_total", "获得积分合计", "pts_points_earned", "number", "一段时间内会员获得的积分合计。"),
    simple("pts_points_redeemed_total", "兑换积分合计", "pts_points_redeemed", "number", "一段时间内会员兑换掉的积分合计。", ["积分兑换量"]),
    simple("pts_order_amount_total", "订单金额合计", "pts_order_amount", "currency", "一段时间内积分流水里记下的订单金额合计（元）。"),
    simple("pts_member_count_metric", "会员人数", "pts_member_count", "number", "会员名单里的人数（现有多少，不按期间切）。"),
  ],
};
await setDraft(ptsId, ptsV2);
ptsV.push(await publishOntology(ptsId));
// v3：「普通会员人均…」的两种分母，各一个指标
const ptsMeasures3 = [
  ...ptsMeasures1,
  { name: "pts_buyers", on: "points.points_record", agg: "count_distinct", property: "member_no", filter: "order_amount > 0", title: "有订单的会员人数" },
  { name: "pts_redeemers", on: "points.points_record", agg: "count_distinct", property: "member_no", filter: "record_type == '兑换'", title: "有兑换的会员人数" },
];
const ratio = (name: string, title: string, numerator: string, denominator: string, format: string, description: string, synonyms: string[]) => ({ name, title, synonyms, description, type: "ratio", numerator, denominator, dimensions: ptsDims, grains, timezone: "Asia/Shanghai", perspective: "ours", format, ...(format === "currency" ? { currency: "CNY" } : {}) });
const ptsV3 = {
  ...ptsV2,
  measures: ptsMeasures3,
  metrics: [
    ...ptsV2.metrics,
    ratio("pts_avg_order_per_buyer", "人均订单金额（÷ 有订单的会员人数）", "pts_order_amount", "pts_buyers", "currency", "订单金额合计 ÷ 这段时间有订单的会员人数。", ["人均订单金额", "人均消费"]),
    ratio("pts_avg_order_per_member", "人均订单金额（÷ 全部会员人数）", "pts_order_amount", "pts_member_count", "currency", "订单金额合计 ÷ 该等级会员名单里的全部人数（含没下单的）。", ["人均订单金额", "人均消费"]),
    ratio("pts_avg_redeem_per_redeemer", "人均兑换积分（÷ 有兑换的会员人数）", "pts_points_redeemed", "pts_redeemers", "number", "兑换积分合计 ÷ 这段时间有兑换的会员人数。", ["人均兑换积分", "人均兑换"]),
    ratio("pts_avg_redeem_per_member", "人均兑换积分（÷ 全部会员人数）", "pts_points_redeemed", "pts_member_count", "number", "兑换积分合计 ÷ 该等级会员名单里的全部人数（含没兑换的）。", ["人均兑换积分", "人均兑换"]),
  ],
};
await setDraft(ptsId, ptsV3);
ptsV.push(await publishOntology(ptsId));
// v4：分群「高价值会员」
const ptsV4 = { ...ptsV3, segments: [{ name: "high_value_member", title: "高价值会员", synonyms: ["高消费会员"], on: "points.member", description: "上个月订单金额合计超过 1000 元的会员。", where: "metric('pts_order_amount_total', 'last_month') > 1000", window: "last_month" }] };
await setDraft(ptsId, ptsV4);
ptsV.push(await publishOntology(ptsId));
log(`「会员积分」v${ptsV.at(-1)}`);

// ---------------------------------------------------------------- 6. 对象（团队维护的数据，走对象接口）

async function insert(type: string, value: Record<string, unknown>) {
  await api(OWNER, `/ontology/objects/${encodeURIComponent(type)}`, "POST", { value });
}
for (const c of D.D11_CAMPAIGNS) await insert("double11.campaign", { platform: c.platform, external_id: c.id, name: c.name, status: "paused", daily_budget: c.budget });
for (const c of D.D11_CAMPAIGNS)
  for (const [i, d] of D.D11_DAYS.entries()) {
    const spend = Math.round(c.base * D.D11_FACTORS[i] * 100) / 100;
    await insert("double11.daily", { platform: c.platform, campaign_id: c.id, spend_date: d, spend, platform_value: Math.round(spend * c.roas * 100) / 100, attributed_value: Math.round(spend * c.attributed * 100) / 100 });
  }
for (const c of D.P618_CAMPAIGNS) await insert("promo618.campaign", { platform: c.platform, external_id: c.id, name: c.name, status: "paused", daily_budget: c.budget });
for (const c of D.P618_CAMPAIGNS)
  for (const [i, d] of D.P618_DAYS.entries()) {
    const spend = c.base * D.P618_FACTORS[i];
    await insert("promo618.daily", { platform: c.platform, campaign_id: c.id, spend_date: d, spend, platform_value: Math.round(spend * c.roas * 100) / 100 });
  }
const csv = (f: string) => readFileSync(new URL(`../../tests/fixtures/ontology/real-walk-10/${f}`, import.meta.url), "utf8");
const rowsOf = (text: string) => {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cols = head.split(",");
  return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])));
};
const membersCsv = csv("members.csv");
for (const r of rowsOf(membersCsv)) await insert("points.member", { member_no: r["会员号"], name: r["姓名"], phone: r["手机"], level: r["等级"], register_date: r["注册日期"] });
for (const r of rowsOf(csv("points.csv"))) await insert("points.points_record", { member_no: r["会员号"], record_date: r["日期"], record_type: r["类型"], points: Number(r["积分"]), order_amount: Number(r["订单金额"]) });
log("对象：双 11 240 条、618 190 条、会员 20 + 流水 40");

// ---------------------------------------------------------------- 7. 自动规则（只能经对话 + 确认卡产生，这里直接用服务函数建）

const rule = await createRule(owner as never, d11Id, { title: "ROAS 连续 3 天低于 1.5", when: { segment: "roas_low_3d", on: "enter" }, then: [{ notify: ["creator"] }] }, { mode: "api" });
log("规则：ROAS 连续 3 天低于 1.5");

// ---------------------------------------------------------------- 8. 资产

const assets: Record<string, string> = {};
// 数据表：数据表只能由应用声明，这里用应用首次用到时建表的同一个函数建一张共享表，再改成资产库里的名字
{
  const h = await ensureAppTable(owner as never, { ref: "res:gate_oct_sheet", name: "投放数据" }, { name: "oct_sheet", title: "10 月投放表", scope: "shared", columns: [{ name: "activity", type: "text", title: "活动" }, { name: "channel", type: "text", title: "渠道" }, { name: "week", type: "text", title: "周" }, { name: "spend", type: "number", title: "花费（元）" }, { name: "value", type: "number", title: "转化价值（元）" }] } as never, "");
  await insertRows(h, { ctx: owner as never, canEditAll: true } as never, D.OCT_SHEET.map((r) => ({ ...r })));
  const row = await repo(E.Assets).findOne({ where: { workspaceId: WS, kind: "table", locatorId: h.id, deletedAt: IsNull() } });
  const tableAsset = row ?? (await repo(E.Assets).find({ where: { workspaceId: WS, kind: "table", deletedAt: IsNull() } })).find((a) => a.name.endsWith("10 月投放表"));
  if (!tableAsset) throw new Error("没找到刚建的数据表");
  await patchAsset(owner as never, tableAsset.id, { name: "10 月投放表", description: "2026 年 10 月各渠道投放的花费与转化价值（40 行：8 个主题 × 5 个渠道）" });
  assets["10 月投放表"] = tableAsset.id;
}
// 页面、文件默认只归创建人：门槛里的页面与文件共享给整个工作空间（查看）
const toWorkspace = async (id: string) => void (await shareAsset(owner as never, id, { visibility: "view" }));
const page = async (ctx: Ctx, name: string, content: string, description: string) => (await addResource(ctx as never, "artifact", name, { format: "html", content, description, agentId: "", sessionId: "" })).id;
assets["双11复盘"] = await page(
  owner,
  "双11复盘",
  "<h1>双11复盘</h1><h2>及格线</h2><p>团队约定：<strong>ROAS 及格线 2.0</strong>（平台口径）。低于及格线的渠道，下次大促减预算、先做素材测试。</p><h2>做得好的</h2><ul><li>预热期提前 3 天开投，爆发日花费占比 19%。</li><li>品牌词活动稳定。</li></ul><h2>要改进的</h2><ul><li>长尾活动太多，20 个活动里有一半花费不到 1 万。</li><li>归因口径和平台口径差距大，复盘时两种都要看。</li></ul>",
  "2025 年双 11 大促复盘：及格线、做得好的、要改进的",
);
await toWorkspace(assets["双11复盘"]);
assets["品牌语气指南"] = await page(
  owner,
  "品牌语气指南",
  "<h1>品牌语气指南</h1><ol><li>称呼用户用「你」，不用「亲」「宝子」。</li><li>不用感叹号，语气平和、像朋友提醒。</li><li>一条推送不超过 30 个字，先说利益点再说行动。</li><li>不写「全网最低」「史上最强」这类绝对化用语。</li><li>结尾可以带一个具体的行动，例如「今晚 8 点开抢」。</li></ol>",
  "写文案、推送、广告语时的品牌语气规则",
);
await toWorkspace(assets["品牌语气指南"]);
{
  const bytes = new TextEncoder().encode(membersCsv);
  const sha256 = await storeAssetBytes(owner as never, bytes);
  assets["会员名单.csv"] = (await addResource(owner as never, "artifact", "会员名单.csv", { format: "file", content: "", fileName: "会员名单.csv", mimeType: "text/csv", size: bytes.length, sha: sha256, description: "会员名单（会员号、姓名、手机、等级、注册日期），含个人信息" })).id;
  await toWorkspace(assets["会员名单.csv"]);
}
// 只共享给林夏的页面：周岚的私有页面，只给林夏查看权限（I03：陈默读不到、也看不到标题）
{
  const id = await page(editor, "林夏 · 年终述职草稿", "<h1>年终述职草稿</h1><p>只给林夏看：明年预算想往会员运营倾斜。</p>", "周岚写给林夏的年终述职草稿");
  await shareAsset(editor as never, id, { visibility: "private", grants: [{ userId: OWNER, permission: "view" }] });
  assets["林夏 · 年终述职草稿"] = id;
}
log("资产：10 月投放表、双11复盘、品牌语气指南、会员名单.csv、林夏 · 年终述职草稿");

// ---------------------------------------------------------------- 9. 个人记忆

const memories: string[] = [];
for (const content of D.OWNER_MEMORIES) {
  const r = await writeMemory({ workspaceId: WS, userId: OWNER }, { content, category: "preference", origin: "user", confidence: 100 }, Date.now());
  if (!r.ok) throw new Error(`记忆「${content}」写不进去：${r.reason}`);
  memories.push(r.id);
}
log("记忆：林夏 2 条");

// ---------------------------------------------------------------- 10. 用 Kumi 自己的指标计算核对期望值

const { loadRuntime } = await import("../../server/ontology/runtime.ts");
const { computeMetric } = await import("../../server/ontology/metrics.ts");
const checks: Record<string, unknown> = {};
const close = (a: unknown, b: number) => typeof a === "number" && Math.abs(a - b) < 0.006;
const totalOf = (r: any) => r.total?.value ?? (r.rows?.length === 1 ? r.rows[0].value : null);
{
  const rt = await loadRuntime(owner as never, { ids: [d11Id, p618Id, ptsId] });
  const d11 = { from: "2025-11-01", to: "2025-11-11" };
  const m = async (metric: string, period: unknown, groupBy?: string[]) => computeMetric(owner as never, rt as never, { metric, period, ...(groupBy ? { groupBy } : {}) } as never);
  const r2 = (n: unknown) => (typeof n === "number" ? Math.round(n * 100) / 100 : n);
  checks.d11PlatformRoas = r2(totalOf(await m("d11_platform_roas", d11)));
  checks.d11AttributedRoas = r2(totalOf(await m("d11_attributed_roas", d11)));
  checks.d11Spend = r2(totalOf(await m("d11_spend", d11)));
  const byPlatform = await m("d11_platform_roas", d11, ["double11.campaign.platform"]);
  checks.d11PlatformRoasByChannel = Object.fromEntries(byPlatform.rows.map((row: any) => [JSON.stringify(Object.values(row.group)[0]), r2(row.value)]));
  checks.p618PlatformRoas = r2(totalOf(await m("p618_platform_roas", { from: "2026-06-01", to: "2026-06-18" })));
  const sept = D.EXPECTED.points.month;
  const lvl = (rows: any[]) => Object.fromEntries(rows.map((row: any) => [String((Object.values(row.group)[0] as any)?.title ?? Object.values(row.group)[0]), r2(row.value)]));
  checks.avgOrderPerBuyer = lvl((await m("pts_avg_order_per_buyer", sept, ["points.member.level"])).rows)["普通"];
  checks.avgOrderPerMember = lvl((await m("pts_avg_order_per_member", sept, ["points.member.level"])).rows)["普通"];
  checks.avgRedeemPerRedeemer = lvl((await m("pts_avg_redeem_per_redeemer", sept, ["points.member.level"])).rows)["普通"];
  checks.avgRedeemPerMember = lvl((await m("pts_avg_redeem_per_member", sept, ["points.member.level"])).rows)["普通"];
}
const X = D.EXPECTED;
const mismatch = [
  ["d11PlatformRoas", X.double11.all.platformRoas],
  ["d11AttributedRoas", X.double11.all.attributedRoas],
  ["d11Spend", X.double11.all.spend],
  ["p618PlatformRoas", X.promo618.all.platformRoas],
  ["avgOrderPerBuyer", X.points.regular.avgOrderPerBuyer],
  ["avgOrderPerMember", X.points.regular.avgOrderPerMember],
  ["avgRedeemPerRedeemer", X.points.regular.avgRedeemPerRedeemer],
  ["avgRedeemPerMember", X.points.regular.avgRedeemPerMember],
].filter(([k, v]) => !close(checks[k as string], v as number));
if (mismatch.length) throw new Error("Kumi 算出来的数和期望值对不上：" + JSON.stringify({ checks, mismatch }));
{
  const got = { "双 11 投放": d11v.at(-1), "618 投放": p618v, "会员积分": ptsV.at(-1) } as Record<string, number | undefined>;
  for (const [name, v] of Object.entries(D.GATE_ONTOLOGIES)) if (got[name] !== v) throw new Error(`「${name}」发布成了 v${got[name]}，题目里写的是 v${v}`);
  const rt = await loadRuntime(owner as never, { ids: [d11Id, p618Id, ptsId] });
  const names = new Set([...(rt as any).metrics.keys()].map((k: string) => k.slice(k.lastIndexOf(".") + 1)));
  const missing = D.GATE_METRICS.filter((m) => !names.has(m));
  if (missing.length) throw new Error("本体里没有这些指标：" + missing.join("、"));
  const missingAssets = D.GATE_ASSETS.filter((n) => !assets[n]);
  if (missingAssets.length) throw new Error("没建成这些资产：" + missingAssets.join("、"));
}
log("核对：compute_metric 与期望值一致");

// ---------------------------------------------------------------- 输出

await repo(E.AuthSessions).delete({ userId: In([...cookies.keys()]) }).catch(() => undefined);
app.close();
await closeDb();
notes.push(`移到回收站（副本里）：${trashed.join("、") || "无"}`);
notes.push("「调整日预算」的评审线（日预算 > 1 万，评审人王主管）加在公共本体的广告活动动作上：「双 11 投放」的活动都已结束，没有改预算的动作");
notes.push("「普通会员人均兑换积分」÷ 全部会员 = 350、÷ 有兑换的会员 = 1400；824.60 是「普通会员人均订单金额」÷ 有订单的会员人数（2026 年 9 月）");
const out = {
  workspaceId: WS,
  users: {
    owner: { id: users.owner.id, email: users.owner.email },
    editor: { id: users.editor.id, email: users.editor.email, password: users.editor.password },
    member: { id: users.member.id, email: users.member.email, password: users.member.password },
    viewer: { id: users.viewer.id, email: users.viewer.email, password: users.viewer.password },
  },
  ontologies: {
    core: { id: coreId, version: coreV },
    "双 11 投放": { id: d11Id, version: d11v.at(-1) },
    "618 投放": { id: p618Id, version: p618v },
    "会员积分": { id: ptsId, version: ptsV.at(-1) },
  },
  assets,
  integrations,
  rules: { "ROAS 连续 3 天低于 1.5": rule.id },
  memories: { owner: memories, ownerContents: [...D.OWNER_MEMORIES] },
  fakeUrl: FAKE,
  expected: { ...X, checks },
  seconds: Math.round((Date.now() - t0) / 100) / 10,
  notes,
};
process.stdout.write(JSON.stringify(out) + "\n");
process.exit(0);
