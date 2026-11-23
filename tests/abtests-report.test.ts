/**
 * A/B 测试进行中（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 23；server/abtests/{report,running,ontology,live}.ts、shared/abtests/winrule.ts）：
 * 严格判胜口径（CP-12）、样本不足写「—」与还差多少、报告只读 A/B 层、日成绩进本体且重启后接着写、判出胜者只提醒一次、测试中的块两版都锁定（原版其余块照常改、发布后两版一起变）、
 * 改流量与停止要确认（Agent 的卡 Solo 也不自动确认）、在 Ptengine 打开报告按代际显示（CP-16）、看不到页面看不到报告、区块成绩按版本切。
 * 双实例的「日成绩同步多节点只跑一次」在 tests/abtests-report-cluster.test.ts（只在 pg 上跑）。
 * 假 Cloudflare + 假 DNS 文件 + 假 Ptengine 后端（按 backend engagev4 / engagev5 源码语义建模）+ 脚本化模型；不调用任何真实 Ptengine 接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ABTEST_V4;
process.env.PTENGINE_ABTEST_WRITE = "on";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const tmp = mkdtempSync(join(tmpdir(), "kumi-abrep-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "abr-token", accountId: "acc-abr", namespace: "ns-abr", zoneId: "zone-abr", kvNamespace: "kv-abr" };
const TARGET = "domains.kumi-abr.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-abr.dev/",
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
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("abtests-report");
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
const O = await import("../server/abtests/ontology.ts");
await O.registerAbTestDailyJob();
const B = await import("../server/landing-pages/blocks.ts");
await B.registerBlockConfigJob();
const M = await import("../server/landing-pages/block-measure.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "abr-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("abr-agent", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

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
async function readyTest(name: string, v: "v5" | "v4", o: { goal?: unknown; site?: string } = {}): Promise<Ready> {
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
  const src = (vs.body.source as string).replace(">首屏标题<", ">敏感肌也安心<").replace(">痛点<", ">三天见效<");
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
async function runningTest(name: string, v: "v5" | "v4", o: { site?: string } = {}) {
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

test("strict win rule thresholds：照 Ptengine winnerRule.ts——每版看到 ≥ 100 人、每版达成 ≥ max(30, 设定)、天数 ≥ 设定、领先版本胜率 ≥ 门槛，全部满足才判出胜者；比较用 >=", () => {
  const rule = { minConversions: 100, minDays: 7, minWinRate: 95 };
  const rows = (c: [number, number, number | null], b: [number, number, number | null]) => [
    { key: "control" as const, versionId: "c", visitors: c[0], conversions: c[1], winRate: c[2] },
    { key: "b" as const, versionId: "b", visitors: b[0], conversions: b[1], winRate: b[2] },
  ];
  const ok = W.judgeAbTest({ rows: rows([1000, 100, 0.05], [1000, 150, 0.95]), rule, days: 7 });
  assert.equal(ok.status, "winner");
  assert.equal(ok.winner, "b");
  assert.ok(ok.conditions.every((c) => c.met));
  assert.equal(Math.round(ok.versions.find((v) => v.key === "b")!.uplift! * 100), 50, "提升 = 版本 B 达成率 ÷ 原版 − 1，Kumi 在原始数上算");
  // 看到的人：任一版本 99 → 样本不足、胜率不可用（Ptengine 不算）
  const uu = W.judgeAbTest({ rows: rows([99, 100, null], [1000, 150, null]), rule, days: 30 });
  assert.equal(uu.status, "insufficient");
  assert.equal(uu.winRateAvailable, false);
  assert.deepEqual(uu.conditions.find((c) => c.kind === "visitors"), { kind: "visitors", current: 99, target: 100, met: false });
  assert.equal(uu.versions.find((v) => v.key === "control")!.visitorsShort, 1);
  // 达成：设定 100 时 99 不够；设定 30（下限）时 30 够、29 不够（Ptengine 固定 30）
  assert.equal(W.judgeAbTest({ rows: rows([1000, 99, 0.01], [1000, 150, 0.99]), rule, days: 7 }).status, "insufficient");
  assert.equal(W.judgeAbTest({ rows: rows([1000, 30, 0.01], [1000, 60, 0.99]), rule: { ...rule, minConversions: 30 }, days: 7 }).status, "winner");
  const c29 = W.judgeAbTest({ rows: rows([1000, 29, 0.01], [1000, 60, 0.99]), rule: { ...rule, minConversions: 30 }, days: 7 });
  assert.equal(c29.status, "insufficient");
  assert.equal(c29.versions.find((v) => v.key === "control")!.conversionsShort, 1);
  assert.equal(W.conversionsTarget({ minConversions: 10 }), 30, "设得更低也按 Ptengine 的 30");
  // 天数：6 天 → 等天数（领先但还不是胜者），还要 1 天
  const d6 = W.judgeAbTest({ rows: rows([1000, 100, 0.03], [1000, 150, 0.97]), rule, days: 6 });
  assert.equal(d6.status, "pending");
  assert.equal(d6.leader, "b");
  assert.equal(d6.winner, null);
  assert.equal(d6.estimateDays, 1);
  // 胜率：94% → 等胜率；样本与天数都够了，只差胜率（估不出天数）
  const w94 = W.judgeAbTest({ rows: rows([1000, 100, 0.06], [1000, 150, 0.94]), rule, days: 10 });
  assert.equal(w94.status, "pending");
  assert.equal(w94.onlyWinRateLeft, true);
  assert.deepEqual(w94.conditions.find((c) => c.kind === "win_rate"), { kind: "win_rate", current: 94, target: 95, met: false });
  // 刚好等于门槛（>=）
  assert.equal(W.judgeAbTest({ rows: rows([100, 100, 0.05], [100, 100, 0.95]), rule, days: 7 }).status, "winner");
  // 原版胜出
  assert.equal(W.judgeAbTest({ rows: rows([1000, 150, 0.97], [1000, 100, 0.03]), rule, days: 7 }).winner, "control");
  // 估计：2 天里每版每天 25 人看到、2.5 个达成 → 还差 50 人（2 天）、95 个达成（38 天）→ 38 天
  const est = W.judgeAbTest({ rows: rows([50, 5, null], [50, 5, null]), rule, days: 2 });
  assert.equal(est.estimateDays, 38);
  // 还没有一个达成：估不出
  assert.equal(W.judgeAbTest({ rows: rows([50, 0, null], [50, 0, null]), rule, days: 2 }).estimateDays, null);
  assert.equal(W.testDays("2026-11-20", "2026-11-23"), 4, "首尾两天都算");
  // 样本不够时不找候选（Ptengine judgeWinner：直接 insufficient）：胜率有数也不说谁领先、胜率条件没有现在值
  const early = W.judgeAbTest({ rows: rows([200, 10, 0.1], [200, 40, 0.9]), rule, days: 3 });
  assert.deepEqual([early.status, early.leader, early.conditions.find((c) => c.kind === "win_rate")!.current], ["insufficient", null, null]);
  // 胜率缺的版本跳过（不让整列不可用）
  const half = W.judgeAbTest({ rows: rows([1000, 100, null], [1000, 150, 0.97]), rule, days: 7 });
  assert.deepEqual([half.status, half.winner], ["winner", "b"]);
});

test("insufficient sample shows dash and remaining：样本不够时每版照写看到的人与达成，提升、胜率写「—」并说还差多少；判胜条件逐项给现在 / 门槛与估计天数（两代各一）", async () => {
  for (const v of ["v4", "v5"] as const) {
    const t = await runningTest(`few-${v}`, v);
    await startedDaysAgo(t.testId, 1);
    backend.abData.set(t.control, { views: 40, conversions: 3 });
    backend.abData.set(t.b, { views: 60, conversions: 5 });
    await freshCache();
    const r = await report(t.testId);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.state, "ready", JSON.stringify(r.body.problem));
    const j = r.body.judgement;
    assert.equal(j.status, "insufficient");
    assert.equal(j.days, 2);
    assert.equal(j.winRateAvailable, false);
    const c = j.versions.find((x: any) => x.key === "control");
    const b = j.versions.find((x: any) => x.key === "b");
    assert.deepEqual([c.visitors, c.conversions, c.visitorsShort, c.conversionsShort], [40, 3, 60, 97]);
    assert.deepEqual([b.visitors, b.conversions, b.visitorsShort, b.conversionsShort], [60, 5, 40, 95]);
    assert.deepEqual(j.conditions.map((x: any) => [x.kind, x.current, x.target, x.met]), [["days", 2, 7, false], ["visitors", 40, 100, false], ["conversions", 3, 100, false], ["win_rate", null, 95, false]]);
    assert.ok(j.estimateDays > 0);
    // 界面：数照写、提升 / 胜率写「—」、旁边说还差多少
    const cells = RM.versionCells(b, j);
    assert.equal(cells.visitors, "60");
    assert.equal(cells.rate, "8.33%");
    assert.equal(cells.uplift, RM.DASH);
    assert.equal(cells.winRate, RM.DASH);
    assert.equal(cells.short, "还差 40 人看到、还差 95 个达成");
    assert.equal(RM.versionCells(c, j).uplift, "基准");
    assert.deepEqual(RM.conditionView(j.conditions[1]).value, "40 / 100 人");
    assert.match(RM.estimateLine(j)!, /大约再过 \d+ 天/);
    // 样本够了：数都给
    backend.abData.set(t.control, { views: 1000, conversions: 100 });
    backend.abData.set(t.b, { views: 1000, conversions: 130 });
    await freshCache();
    const full = (await report(t.testId, undefined, "?refresh=1")).body.judgement;
    assert.equal(full.status, "pending", "天数还不够");
    assert.equal(full.winRateAvailable, true);
    const fb = full.versions.find((x: any) => x.key === "b");
    assert.equal(RM.versionCells(fb, full).uplift, "+30%");
    assert.equal(RM.versionCells(fb, full).winRate, "80%");
    // 刷新每分钟一次（跨节点计数）
    const again = await report(t.testId, undefined, "?refresh=1");
    assert.equal(again.status, 429);
    assert.equal(again.body.code, "abtest_report_throttled");
  }
});

test("report reads abtest scenario only：5.0 读 data-query experience_abtest_report、4.0 读 getMultiVersionDetailReport，带测试绑着的目标与发布那天到今天；从不读 experience_report", async () => {
  for (const v of ["v5", "v4"] as const) {
    const t = await runningTest(`scen-${v}`, v);
    await startedDaysAgo(t.testId, 3);
    await freshCache();
    const n = backend.calls.length;
    const r = await report(t.testId);
    assert.equal(r.body.state, "ready", JSON.stringify(r.body.problem));
    const calls = backend.calls.slice(n);
    assert.ok(!calls.some((c) => c.body?.scenario === "experience_report"), "不读站内触达的整体报告");
    const start = addDays(today(), -3);
    if (v === "v5") {
      const q = calls.find((c) => c.body?.scenario === "experience_abtest_report")!;
      assert.ok(q, "5.0 读 experience_abtest_report");
      assert.equal(q.body.params.experienceId, t.engageId);
      assert.deepEqual(q.body.params.timeRange, { key: "custom", startTime: start, endTime: today() });
    } else {
      const q = calls.find((c) => /getMultiVersionDetailReport\s*\(/.test(String(c.body?.query ?? "")))!;
      assert.ok(q, "4.0 读 4.0 A/B 分析");
      const w = q.body.variables.where;
      assert.equal(w.engageID, t.engageId);
      assert.equal(w.goalID, CTA_GOAL.goal_id, "按测试绑着的目标");
      assert.equal(w.startTime, start.replace(/-/g, "/"));
    }
    assert.equal(r.body.goal.id, CTA_GOAL.goal_id);
    assert.equal(r.body.goal.name, "领取点击");
    assert.equal(r.body.judgement.days, 4);
  }
  // 草稿：还没有报告，不问 Ptengine
  const d = await readyTest("scen-draft", "v4");
  const n = backend.calls.length;
  assert.equal((await report(d.testId)).body.state, "not_started");
  assert.equal(reportCalls(n).length, 0);
});

test("daily sync writes ontology and survives restart：日成绩写进「A/B 测试」「测试版本」「测试日成绩」（写法与落地页每日数据相同，幂等）；已定稿的日子不再取；认领它的节点死了别的节点接着写，不重复", async () => {
  const t = await runningTest("daily", "v4");
  await startedDaysAgo(t.testId, 3);
  const days = [3, 2, 1, 0].map((n) => addDays(today(), -n));
  backend.abData.set(t.control, { views: 0, conversions: 0, days: Object.fromEntries(days.map((d) => [d, { views: 100, conversions: 10 }])) });
  backend.abData.set(t.b, { views: 0, conversions: 0, days: Object.fromEntries(days.map((d) => [d, { views: 100, conversions: 15 }])) });
  await freshCache();
  // 发布成功时已经排上了（马上跑一次）
  const job = await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId);
  assert.ok(job, "发布成功后排了日成绩同步");
  const n0 = backend.calls.length;
  const r1 = await O.runAbDaily(ws, t.testId, job!.payload);
  assert.deepEqual(r1.wrote.days, days, "从发布那天到今天逐天写");
  assert.equal(r1.payload!.done, days[1], "最近两天不定稿");
  const test = (await objectsOf(AB_TEST_TYPE, t.testId))[0];
  assert.deepEqual([test.status, test.judgement, test.days, test.name, test.page_id, test.site, test.goal, test.owner], ["running", "insufficient", 4, "「daily」A/B 测试", t.pageId, t.prof.sid, "领取点击", owner]);
  const vs = await objectsOf(AB_VARIANT_TYPE, t.testId);
  assert.deepEqual(vs.map((x: any) => [x.variant, x.visitors, x.conversions, x.conversion_rate]).sort(), [["b", 400, 60, 15], ["control", 400, 40, 10]]);
  const ds = await objectsOf(AB_DAILY_TYPE, t.testId);
  assert.equal(ds.length, 8, "4 天 × 2 个版本");
  assert.deepEqual(ds.filter((x: any) => x.day === days[0]).map((x: any) => [x.variant, x.visitors, x.conversions]).sort(), [["b", 100, 15], ["control", 100, 10]]);
  assert.equal(reportCalls(n0).length, 5, "整段一次 + 每天一次");
  // 重启：认领它的节点死了（心跳过期）；调度器回收后接着做——已定稿的日子不再取、对象不重复
  await repo(ScheduledJobs).update({ workspaceId: ws, kind: O.ABTEST_DAILY_JOB, key: t.testId }, { status: "running", instanceId: "dead-node", heartbeatAt: Date.now() - 60 * 60_000, payload: JSON.stringify(r1.payload), nextRunAt: Date.now() - 1000 });
  await freshCache();
  const n1 = backend.calls.length;
  for (let i = 0; i < 5; i++) await sched._tickSchedulerOnce(Date.now() + 10 * 60_000 * (i + 1));
  const after = await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId);
  assert.equal(after?.status, "idle", "接手做完、排下一次");
  const dayCalls = reportCalls(n1).filter((c) => (c.body?.variables?.where?.startTime ?? "") === (c.body?.variables?.where?.endTime ?? "-"));
  assert.ok(dayCalls.every((c) => c.body.variables.where.startTime >= days[2].replace(/-/g, "/")), "已定稿的日子不再取");
  assert.equal((await objectsOf(AB_DAILY_TYPE, t.testId)).length, 8, "对象编号由测试 + 版本 + 日期定：不重复");
  assert.equal((await objectsOf(AB_VARIANT_TYPE, t.testId)).length, 2);
  // 本体：「A/B 测试」连上「落地页」（两边都在时）
  const def = (await getOntology(ctx, "core")).data.published as any;
  assert.ok(def.types.some((x: any) => x.name === AB_TEST_TYPE) && def.types.some((x: any) => x.name === AB_DAILY_TYPE));
  if (def.types.some((x: any) => x.name === "landing_page")) assert.ok(def.links.some((l: any) => l.name === AB_PAGE_LINK));
});

test("win reminder fires once：测试开始时建好「A/B 测试判出胜者」规则（只建一次）；判出胜者只提醒一次（发给建测试的人），通知直接给「推全版本 B」打开这个测试的结论处", async () => {
  const t = await runningTest("winner", "v4");
  const tpl = JSON.stringify(R.RULE_TEMPLATES.ab_test_winner.when);
  const rules = (await repo(OntoRules).find({ where: { workspaceId: ws } })).filter((r) => r.when === tpl);
  assert.equal(rules.length, 1, "规则模板只建一次");
  const t2 = await runningTest("winner2", "v4");
  assert.equal((await repo(OntoRules).find({ where: { workspaceId: ws } })).filter((r) => r.when === tpl).length, 1, "第二个测试开始时不再建");
  await startedDaysAgo(t.testId, 8);
  backend.abData.set(t.control, { views: 2000, conversions: 200 });
  backend.abData.set(t.b, { views: 2000, conversions: 260 });
  backend.abProb = 0.97;
  await freshCache();
  const job = await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId);
  await O.runAbDaily(ws, t.testId, job!.payload);
  const obj = (await objectsOf(AB_TEST_TYPE, t.testId))[0];
  assert.deepEqual([obj.judgement, obj.winner, obj.win_rate], ["winner", "b", 97]);
  const notes = async () => (await repo(Notifications).find({ where: { workspaceId: ws, kind: "ontology_rule" } })).map((n) => JSON.parse(n.data)).filter((d: any) => d.ruleId === rules[0]!.id);
  const id = await coreId();
  const day = 86_400_000;
  await R.checkDueRules(ctx, id, Date.now() + day);
  await R.checkDueRules(ctx, id, Date.now() + 2 * day);
  assert.ok(obj.winner_found_at, "第一次判出胜者的时间记下了");
  // 数据波动：胜率掉回 90%（等胜率）→ 判胜进度变回去，但「判出胜者时间」不清掉；再回到 97% 也不再提醒
  backend.abProb = 0.9;
  await freshCache();
  await O.runAbDaily(ws, t.testId, (await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId))!.payload);
  const flipped = (await objectsOf(AB_TEST_TYPE, t.testId))[0];
  assert.deepEqual([flipped.judgement, flipped.winner_found_at], ["pending", obj.winner_found_at]);
  await R.checkDueRules(ctx, id, Date.now() + 3 * day);
  backend.abProb = 0.97;
  await freshCache();
  await O.runAbDaily(ws, t.testId, (await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId))!.payload);
  await R.checkDueRules(ctx, id, Date.now() + 4 * day);
  assert.equal((await rowOf(t.testId)).wonAt, Date.parse(obj.winner_found_at), "行上记的就是第一次的时间");
  const list = await notes();
  assert.equal(list.length, 1, "同一个测试只提醒一次（判胜进度来回也一样）");
  assert.equal(list[0].count, 1);
  assert.equal(list[0].type, AB_TEST_TYPE);
  assert.deepEqual(list[0].items[0].asset, { kind: "ab_test", id: t.testId, intent: "promote" }, "通知上直接打开这个测试、停在结论处");
  const n = (await repo(Notifications).find({ where: { workspaceId: ws, kind: "ontology_rule" } })).find((x) => JSON.parse(x.data).ruleId === rules[0]!.id)!;
  assert.equal(n.userId, owner, "发给建测试的人（负责人）");
  // 人删掉这条模板规则：记进本体设置，之后的同步、新测试都不再建回
  assert.equal((await app.request(`/ontology/rules/${rules[0]!.id}`, "DELETE")).status, 200);
  assert.deepEqual((await getOntology(ctx, "core")).data.settings?.ruleTemplatesOff, ["ab_test_winner"]);
  await O.runAbDaily(ws, t2.testId, (await sched.getJob(ws, O.ABTEST_DAILY_JOB, t2.testId))!.payload);
  assert.equal(await O.ensureAbOntology(ctx, "zh"), true);
  assert.equal((await repo(OntoRules).find({ where: { workspaceId: ws } })).filter((r) => r.when === tpl).length, 0, "删掉的模板规则不再自动建回");
  assert.equal((await report(t2.testId)).body.reminder, null);
  // 设置接口传来的不收（只由服务端写）
  const put = await app.request(`/ontology/${id}`, "PATCH", { settings: { ruleTemplatesOff: [] } });
  assert.ok(put.status < 500, put.text);
  assert.deepEqual((await getOntology(ctx, "core")).data.settings?.ruleTemplatesOff, ["ab_test_winner"]);
});

test("locked blocks reject edits on both variants：测试中改原版里测试中的块 409（编辑器保存、AI 改都一样），版本 B 整个只读；别的块照常改，发布新版本后版本 B 跟着变、Ptengine 里的改动清单不用动；动了测试中的块的版本发不出去", async () => {
  const t = await readyTest("lock", "v4");
  // 发布测试之前原版草稿里先改了首屏（那时还能改）：之后测试中发布这一版会被拒
  const pre = await app.request(`/landing-pages/${t.pageId}`);
  const preDraft = (pre.body.draft as string).replace(">首屏标题<", ">草稿里改了首屏<");
  assert.equal((await app.request(`/landing-pages/${t.pageId}/draft`, "PUT", { baseRev: pre.body.draftRev, source: preDraft })).status, 200);
  await publish(t.testId);
  assert.equal((await pump(t.testId)).status, "running");
  const cur = await app.request(`/landing-pages/${t.pageId}`);
  // 原版：首屏、痛点在测试中（B 改了它们）——再改 409
  const hero = await app.request(`/landing-pages/${t.pageId}/draft`, "PUT", { baseRev: cur.body.draftRev, source: (cur.body.draft as string).replace(">痛点<", ">痛点又改了<") });
  assert.equal(hero.status, 409, hero.text);
  assert.equal(hero.body.code, "abtest_block_locked");
  assert.deepEqual(hero.body.details.blocks, ["pain"]);
  // AI 改（落地页适配器）同样拒
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  await assert.rejects(landingPageAdapter.applyChange(ctx, t.pageId, cur.body.draftRev, [{ op: "set", id: "pain-t", text: "AI 改痛点" }], "改痛点", {}), (e: any) => e.code === "abtest_block_locked");
  // 版本 B：整个只读
  const vs = await app.request(`/ab-tests/${t.testId}/variant`);
  const vput = await app.request(`/ab-tests/${t.testId}/variant`, "PUT", { baseRev: vs.body.rev, source: (vs.body.source as string).replace(">敏感肌也安心<", ">再改<") });
  assert.equal(vput.status, 409);
  assert.equal(vput.body.code, "abtest_variant_locked");
  // 草稿里首屏已经和线上不同（测试开始前改的）：这一版发不出去
  const n0 = backend.calls.length;
  const blocked = await app.request(`/landing-pages/${t.pageId}/publish`, "POST", {});
  assert.equal(blocked.status, 409, blocked.text);
  assert.equal(blocked.body.code, "abtest_block_locked");
  assert.equal((await rowOf(t.testId)).baseVersion, 1);
  // 改回首屏、只改「行动」（不在测试中）：照常保存、发布；版本 B 跟着变，测试中的块不变，Ptengine 不用写
  const c2 = await app.request(`/landing-pages/${t.pageId}`);
  const back = (c2.body.draft as string).replace(">草稿里改了首屏<", ">首屏标题<").replace(">立即领取</a>", ">马上领取</a>");
  const sv = await app.request(`/landing-pages/${t.pageId}/draft`, "PUT", { baseRev: c2.body.draftRev, source: back });
  assert.equal(sv.status, 200, sv.text);
  const pub = await app.request(`/landing-pages/${t.pageId}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const row = await rowOf(t.testId);
  assert.equal(row.baseVersion, pub.body.version, "对照组跟到新版本");
  assert.equal(row.status, "running");
  const b = (await app.request(`/ab-tests/${t.testId}/variant`)).body.source as string;
  assert.ok(b.includes(">马上领取</a>") && b.includes(">敏感肌也安心<") && b.includes(">三天见效<"), "版本 B：行动跟着原版变，测试中的块不变");
  assert.ok(!backend.calls.slice(n0).some((c) => /updateEngageV4|update_experience_creatives/.test(String(c.body?.query ?? c.path ?? ""))), "Ptengine 里的改动清单不用动");
  const live = site(t.pageId);
  assert.ok(live.includes(">马上领取<") && live.includes(">首屏标题<"), "线上原版是新版本");
  // 报告与本体标注「测试期间原版发布过第 N 版」
  assert.deepEqual((await report(t.testId)).body.rebases.map((x: any) => x.version), [pub.body.version]);
  const tobj = (await objectsOf(AB_TEST_TYPE, t.testId))[0];
  assert.ok(String(tobj?.original_releases ?? "").includes(`第 ${pub.body.version} 版`), JSON.stringify(tobj));
  // 换地址、下线照旧不行
  const off = await app.request(`/landing-pages/${t.pageId}/unpublish`, "POST", {});
  assert.equal(off.body.code, "abtest_page_live");
});

test("traffic change and stop require confirmation：改流量、停止都出确认卡（Agent 的卡 Solo、免确认名单都不自动确认）；界面带卡上的指纹才做；改流量保存后重新发布生效；停止 = 停投放 → 页面恢复只有原版 → 可选记结论「未判出胜者」，失败可重试", async () => {
  const t = await runningTest("tc", "v4");
  const kumi = await kumiAgentId(ctx);
  for (const tool of ["abtest_traffic", "abtest_stop"]) await app.request(`/agents/${kumi}/auto-approve`, "POST", { tool });
  for (const [tool, args] of [["abtest_traffic", { id: t.pageId, trafficB: 30 }], ["abtest_stop", { id: t.pageId }]] as const) {
    const n = backend.calls.length;
    script = calls([{ name: tool, args }]);
    const w = await withSolo(async () => app.waitRun(await startRun(t.pageId, "改一下这个测试", { approvalMode: "solo" }), (x) => x.status !== "running"));
    assert.equal(w.status, "awaiting_approval", `${tool} ${w.error}`);
    const act = w.actions.find((a: any) => a.status === "awaiting_approval");
    assert.equal(act.preview.component, tool);
    assert.deepEqual(act.preview.data.blocking, []);
    if (tool === "abtest_traffic") assert.deepEqual([act.preview.data.from, act.preview.data.to], [{ control: 50, b: 50 }, { control: 70, b: 30 }]);
    assert.ok(!backend.calls.slice(n).some((c) => /updateEngageV4|pauseEngageV4|publishEngageV4/.test(String(c.body?.query ?? ""))), "没人确认就不写 Ptengine");
    await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "先不用" });
    await app.waitRun(w.id ?? (act.runId as string)).catch(() => undefined);
  }
  assert.equal((await rowOf(t.testId)).status, "running");
  // 界面：没带 / 带错指纹都不做
  assert.equal((await app.request(`/ab-tests/${t.testId}/traffic`, "POST", { b: 30 })).status, 400);
  const bad = await app.request(`/ab-tests/${t.testId}/traffic`, "POST", { b: 30, fingerprint: "0123456789abcdef" });
  assert.equal(bad.body.code, "abtest_plan_changed");
  // 改流量：确认卡 → 保存 → 重新发布 → 设置跟上
  const tp = (await app.request(`/ab-tests/${t.testId}/traffic-plan?b=30`)).body;
  assert.deepEqual(tp.blocking, []);
  const n = backend.calls.length;
  const go1 = await app.request(`/ab-tests/${t.testId}/traffic`, "POST", { b: 30, fingerprint: tp.fingerprint });
  assert.equal(go1.status, 200, go1.text);
  assert.equal(go1.body.running.action, "traffic");
  for (let i = 0; i < 20 && (await rowOf(t.testId)).stage; i++) await sched._tickSchedulerOnce(Date.now() + 1000);
  const v1 = (await app.request(`/ab-tests/${t.testId}`)).body;
  assert.equal(v1.running, null, JSON.stringify(v1.running));
  assert.deepEqual(v1.settings.traffic, { control: 70, b: 30 });
  const e = backend.engages.get(t.engageId)!;
  assert.deepEqual(e.versions.map((x: any) => [x.controlGroup, x.rate]).sort(), [[false, 0.3], [true, 0.7]]);
  const order = backend.calls.slice(n).map((c) => /\b(updateEngageV4|publishEngageV4)\s*\(/.exec(String(c.body?.query ?? ""))?.[1]).filter(Boolean);
  assert.deepEqual(order, ["updateEngageV4", "publishEngageV4"], "先保存、再发布让它生效");
  // 判出胜者时不收「未判出胜者」：服务端拒（409 abtest_stop_has_winner），Agent 的卡也不出；不记结论照常能停
  await startedDaysAgo(t.testId, 8);
  backend.abData.set(t.control, { views: 2000, conversions: 200 });
  backend.abData.set(t.b, { views: 2000, conversions: 260 });
  backend.abProb = 0.97;
  await freshCache();
  const wp = (await app.request(`/ab-tests/${t.testId}/stop-plan`)).body;
  assert.equal(wp.winner, "b");
  const refused = await app.request(`/ab-tests/${t.testId}/stop`, "POST", { fingerprint: wp.fingerprint, conclusion: true });
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.body.code, "abtest_stop_has_winner");
  {
    const res: string[] = [];
    script = calls([{ name: "abtest_stop", args: { id: t.pageId, conclusion: true } }], res);
    const w = await app.waitRun(await startRun(t.pageId, "停掉，记没测出差别"), (x) => x.status !== "running");
    assert.ok(!w.actions.some((a: any) => a.status === "awaiting_approval"), "不出卡");
    assert.ok(res.some((r) => r.includes("abtest_stop_has_winner")), res.join("\n"));
  }
  {
    script = calls([{ name: "abtest_stop", args: { id: t.pageId } }]);
    const w = await app.waitRun(await startRun(t.pageId, "停掉"), (x) => x.status !== "running");
    const act = w.actions.find((a: any) => a.status === "awaiting_approval");
    assert.equal(act.preview.data.conclusion, false, "工具默认不记结论，卡上照写");
    await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "先不用" });
  }
  await startedDaysAgo(t.testId, 0);
  backend.abData.delete(t.control);
  backend.abData.delete(t.b);
  backend.abProb = 0.8;
  await freshCache();
  // 停止：停投放这一步失败 → 停在那一步、测试还在进行 → 重试做完
  backend.engageFail = { op: "pauseEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 } as any;
  const sp = (await app.request(`/ab-tests/${t.testId}/stop-plan`)).body;
  assert.deepEqual(sp.blocking, []);
  assert.equal((await app.request(`/ab-tests/${t.testId}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: true })).status, 200);
  for (let i = 0; i < 20 && !(await rowOf(t.testId)).error && (await rowOf(t.testId)).stage; i++) await sched._tickSchedulerOnce(Date.now() + 1000);
  const failed = (await app.request(`/ab-tests/${t.testId}`)).body;
  assert.equal(failed.status, "running");
  assert.equal(failed.running.failed.stage, "stop_pause");
  assert.equal((await app.request(`/ab-tests/${t.testId}/running/retry`, "POST", {})).status, 200);
  for (let i = 0; i < 20 && (await rowOf(t.testId)).stage; i++) await sched._tickSchedulerOnce(Date.now() + 1000);
  const stopped = (await app.request(`/ab-tests/${t.testId}`)).body;
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.running, null);
  assert.equal(stopped.conclusion.kind, "no_winner");
  assert.equal(backend.engages.get(t.engageId)!.status, "PAUSE");
  assert.equal(site(t.pageId), t.before, "页面恢复单版编译：与没有测试时逐字节一致");
  assert.equal((await repo(LandingPages).findOneBy({ id: t.pageId }))!.publishedVersion, 1);
  // 结束后：页面解冻、本体里的测试跟上（马上排了同步）
  await O.runAbDaily(ws, t.testId, (await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId))?.payload);
  const obj = (await objectsOf(AB_TEST_TYPE, t.testId))[0];
  assert.deepEqual([obj.status, obj.conclusion], ["stopped", "no_winner"]);
  assert.ok(obj.ended_at);
});

test("open-in-ptengine visibility by engage version：4.0 记录都给（老界面 /app/<sid>/experience/<id>/abTest）；5.0 记录只对开了新版分析的档案给（/ai/<sid>/experience/<id>）", async () => {
  const v4 = await runningTest("open4", "v4");
  const u4 = (await report(v4.testId)).body.openInPtengine as string;
  assert.ok(u4.endsWith(`/app/${v4.prof.sid}/experience/${v4.engageId}/abTest`), u4);
  const v5 = await runningTest("open5", "v5", { site: "open5" });
  const u5 = (await report(v5.testId)).body.openInPtengine as string;
  assert.ok(u5.endsWith(`/ai/${v5.prof.sid}/experience/${v5.engageId}`), u5);
  await repo(PtengineProfiles).update({ id: v5.prof.id }, { v5Status: "not_enabled" });
  assert.equal((await report(v5.testId)).body.openInPtengine, null, "老界面看不到 5.0 记录：没开新版分析的不给");
  await repo(PtengineProfiles).update({ id: v5.prof.id }, { v5Status: "enabled" });
});

test("preview link for version B while running：测试中时「在网站上看版本 B」= 页面线上地址 + Ptengine 签的预览 key（两代各一）；草稿 / 结束后 409；查看者拿不到", async () => {
  for (const v of ["v4", "v5"] as const) {
    const t = await runningTest(`preview-${v}`, v, v === "v5" ? { site: "preview5" } : {});
    const page = (await repo((await import("../server/db/entities.ts")).LandingPages).findOneBy({ id: t.pageId }))!;
    const n = backend.calls.length;
    const r = await app.request(`/ab-tests/${t.testId}/preview`, "POST", {});
    assert.equal(r.status, 200, r.text);
    const u = new URL(r.body.url);
    assert.equal(`${u.origin}${u.pathname}`, String(page.publishedUrl).replace(/\?.*$/, ""), r.body.url);
    assert.match(u.searchParams.get("preview_ptx_token") ?? "", /^v\d+-/);
    assert.equal(u.searchParams.get("pt_sid"), t.prof.sid);
    assert.equal(u.searchParams.get("hasInline"), "1");
    const calls = backend.calls.slice(n);
    assert.ok(v === "v4" ? calls.some((c) => /previewKey\s*\(/.test(String(c.body?.query ?? ""))) : calls.some((c) => /preview_inline_version/.test(c.path)), JSON.stringify(calls.map((c) => c.path)));
    // 预览不改记录：版本、流量、状态都不动
    assert.equal(backend.engages.get(t.engageId)!.status, "RUNNING");
    const viewer = await app.addMember("viewer");
    assert.ok([403, 404].includes((await app.request(`/ab-tests/${t.testId}/preview`, "POST", {}, viewer)).status));
  }
  const d = await readyTest("preview-draft", "v4");
  const r = await app.request(`/ab-tests/${d.testId}/preview`, "POST", {});
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, "abtest_preview_unavailable");
});

test("report hidden without page view：看不到页面的人看不到报告（404）；看得到页面但档案没共享给他：不给数，说明原因", async () => {
  const t = await runningTest("acl", "v4");
  const viewer = await app.addMember("viewer");
  assert.ok([403, 404].includes((await report(t.testId, viewer)).status));
  assert.ok([403, 404].includes((await app.request(`/ab-tests/${t.testId}/stop-plan`, "GET", undefined, viewer)).status));
  await updateRows("assets", { id: t.pageId }, { visibility: "view" });
  const profVis = (await repo((await import("../server/db/entities.ts")).Assets).findOneBy({ id: t.prof.id }))!.visibility;
  await updateRows("assets", { id: t.prof.id }, { visibility: "private" });
  const r = await report(t.testId, viewer);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state, "unavailable");
  assert.equal(r.body.problem.code, "abtest_profile_no_access");
  assert.equal(r.body.judgement, null);
  // 查看者也不能改流量 / 停止
  assert.ok([403, 404].includes((await app.request(`/ab-tests/${t.testId}/traffic-plan?b=30`, "GET", undefined, viewer)).status));
  await updateRows("assets", { id: t.pageId }, { visibility: "private" });
  await updateRows("assets", { id: t.prof.id }, { visibility: profVis });
});

test("区块成绩按版本切：开关打开后 Kumi 把版本 B 的区块写进 Ptengine 里版本 B 的配置桶；报告按版本对比每一块的流失率，给差最大的那一句", async () => {
  process.env.PTENGINE_BLOCK_CONFIG_WRITE = "on";
  M._setBlockMeasurerForTests(async (input: { pageUrl: string; resources: { url: string; body: Uint8Array }[] }) => {
    const index = input.resources.find((r) => r.url === new URL("index.html", input.pageUrl).toString())!;
    const ids = [...new TextDecoder().decode(index.body).matchAll(/data-pt-block="([^"]+)"/g)].map((m) => m[1]!);
    const at = (h: number) => ids.map((id, i) => ({ id, yStart: 50 + i * h, yEnd: 50 + (i + 1) * h }));
    return { PC: { width: 1440, height: 50 + ids.length * 400, stable: true, blocks: at(400) }, MOBILE: { width: 375, height: 50 + ids.length * 600, stable: true, blocks: at(600) } };
  });
  try {
    const t = await runningTest("blocks", "v5", { site: "blocks5" });
    for (let i = 0; i < 10; i++) await sched._tickSchedulerOnce(Date.now() + 1000 * (i + 1));
    const row = await rowOf(t.testId);
    assert.ok(row.variantBlocksSha, "版本 B 的区块配置写好了");
    const bucket = [...backend.slpo.values()].filter((c) => c.engageVersion === t.b);
    assert.equal(bucket.length, 2, "PC、手机各一份，在版本 B 的桶里");
    assert.ok([...backend.slpo.values()].some((c) => (c.engageVersion ?? "") === "" && c.blocks.length), "页面本身的配置照旧");
    for (const [v, exits] of [[t.control, 300], [t.b, 210]] as const) for (const dev of ["pc", "phone"]) backend.abBlockData.set(`${v}|${dev}|首屏`, { impressions: 1000, exits: dev === "phone" ? exits : 10, staySec: 3 });
    await freshCache();
    const r = (await report(t.testId)).body;
    assert.equal(r.blocks.state, "ready", JSON.stringify(r.blocks));
    assert.equal(r.blocks.device, "pc", "两台设备曝光一样多时取先看的那台");
    assert.equal(RM.blockHeadline({ ...r.blocks, device: "phone", headline: { blockId: "hero", name: "首屏", delta: -9 } }), "版本 B 的「首屏」流失率低 9 个百分点（手机）");
    const phone = await (await import("../server/landing-pages/block-metrics.ts")).variantBlockMetrics(ctx, row, { id: t.engageId, versions: [{ id: t.control, control: true }, { id: t.b, control: false }] }, { start: today(), end: today() });
    assert.equal(phone.state, "ready");
    // 删除测试：版本 B 那一桶由 Kumi 写的区块排清理并删掉；页面本身的配置不动
    const sp = (await app.request(`/ab-tests/${t.testId}/stop-plan`)).body;
    assert.equal((await app.request(`/ab-tests/${t.testId}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: false })).status, 200);
    for (let i = 0; i < 20 && (await rowOf(t.testId)).stage; i++) await sched._tickSchedulerOnce(Date.now() + 1000);
    assert.equal((await rowOf(t.testId)).status, "stopped");
    const { purgeAsset } = await import("../server/assets/repo.ts");
    await purgeAsset({ ...ctx, system: true }, t.testId);
    const cleanup = (await repo(ScheduledJobs).find({ where: { workspaceId: ws, kind: B.BLOCK_CLEANUP_JOB } })).find((j) => JSON.parse(j.payload ?? "{}").engageVersion === t.b);
    assert.ok(cleanup, "删除测试时排了版本 B 那一桶的清理");
    await B.runBlockCleanup(ws, cleanup!.payload);
    assert.ok([...backend.slpo.values()].filter((c) => c.engageVersion === t.b).every((c) => c.blocks.length === 0), "版本 B 那一桶的区块删掉了");
    assert.ok([...backend.slpo.values()].some((c) => (c.engageVersion ?? "") === "" && c.blocks.length), "页面本身的配置不动");
  } finally {
    delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
    M._setBlockMeasurerForTests(null);
  }
});

test("评审修正：判胜条件逐项退回默认、胜率门槛与天数写进 4.0 记录（与 Ptengine calculateConfidence / calculateDays 一致）；改动清单差异按种类分开；版本 B 新块挨着的原版块", async () => {
  const S = await import("../shared/abtests/schema.ts");
  // 库里旧数据里「每版至少达成」不合法（低于 30）：只把这一项退回默认，人设的天数与胜率门槛留着
  assert.deepEqual(S.settingsOfRow(JSON.stringify({ winRule: { minConversions: 10, minDays: 14, minWinRate: 97 } })).winRule, { minConversions: 100, minDays: 14, minWinRate: 97 });
  assert.equal(S.abWinRuleSchema.safeParse({ minConversions: 100, minDays: 7, minWinRate: 95.5 }).success, false, "胜率门槛是整数（Ptengine 存 tinyint）");
  // 4.0 发布：判胜条件写成记录上的 calculateConfidence / calculateDays
  const r = await readyTest("calc", "v4");
  assert.equal((await app.request(`/ab-tests/${r.testId}`, "PATCH", { settings: { winRule: { minConversions: 100, minDays: 14, minWinRate: 97 } } })).status, 200);
  await publish(r.testId);
  const done = await pump(r.testId);
  assert.equal(done.status, "running");
  const e = backend.engages.get(done.engageId)!;
  assert.deepEqual([e.calculateConfidence, e.calculateDays], [97, 14]);
  // 差异种类：结构一样、只是 HTML 变了 → 返回内容变了的块；结构不同 → null
  const L = await import("../server/abtests/live.ts");
  const content = (sel: string, html: string, mode = 0) => ({ type: 54, elementContent: { identifier: { type: 1, string: sel }, selector: { type: 1, string: sel }, continueUndo: { type: 8, boolean: false }, html: { type: 1, string: html }, mode } });
  const a = [content('[data-pt-id="hero"]', '<section data-pt-id="hero">旧</section>'), content('[data-pt-id="pain"]', '<section data-pt-id="new1">新块</section>', 4)];
  assert.deepEqual(L.outputOnlyChanged(a, [content('[data-pt-id="hero"]', '<section data-pt-id="hero" class="x">旧</section>'), a[1]]), ["hero"]);
  assert.deepEqual(L.outputOnlyChanged(a, [a[0], content('[data-pt-id="pain"]', '<section data-pt-id="new1">新块 2</section>', 4)]), ["new1"], "插入写的是锚点，取新块自己的编号");
  assert.equal(L.outputOnlyChanged(a, [a[0], content('[data-pt-id="cta"]', '<section data-pt-id="new1">新块</section>', 4)]), null, "锚点换了：结构不同");
  assert.equal(L.outputOnlyChanged(a, [a[0]]), null);
  // 版本 B 新块挨着的原版块（测试中在原版里删掉或挪走它会让改动清单对不上）
  const V = await import("../server/abtests/variant.ts");
  const base = PAGE("x");
  const variant = base.replace('<section data-pt-id="cta"', '<section data-pt-id="proof" data-pt-name="口碑"><h2>口碑</h2></section><section data-pt-id="cta"');
  assert.deepEqual(V.anchorBlocks(base, variant), [{ id: "pain", name: "痛点", for: ["口碑"] }]);
  const ch = await app.request(`/ab-tests/${r.testId}/changes`);
  assert.deepEqual(ch.body.anchors, [], "只改了块、没加块：没有参照块");
  // 接口：版本 B 加了一块（草稿时）→ anchors 写出它挨着的原版块
  const r2 = await readyTest("anchor", "v4");
  const vs = await app.request(`/ab-tests/${r2.testId}/variant`);
  const added = (vs.body.source as string).replace('<section data-pt-id="cta"', '<section data-pt-id="proof" data-pt-name="口碑"><h2>口碑</h2></section><section data-pt-id="cta"');
  assert.notEqual(added, vs.body.source, "版本 B 里找得到「行动」块");
  assert.equal((await app.request(`/ab-tests/${r2.testId}/variant`, "PUT", { baseRev: vs.body.rev, source: added })).status, 200);
  assert.deepEqual((await app.request(`/ab-tests/${r2.testId}/changes`)).body.anchors, [{ id: "pain", name: "痛点", for: ["口碑"] }]);
});

test("本体还没有 A/B 测试类型：测试面板与本体页写明原因与谁能处理；发布的人不能改本体时系统把数据包升级放进草稿；类型发布后日成绩自动补齐（结束了的测试也补）", async () => {
  const t = await runningTest("onto-note", "v4");
  const { Users } = await import("../server/db/entities.ts");
  const ownerName = (await repo(Users).findOneBy({ id: owner }))!.name;
  // 公共本体去掉 A/B 测试的三个类型（模拟升级被拒掉）
  const AB = new Set([AB_TEST_TYPE, AB_VARIANT_TYPE, AB_DAILY_TYPE]);
  const cur = (await getOntology(ctx, "core")).data;
  const pub = cur.published!;
  const refsAb = (x: unknown) => /"ab_test(_variant|_daily)?"/.test(JSON.stringify(x)) || /^(ab_|ptengine_abtest)/.test(String((x as any)?.name ?? ""));
  const stripped = Object.fromEntries(Object.entries(pub).map(([k, v]) => [k, Array.isArray(v) ? v.filter((x) => !refsAb(x)) : v])) as typeof pub;
  await saveDraft(ctx, "core", { definition: stripped, expectedDraftHash: cur.draftHash });
  await publishOntology(ctx, "core");
  await freshCache();
  const missing = (await report(t.testId)).body.ontology;
  assert.deepEqual(missing, { state: "missing", publishers: [ownerName], canPublish: true });
  // 数据包记录是旧版本、发布的人（编辑者）对公共本体没有编辑权限：系统身份把升级放进草稿
  const editorsBefore = new Set((await repo(Memberships).find({ where: { workspaceId: ws, role: "editor" } })).map((m) => m.userId));
  const edCookie = await app.addMember("editor");
  const edId = (await repo(Memberships).find({ where: { workspaceId: ws, role: "editor" } })).find((m) => !editorsBefore.has(m.userId))!.userId;
  const edCtx = { workspaceId: ws, userId: edId, role: "editor" as const };
  {
    const { lockOntology, writeOntology } = await import("../server/ontology/defs.ts");
    const { getAsset } = await import("../server/assets/repo.ts");
    const { transaction } = await import("../server/store");
    const sys = { workspaceId: ws, userId: "", role: "owner" as const, system: true };
    const id = await coreId();
    await transaction(async () => {
      await lockOntology(sys, id);
      const a = await getAsset(sys, id, { kinds: ["ontology"] });
      const s0 = (a.data as any).settings;
      await writeOntology(sys, a, { settings: { ...s0, packs: { ...s0.packs, ptengine: { version: "3", at: Date.now() } } } } as never, "edit");
    });
  }
  assert.equal(await O.ensureAbOntology(edCtx, "zh"), false);
  const draft = (await getOntology(ctx, "core")).data.draft!;
  assert.ok(draft.types.some((x: any) => x.name === AB_TEST_TYPE), "升级进了草稿");
  const drafted = (await report(t.testId)).body.ontology;
  assert.deepEqual([drafted.state, drafted.canPublish, drafted.publishers], ["draft", true, [ownerName]]);
  await updateRows("assets", { id: t.pageId }, { visibility: "view" });
  const asEditor = (await report(t.testId, edCookie)).body.ontology;
  assert.deepEqual([asEditor?.state, asEditor?.canPublish, asEditor?.publishers], ["draft", false, [ownerName]], "不能发布的人看到找谁");
  await updateRows("assets", { id: t.pageId }, { visibility: "private" });
  const detail = await app.request(`/ontology/core`, "GET", undefined, edCookie);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.body.canPublish, false);
  assert.deepEqual(detail.body.packPublishers, [ownerName], "本体页「待处理」写明找谁发布");
  // 先停掉测试（结束了的也要补）；再发布本体 → 发布过的测试都排一次同步 → 日成绩补齐
  const sp = (await app.request(`/ab-tests/${t.testId}/stop-plan`)).body;
  assert.equal((await app.request(`/ab-tests/${t.testId}/stop`, "POST", { fingerprint: sp.fingerprint, conclusion: false })).status, 200);
  for (let i = 0; i < 20 && (await rowOf(t.testId)).stage; i++) await sched._tickSchedulerOnce(Date.now() + 1000);
  const idle = await O.runAbDaily(ws, t.testId, (await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId))?.payload);
  assert.equal(idle.nextRunAt, null, "结束了、本体里没有类型：先不等");
  await sched.removeJob(ws, O.ABTEST_DAILY_JOB, t.testId);
  await publishOntology(ctx, "core");
  const job = await sched.getJob(ws, O.ABTEST_DAILY_JOB, t.testId);
  assert.ok(job, "类型发布后排了同步");
  await freshCache();
  await O.runAbDaily(ws, t.testId, job!.payload);
  assert.equal((await objectsOf(AB_TEST_TYPE, t.testId))[0]?.status, "stopped");
  assert.ok((await objectsOf(AB_DAILY_TYPE, t.testId)).length >= 2, "日成绩从第一天补上");
  assert.equal((await report(t.testId)).body.ontology, null);
});

test("新版（5.0）测试的胜率门槛与天数由 Ptengine 固定（95% / 7 天）：设置只读、接口与工具拒改（abtest_v5_win_rule_fixed）、面板与本体按同一口径判", async () => {
  const S = await import("../shared/abtests/schema.ts");
  assert.deepEqual(S.AB_V5_FIXED_WIN, { minWinRate: 95, minDays: 7 }, "Ptengine engagev4.service.ts DEFAULT_CALCULATE_CONFIDENCE / DAYS");
  const r = await readyTest("v5-fixed", "v5", { site: "v5fixed" });
  const bad = await app.request(`/ab-tests/${r.testId}`, "PATCH", { settings: { winRule: { minConversions: 100, minDays: 14, minWinRate: 97 } } });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.body.code, "abtest_v5_win_rule_fixed");
  assert.deepEqual(bad.body.details.fixed, { minWinRate: 95, minDays: 7 });
  const good = await app.request(`/ab-tests/${r.testId}`, "PATCH", { settings: { winRule: { minConversions: 200, minDays: 7, minWinRate: 95 } } });
  assert.equal(good.status, 200, good.text);
  assert.deepEqual(good.body.settings.winRule, { minConversions: 200, minDays: 7, minWinRate: 95 }, "每版至少达成照常可改");
  // Agent 的 abtest_update 同样拒
  const res: string[] = [];
  script = calls([{ name: "abtest_update", args: { id: r.pageId, winRule: { minConversions: 100, minDays: 3, minWinRate: 90 } } }], res);
  await app.waitRun(await startRun(r.pageId, "把判胜门槛调低一点"), (x) => x.status !== "running");
  assert.ok(res.some((x) => x.includes("abtest_v5_win_rule_fixed")), res.join("\n"));
  // 库里存着别的值（旧数据）也按固定值判：报告的 rule、判胜、本体都是 95 / 7
  await publish(r.testId);
  const done = await pump(r.testId);
  assert.equal(done.status, "running");
  const e = backend.engages.get(done.engageId)!;
  await repo(AbTests).update({ id: r.testId }, { settings: JSON.stringify({ ...done.settings, winRule: { minConversions: 100, minDays: 30, minWinRate: 99 } }) });
  await startedDaysAgo(r.testId, 8);
  backend.abData.set(e.versions.find((x: any) => x.controlGroup)!.id, { views: 2000, conversions: 200 });
  backend.abData.set(variantOf(e).id, { views: 2000, conversions: 260 });
  backend.abProb = 0.97;
  await freshCache();
  const rep = (await report(r.testId)).body;
  assert.deepEqual([rep.rule.minWinRate, rep.rule.minDays], [95, 7]);
  assert.equal(rep.judgement.status, "winner", "97% ≥ 95%、9 天 ≥ 7 天");
  assert.deepEqual([(await app.request(`/ab-tests/${r.testId}`)).body.settings.winRule.minWinRate, (await app.request(`/ab-tests/${r.testId}`)).body.settings.winRule.minDays], [95, 7]);
  await O.runAbDaily(ws, r.testId, (await sched.getJob(ws, O.ABTEST_DAILY_JOB, r.testId))?.payload);
  assert.equal((await objectsOf(AB_TEST_TYPE, r.testId))[0]?.judgement, "winner");
  assert.deepEqual(S.settingsOfRow(JSON.stringify({ winRule: { minConversions: 100, minDays: 30, minWinRate: 99 } }), "v4").winRule, { minConversions: 100, minDays: 30, minWinRate: 99 }, "4.0 照用人设的");
});
