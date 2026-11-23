/**
 * 站内触达的可选 A/B（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 32；设计 §9.12；server/onsite/{abtest,publish,learning,ontology,creative,tools}.ts、
 * server/integrations/ptengine/engage/{onsite,v4,wire}.ts、shared/onsite/ab.ts）：显示 vs 不显示（对照组不显示）与两版创意（版本 B 是创意修订）写进 4.0 记录的正文、
 * 判胜与落地页 A/B 同一个函数与口径（报告读 4.0 A/B 分析）、判出胜者只提醒一次、「保留胜出版本继续投放」= 停测（关 A/B 只留胜者、记录继续投放）、
 * 「不显示」胜出建议停止、结论进本体（小样本不记）、套餐不含 A/B 时给说明。
 * 假 Cloudflare + 假 DNS 文件 + 假 Ptengine 后端（按 backend engagev4 源码语义建模，含 deleteAndUpdateEngageVersions）+ 脚本化模型。
 * 不调用任何真实 Ptengine 接口。后台任务手动推（_tickSchedulerOnce）。sqlite 与 pg 都跑。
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

const tmp = mkdtempSync(join(tmpdir(), "kumi-osab-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "osab-token", accountId: "acc-osab", namespace: "ns-osab", zoneId: "zone-osab", kvNamespace: "kv-osab" };
const TARGET = "domains.kumi-osab.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-osab.dev/",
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
await setupTestDb("onsite-abtest");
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
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "osab-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("osab-agent", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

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

const site = await seedProfile("英国站", ["shop.kumi-osab.com"]);
const FORM_GOAL = { goal_id: randomUUID(), name: "表单提交", event: "kumi_form_submit" };
backend.goals.splice(0, backend.goals.length, FORM_GOAL);

/** 客户站上的一条（追踪代码人工确认装好）+ 写好的创意（标题换成 headline） */
async function siteOnsite(name: string, form: "popup" | "sticky_bar" = "popup", headline = "试用装只剩 300 份", path = "/cica"): Promise<string> {
  const r = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "给回访的人一个试用装", target: { url: `https://shop.kumi-osab.com${path}` }, profileId: site.id, form, name });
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
const A = await import("../server/onsite/abtest.ts");
await O.registerOnsiteDailyJob();
await L.registerOnsiteLearningProvider();
const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { ptenginePack, ONSITE_TYPE } = await import("../server/ontology/packs/ptengine.ts");
const { OntoObjects, OntoRules, Notifications, ModuleRevisions } = await import("../server/db/entities.ts");
const { invalidateLiveCache, clearLiveCache } = await import("../server/ontology/live-cache.ts");
const { judgeAbTest, testDays } = await import("../shared/abtests/winrule.ts");
const { defaultAb } = await import("../shared/onsite/rules.ts");
const { onsiteControlId } = await import("../server/integrations/ptengine/engage/onsite.ts");
const { onsiteCreativeAdapter } = await import("../server/onsite/creative.ts");
const { dayIn } = await import("../server/landing-pages/block-metrics.ts");

// 公共本体：Ptengine 数据包（v7：「站内触达」带 A/B 三个属性）
await ensureCore(ctx, "zh");
await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: site.sid }, locale: "zh", timezone: TZ }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
await publishOntology(ctx, "core");
const coreId = async () => (await getOntology(ctx, "core")).id;
const freshCache = async () => {
  await _resetRateLimitsForTests();
  invalidateLiveCache(ws);
  clearLiveCache();
};
const G = FORM_GOAL.goal_id;
const DAY = 86_400_000;

/** 一条带 Ptengine 目标的草稿（客户站页面），A/B 开成 kind（可改流量 / 判胜） */
async function abDraft(name: string, kind: "holdout" | "creative", o: { traffic?: { control: number; b: number }; goal?: boolean } = {}): Promise<string> {
  const id = await siteOnsite(name, "popup", "试用装只剩 300 份", `/ab-${++seq}`);
  const v = await view(id);
  const ab = { ...defaultAb(kind), ...(o.traffic ? { traffic: o.traffic } : {}) };
  const r = await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules: { ...v.rules, ...(o.goal === false ? {} : { goal: { kind: "ptengine_goal", goalId: G } }), ab } });
  assert.equal(r.status, 200, r.text);
  return id;
}
/** 版本 B：编辑器保存（PUT creative variant b），标题换成 headline */
async function writeVariant(id: string, headline: string): Promise<number> {
  const c = (await app.request(`/onsite-messages/${id}/creative`)).body;
  const base = String(c.variant?.source ?? c.source);
  const src = base.replace(/>[^<>]{1,40}<\/h2>/, `>${headline}</h2>`);
  const s = await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope, variant: "b" });
  assert.equal(s.status, 200, s.text);
  return s.body.rev as number;
}
/** 已经测了 days 天（这一轮 A/B 从那天开始） */
const abAgo = (id: string, days: number) => repo(OnsiteMessages).update({ id }, { abStartedAt: Date.now() - days * DAY });
const abReport = async (id: string) => (await app.request(`/onsite-messages/${id}/ab-report`)).body;
const html = (layout: any) => String(layout?.widgets?.[0]?.widgetNodes?.html ?? "");

// ── 两种 A/B 的写法 ─────────────────────────────────────────

test("show vs hide control group payload：显示 vs 不显示 = 一个放弹窗的版本（显示）+ 对照组（`${记录 id}_control_group`、不放弹窗）；isABTest / enableABTest、trafficMode CUSTOM、流量按百分比、判胜门槛写进记录；没有 Ptengine 目标时卡上阻止；门禁只放 Kumi 的两种结构", async () => {
  // 没有 Ptengine 目标：判胜读不到数 → 卡上阻止（弹窗里的 Kumi 表单进不了 Ptengine）
  const noGoal = await abDraft("没目标的 A/B", "holdout", { goal: false });
  const p0 = (await publishPlan([noGoal])).body;
  assert.ok(p0.blocking.some((b: any) => b.code === "onsite_ab_goal_required"), JSON.stringify(p0.blocking));
  assert.match(p0.blocking.find((b: any) => b.code === "onsite_ab_goal_required").text, /转化目标/);

  const id = await abDraft("显示 vs 不显示", "holdout", { traffic: { control: 20, b: 80 } });
  const n = backend.calls.length;
  await publish([id]);
  const v = await pump(id);
  assert.equal(v.status, "live", JSON.stringify(v.progress));
  const create = callsOf(n, "createEngageV4")[0]!.body.variables.input;
  assert.equal(create.isABTest, true);
  const up = updateInputOf(callsOf(n, "updateEngageV4").at(-1)!);
  assert.equal(up.enableABTest, true);
  assert.equal(up.trafficMode, "CUSTOM");
  assert.deepEqual([up.calculateConfidence, up.calculateDays], [95, 7], "判胜门槛写进记录（Ptengine 自己的报告同一口径）");
  assert.equal(up.versions.length, 2);
  const shown = up.versions.find((x: any) => !x.controlGroup);
  const control = up.versions.find((x: any) => x.controlGroup);
  assert.equal(control.id, `${v.engageId}_control_group`, "对照组 id 照老前端 getControlGroup");
  assert.deepEqual(control.terminals, [], "对照组不放弹窗：访客看不到");
  assert.deepEqual([shown.rate, control.rate], [0.8, 0.2]);
  assert.equal(shown.terminals.length, 2);
  assert.ok(shown.terminals.every((t: any) => html(t.popup[0]).includes("试用装只剩 300 份")));
  const e = engageOf(v.engageId)!;
  assert.deepEqual([e.status, e.enableABTest, e.trafficMode], ["RUNNING", true, "CUSTOM"]);
  assert.equal(e.versions.length, 2, "回读核对通过（两个版本、流量、门槛都对得上）");
  assert.deepEqual(v.ab, { kind: "holdout", startedAt: v.ab.startedAt, wonAt: null, ending: null });
  assert.ok(v.ab.startedAt, "这一轮 A/B 从发布那一刻算");
  // 门禁：站内触达的两种结构之外一律拒（对照组带弹窗、三个版本、流量不合计 1、开着 A/B 却没有判胜门槛）
  const W = await import("../server/integrations/ptengine/engage/wire.ts");
  const { gzipSync } = await import("node:zlib");
  const body = (x: unknown) => ({ gzipBase64Input: gzipSync(Buffer.from(JSON.stringify(x))).toString("base64") });
  assert.equal(W.onsiteMutationProblem(W.V4_UPDATE_MUTATION, body(up)), null);
  assert.equal(W.onsiteMutationProblem(W.V4_UPDATE_MUTATION, body({ ...up, versions: [shown, { ...control, terminals: shown.terminals }] })), "control_terminals");
  assert.equal(W.onsiteMutationProblem(W.V4_UPDATE_MUTATION, body({ ...up, versions: [shown, control, shown] })), "versions");
  assert.equal(W.onsiteMutationProblem(W.V4_UPDATE_MUTATION, body({ ...up, versions: [{ ...shown, rate: 0.9 }, control] })), "rates");
  assert.equal(W.onsiteMutationProblem(W.V4_UPDATE_MUTATION, body({ ...up, calculateConfidence: undefined })), "calculateConfidence");
  assert.equal(W.onsiteMutationProblem(W.V4_UPDATE_MUTATION, body({ ...up, enableABTest: false })), "ab_fields");
  // 关掉 A/B（更新投放）：版本只剩「显示」、对照组经 deleteAndUpdateEngageVersions 删掉（Ptengine 存下有数据的被删版本）
  backend.abData.set(control.id, { views: 30, conversions: 2 });
  const rules = { ...v.rules, ab: { enabled: false } };
  const plan = (await app.request(`/onsite-messages/${id}/update-plan`, "POST", { rules })).body;
  assert.deepEqual(plan.changes.map((c: any) => c.field), ["ab"]);
  assert.match(plan.changes[0].before, /显示 vs 不显示/);
  assert.equal(plan.changes[0].after, "不做 A/B 测试");
  const m = backend.calls.length;
  assert.equal((await app.request(`/onsite-messages/${id}/update`, "POST", { rules, fingerprint: plan.fingerprint })).status, 200);
  const v2 = await pump(id);
  assert.equal(v2.status, "live");
  const del = callsOf(m, "deleteAndUpdateEngageVersions")[0]!.body.variables;
  assert.deepEqual(del.versionIds, [control.id]);
  assert.equal(del.profileId, site.sid);
  const after = updateInputOf(callsOf(m, "deleteAndUpdateEngageVersions")[0]!);
  assert.deepEqual([after.enableABTest, after.versions.length, after.versions[0].id, after.versions[0].rate], [false, 1, shown.id, 1], "原来的「显示」版本留着（id 不变、数据接得上）");
  assert.equal(after.trafficMode, undefined);
  assert.equal(v2.ab, null);
  assert.equal((await rowOf(id)).abStartedAt, null);
  assert.equal(engageOf(v2.engageId)!.status, "RUNNING", "记录照常投放");
  // 删版本并整份重写的门禁：profileId 必须是这个档案的 sid（别的档案的不放行，不发到 Ptengine）
  const lp = await loadProfile(ctx, site.id, "edit");
  const k = backend.calls.length;
  await assert.rejects(callInternalGraphql(ctx, lp, { query: W.DELETE_UPDATE_MUTATION, variables: { ...del, profileId: "other-site-sid" } }, { purpose: "onsite" }), (e: any) => e.code === "ptengine_sid_mismatch");
  assert.equal(backend.calls.length, k);
});

test("two creatives variant revision：两版创意的版本 B 是同一条的创意修订——没有 / 和原版一样时卡上阻止；编辑器与 AI（module_edit variant b）改的是版本 B、同一个修订号与修订历史、可撤回；两个版本都放弹窗、各自两端信封，版本 B 套同一个外框", async () => {
  // 规则不是两版创意：没有版本 B——界面保存与 AI（module_edit variant b）都拒绝
  const plain = await siteOnsite("不做 A/B");
  const pc = (await app.request(`/onsite-messages/${plain}/creative`)).body;
  const off = await app.request(`/onsite-messages/${plain}/creative`, "PUT", { baseRev: pc.rev, source: pc.source, envelope: pc.envelope, variant: "b" });
  assert.equal(off.body.code, "onsite_variant_off", off.text);
  await assert.rejects(onsiteCreativeAdapter.applyChange(ctx, plain, pc.rev, [{ op: "set", id: "x", text: "y" }], "改版本 B", { variant: "b" } as never), (e: any) => e.code === "onsite_variant_off");
  const id = await abDraft("两版创意", "creative");
  let p = (await publishPlan([id])).body;
  assert.ok(p.blocking.some((b: any) => b.code === "onsite_ab_variant_missing"), JSON.stringify(p.blocking));
  // 版本 B 原样复制：一模一样
  const c0 = (await app.request(`/onsite-messages/${id}/creative`)).body;
  assert.equal(c0.variant, null);
  const s0 = await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c0.rev, source: c0.source, envelope: c0.envelope, variant: "b" });
  assert.equal(s0.status, 200, s0.text);
  p = (await publishPlan([id])).body;
  assert.ok(p.blocking.some((b: any) => b.code === "onsite_ab_variant_same"));
  // 编辑器改版本 B：原版不动、修订号加一、记一笔修订（快照是改之前的整份文档）
  const rev = await writeVariant(id, "换季也安心的试用装");
  const c1 = (await app.request(`/onsite-messages/${id}/creative`)).body;
  assert.equal(c1.rev, rev);
  assert.match(c1.source, /试用装只剩 300 份/);
  assert.match(c1.variant.source, /换季也安心的试用装/);
  const revRow = await repo(ModuleRevisions).findOneBy({ assetId: id, rev });
  assert.equal(revRow!.label, "在编辑器里修改版本 B");
  // 版本 B 视图的保存：弹窗设置两版共用，沿用原版的（带来的信封不算）
  const sv = await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c1.rev, source: c1.variant.source, envelope: { ...c1.envelope, mask: !c1.envelope.mask, width: 777 }, variant: "b" });
  assert.equal(sv.status, 200, sv.text);
  assert.deepEqual((await app.request(`/onsite-messages/${id}/creative`)).body.envelope, c1.envelope);
  // AI：module_edit variant b 只改版本 B（同一套 ops）；弹窗设置两版共用，在版本 B 上改拒绝
  const before = await onsiteCreativeAdapter.read(ctx, id, { variant: "b" } as never);
  assert.equal((before.content as any).variant, "b");
  const headId = String(c1.variant.source).match(/<h2[^>]*data-pt-id="([^"]+)"/)![1];
  const ai = await onsiteCreativeAdapter.applyChange(ctx, id, before.rev, [{ op: "set", id: headId, text: "两周见效的试用装" }], "改版本 B 标题", { variant: "b" } as never);
  assert.deepEqual((ai.event as any).variant, "b", "事件带版本：打开着原版的编辑器不会把它套到原版上");
  const c2 = (await app.request(`/onsite-messages/${id}/creative`)).body;
  assert.match(c2.variant.source, /两周见效的试用装/);
  assert.match(c2.source, /试用装只剩 300 份/, "原版不动");
  await assert.rejects(onsiteCreativeAdapter.applyChange(ctx, id, c2.rev, { frame: { mask: false } }, "改遮罩", { variant: "b" } as never), (e: any) => e.code === "onsite_variant_shared");
  // 撤回（整份文档回到改之前：两版一起）
  const snap = await onsiteCreativeAdapter.snapshot(ctx, id, undefined, { variant: "b" } as never);
  await onsiteCreativeAdapter.restore(ctx, id, (await (await import("../server/modules/revisions.ts")).revisionSnapshot(revRow!)), snap.rev);
  const c3 = (await app.request(`/onsite-messages/${id}/creative`)).body;
  assert.match(c3.variant.source, /试用装只剩 300 份/, "撤回到改版本 B 之前");
  await writeVariant(id, "换季也安心的试用装");
  // 发布：两个放弹窗的版本（原版 / 版本 B），各两端，版本 B 的信封是版本 B 的文案、外框同一个
  const n = backend.calls.length;
  await publish([id]);
  const v = await pump(id);
  assert.equal(v.status, "live", JSON.stringify(v.progress));
  const up = updateInputOf(callsOf(n, "updateEngageV4").at(-1)!);
  assert.equal(up.versions.filter((x: any) => !x.controlGroup).length, 2);
  const [va, vb] = up.versions;
  assert.deepEqual([va.rate, vb.rate], [0.5, 0.5]);
  assert.ok(va.terminals.every((t: any) => html(t.popup[0]).includes("试用装只剩 300 份")));
  assert.ok(vb.terminals.every((t: any) => html(t.popup[0]).includes("换季也安心的试用装")));
  assert.equal(JSON.stringify(va.terminals[0].popup[0].widgets[0].widgetSettings), JSON.stringify(vb.terminals[0].popup[0].widgets[0].widgetSettings), "外框（位置、遮罩、尺寸）两版同一个");
  assert.notEqual(va.terminals[0].id, vb.terminals[0].id, "终端 id 按版本派生");
  const ps = JSON.parse((await rowOf(id)).publishedSpec!);
  assert.deepEqual([ps.versionIds.a, ps.versionIds.b], [va.id, vb.id]);
  // 访客读图 / 表单来源：版本 B 里的也算（visitorSources）
  const { visitorSources } = await import("../server/onsite/creative.ts");
  assert.equal(visitorSources({ source: "a", variant: { source: "b" } }).length, 2);
  assert.equal(visitorSources({ source: "a", variant: { source: "b" } }, false).length, 1, "Ptengine 里没在跑两版创意：版本 B 不对访客");
  // 投放中改版本 B：走更新投放（只列「弹窗内容」）
  await writeVariant(id, "换季也安心 · 只剩 300 份");
  const plan = (await app.request(`/onsite-messages/${id}/update-plan`, "POST", {})).body;
  assert.deepEqual(plan.changes.map((c: any) => c.field), ["creative"]);
});

// ── 判胜、提醒（与落地页 A/B 同一套）─────────────────────────────────

test("win rule shared with landing page ab：报告读 4.0 A/B 分析、判胜就是落地页 A/B 的 judgeAbTest（同一份输入出同一个结论）、判胜条件按规则里的 winRule；样本不够时写还差多少；判出胜者只提醒一次（模板规则 onsite_ab_winner，通知打开这条的数据页签）", async () => {
  const id = await abDraft("判胜", "holdout");
  await publish([id]);
  const v = await pump(id);
  const ctl = onsiteControlId(v.engageId);
  const shown = JSON.parse((await rowOf(id)).publishedSpec!).versionIds.a as string;
  // 样本不够：每版要 100 人看到、30 个达成
  backend.abData.set(ctl, { views: 60, conversions: 4 });
  backend.abData.set(shown, { views: 90, conversions: 9 });
  await freshCache();
  let r = await abReport(id);
  assert.equal(r.state, "ready", JSON.stringify(r.problem));
  assert.equal(r.kind, "holdout");
  assert.equal(r.judgement.status, "insufficient");
  assert.deepEqual(r.judgement.versions.map((x: any) => [x.key, x.visitorsShort]), [["control", 40], ["b", 10]]);
  const calls = backend.calls.filter((c) => /getMultiVersionDetailReport\s*\(/.test(String(c.body?.query ?? "")));
  assert.deepEqual([calls.at(-1)!.body.variables.where.multiBaseGoal, calls.at(-1)!.body.variables.where.goalID], ["engageGoal", G], "按记录上绑的目标读 A/B 分析");
  // 够了、天数够、胜率 97%：与落地页 A/B 同一个判胜函数，同一份输入出同一个结论
  backend.abData.set(ctl, { views: 1500, conversions: 110 });
  backend.abData.set(shown, { views: 1500, conversions: 170 });
  backend.abProbBy.set(shown, 0.97);
  backend.abProbBy.set(ctl, 0.03);
  await abAgo(id, 8);
  await freshCache();
  r = await abReport(id);
  const same = judgeAbTest({ rows: [{ key: "control", versionId: ctl, visitors: 1500, conversions: 110, winRate: 0.03 }, { key: "b", versionId: shown, visitors: 1500, conversions: 170, winRate: 0.97 }], rule: defaultAb("holdout").winRule, days: testDays(r.range.start, r.range.end) });
  assert.deepEqual(r.judgement, same);
  assert.equal(r.judgement.winner, "b");
  assert.ok(r.canEnd);
  assert.match(r.openInPtengine, /\/experience\/.+\/abTest$/);
  // 判胜条件按规则（改成 99% 门槛 → 还在等胜率）：同一个 winRule schema
  const live = await view(id);
  const tighter = { ...live.rules, ab: { ...live.rules.ab, winRule: { ...live.rules.ab.winRule, minWinRate: 99 } } };
  const plan = (await app.request(`/onsite-messages/${id}/update-plan`, "POST", { rules: tighter })).body;
  assert.equal(plan.changes[0].field, "ab");
  assert.match(plan.changes[0].after, /胜率 ≥ 99%/);
  // 提醒：同步时第一次判出胜者条件写 abWonAt → 本体「A/B 判出胜者时间」→ 模板规则提醒一次
  const tpl = JSON.stringify(R.RULE_TEMPLATES.onsite_ab_winner.when);
  assert.equal((await repo(OntoRules).find({ where: { workspaceId: ws } })).filter((x) => x.when === tpl).length, 1, "开始投放时建了模板规则");
  await freshCache();
  const job = () => sched.getJob(ws, O.ONSITE_DAILY_JOB, id);
  await O.runOnsiteDaily(ws, id, (await job())!.payload);
  const wonAt = (await rowOf(id)).abWonAt;
  assert.ok(wonAt);
  const obj = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: ONSITE_TYPE } })).map((o) => JSON.parse(o.value)).find((x) => x.onsite_id === id);
  assert.equal(obj.ab_kind, "holdout");
  assert.match(obj.ab_result, /「显示」胜出/);
  assert.ok(obj.ab_winner_found_at);
  await R.checkDueRules(ctx, await coreId(), Date.now() + DAY);
  // 胜率掉下去再回来：判出胜者时间不变、不再提醒
  backend.abProbBy.set(shown, 0.8);
  await freshCache();
  await O.runOnsiteDaily(ws, id, (await job())!.payload);
  backend.abProbBy.set(shown, 0.97);
  await freshCache();
  await O.runOnsiteDaily(ws, id, (await job())!.payload);
  assert.equal((await rowOf(id)).abWonAt, wonAt, "只记第一次");
  await R.checkDueRules(ctx, await coreId(), Date.now() + 2 * DAY);
  const rule = (await repo(OntoRules).find({ where: { workspaceId: ws } })).find((x) => x.when === tpl)!;
  const notes = (await repo(Notifications).find({ where: { workspaceId: ws, kind: "ontology_rule" } })).map((x) => JSON.parse(x.data)).filter((d) => d.ruleId === rule.id);
  assert.equal(notes.length, 1, "只提醒一次");
  assert.deepEqual(notes[0].items.map((x: any) => x.asset), [{ kind: "onsite_message", id, intent: "data" }]);
});

// ── 收尾 ─────────────────────────────────────────

test("keep winner continues delivery via stop-test：「保留胜出版本继续投放」= 停测——确认卡（Agent Solo 也停在卡上）写明只留哪一版、版本 B 成为创意、判胜与结论；确认后 Ptengine 关掉 A/B 只留胜者（deleteAndUpdateEngageVersions，id 不变）、记录照常投放；创意换成版本 B（一笔可撤回修订）；结论进本体（find_context 查得到）；样本不够时不记", async () => {
  const id = await abDraft("保留版本 B", "creative");
  await writeVariant(id, "换季也安心的试用装");
  await publish([id]);
  const v = await pump(id);
  const ps = JSON.parse((await rowOf(id)).publishedSpec!);
  const [va, vb] = [ps.versionIds.a as string, ps.versionIds.b as string];
  backend.abData.set(va, { views: 1800, conversions: 110 });
  backend.abData.set(vb, { views: 1780, conversions: 190 });
  backend.abProbBy.set(vb, 0.98);
  backend.abProbBy.set(va, 0.02);
  backend.onsiteData.set(v.engageId, { [dayIn(Date.now(), TZ)]: { pc: { views: 3580, clicks: 420, closes: 600, goals: { [G]: 300 } } } });
  await abAgo(id, 9);
  await freshCache();
  // Agent：Solo + 免确认名单也停在卡上
  const kumi = await kumiAgentId(ctx);
  await app.request(`/agents/${kumi}/auto-approve`, "POST", { tool: "onsite_ab_end" });
  script = calls([{ name: "onsite_ab_end", args: { id, keep: "b" } }]);
  const { runId, card } = await withSolo(async () => {
    const runId = await startRun(id, "版本 B 赢了，留下它", { approvalMode: "solo" });
    return { runId, card: await approve(runId, "onsite_ab_end") };
  });
  const d = card.act.preview.data;
  assert.equal(d.action, "end_ab");
  assert.deepEqual([d.ab.kind, d.ab.keep, d.ab.keepLabel, d.ab.learning], ["creative", "b", "版本 B", true]);
  assert.deepEqual(d.changes.map((c: any) => c.field), ["ab", "creative"]);
  assert.equal(d.changes[0].after, "结束 A/B 测试，只留「版本 B」继续投放");
  assert.equal(d.changes[1].after, "换季也安心的试用装");
  assert.match(d.facts[0], /「版本 B」胜出：胜率 98%/);
  assert.ok(d.facts.some((f: string) => /结论写进本体：「.*A\/B 测试（两版创意）：「版本 B」胜出/.test(f)), JSON.stringify(d.facts));
  assert.equal((await rowOf(id)).status, "live", "没确认不动");
  const n = backend.calls.length;
  assert.equal((await app.request(`/actions/${card.act.id}/decision`, "POST", { approved: true })).status, 200);
  for (let i = 0; i < 500 && !(await rowOf(id)).stage && (await rowOf(id)).status === "live"; i++) await new Promise((res) => setTimeout(res, 20));
  const done = app.waitRun(runId);
  const v2 = await pump(id);
  await done;
  assert.equal(v2.status, "live", JSON.stringify(v2.progress));
  // Ptengine：关掉 A/B、只留版本 B（id 不变、rate 1）、没胜出的版本经 deleteAndUpdateEngageVersions 删掉并存下配置；记录照常投放
  const del = callsOf(n, "deleteAndUpdateEngageVersions");
  assert.equal(del.length, 1);
  assert.deepEqual(del[0]!.body.variables.versionIds, [va]);
  const body = updateInputOf(del[0]!);
  assert.deepEqual([body.enableABTest, body.versions.length, body.versions[0].id, body.versions[0].rate], [false, 1, vb, 1]);
  assert.ok(body.versions[0].terminals.every((t: any) => html(t.popup[0]).includes("换季也安心的试用装")));
  assert.ok(backend.deletedVersions.some((x) => x.id === va), "被删的版本存下了（报告里还看得到）");
  assert.equal(callsOf(n, "pauseEngageV4").length, 0, "不是停止：记录继续投放");
  const e = engageOf(v2.engageId)!;
  assert.deepEqual([e.status, e.enableABTest, e.versions.length], ["RUNNING", false, 1]);
  // Kumi：规则里的 A/B 关了、创意换成版本 B（一笔修订）、这一轮清空
  assert.equal(v2.rules.ab.enabled, false);
  assert.equal(v2.ab, null);
  const c = (await app.request(`/onsite-messages/${id}/creative`)).body;
  assert.match(c.source, /换季也安心的试用装/);
  assert.equal(c.variant, null);
  assert.equal(v2.publishedRev, c.rev, "生效的修订号跟上（不显示「有没投出去的改动」）");
  const promo = await repo(ModuleRevisions).findOneBy({ assetId: id, rev: c.rev });
  assert.equal(promo!.origin, "onsite_ab_end");
  const row = await rowOf(id);
  assert.deepEqual([row.abStartedAt, row.abWonAt, row.abEnd], [null, null, null]);
  assert.equal(JSON.parse(row.publishedSpec!).versionIds.a, vb, "留下的版本 B 成了原版");
  // 结论进本体：那一刻冻结的判胜（谁胜出、留下哪一版），find_context 查得到
  const learn = L.learningsOf(row);
  assert.equal(learn.length, 1);
  assert.deepEqual([learn[0]!.trigger, learn[0]!.ab?.winner, learn[0]!.ab?.kept], ["ab_end", "b", "b"]);
  assert.match(learn[0]!.sentence, /A\/B 测试（两版创意）：「版本 B」胜出.*留下「版本 B」继续投放/);
  const { findContext } = await import("../server/ontology/context/retrieve.ts");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const got = await findContext(ctx, await loadRuntime(ctx, { ids: [await coreId()] }), { objects: ["shop.kumi-osab.com"], types: [L.ONSITE_LEARNING_TYPE] });
  const hit = got.entries.find((x) => x.id === `onsite:${id}:${learn[0]!.id}`);
  assert.ok(hit, "按页面查得到");
  assert.match(String((hit!.fields as any)["A/B 测试"]), /「版本 B」胜出/);
  // 之后再开一轮两版创意：版本 B 是新的 id（不和这一轮混数）
  // 小样本不记：两版各不到 100 人时卡上写不记、确认后也不记
  const small = await abDraft("样本少", "creative");
  await writeVariant(small, "换季也安心的试用装");
  await publish([small]);
  const vs = await pump(small);
  const sps = JSON.parse((await rowOf(small)).publishedSpec!);
  backend.abData.set(sps.versionIds.a, { views: 40, conversions: 3 });
  backend.abData.set(sps.versionIds.b, { views: 45, conversions: 5 });
  backend.onsiteData.set(vs.engageId, { [dayIn(Date.now(), TZ)]: { pc: { views: 85, clicks: 9, closes: 20 } } });
  await freshCache();
  const sp = (await app.request(`/onsite-messages/${small}/ab-end-plan?keep=control`)).body;
  assert.equal(sp.ab.learning, false);
  assert.ok(sp.facts.some((f: string) => /样本还不够.*不记结论/.test(f)));
  assert.ok(sp.warnings.some((w: string) => /还没判出胜者/.test(w)));
  assert.equal((await app.request(`/onsite-messages/${small}/ab-end`, "POST", { keep: "control", fingerprint: sp.fingerprint })).status, 200);
  const vs2 = await pump(small);
  assert.equal(vs2.status, "live");
  assert.equal(L.learningsOf(await rowOf(small)).length, 0, "小样本不记结论");
  const sc = (await app.request(`/onsite-messages/${small}/creative`)).body;
  assert.match(sc.source, /试用装只剩 300 份/, "留下原版：创意不变");
  // 指纹：卡变了（判胜那一刻之后又改了版本 B）不做
  const again = await abDraft("卡变了", "creative");
  await writeVariant(again, "换季也安心的试用装");
  await publish([again]);
  await pump(again);
  const ap = (await app.request(`/onsite-messages/${again}/ab-end-plan?keep=b`)).body;
  await writeVariant(again, "又改了一版");
  const bad = await app.request(`/onsite-messages/${again}/ab-end`, "POST", { keep: "b", fingerprint: ap.fingerprint });
  assert.equal(bad.body.code, "onsite_blocked");
  // 投放中又改了版本 B（还没投出去）：结束写进去的就不是访客在看、在比的那两版——卡上阻止，先更新投放或放弃改动
  assert.ok(bad.body.details.blocking.some((b: any) => b.code === "onsite_ab_end_pending"), JSON.stringify(bad.body.details));
  const pend = (await app.request(`/onsite-messages/${again}/ab-end-plan?keep=b`)).body;
  assert.ok(pend.blocking.some((b: any) => b.code === "onsite_ab_end_pending" && /先更新投放或放弃没投出去的改动/.test(b.text)), JSON.stringify(pend.blocking));
  assert.equal((await rowOf(again)).status, "live", "没动");
  // 先更新投放（改动投出去）后就能结束
  const upd = (await app.request(`/onsite-messages/${again}/update-plan`, "POST", {})).body;
  assert.equal((await app.request(`/onsite-messages/${again}/update`, "POST", { fingerprint: upd.fingerprint })).status, 200);
  assert.equal((await pump(again)).status, "live");
  assert.ok(!(await app.request(`/onsite-messages/${again}/ab-end-plan?keep=b`)).body.blocking.some((b: any) => b.code === "onsite_ab_end_pending"));
  // 在 Ptengine 里被改过（drift）：同样阻止
  await repo(OnsiteMessages).update({ id: again }, { drift: JSON.stringify({ fields: ["audience"], at: Date.now() }) });
  const dr = (await app.request(`/onsite-messages/${again}/ab-end-plan?keep=b`)).body;
  assert.ok(dr.blocking.some((b: any) => b.code === "onsite_ab_end_pending"), JSON.stringify(dr.blocking));
  await repo(OnsiteMessages).update({ id: again }, { drift: null });
});

test("hide wins suggests stop：显示 vs 不显示里「不显示」胜出 = 这条没有帮上忙——留下「不显示」被拒（对照组不能留下）、Agent 的 onsite_report 建议停止而不是留下；停止时（勾了记结论）结论写明「不显示反而更好」", async () => {
  const id = await abDraft("不显示胜出", "holdout");
  await publish([id]);
  const v = await pump(id);
  const ctl = onsiteControlId(v.engageId);
  const shown = JSON.parse((await rowOf(id)).publishedSpec!).versionIds.a as string;
  backend.abData.set(ctl, { views: 1900, conversions: 240 });
  backend.abData.set(shown, { views: 1910, conversions: 130 });
  backend.abProbBy.set(ctl, 0.99);
  backend.abProbBy.set(shown, 0.01);
  backend.onsiteData.set(v.engageId, { [dayIn(Date.now(), TZ)]: { pc: { views: 1910, clicks: 120, closes: 900, goals: { [G]: 130 } } } });
  await abAgo(id, 10);
  await freshCache();
  const r = await abReport(id);
  assert.equal(r.judgement.winner, "control");
  // 留下「不显示」：卡上阻止（引导停止）
  const kp = (await app.request(`/onsite-messages/${id}/ab-end-plan?keep=control`)).body;
  assert.ok(kp.blocking.some((b: any) => b.code === "onsite_ab_keep_control"), JSON.stringify(kp.blocking));
  assert.match(kp.blocking.find((b: any) => b.code === "onsite_ab_keep_control").text, /停止这条站内触达/);
  assert.equal((await app.request(`/onsite-messages/${id}/ab-end`, "POST", { keep: "control", fingerprint: kp.fingerprint })).status, 409);
  // Agent：onsite_report 的 abTest 说「不显示」胜出、建议 onsite_stop
  const results: string[] = [];
  script = calls([{ name: "onsite_report", args: { id } }], results);
  const runId = await startRun(id, "A/B 结果怎么样");
  await app.waitRun(runId);
  const raw = results.find((x) => x.includes("\"abTest\"") && x.includes("\"winner\""))!;
  assert.ok(raw, JSON.stringify(results).slice(0, 2000));
  const out = JSON.parse(raw.slice(raw.indexOf("{")));
  assert.equal(out.abTest.winner, "control");
  assert.equal(out.abTest.names.control, "不显示", "版本叫法按用户界面语言，与数据页签同一个词");
  assert.match(out.abTest.next, /onsite_stop/);
  assert.doesNotMatch(out.abTest.next, /onsite_ab_end/);
  // 停止并记结论：结论带上 A/B（不显示反而更好）
  const sp = (await app.request(`/onsite-messages/${id}/stop-plan?conclusion=1`)).body;
  const st = await app.request(`/onsite-messages/${id}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true });
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.learning, "recorded");
  const done = await pump(id);
  assert.equal(done.status, "stopped");
  const learn = L.learningsOf(await rowOf(id));
  assert.equal(learn[0]!.ab?.winner, "control");
  assert.match(learn[0]!.sentence, /不显示反而更好.*没有帮上忙/);
});

test("package without ab explains：档案套餐不含 A/B（useCampaignAbTest）时前提检查写明并给「到 Ptengine 升级」「不做 A/B 测试」，发布卡阻止；关掉 A/B 就能发布", async () => {
  const id = await abDraft("套餐不含", "holdout");
  backend.packages.set(site.sid, { useCampaignAbTest: false });
  try {
    const pr = (await app.request(`/onsite-messages/${id}/prereq/recheck`, "POST", {})).body;
    assert.equal(pr.code, "onsite_plan_excludes_ab");
    assert.deepEqual(pr.actions.map((a: any) => a.kind), ["upgrade_plan", "turn_off_ab", "recheck_plan"]);
    assert.equal(pr.plan.abTest, false);
    const p = (await publishPlan([id])).body;
    const b = p.blocking.find((x: any) => x.code === "onsite_plan_excludes_ab");
    assert.ok(b, JSON.stringify(p.blocking));
    assert.match(b.text, /不含 A\/B 测试/);
    // 「不做 A/B 测试」= 规则里关掉：之后能发布
    const v = await view(id);
    assert.equal((await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules: { ...v.rules, ab: { enabled: false } } })).status, 200);
    await freshCache();
    const p2 = (await publishPlan([id])).body;
    assert.deepEqual(p2.blocking, []);
  } finally {
    backend.packages.delete(site.sid);
    await freshCache();
  }
});
