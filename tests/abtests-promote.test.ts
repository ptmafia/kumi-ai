/**
 * A/B 测试收尾（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 24；server/abtests/{promote,learning}.ts、shared/abtests/promote.ts）：
 * 推全 = 写回修订并单版重新发布（带一次性去重样式）→ 过渡（stopOtherVersionTraffic，5.0 不支持时跳过，CP-9）→ 回读线上 HTML + 等生效（CP-11）→ pauseEngageV4 → 结论写进本体；
 * 每一步崩溃后从记下的那一步接着做（只做一次）；推全卡 Solo 也不自动确认；保留原版并结束；撤回推全（测试不重新开始）；结束后单版编译；
 * 结论在新的企划会话 / 落地页会话 / Agent 里按页面、商品检索得到；删除要先停止、连同 Ptengine 记录与结论。
 * 双实例的「两个节点同时推全只做一次、崩溃后另一节点接手」在 tests/abtests-promote-cluster.test.ts（只在 pg 上跑）。
 * 假 Cloudflare + 本进程的分发 Worker（回读线上 HTML 走真实的客户域名路由）+ 假 DNS 文件 + 假 Ptengine 后端 + 脚本化模型；不调用任何真实 Ptengine 接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ABTEST_V4;
process.env.PTENGINE_ABTEST_WRITE = "on";
process.env.ABTEST_PROMOTE_SETTLE_MS = "0";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const tmp = mkdtempSync(join(tmpdir(), "kumi-abpro-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "apr-token", accountId: "acc-apr", namespace: "ns-apr", zoneId: "zone-apr", kvNamespace: "kv-apr" };
const TARGET = "domains.kumi-apr.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-apr.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

/** 假 Cloudflare 上传脚本时的钩子（测并发窗口：部署进行到一半时测试转入发布） */
let onDeploy: ((script: string) => Promise<void>) | null = null;
const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("./helpers/db.ts");
const { startApp, startScriptedModel } = await import("./helpers/scripted-model.ts");
type ScriptInput = import("./helpers/scripted-model.ts").ScriptInput;
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto", onChange: async (s: string) => onDeploy?.(s) });
process.env.CF_API_BASE = fake.base;
const { startFakeEdge } = await import("./helpers/fake-edge.ts");
const edge = await startFakeEdge(fake, "apr-secret");
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("abtests-promote");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await edge.close();
  await fake.close();
  await backend.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, AbTests, LandingPages, Audit, ScheduledJobs } = await import("../server/db/entities.ts");
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
const DS = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob, trackingFor } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const AB = await import("../server/abtests/service.ts");
const P = await import("../server/abtests/publish.ts");
const E = await import("../server/integrations/ptengine/engage/index.ts");
const sched = await import("../server/engine/scheduler.ts");
const blobs = await import("../server/blobs/store.ts");
const { kumiAgentId } = await import("../server/engine/kumi.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await P.registerAbTestPublishJob();
const PR = await import("../server/abtests/promote.ts");
await PR.registerAbTestPromoteJob();
await (await import("../server/abtests/remote-delete.ts")).registerRemoteDeleteJob();
await (await import("../server/abtests/learning.ts")).registerAbLearningProvider();
// 回读线上 HTML：走本进程的分发 Worker（客户域名 → KV 路由 → 页面脚本），与线上同一条路
PR._setLiveFetchForTests(async (url) => (await edge.request(url)).text());
const O = await import("../server/abtests/ontology.ts");
await O.registerAbTestDailyJob();
const B = await import("../server/landing-pages/blocks.ts");
await B.registerBlockConfigJob();
const M = await import("../server/landing-pages/block-measure.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "apr-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("apr-agent", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

beforeEach(async () => {
  await _resetRateLimitsForTests();
  backend.engageFail = null;
  backend.engageDelay = null;
  backend.engageMangle = null;
  backend.engageFailAfter = null;
  backend.abProb = 0.8;
  onDeploy = null;
  fake.failNext(0, 500);
});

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
let seq = 0;
const v5Sids: string[] = [];
async function seedProfile(name: string, v: "v5" | "v4"): Promise<{ id: string; sid: string }> {
  const sid = `ap${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t, v5Status: v === "v5" ? "enabled" : "not_enabled", v5CheckedAt: t,
  } as any);
  if (v === "v5") {
    v5Sids.push(sid);
    process.env.PTENGINE_V5_PUBLISH_SIDS = v5Sids.join(",");
  }
  return { id: a.id, sid };
}

/** 页面：首屏、痛点、行动（按钮带埋点 cta_signup，A/B 测试目标可以绑它） */
const PAGE = (title: string, hero = "首屏标题", pain = "痛点") =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="hero-t">${hero}</h2></div></section>` +
  `<section data-pt-id="pain" data-pt-name="痛点"><div data-pt-type="container" data-pt-id="pain-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="pain-t">${pain}</h2></div></section>` +
  `<section data-pt-id="cta" data-pt-name="行动"><div data-pt-type="container" data-pt-id="cta-c" class="min-h-[120px]"><a data-pt-type="button" data-pt-id="cta-btn" data-pt-name="立即领取" data-pt-track="cta_signup" href="#order" class="rounded px-4 py-2">立即领取</a></div></section>` +
  `</body></html>`;

/** 档案里由事件 cta_signup 触发的转化目标（CP-8：页面目标按 ptengine.track 事件对上它） */
const CTA_GOAL = { goal_id: randomUUID(), name: "领取点击", event: "cta_signup" };
const OTHER_GOAL = { goal_id: randomUUID(), name: "下单完成", event: "checkout_completed" };
backend.goals.splice(0, backend.goals.length, CTA_GOAL, OTHER_GOAL);

type Ready = { pageId: string; testId: string; prof: { id: string; sid: string }; url: string; before: string };
const site = (pageId: string) => fake.fetchApp(pageScriptName(pageId), "/index.html")!.body;
const bodyOf = (html: string) => html.slice(html.indexOf("<body"), html.indexOf("</body>"));

/** 两个档案（5.0 名单内 / 4.0）各一个已覆盖的域名，页面按路径分开（每个工作空间最多 20 个域名） */
const sites = new Map<string, { prof: { id: string; sid: string }; domainId: string }>();
async function siteFor(key: string, v: "v5" | "v4") {
  const k = `${key}:${v}`;
  if (!sites.has(k)) {
    const prof = await seedProfile(`${key}-${v} 档案`, v);
    sites.set(k, { prof, domainId: await activeDomain(`lp.${key}-${v}.com`, prof.id) });
  }
  return sites.get(k)!;
}

/** 能发布的测试：档案 + 已覆盖的域名 + 发布在域名上的页面 + 版本 B 改了首屏与痛点 + 目标 = 点「立即领取」。o.site：用单独的档案与域名（会改档案状态的用例） */
async function readyTest(name: string, v: "v5" | "v4", o: { goal?: unknown; site?: string; addBlock?: boolean } = {}): Promise<Ready> {
  const { prof, domainId: d } = await siteFor(o.site ?? "abp", v);
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const pageId = r.body.id as string;
  assert.equal((await app.request(`/landing-pages/${pageId}/draft`, "PUT", { baseRev: r.body.draftRev, source: PAGE(name) })).status, 200);
  const pub = await app.request(`/landing-pages/${pageId}/publish`, "POST", { domainId: d, path: `/${name.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}` });
  assert.equal(pub.status, 200, pub.text);
  const t = await app.request(`/landing-pages/${pageId}/ab-tests`, "POST", {});
  assert.equal(t.status, 200, t.text);
  assert.equal(t.body.engageVersion, v);
  const vs = await app.request(`/ab-tests/${t.body.id}/variant`);
  let src = (vs.body.source as string).replace(">首屏标题<", ">敏感肌也安心<").replace(">痛点<", ">三天见效<");
  // 版本 B 在「痛点」后面加一块「用户口碑」（推全过渡窗口里 SDK 的插入改动会让它出现两次：去重样式隐藏第二个）
  if (o.addBlock) {
    const at = src.search(/<section\b[^>]*data-pt-id="cta"/);
    src = src.slice(0, at) + `<section data-pt-id="voice" data-pt-name="用户口碑"><div data-pt-type="container" data-pt-id="voice-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="voice-t">92% 的人说泛红少了</h2></div></section>` + src.slice(at);
  }
  assert.equal((await app.request(`/ab-tests/${t.body.id}/variant`, "PUT", { baseRev: vs.body.rev, source: src })).status, 200);
  const g = await app.request(`/ab-tests/${t.body.id}`, "PATCH", { settings: { goal: o.goal ?? { kind: "cta_click", ptId: "cta-btn" }, hypothesis: "具体的承诺更能打动敏感肌用户" } });
  assert.equal(g.status, 200, g.text);
  return { pageId, testId: t.body.id, prof, url: pub.body.url, before: site(pageId) };
}

const plan = async (id: string, as?: { cookie: string }) => app.request(`/ab-tests/${id}/publish-plan`, "GET", undefined, as);
async function publish(id: string): Promise<any> {
  const p = await plan(id);
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.blocking, [], JSON.stringify(p.body.blocking));
  const r = await app.request(`/ab-tests/${id}/publish`, "POST", { fingerprint: p.body.fingerprint });
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const rowOf = async (id: string) => (await repo(AbTests).findOneBy({ id }))!;
/** 推后台任务直到这个测试停下（测试中 / 停在某一步 / 放弃发布做完）；Ptengine 还在建时把时钟往后拨 */
async function pump(id: string): Promise<any> {
  for (let i = 0; i < 80; i++) {
    await sched._tickSchedulerOnce(Date.now() + 6_000);
    const r = await rowOf(id);
    const job = await P.publishJobOf(ws, id);
    if (!job && (r.status !== "publishing" || r.error)) return (await app.request(`/ab-tests/${id}`)).body;
    if (r.error && !job) return (await app.request(`/ab-tests/${id}`)).body;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("发布任务没有停下来");
}
/** 这个页面在 Ptengine 里的记录（没删的） */
const engagesOf = (url: string) => [...backend.engages.values()].filter((e) => e.baseURL === url.split("?")[0] && !e.deletedAt);
const creates = (n: number) => backend.calls.slice(n).filter((c) => /createEngageV4\s*\(/.test(String(c.body?.query ?? "")) || (c.method === "POST" && c.path === "/api/v1/experience/assemble_experience")).length;
const publishes = (n: number) => backend.calls.slice(n).filter((c) => /publishEngageV4\s*\(/.test(String(c.body?.query ?? ""))).length;
const variantOf = (e: any) => e.versions.find((x: any) => !x.controlGroup);

// ── Task 23：进行中 ─────────────────────────────────────────

async function withSolo<T>(fn: () => Promise<T>): Promise<T> {
  const set = (approval: string) => app.request("/settings/assistant", "PUT", { permissions: { approval } });
  assert.equal((await set("solo")).status, 200);
  try {
    return await fn();
  } finally {
    assert.equal((await set("ask")).status, 200);
  }
}
async function startRun(pageId: string, input: string, o: { approvalMode?: "solo" } = {}) {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "landing_page", target: { id: pageId, name: "页" }, active: true, startedAt: Date.now(), skillGiven: true }) });
  if (o.approvalMode) await updateRows("sessions", { id: sid }, { approvalMode: o.approvalMode });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
/** 先加载技能（A/B 测试工具跟着 landing-page-analysis 按需激活），再依次调这些工具；工具结果记进 results */
function calls(steps: { name: string; args: unknown }[], results: string[] = [], seen: string[][] = []) {
  return (i: ScriptInput) => {
    seen.push(i.tools);
    const all = [{ name: "load_skill", args: { name: "landing-page-analysis" } }, ...steps];
    if (i.toolResults.length) results.push(i.toolResults.at(-1)!.content);
    const s = all[i.toolResults.length];
    return s ? { calls: [{ id: `c_${s.name}_${i.toolResults.length}_${Math.random().toString(36).slice(2, 6)}`, name: s.name, args: s.args }] } : { text: "好了" };
  };
}


const W = await import("../shared/abtests/winrule.ts");
const RM = await import("../src/features/abtests/reportModel.ts");
const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { ptenginePack, AB_TEST_TYPE, AB_VARIANT_TYPE, AB_DAILY_TYPE, AB_PAGE_LINK } = await import("../server/ontology/packs/ptengine.ts");
const R = await import("../server/ontology/rules.ts");
const { OntoObjects, OntoRules, Notifications } = await import("../server/db/entities.ts");
const { dayIn } = await import("../server/landing-pages/block-metrics.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");

// 公共本体：Ptengine 数据包（v4，带「A/B 测试」「测试版本」「测试日成绩」）
await ensureCore(ctx, "zh");
{
  const prof0 = await siteFor("abr", "v4");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: prof0.prof.sid }, locale: "zh", timezone: TZ }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publishOntology(ctx, "core");
}
const coreId = async () => (await getOntology(ctx, "core")).id;
const today = () => dayIn(Date.now(), TZ);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 发布到测试中（v4 / v5），返回测试与 Ptengine 里两个版本的编号 */
async function runningTest(name: string, v: "v5" | "v4", o: { site?: string; addBlock?: boolean } = {}) {
  const r = await readyTest(name, v, o);
  await publish(r.testId);
  const done = await pump(r.testId);
  assert.equal(done.status, "running", JSON.stringify(done.publish));
  const e = backend.engages.get(done.engageId)!;
  return { ...r, engageId: done.engageId as string, control: e.versions.find((x: any) => x.controlGroup)!.id as string, b: variantOf(e).id as string };
}
/** 测试从 n 天前开始（报告日期从那天起，按档案时区） */
const startedDaysAgo = (id: string, n: number) => repo(AbTests).update({ id }, { publishedAt: Date.now() - n * 86_400_000 });
const report = async (id: string, as?: { cookie: string }, q = "") => app.request(`/ab-tests/${id}/report${q}`, "GET", undefined, as);
const objectsOf = async (type: string, testId: string) =>
  (await repo(OntoObjects).find({ where: { workspaceId: ws, type } })).map((o) => ({ ...JSON.parse(o.value), _deleted: o.deletedAt })).filter((v: any) => v.test_id === testId && !v._deleted);
const reportCalls = (n: number) => backend.calls.slice(n).filter((c) => c.body?.scenario === "experience_abtest_report" || /getMultiVersionDetailReport\s*\(/.test(String(c.body?.query ?? "")));
const freshCache = async () => {
  await _resetRateLimitsForTests();
  invalidateLiveCache(ws);
  (await import("../server/ontology/live-cache.ts")).clearLiveCache();
};


// ── Task 24：收尾 ─────────────────────────────────────────

const { AbTests: _AbTests, LandingPageVersions, ModuleRevisions, Assets } = await import("../server/db/entities.ts");
const LS = await import("../server/landing-pages/service.ts");
const { COMPONENT_RESCAN } = await import("../server/abtests/union.ts");
const { findContext } = await import("../server/ontology/context/retrieve.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const runtime = async () => loadRuntime(ctx as any, { ids: [await coreId()], actions: [] });
const { JSDOM } = await import("jsdom");

/** 判出胜者的数（第 9 天，每版 2000 人；b：版本 B 达成 260 胜率 97%；control：原版达成 260、版本 B 200） */
async function winner(t: { testId: string; control: string; b: string }, who: "b" | "control") {
  await startedDaysAgo(t.testId, 8);
  backend.abData.set(t.control, { views: 2000, conversions: who === "b" ? 200 : 260 });
  backend.abData.set(t.b, { views: 2000, conversions: who === "b" ? 260 : 200 });
  backend.abProb = who === "b" ? 0.97 : 0.03;
  await freshCache();
}
/** 推收尾任务直到停下（结束 / 停在某一步 / 在等新页面生效） */
async function pumpEnd(id: string, o: { untilStage?: string } = {}): Promise<any> {
  for (let i = 0; i < 120; i++) {
    await sched._tickSchedulerOnce(Date.now() + 20_000);
    const r = await rowOf(id);
    if (o.untilStage && r.stage === o.untilStage && !r.error) return (await app.request(`/ab-tests/${id}`)).body;
    const job = await PR.promoteJobOf(ws, id);
    if (!job || r.error) return (await app.request(`/ab-tests/${id}`)).body;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("收尾任务没有停下来");
}
const field = (c: any) => /\b(createEngageV4|updateEngageV4|publishEngageV4|pauseEngageV4|stopOtherVersionTraffic|deleteEngageV4)\s*\(/.exec(String(c.body?.query ?? ""))?.[1];
const writesSince = (n: number) => backend.calls.slice(n).map(field).filter(Boolean) as string[];
const pageRow = async (id: string) => (await repo(LandingPages).findOneBy({ id }))!;
const draftOf = async (id: string) => (await LS.withDraft(await pageRow(id))).draft;
const versionSrc = async (pageId: string, version: number) => LS.versionSource((await repo(LandingPageVersions).findOneBy({ pageId, version }))!);
async function startPromote(id: string) {
  const plan = await app.request(`/ab-tests/${id}/promote-plan`);
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual(plan.body.blocking, [], JSON.stringify(plan.body.blocking));
  const r = await app.request(`/ab-tests/${id}/promote`, "POST", { fingerprint: plan.body.fingerprint });
  assert.equal(r.status, 200, r.text);
  return { plan: plan.body, view: r.body };
}
const promoteJobPayload = (id: string, extra: Record<string, unknown> = {}) => ({ v: 1, by: owner, ui: "zh", action: "promote", seq: Date.now(), waits: 0, ...extra, id });
async function requeue(id: string, extra: Record<string, unknown> = {}) {
  await sched.ensureJob(ws, PR.PROMOTE_JOB, id, Date.now(), promoteJobPayload(id, extra));
}

test("promote writes revision redeploys transitions then pauses record：推全卡三件事 → 写修订（新版本 + 草稿一笔可撤回的修订）→ 单版重新发布 → stopOtherVersionTraffic 过渡 → 回读线上 HTML 带新标记 → pauseEngageV4 → 结论写进本体（按这个顺序）", async () => {
  const t = await runningTest("po", "v4");
  await winner(t, "b");
  const deploys: number[] = [];
  onDeploy = async (script) => void (script === pageScriptName(t.pageId) && deploys.push(backend.calls.length));
  const n = backend.calls.length;
  const { plan, view } = await startPromote(t.testId);
  // 卡：判胜数、改了哪几块、结论那一句、从第几版推全；三件事的数据都在
  assert.equal(plan.result.winner, "b");
  assert.equal(Math.round(plan.result.winRate * 100), 97);
  assert.equal(Math.round(plan.result.uplift * 100), 30);
  assert.equal(plan.fromVersion, (await rowOf(t.testId)).baseVersion);
  assert.ok(plan.summary.some((s: string) => s.includes("敏感肌也安心")), JSON.stringify(plan.summary));
  assert.equal(plan.sentence, "「po」「po」A/B 测试（改了首屏、痛点）——版本 B 胜出，胜率 97%，达成率 +30%");
  assert.deepEqual(plan.warnings, []);
  assert.equal(view.status, "promoting");
  assert.equal(view.end.action, "promote");
  const done = await pumpEnd(t.testId);
  assert.equal(done.status, "promoted", JSON.stringify(done.end));
  assert.equal(done.end, null);
  // 调用顺序：页面先按单版重新发布，再过渡、最后停记录
  const order = writesSince(n);
  assert.deepEqual(order, ["stopOtherVersionTraffic", "pauseEngageV4"]);
  const stopAt = backend.calls.findIndex((c, i) => i >= n && field(c) === "stopOtherVersionTraffic");
  assert.ok(deploys.length >= 1 && deploys[0]! <= stopAt, "重新发布在过渡之前");
  const e = backend.engages.get(t.engageId)!;
  assert.equal(e.status, "PAUSE", "Ptengine 里这条记录停了");
  assert.equal(variantOf(e).rate, 1, "过渡时版本 B 100%");
  // 页面：新版本就是版本 B（对照组外壳 + 版本 B 区块），成品单版、带去重标记（推全中部署的那一次）
  const row = await rowOf(t.testId);
  const page = await pageRow(t.pageId);
  assert.equal(page.publishedVersion, row.promotedVersion);
  assert.ok(row.promotedVersion! > row.baseVersion);
  const promotedSrc = await versionSrc(t.pageId, row.promotedVersion!);
  assert.ok(promotedSrc.includes(">敏感肌也安心<") && promotedSrc.includes(">三天见效<"));
  const html = site(t.pageId);
  assert.ok(bodyOf(html).includes(">敏感肌也安心<") && !bodyOf(html).includes(">首屏标题<"), "成品就是版本 B 的 HTML");
  assert.ok(!html.includes(COMPONENT_RESCAN), "不再并集（没有组件补扫）");
  assert.ok(html.includes(`data-kumi-promote="${row.promotedVersion}"`), "推全那一次部署带回读标记");
  // 草稿也是版本 B，一笔可撤回的修订（来源 abtest_promote）
  assert.ok((await draftOf(t.pageId)).includes(">敏感肌也安心<"));
  const revs = await repo(ModuleRevisions).find({ where: { workspaceId: ws, assetId: t.pageId } });
  assert.equal(revs.filter((r: any) => r.origin === `abtest_promote:${t.testId}`).length, 1);
  // 结论写进本体
  assert.equal(done.conclusion.kind, "b_won");
  assert.equal(done.conclusion.record.action, "promoted");
  assert.equal(done.conclusion.record.sentence, plan.sentence);
  assert.deepEqual(done.conclusion.record.blocks, ["首屏", "痛点"]);
  const obj = (await objectsOf(AB_TEST_TYPE, t.testId))[0];
  assert.equal(obj.status, "promoted");
  assert.equal(obj.conclusion, "b_won");
  assert.equal(await repo(Audit).count({ where: { target: t.testId, action: "ab_test.promoted" } }), 1);
  // 测试结束：这一页让出来、页面解冻
  assert.equal(row.activePageId, null);
});

test("promote resumes after crash at each step：每一步做完（或做到一半）进程没了、阶段停在那一步时，换个认领从那一步接着做——新版本只存一次、草稿修订只记一次、页面不重复换版本、过渡与停记录幂等、结论只写一次", async () => {
  process.env.ABTEST_PROMOTE_SETTLE_MS = "3600000";
  try {
    const t = await runningTest("pc", "v4");
    await winner(t, "b");
    const versionsOf = () => repo(LandingPageVersions).countBy({ pageId: t.pageId });
    const promoteRevs = async () => (await repo(ModuleRevisions).find({ where: { workspaceId: ws, assetId: t.pageId } })).filter((r: any) => r.origin === `abtest_promote:${t.testId}`).length;
    // 重新发布那一步上传失败一次：停在「按单版重新发布」，页面还是原版
    await startPromote(t.testId);
    fake.failNext(1, 400);
    const f0 = await pumpEnd(t.testId);
    assert.equal(f0.end.failed.stage, "promote_deploy", JSON.stringify(f0.end));
    assert.equal((await pageRow(t.pageId)).publishedVersion, (await rowOf(t.testId)).baseVersion);
    const v0 = await versionsOf();
    const pv = (await rowOf(t.testId)).promotedVersion!;
    assert.equal(await promoteRevs(), 1);
    // 1. 写修订做完（新版本存了、草稿写了）、还没记下推全版本就崩了：重做时认出已经存过的那一版、草稿已经是版本 B，不再存、不再记修订
    // 而且草稿写了、修订还没记就崩了：重做时补记这一笔（撤回才有依据）
    await repo(ModuleRevisions).delete({ workspaceId: ws, assetId: t.pageId, origin: `abtest_promote:${t.testId}` } as any);
    await repo(AbTests).update({ id: t.testId }, { stage: "promote_write", promotedVersion: null, error: null });
    await requeue(t.testId);
    const atSettle = await pumpEnd(t.testId, { untilStage: "promote_settle" });
    assert.equal(atSettle.end.stage, "promote_settle", JSON.stringify(atSettle.end));
    assert.ok(atSettle.end.waitUntil > Date.now(), "回读看到新标记之后在等生效常量");
    assert.equal(await versionsOf(), v0, "新版本只存了一次");
    assert.equal(await promoteRevs(), 1, "草稿修订补记了一笔、只有一笔");
    assert.equal((await rowOf(t.testId)).promotedVersion, pv);
    assert.equal((await pageRow(t.pageId)).publishedVersion, pv);
    // 2. 重新发布做完、还没往下走就崩了：再发布同一版（线上版本不变）
    await repo(AbTests).update({ id: t.testId }, { stage: "promote_deploy" });
    await requeue(t.testId);
    await pumpEnd(t.testId, { untilStage: "promote_settle" });
    assert.equal((await pageRow(t.pageId)).publishedVersion, pv);
    assert.equal(await versionsOf(), v0);
    // 3. 过渡做完就崩了：再调一次 stopOtherVersionTraffic（幂等），版本 B 仍是 100%
    const n3 = backend.calls.length;
    await repo(AbTests).update({ id: t.testId }, { stage: "promote_transition" });
    await requeue(t.testId);
    await pumpEnd(t.testId, { untilStage: "promote_settle" });
    assert.deepEqual(writesSince(n3), ["stopOtherVersionTraffic"]);
    assert.equal(variantOf(backend.engages.get(t.engageId)!).rate, 1);
    // 4. 等生效时崩了（任务的进度丢了）：重新回读、重新等；生效常量到了才往下走。停记录那一步 Ptengine 做完了、回包丢了（502）→ 停在这一步
    process.env.ABTEST_PROMOTE_SETTLE_MS = "0";
    backend.engageFailAfter = "pauseEngageV4";
    await requeue(t.testId);
    const failed = await pumpEnd(t.testId);
    assert.equal(failed.end.failed.stage, "promote_pause", JSON.stringify(failed.end));
    assert.equal(backend.engages.get(t.engageId)!.status, "PAUSE", "其实已经停了");
    // 5. 进程在写下错误之前就没了（等同崩溃）：清掉错误、换个认领，停记录再做一次（已经停了也照常回读成停止）→ 写结论 → 已推全
    await repo(AbTests).update({ id: t.testId }, { error: null });
    await requeue(t.testId);
    const done = await pumpEnd(t.testId);
    assert.equal(done.status, "promoted", JSON.stringify(done.end));
    assert.equal(done.conclusion.kind, "b_won");
    assert.equal(await versionsOf(), v0);
    assert.equal(await promoteRevs(), 1);
    assert.equal(await repo(Audit).count({ where: { target: t.testId, action: "ab_test.promoted" } }), 1, "结论只写一次");

    // 6. 写结论之前崩了（停记录做完、阶段已经走到写结论）：接着写一次，状态转换只成功一次
    const t2 = await runningTest("pc2", "v4");
    await winner(t2, "b");
    backend.engageFailAfter = "pauseEngageV4";
    await startPromote(t2.testId);
    assert.equal((await pumpEnd(t2.testId)).end.failed.stage, "promote_pause");
    await repo(AbTests).update({ id: t2.testId }, { stage: "promote_record", error: null });
    await requeue(t2.testId);
    await requeue(t2.testId);
    const d2 = await pumpEnd(t2.testId);
    assert.equal(d2.status, "promoted");
    assert.equal(d2.conclusion.record.action, "promoted");
    assert.equal(await repo(Audit).count({ where: { target: t2.testId, action: "ab_test.promoted" } }), 1);
  } finally {
    process.env.ABTEST_PROMOTE_SETTLE_MS = "0";
  }
});

test("promote skips transition when stopOthers unsupported：过渡（stopOtherVersionTraffic）只要不是鉴权 / 网络类失败就跳过并记审计（5.0 不支持 CP-9、4.0 回 4xx 同样），照常停记录与写结论；网络类失败停在这一步、重试做完；已经停了的记录不再写停止", async () => {
  for (const v of ["v5", "v4"] as const) {
    const t = await runningTest(`sk-${v}`, v);
    await winner(t, "b");
    backend.engageFail = { op: "stopOtherVersionTraffic", status: 400, code: "PTX_ENGAGE_VERSION_UNSUPPORTED", times: 1 } as any;
    const n = backend.calls.length;
    await startPromote(t.testId);
    const d = await pumpEnd(t.testId);
    assert.equal(d.status, "promoted", `${v} ${JSON.stringify(d.end)}`);
    assert.equal(await repo(Audit).count({ where: { target: t.testId, action: "ab_test.promote_transition_skipped" } }), 1);
    assert.equal(variantOf(backend.engages.get(t.engageId)!).rate, 0.5, "过渡没做");
    assert.equal(backend.engages.get(t.engageId)!.status, "PAUSE");
    assert.ok(writesSince(n).includes("pauseEngageV4"));
  }
  // 网络类失败（Ptengine 502）：停在过渡、记录还在投放；重试做完
  const t4 = await runningTest("sk4-net", "v4");
  await winner(t4, "b");
  backend.engageFail = { op: "stopOtherVersionTraffic", status: 502, code: "PTX_SERVICE_ERROR", times: 5 } as any;
  await startPromote(t4.testId);
  const f4 = await pumpEnd(t4.testId);
  assert.equal(f4.status, "promoting");
  assert.equal(f4.end.failed.stage, "promote_transition");
  assert.equal(f4.end.failed.code, "abtest_engage_unavailable");
  assert.deepEqual(f4.end.exits, [], "重试就是出口");
  assert.equal(backend.engages.get(t4.engageId)!.status, "RUNNING", "停在过渡，记录还在投放");
  backend.engageFail = null;
  // 期间有人在 Ptengine 里把记录停了：停记录那一步先读详情，已经停了就不再写
  backend.engages.get(t4.engageId)!.status = "PAUSE";
  const n2 = backend.calls.length;
  const r = await app.request(`/ab-tests/${t4.testId}/end/retry`, "POST", {});
  assert.equal(r.status, 200, r.text);
  const d4 = await pumpEnd(t4.testId);
  assert.equal(d4.status, "promoted");
  assert.ok(!writesSince(n2).includes("pauseEngageV4"), "已经停了不再写停止");
});

test("promote exits never leave the page frozen：回读一直看不到新页面 → 卡上「跳过等待」（人确认）接着停记录；写回 / 重新发布没做成、页面还是原版 → 「放弃推全」回到测试中、草稿里刚写的版本 B 撤回；日成绩截到确认推全那一刻", async () => {
  // 1. 回读看不到新页面（客户地址打不开）：约 10 分钟后停在「等新页面生效」，给 skip_wait
  const t = await runningTest("ex-skip", "v4");
  await winner(t, "b");
  PR._setLiveFetchForTests(async () => "");
  const confirmedAt = Date.now();
  try {
    await startPromote(t.testId);
    const f = await pumpEnd(t.testId);
    assert.equal(f.end.failed.stage, "promote_settle", JSON.stringify(f.end));
    assert.equal(f.end.failed.code, "abtest_promote_not_live");
    assert.deepEqual(f.end.exits, ["skip_wait"]);
    assert.equal(backend.engages.get(t.engageId)!.status, "RUNNING", "没确认生效就不停记录");
  } finally {
    PR._setLiveFetchForTests(async (url) => (await edge.request(url)).text());
  }
  const sk = await app.request(`/ab-tests/${t.testId}/end/skip-wait`, "POST", {});
  assert.equal(sk.status, 200, sk.text);
  const d = await pumpEnd(t.testId);
  assert.equal(d.status, "promoted");
  assert.equal(await repo(Audit).count({ where: { target: t.testId, action: "ab_test.promote_skip_wait" } }), 1);
  assert.ok(Number(d.endedAt) >= confirmedAt && Number(d.endedAt) < confirmedAt + 5_000, "测试的结束时间是确认推全那一刻（不含之后的过渡与等待）");
  assert.equal((await app.request(`/ab-tests/${t.testId}/end/skip-wait`, "POST", {})).status, 409, "不在那一步时没有这个出口");

  // 2. 重新发布一直失败、页面还是原版：放弃推全 → 回到测试中，草稿撤回推全前
  const t2 = await runningTest("ex-abandon", "v4");
  const draftBefore = await draftOf(t2.pageId);
  await startPromote(t2.testId);
  fake.failNext(1, 400);
  const f2 = await pumpEnd(t2.testId);
  assert.equal(f2.end.failed.stage, "promote_deploy", JSON.stringify(f2.end));
  assert.deepEqual(f2.end.exits, ["abandon"]);
  assert.ok((await draftOf(t2.pageId)).includes(">敏感肌也安心<"), "写回那一步把版本 B 写进了草稿");
  const ab = await app.request(`/ab-tests/${t2.testId}/end/abandon`, "POST", {});
  assert.equal(ab.status, 200, ab.text);
  assert.equal(ab.body.status, "running");
  assert.equal(ab.body.end, null);
  assert.equal(ab.body.promotedVersion, null);
  assert.equal(await draftOf(t2.pageId), draftBefore, "草稿回到推全前");
  assert.equal(backend.engages.get(t2.engageId)!.status, "RUNNING", "测试照常进行");
  assert.equal(await PR.promoteJobOf(ws, t2.testId), null);
  // 之后还能再推全
  await startPromote(t2.testId);
  assert.equal((await pumpEnd(t2.testId)).status, "promoted");
});

test("promoted build hides duplicate data-pt-id and next publish drops it：推全那一版带去重样式（版本 B 新加的块在过渡窗口里被 SDK 再插一次时第二个隐藏），推全结束后的任何部署都不再带", async () => {
  process.env.ABTEST_PROMOTE_SETTLE_MS = "3600000";
  try {
    const t = await runningTest("dd", "v4", { addBlock: true });
    await winner(t, "b");
    await startPromote(t.testId);
    await pumpEnd(t.testId, { untilStage: "promote_settle" });
    const pv = (await rowOf(t.testId)).promotedVersion!;
    const html = site(t.pageId);
    const style = `<style data-kumi-promote="${pv}">[data-pt-id="voice"]~[data-pt-id="voice"]{display:none!important}</style>`;
    assert.ok(html.includes(style), html.slice(0, 1200));
    assert.equal(bodyOf(html).match(/data-pt-id="voice"/g)?.length, 1, "成品里新块只有一个");
    // 像 SDK 的插入改动那样，在「痛点」后面再插一次「用户口碑」：第二个被隐藏，第一个照常显示
    const dom = new JSDOM(html);
    const d = dom.window.document;
    const dup = d.querySelector('[data-pt-id="voice"]')!.cloneNode(true) as Element;
    d.querySelector('[data-pt-id="pain"]')!.after(dup);
    const all = [...d.querySelectorAll('[data-pt-id="voice"]')];
    assert.equal(all.length, 2);
    const hidden = [...d.querySelectorAll('[data-pt-id="voice"]~[data-pt-id="voice"]')];
    assert.deepEqual(hidden, [all[1]], "只有第二个命中去重选择器");
    assert.equal(dom.window.getComputedStyle(all[1]!).display, "none");
    assert.notEqual(dom.window.getComputedStyle(all[0]!).display, "none");
    // 推全还没做完时重新部署（例如改了代码标签）：仍是推全那一版、仍带去重样式
    await (await import("../server/landing-pages/publish.ts")).redeployLive(ctx, t.pageId);
    assert.ok(site(t.pageId).includes(style));
    // 做完：之后的任何部署都不再带
    process.env.ABTEST_PROMOTE_SETTLE_MS = "0";
    await requeue(t.testId, { verifiedAt: Date.now() - 1000 });
    assert.equal((await pumpEnd(t.testId)).status, "promoted");
    await (await import("../server/landing-pages/publish.ts")).redeployLive(ctx, t.pageId);
    assert.ok(!site(t.pageId).includes("data-kumi-promote"), "推全结束后重新部署不带");
    const p = await pageRow(t.pageId);
    assert.equal((await app.request(`/landing-pages/${t.pageId}/draft`, "PUT", { baseRev: p.draftRev, source: (await draftOf(t.pageId)).replace(">三天见效<", ">三天见效！<") })).status, 200);
    const pub = await app.request(`/landing-pages/${t.pageId}/publish`, "POST", {});
    assert.equal(pub.status, 200, pub.text);
    const after = site(t.pageId);
    assert.ok(after.includes(">三天见效！<") && !after.includes("data-kumi-promote") && !after.includes(COMPONENT_RESCAN), "下一次发布不带去重样式、不并集");
  } finally {
    process.env.ABTEST_PROMOTE_SETTLE_MS = "0";
  }
});

test("promote card never auto-confirms (solo)：Agent 的 abtest_promote / abtest_keep_original / abtest_delete 都出确认卡，Solo + 免确认名单也停在卡上、确认前不写；界面不带 / 带错指纹不做；确认卡片后才开始推全", async () => {
  const t = await runningTest("solo", "v4");
  await winner(t, "b");
  const kumi = await kumiAgentId(ctx);
  for (const tool of ["abtest_promote", "abtest_keep_original", "abtest_delete"]) await app.request(`/agents/${kumi}/auto-approve`, "POST", { tool });
  for (const tool of ["abtest_keep_original", "abtest_promote"]) {
    const n = backend.calls.length;
    script = calls([{ name: tool, args: { id: t.pageId } }]);
    const w = await withSolo(async () => app.waitRun(await startRun(t.pageId, "收尾吧", { approvalMode: "solo" }), (x) => x.status !== "running"));
    assert.equal(w.status, "awaiting_approval", `${tool} ${w.error}`);
    const act = w.actions.find((a: any) => a.status === "awaiting_approval");
    assert.equal(act.preview.component, tool);
    assert.deepEqual(act.preview.data.blocking, []);
    assert.match(act.preview.data.sentence, /版本 B 胜出/);
    if (tool === "abtest_keep_original") assert.ok(act.preview.data.warnings.some((x: string) => x.includes("放弃这次提升")));
    assert.deepEqual(writesSince(n), [], "没人确认就不写 Ptengine");
    assert.equal((await rowOf(t.testId)).status, "running");
    if (tool === "abtest_keep_original") {
      await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "先不用" });
      await app.waitRun(w.id ?? (act.runId as string)).catch(() => undefined);
      continue;
    }
    // 用户在卡上确认 → 推全开始（卡上的指纹核对过）
    await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
    await app.waitRun(w.id ?? (act.runId as string), (x) => x.status !== "running" && x.status !== "awaiting_approval").catch(() => undefined);
    assert.ok(["promoting", "promoted"].includes((await rowOf(t.testId)).status));
  }
  // 删除：进行中（推全中）不出卡，原因交给模型
  {
    const res: string[] = [];
    script = calls([{ name: "abtest_delete", args: { id: t.testId } }], res);
    const w = await withSolo(async () => app.waitRun(await startRun(t.pageId, "删掉这个测试", { approvalMode: "solo" }), (x) => x.status !== "running"));
    assert.ok(!w.actions.some((a: any) => a.status === "awaiting_approval"), "进行中不出删除卡");
    assert.ok(res.some((r) => r.includes("abtest_running")), res.join("\n"));
  }
  assert.equal((await pumpEnd(t.testId)).status, "promoted");
  // 界面：没带 / 带错指纹不做
  const t2 = await runningTest("solo2", "v4");
  assert.equal((await app.request(`/ab-tests/${t2.testId}/promote`, "POST", {})).status, 400);
  const bad = await app.request(`/ab-tests/${t2.testId}/promote`, "POST", { fingerprint: "0123456789abcdef" });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, "abtest_plan_changed");
  assert.ok(bad.body.details.plan.fingerprint, "退回新卡");
  // 卡确认之后版本 B 被测试中发布原版新版本重放过（对照组变了）：旧指纹不转
  const plan = (await app.request(`/ab-tests/${t2.testId}/promote-plan`)).body;
  await repo(AbTests).update({ id: t2.testId }, { variantDraftRev: () => `"variantDraftRev" + 1` } as any);
  const stale = await app.request(`/ab-tests/${t2.testId}/promote`, "POST", { fingerprint: plan.fingerprint });
  assert.equal(stale.body.code, "abtest_plan_changed");
  assert.equal((await rowOf(t2.testId)).status, "running");
});

test("keep original pauses and records conclusion：保留原版并结束 = 停记录（回读停止）→ 已保留原版 → 页面恢复单版 → 结论（原版胜出）写进本体", async () => {
  const t = await runningTest("keep", "v5");
  await winner(t, "control");
  const plan = (await app.request(`/ab-tests/${t.testId}/keep-plan`)).body;
  assert.deepEqual(plan.blocking, []);
  assert.equal(plan.result.winner, "control");
  assert.deepEqual(plan.warnings, []);
  assert.match(plan.sentence, /原版胜出，胜率 97%，达成率 −23%$/);
  const n = backend.calls.length;
  const r = await app.request(`/ab-tests/${t.testId}/keep`, "POST", { fingerprint: plan.fingerprint });
  assert.equal(r.status, 200, r.text);
  const done = await pumpEnd(t.testId);
  assert.equal(done.status, "kept", JSON.stringify(done.end));
  assert.deepEqual(writesSince(n), ["pauseEngageV4"], "只停记录，不过渡");
  assert.equal(backend.engages.get(t.engageId)!.status, "PAUSE");
  assert.equal(done.conclusion.kind, "control_won");
  assert.equal(done.conclusion.record.action, "kept");
  assert.equal((await objectsOf(AB_TEST_TYPE, t.testId))[0].conclusion, "control_won");
  assert.equal(site(t.pageId), t.before, "页面恢复单版：与没做测试时逐字节一致");
  // 停记录失败：停在那一步、测试还在进行、页面没动 → 重试做完
  const t2 = await runningTest("keep2", "v4");
  backend.engageFail = { op: "pauseEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 } as any;
  const p2 = (await app.request(`/ab-tests/${t2.testId}/keep-plan`)).body;
  assert.equal((await app.request(`/ab-tests/${t2.testId}/keep`, "POST", { fingerprint: p2.fingerprint })).status, 200);
  const f2 = await pumpEnd(t2.testId);
  assert.equal(f2.status, "running");
  assert.equal(f2.end.failed.stage, "keep_pause");
  assert.equal((await app.request(`/ab-tests/${t2.testId}/end/retry`, "POST", {})).status, 200);
  const d2 = await pumpEnd(t2.testId);
  assert.equal(d2.status, "kept");
  assert.equal(d2.conclusion.kind, "no_winner", "没判出胜者也记一条");
});

test("undo promote restores original without restarting test：撤回推全 = 草稿写回原版（一笔修订）并重新发布原版那一版；测试仍是已推全、不重新开始、Ptengine 不动、结论留着；之后又发布过新版本时不给撤回", async () => {
  const t = await runningTest("undo", "v4");
  await winner(t, "b");
  await startPromote(t.testId);
  assert.equal((await pumpEnd(t.testId)).status, "promoted");
  const base = (await rowOf(t.testId)).baseVersion;
  // 推全之后在草稿里改了别的块（没发布）：撤回时按块重放，这处改动留着
  const pd = await pageRow(t.pageId);
  assert.equal((await app.request(`/landing-pages/${t.pageId}/draft`, "PUT", { baseRev: pd.draftRev, source: (await draftOf(t.pageId)).replace(">立即领取<", ">马上领取<") })).status, 200);
  const plan = (await app.request(`/ab-tests/${t.testId}/undo-plan`)).body;
  assert.deepEqual(plan.blocking, []);
  assert.equal(plan.originalVersion, base);
  const n = backend.calls.length;
  const r = await app.request(`/ab-tests/${t.testId}/promote/undo`, "POST", { fingerprint: plan.fingerprint });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.end.action, "undo");
  const done = await pumpEnd(t.testId);
  assert.equal(done.status, "promoted");
  assert.ok(done.undoneAt);
  assert.equal(done.conclusion.kind, "b_won", "结论留着");
  assert.equal((await pageRow(t.pageId)).publishedVersion, base, "线上回到原版那一版");
  assert.ok(bodyOf(site(t.pageId)).includes(">首屏标题<") && !site(t.pageId).includes("data-kumi-promote"));
  const after = await draftOf(t.pageId);
  assert.ok(after.includes(">首屏标题<") && after.includes(">痛点<") && !after.includes(">敏感肌也安心<"), "推全改了的块换回原版");
  assert.ok(after.includes(">马上领取<"), "推全之后在草稿里做的别的改动留着");
  const revs = (await repo(ModuleRevisions).find({ where: { workspaceId: ws, assetId: t.pageId } })).filter((x: any) => x.origin === `abtest_unpromote:${t.testId}`);
  assert.equal(revs.length, 1);
  assert.deepEqual(writesSince(n), [], "撤回只动页面，Ptengine 不动、测试不重新开始");
  assert.equal(backend.engages.get(t.engageId)!.status, "PAUSE");
  assert.equal((await app.request(`/ab-tests/${t.testId}/undo-plan`)).body.blocking[0].code, "abtest_not_promoted");
  // 推全之后页面又发布过：撤回会把之后的改动也撤掉 → 不给撤回
  const t2 = await runningTest("undo2", "v4");
  await startPromote(t2.testId);
  assert.equal((await pumpEnd(t2.testId)).status, "promoted");
  const p2 = await pageRow(t2.pageId);
  assert.equal((await app.request(`/landing-pages/${t2.pageId}/draft`, "PUT", { baseRev: p2.draftRev, source: (await draftOf(t2.pageId)).replace(">三天见效<", ">一周见效<") })).status, 200);
  assert.equal((await app.request(`/landing-pages/${t2.pageId}/publish`, "POST", {})).status, 200);
  const u2 = (await app.request(`/ab-tests/${t2.testId}/undo-plan`)).body;
  assert.equal(u2.blocking[0].code, "abtest_undo_page_changed");
  assert.equal((await app.request(`/ab-tests/${t2.testId}/promote/undo`, "POST", { fingerprint: u2.fingerprint })).status, 409);
  // 同一页推全后又建了一个测试：撤回会把它正在比的原版换掉 → 不给撤回
  const t3 = await runningTest("undo3", "v4");
  await startPromote(t3.testId);
  assert.equal((await pumpEnd(t3.testId)).status, "promoted");
  const nt = await app.request(`/landing-pages/${t3.pageId}/ab-tests`, "POST", {});
  assert.equal(nt.status, 200, nt.text);
  const u3 = (await app.request(`/ab-tests/${t3.testId}/undo-plan`)).body;
  assert.equal(u3.blocking[0].code, "abtest_page_busy");
  await app.request(`/assets/${nt.body.id}?purge=1`, "DELETE");
  // 确认撤回之后、后台做之前页面又发布了：后台再核对一次，不撤，停在这一步；「不撤回了」收尾
  const u3b = (await app.request(`/ab-tests/${t3.testId}/undo-plan`)).body;
  assert.deepEqual(u3b.blocking, []);
  assert.equal((await app.request(`/ab-tests/${t3.testId}/promote/undo`, "POST", { fingerprint: u3b.fingerprint })).status, 200);
  const p3 = await pageRow(t3.pageId);
  await repo(LandingPages).update({ id: t3.pageId }, { publishedVersion: (await LS.createVersion(ctx as any, p3, await draftOf(t3.pageId), null)).version });
  const f3 = await pumpEnd(t3.testId);
  assert.equal(f3.end.failed.code, "abtest_undo_page_changed");
  assert.deepEqual(f3.end.exits, ["cancel_undo"]);
  const cu = await app.request(`/ab-tests/${t3.testId}/end/cancel-undo`, "POST", {});
  assert.equal(cu.status, 200, cu.text);
  assert.equal(cu.body.end, null);
  assert.equal(cu.body.undoneAt, null);
});

test("compile returns to single version after end：保留原版 / 停止之后与没做测试时逐字节一致；推全之后重新部署与没有这个测试时的同一版逐字节一致（不并集、不带去重样式、追踪代码回到平常的位置）", async () => {
  const k = await runningTest("single-k", "v4", { addBlock: true });
  const kp = (await app.request(`/ab-tests/${k.testId}/keep-plan`)).body;
  await app.request(`/ab-tests/${k.testId}/keep`, "POST", { fingerprint: kp.fingerprint });
  assert.equal((await pumpEnd(k.testId)).status, "kept");
  assert.equal(site(k.pageId), k.before);
  const p = await runningTest("single-p", "v4");
  await startPromote(p.testId);
  assert.equal((await pumpEnd(p.testId)).status, "promoted");
  const { redeployLive } = await import("../server/landing-pages/publish.ts");
  await redeployLive(ctx, p.pageId);
  const withTest = site(p.pageId);
  // 测试彻底删除后再部署同一版：产物不变（结束的测试对编译没有任何影响）
  const dp = (await app.request(`/ab-tests/${p.testId}/delete-plan`)).body;
  assert.deepEqual(dp.blocking, []);
  assert.equal((await app.request(`/ab-tests/${p.testId}/delete`, "POST", { fingerprint: dp.fingerprint })).status, 200);
  await redeployLive(ctx, p.pageId);
  assert.equal(withTest, site(p.pageId));
  assert.ok(!withTest.includes(COMPONENT_RESCAN) && !withTest.includes("data-kumi-promote"));
});

test("conclusion retrievable in new plan session：结论按页面 / 企划 / 商品写成背景记录——新的企划会话、落地页会话里 find_context 按商品、页面查得到（照 cite 引用），Agent 不限类别时也在；看不到页面的人查不到", async () => {
  const pl = await app.request("/plans", "POST", { name: "CICA 夏季企划", initial: { intake: { language: "zh", refs: [{ kind: "object", type: "product", title: "CICA 修护精华", slot: "product" }] } } });
  assert.equal(pl.status, 201, pl.text);
  const t = await runningTest("CICA 试用装", "v4");
  await repo(AbTests).update({ id: t.testId }, { planId: pl.body.id });
  await winner(t, "b");
  await startPromote(t.testId);
  const done = await pumpEnd(t.testId);
  assert.equal(done.status, "promoted");
  assert.deepEqual(done.conclusion.record.products, ["CICA 修护精华"]);
  assert.deepEqual(done.conclusion.record.plan, { id: pl.body.id, name: "CICA 夏季企划" });
  // 新的企划会话 / 落地页会话：编译出来的 find_context
  const { resource } = await import("../server/store");
  const { compileTools } = await import("../server/engine/tools");
  const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
  const { resolveKumiConfig } = await import("../server/engine/kumi.ts");
  const BM = await import("../server/engine/build-modes.ts");
  const { withPlanSkills } = await import("../server/plans/skills.ts");
  const { insertRow } = await import("./helpers/db.ts");
  const aid = await kumiAgentId(ctx);
  async function findIn(kind: "plan" | "landing_page", target: string, params: unknown, toolName = "find_context") {
    const sid = `s_t24_${kind}_${Math.random().toString(36).slice(2, 8)}`;
    const build = { kind, active: true, startedAt: Date.now(), target: { id: target, name: "x" } } as any;
    await insertRow("sessions", { id: sid, workspaceId: ws, agentId: aid, name: "会话", createdAt: Date.now(), updatedAt: Date.now(), build: JSON.stringify(build) });
    const runId = `run_${sid}`;
    await insertRow("runs", { id: runId, workspaceId: ws, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: Date.now() });
    const tc: any = { ctx, agentId: aid, runId, sessionId: sid, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [aid], mcpServers: [], mcpConnections: [], build, ...(toolName.startsWith("abtest_") ? { invokedSkill: "landing-page-analysis" } : {}) };
    const cfg = BM.withBuildFlags(await resolveKumiConfig(ctx, await resource(ctx, aid, "agent")), kind, ctx.role);
    tc.effectiveCfg = kind === "plan" ? await withPlanSkills(ctx, cfg, build) : cfg;
    const tools = await compileTools(tc);
    const tool = tools.find((x: any) => x.name === toolName);
    assert.ok(tool, `${kind} 会话里有 ${toolName}`);
    const r = await tool!.execute("c", params as never, () => {}, tc, { invocationId: "i", operationId: runId, turnId: "t", getMemo: async () => undefined, setMemo: async () => {} } as any, BACKGROUND_CONTEXT);
    return JSON.parse(String((r.content as { text: string }[]).map((b) => b.text).join("\n")).replace(/^[^{]*/, ""));
  }
  const inPlan = await findIn("plan", pl.body.id, { objects: ["CICA 修护精华"], types: ["abtest.conclusion"] });
  const hit = inPlan.entries.find((e: any) => e.id === `abtest:${t.testId}`);
  assert.ok(hit, JSON.stringify(inPlan).slice(0, 800));
  assert.equal(hit.title, done.conclusion.record.sentence);
  assert.ok(hit.why.includes("object"));
  assert.match(hit.cite, /^「「CICA 试用装」.+（改了首屏、痛点）——版本 B 胜出.+」（A\/B 测试结论，.+；来源：A\/B 测试「.+」）$/);
  assert.equal(hit.fields.结果, "版本 B 胜出");
  assert.equal(hit.fields.商品, "CICA 修护精华");
  const inPage = await findIn("landing_page", t.pageId, { objects: ["CICA 试用装"] });
  assert.ok(inPage.entries.some((e: any) => e.id === `abtest:${t.testId}`), "落地页会话按页面名查得到");
  assert.ok(inPage.types.some((x: any) => x.type === "A/B 测试结论" && x.entries >= 1 && x.returned >= 1 && x.usage), "types 里写着这一类、条数与什么时候用");
  // 落地页会话里提新假设：abtest_status 查这一页（现在没有测试）也给以前的测试与结论
  const st = await findIn("landing_page", t.pageId, { id: t.pageId }, "abtest_status");
  assert.equal(st.test, null);
  assert.equal(st.history[0].id, t.testId);
  assert.equal(st.history[0].conclusion, done.conclusion.record.sentence);
  assert.equal(st.history[0].result, "b_won");
  // 问到别的商品：只给对得上的（不混进来）
  const other = await findIn("plan", pl.body.id, { objects: ["完全无关的商品"], types: ["abtest.conclusion"] });
  assert.ok(!other.entries.some((e: any) => e.id === `abtest:${t.testId}`));
  // 读的人是英文界面：字段名、结果、类别名、引用格式都是英文（那一句话是写结论时的语言）
  const { Users } = await import("../server/db/entities.ts");
  await repo(Users).update({ id: owner }, { locale: "en" } as any);
  try {
    const en = await findContext(ctx as any, (await runtime()) as any, { objects: ["CICA 修护精华"], types: ["abtest.conclusion"] });
    const e = en.entries.find((x: any) => x.id === `abtest:${t.testId}`)!;
    assert.equal(e.typeTitle, "A/B test conclusions");
    assert.equal(e.fields.Result, "Version B won");
    assert.equal(e.fields.Products, "CICA 修护精华");
    assert.match(e.cite, /^"「CICA 试用装」.+" \(A\/B test conclusions, .+; source: A\/B test ".+"\)$/);
  } finally {
    await repo(Users).update({ id: owner }, { locale: "zh" } as any);
  }
  // 看不到页面的人：查不到
  const { addMember } = await import("./helpers/apps.ts");
  const m = await addMember(ws, `u_t24_member_${Date.now()}`, "member");
  const asMember = await findContext(m as any, (await loadRuntime(m as any, { ids: [await coreId()], actions: [] })) as any, { objects: ["CICA 修护精华"], types: ["abtest.conclusion"] });
  assert.ok(!asMember.entries.some((e: any) => e.id === `abtest:${t.testId}`), "可见范围跟随页面");
});

test("delete requires stop first：进行中的删除卡给阻止项、接口 409；结束后删除 = Ptengine 里的记录（经内部写门禁）、版本 B、结论一起删、版本 B 的区块配置排清理；回收站里彻底删除同样删 Ptengine 记录", async () => {
  const t = await runningTest("del", "v4");
  const live = (await app.request(`/ab-tests/${t.testId}/delete-plan`)).body;
  assert.ok(live.blocking.some((b: any) => b.code === "abtest_running"));
  assert.equal((await app.request(`/ab-tests/${t.testId}/delete`, "POST", { fingerprint: live.fingerprint })).status, 409);
  assert.equal((await app.request(`/assets/${t.testId}?purge=1`, "DELETE")).status, 409, "资产接口同样拦");
  await winner(t, "b");
  const kp = (await app.request(`/ab-tests/${t.testId}/keep-plan`)).body;
  await app.request(`/ab-tests/${t.testId}/keep`, "POST", { fingerprint: kp.fingerprint });
  assert.equal((await pumpEnd(t.testId)).status, "kept");
  await repo(AbTests).update({ id: t.testId }, { variantBlocksSha: (await blobs.putBlob(ws, JSON.stringify({ sid: t.prof.sid, url: t.url, engageVersion: "v-del", blocks: [] }))).sha });
  const plan = (await app.request(`/ab-tests/${t.testId}/delete-plan`)).body;
  assert.deepEqual(plan.blocking, []);
  assert.equal(plan.remote, true);
  assert.equal(plan.conclusion, true);
  const n = backend.calls.length;
  const r = await app.request(`/ab-tests/${t.testId}/delete`, "POST", { fingerprint: plan.fingerprint });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(writesSince(n), ["deleteEngageV4"]);
  assert.ok(backend.engages.get(t.engageId)!.deletedAt, "Ptengine 里的记录删了");
  assert.equal(await repo(AbTests).countBy({ id: t.testId }), 0);
  assert.equal(await repo(Assets).countBy({ id: t.testId }), 0, "不进回收站");
  assert.ok(await repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: "lp_block_cleanup" } }), "排了版本 B 区块配置的清理");
  assert.ok(!(await findContext(ctx as any, (await runtime()) as any, { types: ["abtest.conclusion"] })).entries.some((e: any) => e.id === `abtest:${t.testId}`), "结论随测试删除");
  assert.equal((await app.request(`/ab-tests/${t.testId}/delete-plan`)).status, 404);
  assert.equal(await PR.promoteJobOf(ws, t.testId), null);
  assert.equal(await repo(ScheduledJobs).countBy({ workspaceId: ws, kind: "abtest_remote_delete", key: t.engageId }), 0, "同步删成了就不排后台任务");
  // 回收站里彻底删除（资产接口）：Kumi 这边照删；Ptengine 暂时不可用时那条记录交给后台任务，失败退避后再删成
  const t2 = await runningTest("del2", "v4");
  const sp = (await app.request(`/ab-tests/${t2.testId}/stop-plan`)).body;
  await app.request(`/ab-tests/${t2.testId}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true });
  for (let i = 0; i < 20 && (await rowOf(t2.testId)).stage; i++) await sched._tickSchedulerOnce(Date.now() + 1000);
  assert.equal((await rowOf(t2.testId)).status, "stopped");
  assert.equal(JSON.parse((await rowOf(t2.testId)).conclusion!).record.action, "stopped", "停止并记结论也写背景记录");
  backend.engageFail = { op: "deleteEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 } as any;
  const purged = await app.request(`/assets/${t2.testId}?purge=1`, "DELETE");
  assert.equal(purged.status, 200, purged.text);
  assert.equal(await repo(AbTests).countBy({ id: t2.testId }), 0, "Kumi 这边照删");
  const job = await repo(ScheduledJobs).findOneBy({ workspaceId: ws, kind: "abtest_remote_delete", key: t2.engageId });
  assert.ok(job, "Ptengine 那条排了后台删除");
  await sched._tickSchedulerOnce(Date.now() + 1000);
  const j1 = await repo(ScheduledJobs).findOneBy({ id: job!.id });
  assert.ok(j1 && Number(j1.nextRunAt) > Date.now() + 30_000, "失败退避");
  assert.ok(!backend.engages.get(t2.engageId)!.deletedAt);
  await sched._tickSchedulerOnce(Date.now() + 10 * 60_000);
  assert.ok(backend.engages.get(t2.engageId)!.deletedAt, "退避后删成");
  assert.equal(await repo(ScheduledJobs).countBy({ id: job!.id }), 0);
  assert.equal(await repo(Audit).count({ where: { target: t2.testId, action: "ab_test.remote_deleted" } }), 1);
  // 写开关关着：后台任务放弃并记审计（不无限重试）
  const t3 = await runningTest("del3", "v4");
  const kp3 = (await app.request(`/ab-tests/${t3.testId}/keep-plan`)).body;
  await app.request(`/ab-tests/${t3.testId}/keep`, "POST", { fingerprint: kp3.fingerprint });
  assert.equal((await pumpEnd(t3.testId)).status, "kept");
  process.env.PTENGINE_ABTEST_WRITE = "off";
  try {
    const dp3 = (await app.request(`/ab-tests/${t3.testId}/delete-plan`)).body;
    assert.deepEqual(dp3.blocking, [], "写开关关着也能删 Kumi 这边");
    assert.equal((await app.request(`/ab-tests/${t3.testId}/delete`, "POST", { fingerprint: dp3.fingerprint })).status, 200);
    await sched._tickSchedulerOnce(Date.now() + 1000);
  } finally {
    process.env.PTENGINE_ABTEST_WRITE = "on";
  }
  assert.equal(await repo(ScheduledJobs).countBy({ workspaceId: ws, kind: "abtest_remote_delete", key: t3.engageId }), 0);
  const ab = await repo(Audit).findOne({ where: { target: t3.testId, action: "ab_test.remote_delete_abandoned" } });
  assert.equal(JSON.parse(ab!.detail).reason, "ptengine_abtest_write_off");
});

test("workspace delete with ab tests：有进行中的 A/B 测试时拦下（先停止）；已停止 / 草稿的在 Ptengine 里的记录删库前尽力删，删不掉不拦，剩几条写进返回值与平台审计（这条放最后：删掉的是整个测试工作空间）", async () => {
  const { AbTests: AT } = await import("../server/db/entities.ts");
  const { In } = await import("typeorm");
  await runningTest("wsdel-live", "v4");
  const k = await runningTest("wsdel-kept", "v4");
  const kp = (await app.request(`/ab-tests/${k.testId}/keep-plan`)).body;
  await app.request(`/ab-tests/${k.testId}/keep`, "POST", { fingerprint: kp.fingerprint });
  assert.equal((await pumpEnd(k.testId)).status, "kept");
  const live = await repo(AT).find({ where: { workspaceId: ws, status: In(["publishing", "running", "promoting"]) } });
  const { Workspaces, Runs } = await import("../server/db/entities.ts");
  const name = (await repo(Workspaces).findOneBy({ id: ws }))!.name;
  // 前面用例里等确认的会话先收掉（删除工作空间要求没有在跑的运行）
  await stopInflightRuns();
  await repo(Runs).update({ workspaceId: ws } as any, { status: "failed" } as any);
  await repo(ScheduledJobs).delete({ workspaceId: ws } as any);
  const r1 = await app.request(`/workspaces/${ws}`, "DELETE", { confirmName: name });
  assert.equal(r1.status, 409, r1.text);
  assert.equal(r1.body.code, "workspace_abtest_running");
  // 都停下（Ptengine 里也是停止）：再删——一条删不掉（Ptengine 502），不拦，剩 1 条
  for (const t of live) {
    await repo(AT).update({ id: t.id }, { status: "stopped", activePageId: null, stage: null });
    if (t.engageId && backend.engages.get(t.engageId)) backend.engages.get(t.engageId)!.status = "PAUSE";
  }
  await repo(ScheduledJobs).delete({ workspaceId: ws } as any);
  const withRecord = (await repo(AT).find({ where: { workspaceId: ws } })).filter((t) => t.engageId && backend.engages.get(t.engageId) && !backend.engages.get(t.engageId)!.deletedAt);
  assert.ok(withRecord.length >= 2);
  backend.engageFail = { op: "deleteEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 } as any;
  const r2 = await app.request(`/workspaces/${ws}`, "DELETE", { confirmName: name });
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.body.ptengineRecordsLeft, 1);
  assert.equal(withRecord.filter((t) => !backend.engages.get(t.engageId!)!.deletedAt).length, 1, "其余都删了");
  const platform = await repo(Audit).find({ where: { workspaceId: "_platform" } });
  assert.ok(platform.some((a) => a.target === ws && JSON.parse(a.detail).ptengineRecordsLeft === 1), "平台审计记了剩几条");
});
