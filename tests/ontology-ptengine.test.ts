// Ptengine 数据包（走 MCP）端到端：假的 Ptengine MCP 服务（tests/helpers/fake-ptengine-mcp.ts，工具与返回结构照真实服务）。三库都跑。
// - 模板对话框的三种状态：没有 MCP 连接（没有集成 → 交给 Kumi 接入 MCP）/ 连接了缺设置（站点从列表里选、目标要先有站点）/ 已接通；
//   OAuth 连接还没授权 → 未连接，去 MCP 连接页授权；
// - 套用数据包：B2B 起步只有 Ptengine 也能起步，来源绑定标识 ptengine，发布检查认 MCP 连接的工具清单；
// - 实时取数复用 live.ts：按日期整段一次取完；按来源 / 活动参数分开的每天一块（日期取自 time_range）、并行受标准动作的 2 路上限；
//   短期缓存命中不再调；平台临时报错重试一次；一次取数只连一次 MCP；缺留资目标 → 引导去填设置；
// - 指标：跳出率按访问次数加权、留资率 = 留资数 ÷ 活跃访客；
// - 关系：按天的活动访问 → 活动参数（外键，出方向一跳）；按活动参数查它的每日访问（关系那头的对象编号换成外键条件）；
// - 动作：Ptengine 还没开放写类工具时绑定的动作「能读，不能改」（去 MCP 连接页刷新工具）；开放后（连接测试刷新出来）走确认卡，
//   确认后只调一次 MCP 写类工具，审计 integration.call。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
// 验短期缓存命中（默认测试里关着）
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePtengine, seedPtRows } from "./helpers/fake-ptengine-mcp.ts";
import { platformRow, type SourceView } from "../src/features/ontology/templateModel.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-ptengine");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
const pt = await startFakePtengine({ today: "2026-11-10" });
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await pt.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Audit } = await import("../server/db/entities.ts");
const { saveMcpConnection, discoverMcp } = await import("../server/mcp.ts");
const { templatesOverview, applyTemplate, settingOptions } = await import("../server/ontology/templates/apply.ts");
const { getOntology, saveDraft, patchOntology } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { traverse } = await import("../server/ontology/traverse.ts");
const { planAction, executeAction } = await import("../server/ontology/actions.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const code = async (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; status?: number }) => e.code ?? e.status);
const ptSource = async () => (await templatesOverview(ctx, "zh")).sources.find((s) => s.platform === "ptengine")!;
const runQueries = () => pt.calls.filter((c) => c.name === "Run-Query");

seedPtRows(pt, "2026-11-01", 7);
let mcpId = "";

test("模板对话框：没有 Ptengine 的 MCP 连接 → 「没有集成」，按钮交给 Kumi 接入 MCP（不建系统集成）；DTC、B2B 的平台清单里是 Ptengine，不再是 GA4", async () => {
  const o = await templatesOverview(ctx, "zh");
  for (const t of o.templates) {
    const ps = t.platforms.map((p) => p.platform);
    assert.ok(ps.includes("ptengine"), t.id);
    assert.ok(!ps.includes("ga4" as never), `${t.id} 不再列 GA4`);
  }
  assert.match(o.templates.find((t) => t.id === "b2b")!.platforms.find((p) => p.platform === "ptengine")!.brings, /留资/);
  const s = await ptSource();
  assert.equal(s.label, "Ptengine");
  assert.equal(s.usable, false);
  assert.deepEqual(s.problems[0].next, { kind: "build_mcp", integration: "ptengine", platform: "ptengine" });
  const row = platformRow(s as unknown as SourceView, {});
  assert.equal(row.status, "missing_integration");
  assert.equal(row.next?.kind, "build_mcp");
  // 一个平台都没接：不能起步
  assert.equal(await code(applyTemplate(ctx, "b2b", {}, "zh")), "no_platform");
});

test("模板对话框：接上 Ptengine 的 MCP（连接测试拿到工具清单）→ 能起步但「缺设置」：站点从 List-Profiles 里选，目标要先有站点；填好后「已接通」", async () => {
  const saved = await saveMcpConnection(ctx, { name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
  mcpId = saved.id;
  await discoverMcp(ctx, mcpId);
  const s = await ptSource();
  assert.equal(s.integration?.id, mcpId);
  assert.equal(s.integration?.connected, true);
  assert.equal(s.usable, true);
  assert.deepEqual(s.problems.map((p) => [p.code, p.next]), [["setting_missing", { kind: "settings", setting: "ptengine_profile_id" }]]);
  const row = platformRow(s as unknown as SourceView, {});
  assert.equal(row.status, "missing_settings");
  assert.deepEqual(row.missingSettings.map((x) => x.key), ["ptengine_profile_id"]);
  assert.equal(platformRow(s as unknown as SourceView, { ptengine_profile_id: "pt_demo01" }).status, "ready");
  // 站点从账号里选
  const sites = await settingOptions(ctx, "ptengine_profile_id");
  assert.deepEqual(sites.options.map((x) => [x.value, x.label]), [["pt_demo01", "Kumi 旗舰站"], ["pt_demo02", "Kumi JP"]]);
  assert.equal(sites.integration.id, mcpId);
  // 目标列表要先有站点：没有时说清先选站点（下一步去填设置）；对话框里选了站点（还没保存）就能列
  assert.equal(await code(settingOptions(ctx, "ptengine_goal_id")), "setting_missing");
  const goals = await settingOptions(ctx, "ptengine_goal_id", { ptengine_profile_id: "pt_demo01" });
  assert.deepEqual(goals.options.map((x) => x.value), ["goal-lead-1", "goal-buy-1"]);
  assert.deepEqual(pt.calls.filter((c) => c.name === "List-Catalog").at(-1)!.arguments, { kind: "goals", profileId: "pt_demo01" });
});

test("套用数据包：只有 Ptengine 也能按 B2B 起步；来源绑定标识 ptengine、跨平台的关系按已接的平台加；发布检查认 MCP 连接的工具清单", async () => {
  const r = await applyTemplate(ctx, "b2b", { timezone: "Asia/Shanghai", currency: "CNY", settings: { ptengine_profile_id: "pt_demo01" } }, "zh");
  assert.deepEqual(r.included, ["ptengine"]);
  const draft = (await getOntology(ctx, "core")).data.draft as OntologyDef;
  for (const n of ["site_visit_daily", "channel_visit_daily", "campaign_visit_daily", "landing_page_visit_daily", "goal_conversion_daily", "campaign_param"]) {
    const t = draft.types.find((x) => x.name === n);
    assert.ok(t, n);
    assert.ok(t!.sources!.every((s) => s.integration === "ptengine" && s.pack?.platform === "ptengine"), n);
  }
  assert.ok(!draft.types.some((t) => t.name === "session_daily"), "不再带 GA4 的类型");
  // 没接 Shopify / Meta：跨平台的关系不加
  assert.ok(!draft.links.some((l) => l.name === "landing_visit_product" || l.name === "landing_campaign_param"));
  // 基准题换成 Ptengine 的类型与指标
  const cases = ((await getOntology(ctx, "core")).data.settings?.benchmarkSetId ? true : false);
  assert.ok(cases);
  const check = await publishCheck(ctx, "core");
  assert.deepEqual(check.problems, [], JSON.stringify(check.problems.slice(0, 3)));
  // 留资目标在起步后选（可选设置）
  const cur = await getOntology(ctx, "core");
  await patchOntology(ctx, "core", { settings: { ...(cur.data.settings as object), values: { ...(cur.data.settings?.values ?? {}), ptengine_goal_id: "goal-lead-1" } } as never });
  await publish(ctx, "core");
  // 工具清单里没有 Run-Query 的 MCP 连接：发布检查指出来
  const bad = structuredClone(draft);
  bad.types.find((t) => t.name === "site_visit_daily")!.sources![0].action = "Run-Query-v2";
  await saveDraft(ctx, "core", { definition: bad, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  const check2 = await publishCheck(ctx, "core");
  assert.ok(check2.problems.some((i) => i.code === "integration_action" && /MCP 连接/.test(i.message)), JSON.stringify(check2.problems.slice(0, 3)));
  await saveDraft(ctx, "core", { definition: draft, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
});

const coreId = async () => (await getOntology(ctx, "core")).id;
const rt = async () => loadRuntime(ctx, { ids: [await coreId()] });

test("实时取数：整站按天一次取完；按来源分开的每天一块（日期取自 time_range），同一次取数只连一次 MCP；缓存命中不再调；比例按访问次数折算", async () => {
  invalidateLiveCache(ws);
  pt.calls.length = 0;
  const r = await fetchLive(ctx, await rt(), "site_visit_daily", { range: { from: "2026-11-01", to: "2026-11-03" } });
  assert.deepEqual(
    r.rows.map((x) => [x.visit_date, x.sessions, x.visitors, x.bounced_sessions]).sort(),
    [
      ["2026-11-01", 180, 150, 90],
      ["2026-11-02", 360, 300, 180],
      ["2026-11-03", 540, 450, 270],
    ],
  );
  assert.equal(runQueries().length, 1);
  assert.deepEqual(runQueries()[0].arguments, { queryType: "traffic_insight", profileId: "pt_demo01", params: { dimension: "date", timeRange: { key: "custom", startTime: "2026-11-01", endTime: "2026-11-03" } } });
  assert.deepEqual(r.platforms, ["Ptengine"]);

  pt.calls.length = 0;
  const ch = await fetchLive(ctx, await rt(), "channel_visit_daily", { range: { from: "2026-11-01", to: "2026-11-03" } });
  const calls = runQueries();
  assert.equal(calls.length, 3, "每天一块");
  assert.deepEqual(calls.map((c) => [c.arguments.params.timeRange.startTime, c.arguments.params.timeRange.endTime]).sort(), [["2026-11-01", "2026-11-01"], ["2026-11-02", "2026-11-02"], ["2026-11-03", "2026-11-03"]]);
  const fb = ch.rows.filter((x) => x.source === "facebook").map((x) => [x.visit_date, x.channel_type, x.sessions]).sort();
  assert.deepEqual(fb, [["2026-11-01", "Campaign", 100], ["2026-11-02", "Campaign", 200], ["2026-11-03", "Campaign", 300]]);
  assert.equal(ch.rows.length, 9);
  assert.equal(ch.truncated, false);
  // 一次取数只握手一次（List-* 之外没有别的调用；假服务按 tools/call 记）
  pt.calls.length = 0;
  await fetchLive(ctx, await rt(), "channel_visit_daily", { range: { from: "2026-11-01", to: "2026-11-03" } });
  assert.equal(runQueries().length, 0, "短期缓存命中");
});

test("实时取数：平台临时报错重试一次照常取到；查询本身报错（没开通的站点）记成来源错误；缺留资目标 → 引导去填设置", async () => {
  invalidateLiveCache(ws);
  pt.calls.length = 0;
  pt.fail = { text: "503 upstream timeout", times: 1 };
  const r = await fetchLive(ctx, await rt(), "site_visit_daily", { range: { from: "2026-11-04", to: "2026-11-05" } });
  assert.equal(r.rows.length, 2);
  assert.equal(runQueries().length, 2, "失败一次、重试一次");

  invalidateLiveCache(ws);
  pt.fail = { text: "Query access is not enabled for this profile" };
  const e = await fetchLive(ctx, await rt(), "site_visit_daily", { range: { from: "2026-11-04", to: "2026-11-05" } }).then(
    () => null,
    (x: { code?: string; details?: { sources?: { error?: { code: string; status?: number } }[] } }) => x,
  );
  pt.fail = null;
  assert.ok(e);
  assert.equal(e!.details!.sources![0].error!.code, "auth_failed");

  // 留资目标还没选：来源要用设置，引导去填
  invalidateLiveCache(ws);
  const cur = await getOntology(ctx, "core");
  const values = { ...(cur.data.settings?.values ?? {}) } as Record<string, string>;
  delete values.ptengine_goal_id;
  await patchOntology(ctx, "core", { settings: { ...(cur.data.settings as object), values } as never });
  const g = await fetchLive(ctx, await rt(), "goal_conversion_daily", { range: { from: "2026-11-01", to: "2026-11-02" } }).then(
    () => null,
    (x: { details?: { sources?: { error?: { next?: unknown } }[] } }) => x,
  );
  assert.deepEqual(g!.details!.sources![0].error!.next, { kind: "settings", setting: "ptengine_goal_id" });
  await patchOntology(ctx, "core", { settings: { ...(cur.data.settings as object), values: { ...values, ptengine_goal_id: "goal-lead-1" } } as never });
});

test("指标：网站跳出率按访问次数加权；留资数 / 留资率按活动参数分开（留资率 = 留资数 ÷ 活跃访客）", async () => {
  invalidateLiveCache(ws);
  const period = { from: "2026-11-01", to: "2026-11-02" };
  const bounce = await computeMetric(ctx, await rt(), { metric: "site_bounce_rate", period });
  // 跳出：(60+20+10) × (1+2) = 270；访问：(100+50+30) × 3 = 540
  assert.equal(bounce.total.numerator, 270);
  assert.equal(bounce.total.denominator, 540);
  const leads = await computeMetric(ctx, await rt(), { metric: "goal_conversion_rate", groupBy: ["utm_campaign"], period });
  const by = Object.fromEntries(leads.rows.map((x) => [String(x.group.utm_campaign), x]));
  // 2611_retarget：留资 4 × 3 = 12，活跃访客 80 × 3 = 240；没带参数的：留资 1 × 3 = 3，活跃访客 (45 + 25) × 3 = 210
  assert.equal(by["2611_retarget"].numerator, 12);
  assert.equal(by["2611_retarget"].denominator, 240);
  assert.equal(by["(not set)"].numerator, 3);
  assert.equal(by["(not set)"].denominator, 210);
});

test("关系：每日活动访问 → 活动参数（UTM，外键一跳）；按活动参数的对象编号查它的每日访问（换成外键条件）", async () => {
  invalidateLiveCache(ws);
  const r = await rt();
  const visits = await fetchLive(ctx, r, "campaign_visit_daily", { range: { from: "2026-11-01", to: "2026-11-02" } });
  const retarget = visits.rows.filter((x) => x.utm_campaign === "2611_retarget");
  assert.equal(retarget.length, 2);
  const t = await traverse(ctx, r, "campaign_visit_utm", retarget, { from: "campaign_visit_daily" });
  const peer = t.peers.get(String(retarget[0]._oid))!;
  assert.equal(peer.length, 1);
  assert.equal(peer[0].utm_campaign, "2611_retarget");
  assert.equal(peer[0].sessions_90d, 100 * (1 + 2 + 3 + 4 + 5 + 6 + 7));
  // 反过来：按活动参数的对象编号筛每日访问
  const back = await fetchLive(ctx, r, "campaign_visit_daily", { range: { from: "2026-11-01", to: "2026-11-02" }, where: { campaign_param: String(peer[0]._oid) } });
  assert.deepEqual(back.rows.map((x) => [x.visit_date, x.sessions]).sort(), [["2026-11-01", 100], ["2026-11-02", 200]]);
});

// ---------------------------------------------------------------- 动作（Ptengine 开放写类工具之后）

const ACTION = "pause_popup";
async function addPopupAction() {
  const cur = await getOntology(ctx, "core");
  const def = structuredClone(cur.data.published) as OntologyDef;
  def.actions.push({
    name: ACTION,
    title: "暂停活动的站内弹窗",
    description: "在 Ptengine 里暂停这个活动参数带来的访客看到的站内弹窗。",
    on: "campaign_param",
    kind: "integration",
    op: "update",
    parameters: { type: "object", properties: { experience_id: { type: "string", title: "弹窗编号" } }, required: ["experience_id"] },
    integration: [{ standard: "ptengine.Pause-Experience", input: { profileId: "{{setting.ptengine_profile_id}}", experienceId: "{{params.experience_id}}" } }],
  });
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
}

test("动作：Ptengine 还没开放写类工具 → 能读，不能改（去 MCP 连接页刷新工具，不让集成构建去补）；开放后连接测试刷新出来就能计划，入参按设置与参数渲染", async () => {
  await addPopupAction();
  const r = await loadRuntime(ctx, { ids: [await coreId()], actions: [ACTION] });
  const params = (await fetchLive(ctx, r, "campaign_param", {})).rows;
  const oid = String(params.find((x) => x.utm_campaign === "2611_retarget")!._oid);
  const p1 = await planAction(ctx, r, r.actions.get(ACTION)!, { object: oid, params: { experience_id: "exp_1" } });
  assert.equal(p1.errors[0]?.code, "write_action_missing");
  assert.deepEqual(p1.errors[0]?.next, { kind: "fix_integration", integrationId: mcpId, integration: "ptengine", action: "Pause-Experience" });
  // Ptengine 开放了写类工具：连接测试刷新工具清单
  pt.writeTools = true;
  await discoverMcp(ctx, mcpId);
  const r2 = await loadRuntime(ctx, { ids: [await coreId()], actions: [ACTION] });
  const p2 = await planAction(ctx, r2, r2.actions.get(ACTION)!, { object: oid, params: { experience_id: "exp_1" } });
  assert.deepEqual(p2.errors, []);
  assert.deepEqual(p2.integrationRef, { integrationId: mcpId, integrationName: "Ptengine", platform: "ptengine", standard: "ptengine.Pause-Experience", action: "Pause-Experience", input: { profileId: "pt_demo01", experienceId: "exp_1" } });
  // 读工具不能绑成修改动作（发布检查拦下）
  const cur = await getOntology(ctx, "core");
  const good = structuredClone(cur.data.published) as OntologyDef;
  const bad = structuredClone(good);
  bad.actions.find((a) => a.name === ACTION)!.integration![0].standard = "ptengine.Run-Query";
  await saveDraft(ctx, "core", { definition: bad, expectedDraftHash: cur.data.draftHash });
  assert.ok((await publishCheck(ctx, "core")).problems.some((i) => i.code === "action_standard"));
  await saveDraft(ctx, "core", { definition: good, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
});

test("动作走确认卡：Agent 调用后停在确认（集成动作每次都要人确认）；确认后只调一次 MCP 写类工具，审计 integration.call 与 ontology.action", async () => {
  const created = async (kind: string, name: string, data: unknown, secret?: string) => {
    const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
    assert.equal(r.status, 201, r.text);
    return r.body;
  };
  const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "pt-model", contextWindow: 32000, maxRetries: 0 }, "k");
  const agent = await created("agent", "网站助手", { prompt: "你是网站助手", providerId: provider.id, model: "pt-model", memoryEnabled: false, status: "draft", soloMode: true, autoApprove: [`onto_${ACTION}`], ontology: { ids: [await coreId()], actions: [ACTION] } });
  const r = await loadRuntime(ctx, { ids: [await coreId()], actions: [ACTION] });
  const oid = String((await fetchLive(ctx, r, "campaign_param", {})).rows.find((x) => x.utm_campaign === "2611_retarget")!._oid);
  model.setScript("pt-model", (i: ScriptInput) => (i.toolResults.length === 0 ? { calls: [{ id: "c_pp", name: `onto_${ACTION}`, args: { object: oid, params: { experience_id: "exp_9" } } }] } : { text: "已暂停。" }));
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const run = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "把 2611_retarget 的弹窗停了" });
  assert.equal(run.status, 201, run.text);
  const w = await app.waitRun(run.body.runId, (x) => x.status === "awaiting_approval" || x.status !== "running");
  assert.equal(w.status, "awaiting_approval", "Solo、免确认名单都不放行集成动作");
  assert.equal(w.actions[0].preview.data.ontologyAction.integration.platform, "ptengine");
  assert.equal(pt.calls.filter((c) => c.name === "Pause-Experience").length, 0, "确认前不调");
  pt.calls.length = 0;
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
  const done = await app.waitRun(run.body.runId);
  assert.equal(done.status, "completed", done.error);
  const writes = pt.calls.filter((c) => c.name === "Pause-Experience");
  assert.equal(writes.length, 1, "只调一次");
  assert.deepEqual(writes[0].arguments, { profileId: "pt_demo01", experienceId: "exp_9" });
  const audits = await repo(Audit).find({ where: { workspaceId: ws } });
  const ic = audits.filter((a) => a.action === "integration.call" && a.target === mcpId).map((a) => JSON.parse(a.detail));
  assert.equal(ic.length, 1);
  assert.equal(ic[0].action, "Pause-Experience");
  assert.equal(ic[0].via, "ontology");
  const oa = audits.filter((a) => a.action === "ontology.action").map((a) => JSON.parse(a.detail)).at(-1)!;
  assert.equal(oa.action, ACTION);
  assert.equal(oa.ok, true);
});

test("OAuth 的 Ptengine 连接还没授权：模板对话框是「未连接」，按钮去 MCP 连接页（带上这个连接）", async () => {
  // 另一个工作空间：只有一个没授权的 OAuth 连接
  const { seedWorkspace } = await import("./helpers/db.ts");
  const other = (await seedWorkspace({ workspaceId: "ws_pt_oauth", userId: "u_pt_oauth", name: "PtOauth" })).ctx;
  const saved = await saveMcpConnection(other, { name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "oauth", headers: {}, enabledTools: [], approval: true } });
  // 工具清单（之前连接测试过；令牌没有了）
  const { updateResource, resource } = await import("../server/store.ts");
  const r = await resource(other, saved.id, "mcp");
  await updateResource(other, r.id, r.name, { ...r.data, tools: (await resource(ctx, mcpId, "mcp")).data.tools, status: "connected" });
  const s = (await templatesOverview(other, "zh")).sources.find((x) => x.platform === "ptengine")!;
  assert.equal(s.integration?.connected, false);
  const nc = s.problems.find((p) => p.code === "not_connected")!;
  assert.deepEqual(nc.next, { kind: "connect", integrationId: saved.id, connectUrl: `#/connections/mcp?id=${saved.id}` });
  assert.equal(platformRow(s as unknown as SourceView, { ptengine_profile_id: "x" }).status, "not_connected");
  // 列站点：没授权时说清要先连接
  assert.equal(await code(settingOptions(other, "ptengine_profile_id")), "integration_not_connected");
});

test("接入流程：「接上 Ptengine」按接入 MCP；本体搭建里所有者也拿到接入 MCP 的工具（Ptengine 在同一个对话里接），编辑者不给", async () => {
  const { explicitBuildKind, withBuildFlags } = await import("../server/engine/build-modes.ts");
  for (const s of ["接上 Ptengine", "帮我接入 ptengine", "Connect Ptengine", "Ptengine を接続して"]) assert.equal(explicitBuildKind(s), "mcp", s);
  const base = { prompt: "" } as never;
  assert.equal(withBuildFlags(base, "ontology", "owner").mcpCreator, true);
  assert.equal(withBuildFlags(base, "ontology", "editor").mcpCreator, false);
  assert.equal(withBuildFlags(base, "ontology", "editor").integrationCreator, true);
});
