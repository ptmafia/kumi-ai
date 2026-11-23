/**
 * 站内触达的数据页签、日成绩进本体、结论与线索回流、「今天」方案卡（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31；
 * server/onsite/{report,ontology,learning,insights,proposals}.ts、server/integrations/ptengine/engage/{v4,v5,onsite}.ts deliveryReport、server/forms/{responses,ontology}.ts）：
 * 4.0 施策报告 / 5.0 experience_report 读成同一形状、样本少不下结论、AI 解读 = 可撤回草稿改动、日成绩可恢复写本体、24 小时没有曝光提醒一次、
 * 结论按人群 / 画像 / 页面检索、表单回复带站内触达来源、方案卡不自动建、越权。双实例「日成绩只执行一次」在 tests/onsite-report-cluster.test.ts（pg）。
 * 假 Cloudflare + 假 DNS 文件 + 假 Ptengine 后端（施策报告按 backend engagev4-report.service.ts / experience-report.service.ts 语义建模）+ 脚本化模型。
 * 不调用任何真实 Ptengine 接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ONSITE_V5;
delete process.env.PTENGINE_ABTEST_WRITE;
process.env.PTENGINE_ONSITE_WRITE = "on";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";

const tmp = mkdtempSync(join(tmpdir(), "kumi-osrep-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "osr-token", accountId: "acc-osr", namespace: "ns-osr", zoneId: "zone-osr", kvNamespace: "kv-osr" };
const TARGET = "domains.kumi-osr.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-osr.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("./helpers/db.ts");
const { startApp, startScriptedModel } = await import("./helpers/scripted-model.ts");
type ScriptInput = import("./helpers/scripted-model.ts").ScriptInput;
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("onsite-report");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await backend.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, OnsiteMessages, Audit, ScheduledJobs } = await import("../server/db/entities.ts");
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
const DS = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset, shareAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const P = await import("../server/onsite/publish.ts");
const SY = await import("../server/onsite/sync.ts");
const RD = await import("../server/onsite/remote-delete.ts");
const sched = await import("../server/engine/scheduler.ts");
const { kumiAgentId } = await import("../server/engine/kumi.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { callInternalGraphql } = await import("../server/integrations/ptengine/proxy.ts");
const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
const W = await import("../server/integrations/ptengine/engage/wire.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await P.registerOnsitePublishJob();
await SY.registerOnsiteSyncJob();
await RD.registerOnsiteRemoteDeleteJob();

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "osr-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("osr-agent", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

beforeEach(async () => {
  await _resetRateLimitsForTests();
  backend.engageFail = null;
  backend.engageDelay = null;
  backend.engageMangle = null;
  backend.engageFailAfter = null;
  fake.failNext(0, 500);
  process.env.PTENGINE_ONSITE_WRITE = "on";
});

// ── 准备 ─────────────────────────────────────────────

let seq = 0;
async function seedProfile(name: string, domains: string[]): Promise<{ id: string; sid: string }> {
  const sid = `os${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t, v5Status: "not_enabled", v5CheckedAt: t,
  } as any);
  return { id: a.id, sid };
}
const dns: Record<string, unknown> = {};
async function activeDomain(host: string, profileAssetId: string): Promise<string> {
  const r = await app.request("/domains", "POST", { host, profileAssetId });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await DS.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await DS.runCheck(ws, id);
  await repo(Domains).update({ id }, { ptengineReg: "covered" });
  return id;
}

const site = await seedProfile("英国站", ["shop.kumi-osr.com"]);
const FORM_GOAL = { goal_id: randomUUID(), name: "表单提交", event: "kumi_form_submit" };
backend.goals.splice(0, backend.goals.length, FORM_GOAL);

/** 客户站上的一条（追踪代码人工确认装好）+ 写好的创意（标题换成 headline） */
async function siteOnsite(name: string, form: "popup" | "sticky_bar" = "popup", headline = "试用装只剩 300 份", path = "/cica"): Promise<string> {
  const r = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "给回访的人一个试用装", target: { url: `https://shop.kumi-osr.com${path}` }, profileId: site.id, form, name });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  assert.equal((await app.request(`/onsite-messages/${id}/site-check/manual`, "POST", { installed: true })).status, 200);
  await writeCreative(id, headline);
  return id;
}
async function writeCreative(id: string, headline: string): Promise<number> {
  const c = (await app.request(`/onsite-messages/${id}/creative`)).body;
  const src = String(c.source).replace(/写一句标题|写一句话：给谁、什么好处|>[^<>]{1,40}<\/h2>/, (m: string) => (m.startsWith(">") ? `>${headline}</h2>` : headline));
  const s = await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
  assert.equal(s.status, 200, s.text);
  return s.body.rev as number;
}
const view = async (id: string, as?: { cookie: string }) => (await app.request(`/onsite-messages/${id}`, "GET", undefined, as)).body;
const rowOf = async (id: string) => (await repo(OnsiteMessages).findOneBy({ id }))!;
const publishPlan = (ids: string[], as?: { cookie: string }) => app.request("/onsite-messages/publish-plan", "POST", { ids }, as);
async function publish(ids: string[]): Promise<void> {
  const p = await publishPlan(ids);
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.blocking, [], JSON.stringify(p.body.blocking));
  const r = await app.request("/onsite-messages/publish", "POST", { ids, fingerprint: p.body.fingerprint });
  assert.equal(r.status, 200, r.text);
}
/** 推后台任务直到这条停下（没有编排任务了，或停在某一步）；顺带把页面的重新部署也推完 */
async function pump(id: string): Promise<any> {
  for (let i = 0; i < 120; i++) {
    await sched._tickSchedulerOnce(Date.now() + 1_000);
    const r = await rowOf(id);
    const job = await P.onsiteJobOf(ws, id);
    const redeploy = await repo(ScheduledJobs).count({ where: { workspaceId: ws, kind: "lp_code_redeploy", status: "running" } });
    if ((!job || r.error) && !redeploy) {
      // 页面重新部署是另一个任务：再推几次让它跑完
      for (let k = 0; k < 5; k++) await sched._tickSchedulerOnce(Date.now() + 1_000);
      return view(id);
    }
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("编排任务没有停下来");
}
const engageOf = (id: string | null) => (id ? backend.engages.get(id) : undefined);
const callsOf = (n: number, field: string) => backend.calls.slice(n).filter((c) => new RegExp(`${field}\\s*\\(`).test(String(c.body?.query ?? "")));
const updateInputOf = (c: { body?: any }) => JSON.parse(gunzipSync(Buffer.from(String(c.body?.variables?.gzipBase64Input ?? ""), "base64")).toString());

async function withSolo<T>(fn: () => Promise<T>): Promise<T> {
  const set = (approval: string) => app.request("/settings/assistant", "PUT", { permissions: { approval } });
  assert.equal((await set("solo")).status, 200);
  try {
    return await fn();
  } finally {
    assert.equal((await set("ask")).status, 200);
  }
}
async function startRun(onsiteId: string, input: string, o: { approvalMode?: "solo" } = {}) {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "landing_page", target: { id: onsiteId, name: "弹窗" }, active: true, startedAt: Date.now(), skillGiven: true }) });
  if (o.approvalMode) await updateRows("sessions", { id: sid }, { approvalMode: o.approvalMode });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
/** 先加载技能（站内触达工具跟着 onsite-messaging 按需激活），再依次调这些工具；工具结果记进 results */
function calls(steps: { name: string; args: unknown }[], results: string[] = [], seen: string[][] = [], load = true) {
  return (i: ScriptInput) => {
    seen.push(i.tools);
    const all = [...(load ? [{ name: "load_skill", args: { name: "onsite-messaging" } }] : []), ...steps];
    if (i.toolResults.length) results.push(i.toolResults.at(-1)!.content);
    const s = all[i.toolResults.length];
    return s ? { calls: [{ id: `c_${s.name}_${i.toolResults.length}_${Math.random().toString(36).slice(2, 6)}`, name: s.name, args: s.args }] } : { text: "好了" };
  };
}
async function approve(runId: string, component: string) {
  const w = await app.waitRun(runId, (x) => x.status !== "running");
  assert.equal(w.status, "awaiting_approval", w.error);
  const act = w.actions.find((a: any) => a.status === "awaiting_approval");
  assert.equal(act.preview.component, component);
  return { w, act };
}


// ── 本任务的准备 ─────────────────────────────────────────

const O = await import("../server/onsite/ontology.ts");
const L = await import("../server/onsite/learning.ts");
const R = await import("../server/ontology/rules.ts");
await O.registerOnsiteDailyJob();
await L.registerOnsiteLearningProvider();
const { onsiteEngage } = await import("../server/integrations/ptengine/engage/onsite.ts");
const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { ptenginePack, ONSITE_TYPE, ONSITE_DAILY_TYPE, AUDIENCE_TYPE } = await import("../server/ontology/packs/ptengine.ts");
const { OntoObjects, OntoRules, Notifications, Assets, HomeToday, FormResponses, OnsiteMessages: OM } = await import("../server/db/entities.ts");
const { dayIn } = await import("../server/landing-pages/block-metrics.ts");
const { invalidateLiveCache, clearLiveCache } = await import("../server/ontology/live-cache.ts");
const { upsertNativeObjects } = await import("../server/landing-pages/ontology.ts");
const RS = await import("../shared/onsite/report.ts");

// 公共本体：Ptengine 数据包（v6，带「站内触达」「触达日成绩」「人群」）
await ensureCore(ctx, "zh");
await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: site.sid }, locale: "zh", timezone: TZ }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
await publishOntology(ctx, "core");
const coreId = async () => (await getOntology(ctx, "core")).id;
const today = () => dayIn(Date.now(), TZ);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const freshCache = async () => {
  await _resetRateLimitsForTests();
  invalidateLiveCache(ws);
  clearLiveCache();
};
const objectsOf = async (type: string, onsiteId: string) => (await repo(OntoObjects).find({ where: { workspaceId: ws, type } })).map((o) => ({ ...JSON.parse(o.value), _deleted: o.deletedAt })).filter((v: any) => v.onsite_id === onsiteId && !v._deleted);
const report = (id: string, q = "", as?: { cookie: string }) => app.request(`/onsite-messages/${id}/report${q}`, "GET", undefined, as);
const writesSince = (n: number) => backend.calls.slice(n).filter((c) => /^\s*mutation/.test(String(c.body?.query ?? "")) || String(c.path).startsWith("/api/v1/experience/"));

// 模型：生成草稿（generate.ts）与 AI 解读（insights.ts）各按自己的系统提示答
let insightCalls = 0;
model.setScript("osr-agent", (i) => {
  if (/review the results of ONE on-site message/.test(i.system)) insightCalls++;
  if (/You write on-site messages/.test(i.system)) {
    // 依据只引素材里能引的 id（generate.ts 核对）
    const ids = [...i.lastUser.matchAll(/- id: (\S+)\n(?:(?!- id:)[\s\S])*?(?=\n- id:|$)/g)].filter((m) => !m[0].includes("(context only")).map((m) => m[1]!);
    return { text: JSON.stringify({ headline: "试用装只剩 300 份", body: "换季时给皮肤一点安心", cta: "领取试用装", dismiss: "先不用", rules: { start: { kind: "delay", seconds: 5 }, frequency: "per_visit", device: "all", placement: "center" }, basis: "主推的试用装库存低", evidence: ids.slice(0, 1) }) };
  }
  if (/review the results of ONE on-site message/.test(i.system)) return { text: JSON.stringify({ items: [{ title: "标题温和一点", why: "关闭的人偏多，标题像在催促", evidence: ["metric:closeRate", "metric:clickRate"], change: { kind: "copy", texts: [{ id: "pt-headline", after: "给换季的皮肤留一份试用装" }] } }, { title: "晚一点再出现", why: "刚进来就弹出，很多人直接关掉", evidence: ["metric:closeRate"], change: { kind: "timing", start: { kind: "scroll", percent: 50 } } }] }) };
  return /你是 Kumi/.test(i.system) ? script(i) : { text: "会话" };
});

/** 发布到投放中（可选目标：档案里的 Ptengine 转化目标） */
async function liveOnsite(name: string, o: { goal?: boolean; path?: string } = {}): Promise<{ id: string; engageId: string }> {
  const id = await siteOnsite(name, "popup", "试用装只剩 300 份", o.path ?? `/r-${++seq}`);
  if (o.goal) {
    const v = await view(id);
    assert.equal((await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules: { ...v.rules, goal: { kind: "ptengine_goal", goalId: FORM_GOAL.goal_id } } })).status, 200);
  }
  await publish([id]);
  const done = await pump(id);
  assert.equal(done.status, "live", JSON.stringify(done.progress));
  return { id, engageId: done.engageId as string };
}
const startedAgo = (id: string, ms: number) => repo(OM).update({ id }, { publishedAt: Date.now() - ms });
type Dev = { views: number; clicks: number; closes: number; submits?: number; goals?: Record<string, number> };
const setData = (engageId: string, days: Record<string, { pc?: Dev; mobile?: Dev; tablet?: Dev }>) => backend.onsiteData.set(engageId, days);
const targetOf = (r: any) => ({ id: r.id, engageId: r.engageId, sid: r.sid, profileAssetId: r.profileAssetId, engageVersion: r.engageVersion });

// ── 报告 ─────────────────────────────────────────

test("delivery report v4 and v5 mapped to same shape：4.0 施策报告（合计 / 按天曲线 / 按设备，日期 yyyy/MM/dd）与 5.0 experience_report（columns / rows / column_meta，dimension date / terminalType）读成同一形状；率在 UU 上算；页签上合计、按天（没有数的日子补 0）、PC / 手机、目标（Ptengine 目标名）", async () => {
  const a = await liveOnsite("报告 4.0", { goal: true });
  await startedAgo(a.id, 3 * 86_400_000);
  const days = [3, 2, 1, 0].map((n) => addDays(today(), -n));
  const G = FORM_GOAL.goal_id;
  // 第 2 天没有数（Ptengine 的曲线只回有数的日子）：按天补 0
  setData(a.engageId, {
    [days[0]!]: { pc: { views: 100, clicks: 12, closes: 20, goals: { [G]: 5 } }, mobile: { views: 60, clicks: 3, closes: 15, goals: { [G]: 2 } } },
    [days[2]!]: { pc: { views: 80, clicks: 10, closes: 10, goals: { [G]: 4 } }, mobile: { views: 40, clicks: 2, closes: 12, goals: { [G]: 1 } }, tablet: { views: 5, clicks: 0, closes: 1 } },
    [days[3]!]: { pc: { views: 20, clicks: 2, closes: 2 } },
  });
  const q = { start: days[0]!, end: days[3]!, goalIds: [G] };
  const n = backend.calls.length;
  const r4 = await onsiteEngage.deliveryReport(ctx, targetOf(await rowOf(a.id)), q);
  const curves = backend.calls.slice(n).filter((c) => /getEngageV4CurveData\s*\(/.test(String(c.body?.query ?? "")));
  assert.deepEqual(curves.map((c) => c.body.variables.where.funName).sort(), ["engageClick", "engageClose", "engageGoal", "engageView"]);
  assert.ok(curves.every((c) => c.body.variables.where.groupBy === "day" && c.body.variables.where.startTime === days[0]!.replace(/-/g, "/") && c.body.variables.where.multiVersion === false));
  const ins = backend.calls.slice(n).find((c) => /getEngageV4InsightReport\s*\(/.test(String(c.body?.query ?? "")))!;
  assert.equal(ins.body.variables.where.funName, "terminalType");
  assert.equal(writesSince(n).length, 0, "只读");
  assert.deepEqual(r4.totals, { views: 305, clicks: 29, closes: 60, submits: 0, goals: [{ goalId: G, conversions: 12 }] });
  assert.deepEqual(r4.days.map((d) => [d.day, d.views, d.clicks]), [[days[0], 160, 15], [days[1], 0, 0], [days[2], 125, 12], [days[3], 20, 2]]);
  assert.deepEqual([r4.devices.pc.views, r4.devices.mobile.views, r4.devices.other?.views], [200, 100, 5]);
  // 5.0：同一份数放在一条 5.0 记录上，读出来逐项相同
  const b = await liveOnsite("报告 5.0", { goal: true });
  const v5 = randomUUID();
  backend.engages.set(v5, { ...structuredClone(backend.engages.get(b.engageId)!), id: v5, engageVersion: "5.0" });
  backend.onsiteData.set(v5, backend.onsiteData.get(a.engageId)!);
  await repo(OM).update({ id: b.id }, { engageVersion: "v5", engageId: v5 });
  const m = backend.calls.length;
  const r5 = await onsiteEngage.deliveryReport(ctx, targetOf(await rowOf(b.id)), q);
  assert.deepEqual(r5, r4, "两代同一形状、同一份数");
  const dq = backend.calls.slice(m).filter((c) => c.body?.scenario === "experience_report");
  assert.deepEqual(dq.map((c) => c.body.params.dimension ?? null).sort(), [null, "date", "terminalType"].sort());
  assert.ok(dq.every((c) => c.body.params.timeRange.key === "custom" && c.body.params.timeRange.startTime === days[0]));
  // 页签（HTTP）：合计、率、目标、按天、设备
  await freshCache();
  const r = (await report(a.id)).body;
  assert.equal(r.state, "ready", JSON.stringify(r.problem));
  assert.deepEqual([r.totals.views, r.totals.clicks, Math.round(r.totals.clickRate * 1000)], [305, 29, 95]);
  assert.deepEqual([r.goal.source, r.goal.label, r.goal.conversions], ["ptengine", FORM_GOAL.name, 12]);
  assert.equal(r.days.length, 4);
  assert.equal(r.smallSample, false);
  assert.deepEqual([r.devices.pc.views, r.devices.mobile.views], [200, 100]);
  assert.match(r.openInPtengine, new RegExp(`/app/${site.sid}/experience/${a.engageId}/report$`));
  // 近 7 天 / 30 天：照样从开始投放那天起（不到 7 天）
  assert.equal((await report(a.id, "?period=7d")).body.range.start, days[0]);
  assert.equal((await report(a.id, "?period=1y")).status, 400);
  // 刷新每分钟一次（跨节点计数）
  assert.equal((await report(a.id, "?refresh=1")).status, 200);
  assert.equal((await report(a.id, "?refresh=1")).status, 429);
  // 取数失败：不抛，state unavailable 带原因，可重试
  await freshCache();
  backend.engageFail = { op: "getEngageV4MetricsReport", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  const bad = (await report(a.id)).body;
  assert.deepEqual([bad.state, typeof bad.problem.message], ["unavailable", "string"]);
  assert.equal((await report(a.id)).body.state, "ready", "重试就好");
});

test("small sample message：曝光不到 100 人时 smallSample（「数据还少，先不下结论」）、AI 解读不调模型；够了以后 AI 给 1–2 条建议，依据的数由服务端填、改动是草稿（文案 = 一笔可撤回的创意修订，时机投放中走更新投放卡）；点击率连续下降按曝光够的日子数", async () => {
  // 纯函数：点击率连续下降（样本少的日子跳过）
  assert.equal(RS.ctrDownDays([{ views: 100, clicks: 12 }, { views: 100, clicks: 10 }, { views: 10, clicks: 9 }, { views: 100, clicks: 9 }, { views: 100, clicks: 7 }]), 3);
  assert.equal(RS.ctrDownDays([{ views: 100, clicks: 7 }, { views: 100, clicks: 9 }]), 0);
  const a = await liveOnsite("样本少");
  await startedAgo(a.id, 86_400_000);
  setData(a.engageId, { [today()]: { pc: { views: 40, clicks: 4, closes: 20 }, mobile: { views: 20, clicks: 1, closes: 9 } } });
  await freshCache();
  const r = (await report(a.id)).body;
  assert.deepEqual([r.state, r.smallSample, r.totals.views], ["ready", true, 60]);
  const prompts = insightCalls;
  const ins = await app.request(`/onsite-messages/${a.id}/insights`, "POST", {});
  assert.equal(ins.status, 200, ins.text);
  assert.deepEqual([ins.body.smallSample, ins.body.items.length], [true, 0], "数据少：不调模型、不给建议");
  assert.equal(insightCalls, prompts);
  // 够了：两条建议
  setData(a.engageId, { [today()]: { pc: { views: 300, clicks: 30, closes: 150 }, mobile: { views: 200, clicks: 8, closes: 120 } } });
  await freshCache();
  const got = await app.request(`/onsite-messages/${a.id}/insights`, "POST", {});
  assert.equal(got.status, 200, got.text);
  // 每条每分钟解读一次（跨节点计数）
  const again = await app.request(`/onsite-messages/${a.id}/insights`, "POST", {});
  assert.deepEqual([again.status, again.body.code], [429, "onsite_insights_throttled"]);
  const [copy, timing] = got.body.items;
  assert.deepEqual([copy.change.kind, timing.change.kind], ["copy", "timing"]);
  assert.deepEqual(copy.evidence.map((e: any) => [e.metric, e.value]), [["closeRate", "54%"], ["clickRate", "7.6%"]], "依据的数由服务端从报告填");
  assert.equal(copy.change.texts[0].before, "试用装只剩 300 份");
  assert.deepEqual(timing.input.rules.start, { kind: "scroll", percent: 50 });
  // 采用文案：一笔创意修订（可撤回），不发布、Ptengine 零写入
  const n = backend.calls.length;
  const rev0 = (await rowOf(a.id)).creativeRev;
  // 两个人同时点「采用」：先占住这条的那一个写修订，另一个 409，不会写出两笔
  const two = await Promise.all([1, 2].map(() => app.request(`/onsite-messages/${a.id}/insights/${copy.key}/adopt`, "POST", {})));
  assert.deepEqual(two.map((x) => x.status).sort(), [200, 409], JSON.stringify(two.map((x) => x.text)));
  const ad = two.find((x) => x.status === 200)!;
  assert.equal(ad.body.rev, rev0 + 1);
  assert.equal((await rowOf(a.id)).creativeRev, rev0 + 1, "只写了一笔修订");
  assert.match((await app.request(`/onsite-messages/${a.id}/creative`)).body.source, /给换季的皮肤留一份试用装/);
  assert.equal((await rowOf(a.id)).status, "live", "投放中照旧，访客看到的没变");
  assert.equal(writesSince(n).length, 0);
  // 时机：投放中 409 onsite_insight_live，带上要改成的设置（界面打开更新投放卡）
  const live = await app.request(`/onsite-messages/${a.id}/insights/${timing.key}/adopt`, "POST", {});
  assert.deepEqual([live.status, live.body.code], [409, "onsite_insight_live"]);
  assert.deepEqual(live.body.details.input.rules.start, { kind: "scroll", percent: 50 });
  // 撤回文案（先撤回，下面的更新投放会把这次文案一起带上）
  const un = await app.request(`/onsite-messages/${a.id}/insights/${copy.key}/undo`, "POST", {});
  assert.equal(un.status, 200, un.text);
  assert.match((await app.request(`/onsite-messages/${a.id}/creative`)).body.source, /试用装只剩 300 份/);
  assert.equal(un.body.view.items[0].status, "undone");
  // 时机建议走更新投放卡：确认之后（行上已经是建议的出现时机）再调 adopt 记成已采用
  const up = await app.request(`/onsite-messages/${a.id}/update-plan`, "POST", live.body.details.input);
  assert.equal(up.status, 200, up.text);
  assert.equal((await app.request(`/onsite-messages/${a.id}/update`, "POST", { ...live.body.details.input, fingerprint: up.body.fingerprint })).status, 200);
  const marked = await app.request(`/onsite-messages/${a.id}/insights/${timing.key}/adopt`, "POST", {});
  assert.equal(marked.status, 200, marked.text);
  assert.equal(marked.body.view.items.find((x: any) => x.key === timing.key).status, "adopted");
  await pump(a.id);
});

// ── 日成绩、提醒 ─────────────────────────────────────────

test("daily sync writes ontology：onsite_daily 写「站内触达」（合计、率、人群、页面、何时出现）与「触达日成绩」（对象编号由站内触达 + 日期定，重跑幂等）；最近两天不定稿；停止后定稿到停止那天删任务（双实例在 onsite-report-cluster.test.ts）", async () => {
  const a = await liveOnsite("日成绩");
  const job = await sched.getJob(ws, O.ONSITE_DAILY_JOB, a.id);
  assert.ok(job, "开始投放后排了日成绩同步");
  await startedAgo(a.id, 3 * 86_400_000);
  const days = [3, 2, 1, 0].map((n) => addDays(today(), -n));
  setData(a.engageId, Object.fromEntries(days.map((d) => [d, { pc: { views: 100, clicks: 10, closes: 5 }, mobile: { views: 50, clicks: 2, closes: 5 } }])));
  await freshCache();
  const r1 = await O.runOnsiteDaily(ws, a.id, job!.payload);
  assert.deepEqual(r1.wrote.days, days);
  assert.equal(r1.payload!.done, days[1], "最近两天不定稿");
  const m = (await objectsOf(ONSITE_TYPE, a.id))[0];
  assert.deepEqual([m.status, m.views, m.clicks, m.click_rate, m.form, m.site, m.owner, m.copy], ["live", 600, 48, 8, "popup", site.sid, owner, "试用装只剩 300 份"]);
  assert.match(m.pages, /cica|r-\d+/);
  assert.equal(m.start_rule, "进入页面 5 秒后");
  assert.equal((await objectsOf(ONSITE_DAILY_TYPE, a.id)).length, 4);
  // 资产库「近 7 天」与数据页签「近 7 天」同一口径（同步时算好，列表不调 Ptengine）
  const r7 = (await report(a.id, "?period=7d")).body;
  const n7 = backend.calls.length;
  const st = (await app.request(`/onsite-messages/stats?ids=${a.id}`)).body.items[0];
  assert.deepEqual([st.views, st.clickRate, st.submits], [r7.totals.views, r7.totals.clickRate, r7.totals.submits]);
  assert.equal(backend.calls.length, n7, "列表不调 Ptengine");
  // 重跑：定稿的日子不再写、对象不重复
  await freshCache();
  const r2 = await O.runOnsiteDaily(ws, a.id, JSON.stringify(r1.payload));
  assert.deepEqual(r2.wrote.days, days.slice(2));
  assert.equal((await objectsOf(ONSITE_DAILY_TYPE, a.id)).length, 4);
  // 停止：任务跟上、本体状态变已停止；定稿到停止那天后任务删掉
  const sp = await app.request(`/onsite-messages/${a.id}/stop-plan`);
  assert.equal((await app.request(`/onsite-messages/${a.id}/stop`, "POST", { fingerprint: sp.body.fingerprint, conclusion: false })).status, 200);
  assert.equal((await pump(a.id)).status, "stopped");
  await repo(OM).update({ id: a.id }, { stoppedAt: Date.now() - 3 * 86_400_000 });
  await freshCache();
  const r3 = await O.runOnsiteDaily(ws, a.id, JSON.stringify({ ...r2.payload, done: days[0] }));
  assert.equal(r3.nextRunAt, null, "停止那天已经定稿：做完");
  assert.equal((await objectsOf(ONSITE_TYPE, a.id))[0].status, "stopped");
});

test("no impressions in 24h reminder fires once：投放满 24 小时还没有曝光 → 同一个任务里记下 quietAt（条件写只记一次）→「站内触达 24 小时没有曝光」规则提醒负责人一次，通知直接打开这条的数据页签；之后再同步、有了曝光都不再提醒", async () => {
  const a = await liveOnsite("没曝光");
  const tpl = JSON.stringify(R.RULE_TEMPLATES.onsite_no_views.when);
  const rules = (await repo(OntoRules).find({ where: { workspaceId: ws } })).filter((r) => r.when === tpl);
  assert.equal(rules.length, 1, "开始投放时建了模板规则（只建一次）");
  assert.equal((await repo(OntoRules).find({ where: { workspaceId: ws } })).filter((r) => r.when === JSON.stringify(R.RULE_TEMPLATES.onsite_ctr_falling.when)).length, 1);
  // 不到 24 小时：不记
  await startedAgo(a.id, 3 * 3_600_000);
  await freshCache();
  const job = () => sched.getJob(ws, O.ONSITE_DAILY_JOB, a.id);
  assert.equal((await O.runOnsiteDaily(ws, a.id, (await job())!.payload)).wrote.quiet, false);
  await startedAgo(a.id, 25 * 3_600_000);
  await freshCache();
  const r1 = await O.runOnsiteDaily(ws, a.id, (await job())!.payload);
  assert.equal(r1.wrote.quiet, true);
  const at = (await rowOf(a.id)).quietAt;
  assert.ok(at);
  assert.ok((await objectsOf(ONSITE_TYPE, a.id))[0].no_views_alert_at);
  assert.equal((await report(a.id)).body.quiet, true, "还是 0 曝光：数据页签提醒");
  const id = await coreId();
  const day = 86_400_000;
  await R.checkDueRules(ctx, id, Date.now() + day);
  // 再同步一次（多节点 / 重跑）：quietAt 不变；有了曝光也不清掉
  await freshCache();
  assert.equal((await O.runOnsiteDaily(ws, a.id, (await job())!.payload)).wrote.quiet, false);
  setData(a.engageId, { [today()]: { pc: { views: 3, clicks: 0, closes: 0 } } });
  await freshCache();
  await O.runOnsiteDaily(ws, a.id, (await job())!.payload);
  assert.equal((await rowOf(a.id)).quietAt, at, "只记一次");
  await R.checkDueRules(ctx, id, Date.now() + 2 * day);
  const notes = (await repo(Notifications).find({ where: { workspaceId: ws, kind: "ontology_rule" } })).map((n) => ({ n, d: JSON.parse(n.data) })).filter((x) => x.d.ruleId === rules[0]!.id);
  assert.equal(notes.length, 1, "只提醒一次");
  assert.equal(notes[0]!.n.userId, owner, "发给负责人（建这条的人）");
  assert.deepEqual(notes[0]!.d.items.map((x: any) => x.asset), [{ kind: "onsite_message", id: a.id, intent: "data" }]);
  // 有了曝光：提醒时间留着（本体 no_views_alert_at 不清），但数据页签与 onsite_report 不再说「没有曝光」
  const now = (await report(a.id)).body;
  assert.deepEqual([now.quiet, now.totals.views], [false, 3]);
});

// ── 结论、线索 ─────────────────────────────────────────

test("conclusion retrievable by segment persona page：停止卡上勾了「记一条结论」时记一条（那一刻的数冻结 + 一句话，挂到人群 / 画像 / 页面）、手动「记一条结论」；find_context 按人群 / 画像 / 页面名找得到（企划诉求设计、Agent 提方案用）；看不到这条的人查不到；删掉一条", async () => {
  const a = await liveOnsite("换季挽留", { path: "/cica-learn" });
  // 人群（本体「人群」对象）与画像挂上（投放中改人群要走更新投放卡；这里只验检索，直接写行）
  await upsertNativeObjects(ws, [{ type: AUDIENCE_TYPE, value: { name: "回访的换季敏感", rule: "来过 ≥ 2 次", site: site.sid, site_name: "英国站", segment_id: "g-777" } }]);
  const seg = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: AUDIENCE_TYPE } })).find((o) => JSON.parse(o.value).segment_id === "g-777")!;
  await repo(OM).update({ id: a.id }, { audience: JSON.stringify({ source: "persona", persona: { planId: "plan_x", name: "换季敏感" }, segment: { ontologyId: seg.ontologyId, oid: seg.id } }), personaRef: JSON.stringify({ planId: "plan_x", name: "换季敏感" }) });
  await startedAgo(a.id, 2 * 86_400_000);
  setData(a.engageId, { [addDays(today(), -1)]: { pc: { views: 300, clicks: 36, closes: 30 } }, [today()]: { mobile: { views: 100, clicks: 9, closes: 20 } } });
  await freshCache();
  // 手动记一条（带备注）
  const man = await app.request(`/onsite-messages/${a.id}/learnings`, "POST", { note: "库存比折扣更能推人" });
  assert.equal(man.status, 200, man.text);
  assert.match(man.body.sentence, /^对「回访的换季敏感」人群，在「https:\/\/shop\.kumi-osr\.com\/cica-learn」，进入页面 5 秒后弹出「试用装只剩 300 份」：3 天曝光 400 人，点击率 11\.3%$/);
  // 停止时勾了「记一条结论」才记：记不记进指纹（不勾的卡的指纹不能拿来记）
  const sp0 = await app.request(`/onsite-messages/${a.id}/stop-plan`);
  assert.deepEqual([sp0.body.conclusion.record, sp0.body.fingerprint.endsWith(".c0")], [false, true]);
  const mism = await app.request(`/onsite-messages/${a.id}/stop`, "POST", { fingerprint: sp0.body.fingerprint, conclusion: true });
  assert.deepEqual([mism.status, mism.body.code], [409, "onsite_plan_changed"]);
  const sp = await app.request(`/onsite-messages/${a.id}/stop-plan?conclusion=1`);
  assert.equal(sp.body.fingerprint, sp0.body.fingerprint.replace(/\.c0$/, ".c1"));
  const st = await app.request(`/onsite-messages/${a.id}/stop`, "POST", { fingerprint: sp.body.fingerprint, conclusion: true });
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.learning, "recorded");
  const rep = (await report(a.id)).body;
  assert.deepEqual(rep.learnings.map((l: any) => l.trigger), ["stop", "manual"], "新的在前");
  // 检索：按人群 / 画像 / 页面
  const { findContext } = await import("../server/ontology/context/retrieve.ts");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const rt = await loadRuntime(ctx, { ids: [await coreId()] });
  for (const obj of ["回访的换季敏感", "换季敏感", "shop.kumi-osr.com/cica-learn"]) {
    const got = await findContext(ctx, rt, { objects: [obj], types: [L.ONSITE_LEARNING_TYPE] });
    const ids = got.entries.filter((e) => e.type === L.ONSITE_LEARNING_TYPE).map((e) => e.id);
    assert.equal(ids.length, 2, `按「${obj}」找到两条`);
    assert.ok(got.entries[0]!.cite.includes("站内触达结论"));
  }
  const other = await findContext(ctx, rt, { objects: ["别的人群名"], types: [L.ONSITE_LEARNING_TYPE] });
  assert.equal(other.entries.filter((e) => e.type === L.ONSITE_LEARNING_TYPE).length, 0, "问别的对象不混进来");
  // 看不到这条的人查不到
  await repo(Assets).update({ id: a.id }, { visibility: "private" });
  const mem = await app.addMember("editor");
  const memId = (await app.request("/bootstrap", "GET", undefined, mem)).body.user.id as string;
  const hidden = await L.findOnsiteLearnings({ workspaceId: ws, userId: memId, role: "editor" }, { objects: ["换季敏感"] });
  assert.equal(hidden.length, 0, "看不到这条的人查不到它的结论");
  assert.equal((await report(a.id, "", mem)).status, 404);
  await repo(Assets).update({ id: a.id }, { visibility: "view" });
  // 删掉一条
  const lid = rep.learnings[1].id;
  assert.equal((await app.request(`/onsite-messages/${a.id}/learnings/${lid}`, "DELETE")).status, 200);
  assert.deepEqual((await report(a.id)).body.learnings.map((l: any) => l.trigger), ["stop"]);
});

test("conclusion skipped for small sample：曝光不到 100 人不记结论（与 A/B 判胜同一门槛）——手动 409 onsite_learning_small_sample、停止时回 small_sample；Agent 的 onsite_stop 默认不记，用户在确认卡上勾上（改参数）后按改后的指纹执行", async () => {
  const a = await liveOnsite("样本少不记");
  await startedAgo(a.id, 86_400_000);
  setData(a.engageId, { [today()]: { pc: { views: 50, clicks: 6, closes: 3 }, mobile: { views: 20, clicks: 1, closes: 2 } } });
  await freshCache();
  const man = await app.request(`/onsite-messages/${a.id}/learnings`, "POST", { note: null });
  assert.deepEqual([man.status, man.body.code], [409, "onsite_learning_small_sample"]);
  // Agent：默认不记；卡上能改「记一条结论」
  const results: string[] = [];
  script = calls([{ name: "onsite_stop", args: { id: a.id } }], results);
  const runId = await startRun(a.id, "先停掉这条");
  const { act } = await approve(runId, "onsite_stop");
  assert.deepEqual([act.preview.data.conclusion.record, String(act.preview.data.fingerprint).endsWith(".c0")], [false, true], "默认不记，指纹按不记算");
  assert.deepEqual(act.preview.editable, ["/conclusion", "/note"]);
  const d = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { id: a.id, conclusion: true, note: "试试看" } });
  assert.equal(d.status, 200, d.text);
  const done = app.waitRun(runId);
  assert.equal((await pump(a.id)).status, "stopped");
  await done;
  const out = JSON.parse(results.at(-1)!.slice(results.at(-1)!.indexOf("{")));
  assert.deepEqual([out.ok, out.learning], [true, "small_sample"], "勾了也不记：曝光不到 100 人");
  assert.match(out.next, /不到 100 人/);
  assert.equal((await rowOf(a.id)).learnings, null);
  const audits = (await repo(Audit).find({ where: { workspaceId: ws, target: a.id, action: "onsite_message.stop" } })).map((x) => JSON.parse(x.detail ?? "{}"));
  assert.equal(audits.at(-1).conclusion, true, "执行的是卡上改后的那一种");
});

test("reminders do not repeat across update：「更新投放中」也算在投放——点击率连续下降的提醒在更新投放前后不重复通知", async () => {
  const a = await liveOnsite("更新不重复");
  await startedAgo(a.id, 4 * 86_400_000);
  const days = [3, 2, 1, 0].map((n) => addDays(today(), -n));
  const clicks = [12, 10, 8, 6];
  const job = async () => (await sched.getJob(ws, O.ONSITE_DAILY_JOB, a.id))!.payload;
  // 先是平稳的（对象建出来时不符合），之后点击率连续下降
  setData(a.engageId, Object.fromEntries(days.map((d) => [d, { pc: { views: 100, clicks: 10, closes: 5 } }])));
  await freshCache();
  await O.runOnsiteDaily(ws, a.id, await job());
  setData(a.engageId, Object.fromEntries(days.map((d, i) => [d, { pc: { views: 100, clicks: clicks[i]!, closes: 5 } }])));
  const tpl = JSON.stringify(R.RULE_TEMPLATES.onsite_ctr_falling.when);
  const rule = (await repo(OntoRules).find({ where: { workspaceId: ws } })).find((r) => r.when === tpl)!;
  const id = await coreId();
  const day = 86_400_000;
  // 前面的测试已经把规则的下一次检查推到几天后：从更晚的时间开始
  const base = Date.now() + 10 * day;
  // 每次触发记在规则的运行记录里（通知会把同一规则 1 小时内的合并成一条，按通知数看不出重复）
  const { OntoRuleRuns } = await import("../server/db/entities.ts");
  const oid = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: ONSITE_TYPE } })).find((o) => JSON.parse(o.value).onsite_id === a.id)!.id;
  const notes = async () => (await repo(OntoRuleRuns).find({ where: { workspaceId: ws, ruleId: rule.id } })).filter((r) => (JSON.parse(r.fired ?? "{}").objects ?? []).some((x: any) => x.oid === oid));
  await freshCache();
  await O.runOnsiteDaily(ws, a.id, await job());
  assert.equal((await objectsOf(ONSITE_TYPE, a.id))[0].ctr_down_days, 3);
  await R.checkDueRules(ctx, id, base + day);
  assert.equal((await notes()).length, 1, "连续 3 天下降：提醒一次");
  // 更新投放中：本体状态 updating，仍符合（不从符合掉出去）
  await repo(OM).update({ id: a.id }, { status: "updating" });
  await freshCache();
  await O.runOnsiteDaily(ws, a.id, await job());
  assert.equal((await objectsOf(ONSITE_TYPE, a.id))[0].status, "updating");
  await R.checkDueRules(ctx, id, base + 2 * day);
  // 更新完回到投放中：不再提醒
  await repo(OM).update({ id: a.id }, { status: "live" });
  await freshCache();
  await O.runOnsiteDaily(ws, a.id, await job());
  await R.checkDueRules(ctx, id, base + 3 * day);
  assert.equal((await notes()).length, 1, "更新投放前后不重复通知");
});

test("form reply carries onsite source：弹窗 iframe 里的 Kumi 表单提交 → 答卷 meta.onsite；表单回复列表与详情写来源站内触达（名字只给看得到它的人），本体「表单答卷」「线索」带来源站内触达；数据页签的表单提交按 Kumi 答卷数（目标是这份表单时达成 = 答卷）", async () => {
  const { createBlankForm, createEnding, createQuestion, createStep } = await import("../shared/forms/form.ts");
  const def = createBlankForm("zh-CN", "领取表单");
  const s1 = createStep(1);
  s1.items.push(createQuestion("text", "name"), createQuestion("email", "email"));
  def.steps = [s1];
  def.endings = [createEnding()];
  const f = await app.request("/forms", "POST", { name: "领取表单", def });
  assert.equal(f.status, 200, f.text);
  // 本体：表单答卷、线索（发布表单时确保）
  assert.equal((await app.request(`/forms/${f.body.id}/publish`, "POST", {})).status, 200);
  const code = (await app.request(`/forms/${f.body.id}`)).body.code as string;
  const id = await siteOnsite("领取弹窗", "popup", "留下邮箱", "/lead");
  const c = (await app.request(`/onsite-messages/${id}/creative`)).body;
  assert.equal((await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: String(c.source).replace("</h2>", `</h2><div class="kumi-form-embed" data-form="${code}"></div>`), envelope: c.envelope })).status, 200);
  const v = await view(id);
  assert.equal((await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules: { ...v.rules, goal: { kind: "form", formId: f.body.id } } })).status, 200);
  await publish([id]);
  const done = await pump(id);
  assert.equal(done.status, "live");
  const send = (body: unknown, ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile") => fetch(`${app.base}/api/public/forms/${code}/responses`, { method: "POST", headers: { "content-type": "application/json", origin: app.base, "user-agent": ua }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const r1 = await send({ answers: { name: "王", email: "wang@example.com" }, meta: { onsite: id }, source: "popup" });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  const r2 = await send({ answers: { name: "李", email: "li@example.com" }, meta: { onsite: id }, source: "popup" }, "Mozilla/5.0 (Macintosh)");
  assert.equal(r2.status, 200);
  const r3 = await send({ answers: { name: "张", email: "zh@example.com" } });
  assert.equal(r3.status, 200);
  // 表单回复列表、详情
  const list = (await app.request(`/forms/${f.body.id}/responses`)).body.items;
  const byId = new Map(list.map((x: any) => [x.id, x]));
  assert.deepEqual((byId.get(r1.body.responseId) as any).onsite, { id, name: "领取弹窗" });
  assert.equal((byId.get(r3.body.responseId) as any).onsite, undefined);
  assert.deepEqual((await app.request(`/forms/${f.body.id}/responses/${r1.body.responseId}`)).body.onsite, { id, name: "领取弹窗" });
  // 看不到这条站内触达的人：只写「站内触达」，不给名字
  await repo(Assets).update({ id }, { visibility: "private" });
  await repo(Assets).update({ id: f.body.id }, { visibility: "view" });
  const viewer = await app.addMember("viewer");
  const seen = (await app.request(`/forms/${f.body.id}/responses`, "GET", undefined, viewer)).body.items.find((x: any) => x.id === r1.body.responseId);
  assert.deepEqual(seen.onsite, { id, name: null });
  await repo(Assets).update({ id }, { visibility: "view" });
  // 本体：答卷与线索带来源站内触达
  const { writeResponseObjects } = await import("../server/forms/ontology.ts");
  await writeResponseObjects(ws, r1.body.responseId);
  const resp = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: "form_response" } })).map((o) => JSON.parse(o.value)).find((x: any) => x.response_id === r1.body.responseId);
  // 只存编号（名字跟着那条站内触达的可见范围，不写进本体）
  if (resp) assert.deepEqual([resp.onsite_id, "source_onsite" in resp], [id, false]);
  const lead = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: "lead" } })).map((o) => JSON.parse(o.value)).find((x: any) => x.email === "wang@example.com");
  if (lead) assert.deepEqual([lead.source_onsite_id, JSON.stringify(lead).includes("领取弹窗")], [id, false]);
  assert.ok(resp || lead, "本体里至少有答卷或线索（类型已发布）");
  // 数据页签：表单提交 = Kumi 答卷数（按设备），目标是这份表单 → 达成 = 答卷
  await startedAgo(id, 86_400_000);
  setData(done.engageId, { [today()]: { pc: { views: 80, clicks: 8, closes: 4 }, mobile: { views: 40, clicks: 4, closes: 3 } } });
  await freshCache();
  const r = (await report(id)).body;
  assert.deepEqual([r.totals.submits, r.devices.pc.submits, r.devices.mobile.submits], [2, 1, 1]);
  assert.deepEqual([r.goal.source, r.goal.conversions, r.form.name], ["kumi_form", 2, "领取表单"]);
  assert.equal(r.days.at(-1).submits, 2);
});

// ── 「今天」方案卡 ─────────────────────────────────────────

test("today proposal card never auto-creates：本体信号（主推商品库存低）+ 在档案域名上投放的 Kumi 落地页 → 方案卡（人群 + 页面 + 一句文案 + 依据，数字有出处）；检测只出卡、零草稿零写入；人点「生成草稿」才按服务端存的那张卡建草稿并生成（不发布），卡从「今天」拿掉；查看者看不到这类卡", async () => {
  const prof = await seedProfile("方案档案", []);
  const domainId = await activeDomain("lp.kumi-osr-proposal.com", prof.id);
  const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>CICA</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root"><section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c"><h2 data-pt-type="text" data-pt-id="hero-t">CICA</h2></div></section></body></html>`;
  const pg = await app.request("/landing-pages", "POST", { name: "CICA 修护精华 试用装" });
  assert.equal((await app.request(`/landing-pages/${pg.body.id}/draft`, "PUT", { baseRev: pg.body.draftRev, source: PAGE })).status, 200);
  assert.equal((await app.request(`/landing-pages/${pg.body.id}/publish`, "POST", { domainId, path: "/cica" })).status, 200);
  const { detectOnsiteProposals } = await import("../server/onsite/proposals.ts");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const rt = await loadRuntime(ctx, { ids: [await coreId()] });
  const stock = { kind: "stock" as const, ontologyId: await coreId(), product: "CICA 修护精华", handle: "cica-serum", level: "low" as const, available: 300, variants: 1, outVariants: 0, threshold: 500, record: "本月主推", at: Date.now() };
  const drafts = await repo(OM).count({ where: { workspaceId: ws } });
  const n = backend.calls.length;
  const out: any[] = [stock];
  await detectOnsiteProposals(ctx, rt, today(), { now: Date.now() }, out);
  const card = out.find((x) => x.kind === "onsite");
  assert.ok(card, "出了方案卡");
  assert.deepEqual([card.signal, card.page.id, card.product, card.available, card.form, card.segment], ["stock", pg.body.id, "CICA 修护精华", 300, "popup", null]);
  assert.equal(await repo(OM).count({ where: { workspaceId: ws } }), drafts, "检测不建草稿");
  assert.equal(writesSince(n).length, 0, "检测不写 Ptengine");
  // 句子：数字有出处（「今天」存之前的核对）
  const { verifiedItems } = await import("../server/today/service.ts");
  const items = verifiedItems(out, Date.now());
  const it = items.find((x) => x.kind === "onsite")!;
  assert.ok(it, "数字都有出处");
  const { todayView } = await import("../shared/today.ts");
  const tv = todayView(it, { tr: (s, p) => (s.replace(/^today::/, "").replace(/\{(\w+)\}/g, (_, k) => String((p as any)?.[k] ?? ""))), locale: "zh", now: Date.now() });
  assert.equal(tv.title, "在「CICA 修护精华 试用装」对全部访客弹一句「CICA 修护精华库存不多了」", "不写具体件数");
  assert.doesNotMatch(`${tv.title}${tv.detail}`, /300/);
  assert.deepEqual(tv.actions.map((a: any) => [a.id, "draft" in a, "dismiss" in a]), [["draft", true, false], ["dismiss", false, true]]);
  // 查看者：这一类不出
  const vOut: any[] = [stock];
  await detectOnsiteProposals({ ...ctx, role: "viewer" }, rt, today(), { now: Date.now() }, vOut);
  assert.equal(vOut.length, 1);
  // 存进「今天」，人点「生成草稿」
  await repo(HomeToday).delete({ workspaceId: ws, userId: owner });
  await repo(HomeToday).insert({ workspaceId: ws, userId: owner, prefs: "{}", seenAt: Date.now(), createdAt: Date.now(), fullAt: Date.now(), items: JSON.stringify(items), partial: 0, gaps: null, pulse: null, computedAt: Date.now() } as any);
  const forged = await app.request("/onsite-messages/proposals/draft", "POST", { key: "onsite:stock:landing_page_x:伪造" });
  assert.deepEqual([forged.status, forged.body.code], [404, "onsite_proposal_gone"], "只认服务端存的卡");
  // 同一张卡上的库存卡（「准备暂停」广告）显示着：不出推销方案卡；那张库存卡今天不看了才出
  const { pickToday, emptyTodayPrefs } = await import("../shared/today.ts");
  const stockKey = items.find((x) => x.kind === "stock")!.key;
  assert.equal(pickToday(items, emptyTodayPrefs(), today()).some((x) => x.kind === "onsite"), false, "库存卡在：不一边劝停广告一边推它");
  assert.equal(pickToday(items, { ...emptyTodayPrefs(), dismissed: { [stockKey]: today() } }, today()).some((x) => x.kind === "onsite"), true);
  const m = backend.calls.length;
  // 连点两次（或两个节点）：先条件拿掉卡的那一次才建，只建一条
  const before = await repo(OM).count({ where: { workspaceId: ws } });
  const both = await Promise.all([1, 2].map(() => app.request("/onsite-messages/proposals/draft", "POST", { key: it.key })));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 404], JSON.stringify(both.map((x) => x.text)));
  assert.equal(await repo(OM).count({ where: { workspaceId: ws } }), before + 1, "只建了一条草稿");
  const made = both.find((x) => x.status === 200)!;
  assert.equal(made.body.generated, true);
  const row = await rowOf(made.body.id);
  assert.deepEqual([row.status, row.engageId, JSON.parse(row.pageRefs)], ["draft", null, [pg.body.id]], "只是草稿，不发布");
  assert.match(String(row.brief), /库存不多了/);
  assert.doesNotMatch(String(row.brief), /300/, "草稿的要求里也不写件数");
  assert.equal(JSON.parse(String(row.origin)).handle, "cica-serum", "记下按哪件商品建的");
  assert.equal(writesSince(m).length, 0, "生成草稿不写 Ptengine");
  assert.equal(JSON.parse((await repo(HomeToday).findOneBy({ workspaceId: ws, userId: owner }))!.items).some((x: any) => x.key === it.key), false, "卡从「今天」拿掉");
  // 这页上有草稿了：下一次检测不再提
  const again: any[] = [stock];
  await detectOnsiteProposals(ctx, rt, today(), { now: Date.now() }, again);
  assert.equal(again.length, 1);
  // 按方案卡建的这条投放中，商品卖完了：「今天」提醒停掉（不自动停）；还有货时不提醒
  await repo(OM).update({ id: made.body.id }, { status: "live" });
  const soldOut = { ...stock, level: "out" as const, available: 0 };
  const so: any[] = [soldOut];
  await detectOnsiteProposals(ctx, rt, today(), { now: Date.now() }, so);
  const soCard = so.find((x) => x.kind === "onsite");
  assert.deepEqual([soCard?.signal, soCard?.onsite?.id], ["sold_out", made.body.id]);
  const soItem = verifiedItems(so, Date.now()).find((x) => x.kind === "onsite")!;
  const sv = todayView(soItem, { tr: (s, p) => (s.replace(/^today::/, "").replace(/\{(\w+)\}/g, (_, k) => String((p as any)?.[k] ?? ""))), locale: "zh", now: Date.now() });
  assert.match(sv.title, /^「CICA 修护精华」卖完了，站内触达「.+」还在推它$/);
  assert.match(String((sv.actions[0] as any).prompt), /停掉，先给我确认$/);
  assert.equal((await rowOf(made.body.id)).status, "live", "只提醒，不自动停");
  const lowAgain: any[] = [stock];
  await detectOnsiteProposals(ctx, rt, today(), { now: Date.now() }, lowAgain);
  assert.equal(lowAgain.some((x) => x.signal === "sold_out"), false, "还有货：不提醒");
  const vSo: any[] = [soldOut];
  await detectOnsiteProposals({ ...ctx, role: "viewer" }, rt, today(), { now: Date.now() }, vSo);
  assert.equal(vSo.length, 1, "查看者不出");
  await repo(OM).update({ id: made.body.id }, { status: "draft" });
  // 查看者不能生成
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request("/onsite-messages/proposals/draft", "POST", { key: it.key }, viewer)).status, 404);
  void FormResponses;
});

test("report hidden without asset view：看不到这条的人报告 404；看得到这条、看不到档案的人 state no_access（说明找谁，不给数）；查看者能看数不能记结论、不能 AI 解读", async () => {
  const a = await liveOnsite("越权");
  setData(a.engageId, { [today()]: { pc: { views: 200, clicks: 20, closes: 10 } } });
  await freshCache();
  const viewer = await app.addMember("viewer");
  const r = (await report(a.id, "", viewer)).body;
  assert.equal(r.state, "ready");
  assert.equal(r.canEdit, false);
  assert.equal((await app.request(`/onsite-messages/${a.id}/learnings`, "POST", {}, viewer)).status, 403);
  assert.equal((await app.request(`/onsite-messages/${a.id}/insights`, "POST", {}, viewer)).status, 403);
  // 档案不共享给他：no_access
  await repo(Assets).update({ id: site.id }, { visibility: "private" });
  try {
    const na = (await report(a.id, "", viewer)).body;
    assert.deepEqual([na.state, na.totals], ["no_access", null]);
    assert.match(na.problem.message, /英国站/);
  } finally {
    await repo(Assets).update({ id: site.id }, { visibility: "view" });
  }
  // 这条本身看不到：404
  await repo(Assets).update({ id: a.id }, { visibility: "private" });
  assert.equal((await report(a.id, "", viewer)).status, 404);
  assert.equal((await app.request(`/onsite-messages/stats?ids=${a.id}`, "GET", undefined, viewer)).body.items.length, 0, "资产库专用列也不给");
  await repo(Assets).update({ id: a.id }, { visibility: "view" });
});
