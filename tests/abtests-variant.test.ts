/**
 * A/B 测试资产、版本 B（同页修订分支）与前提检查（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 19；server/abtests/*）。
 * 假 Cloudflare（脚本 + 自定义主机名 + KV）+ 假 DNS 文件 + 假 Ptengine 后端（档案套餐 getProfileNpPackageInfo 按 backend 源码语义建模）。
 * 不调用任何 Ptengine 写接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ABTEST_V4;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-abtests-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "ab-token", accountId: "acc-ab", namespace: "ns-ab", zoneId: "zone-ab", kvNamespace: "kv-ab" };
const TARGET = "domains.kumi-ab.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-ab.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("abtests-variant");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await backend.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, AbTests, ModuleRevisions, LandingPages, Assets } = await import("../server/db/entities.ts");
const DS = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { clearLiveCache } = await import("../server/ontology/live-cache.ts");
const { getBlobText } = await import("../server/blobs/store.ts");
const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
const AB = await import("../server/abtests/service.ts");
const { engageVersionFor } = await import("../server/abtests/prereq.ts");
const { changedBlocks, composeVariant } = await import("../server/abtests/variant.ts");
const SCH = await import("../shared/abtests/schema.ts");
const { abtestConfigErrors } = await import("../server/config.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";

const dns: Record<string, unknown> = {};
async function activeDomain(host: string, profileAssetId: string | null = null): Promise<string> {
  const r = await app.request("/domains", "POST", { host, ...(profileAssetId ? { profileAssetId } : {}) });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await DS.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await DS.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}
const covered = (domainId: string) => repo(Domains).update({ id: domainId }, { ptengineReg: "covered" });
let seq = 0;
async function seedProfile(name: string): Promise<{ id: string; sid: string }> {
  const sid = `ab${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}

type Sec = { id: string; name: string };
const THEME = "@theme { }";
const source = (title: string, secs: Sec[], theme = THEME) =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">${theme}</style></head><body data-pt-id="root">` +
  secs.map((s) => `<section data-pt-id="${s.id}" data-pt-name="${s.name}"><div data-pt-type="container" data-pt-id="${s.id}-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="${s.id}-t">${s.name}</h2></div></section>`).join("") +
  `</body></html>`;
type As = { cookie: string } | undefined;
async function newPage(name: string, secs: Sec[], as?: As): Promise<string> {
  const r = await app.request("/landing-pages", "POST", { name }, as);
  assert.equal(r.status, 200, r.text);
  const s = await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: source(name, secs) }, as);
  assert.equal(s.status, 200, s.text);
  return r.body.id as string;
}
async function publishOk(id: string, body: Record<string, unknown> = {}): Promise<void> {
  const r = await app.request(`/landing-pages/${id}/publish`, "POST", body);
  assert.equal(r.status, 200, r.text);
}
const SECS: Sec[] = [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "cta", name: "行动" }];
/** 能做 A/B 测试的页面：档案 + 已覆盖的域名 + 发布在域名上 */
async function readyPage(host: string, secs: Sec[] = SECS): Promise<{ id: string; prof: { id: string; sid: string }; domainId: string }> {
  const prof = await seedProfile(`${host} 档案`);
  const d = await activeDomain(host, prof.id);
  await covered(d);
  const id = await newPage(host, secs);
  await publishOk(id, { domainId: d, path: "/" });
  return { id, prof, domainId: d };
}
const prereq = async (id: string, as?: As) => {
  const r = await app.request(`/landing-pages/${id}/ab-test-prereq`, "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
async function createTest(pageId: string, as?: As): Promise<any> {
  const r = await app.request(`/landing-pages/${pageId}/ab-tests`, "POST", {}, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const pageRow = async (id: string) => (await repo(LandingPages).findOneBy({ id }))!;
const variantOf = async (testId: string) => {
  const r = await app.request(`/ab-tests/${testId}/variant`);
  assert.equal(r.status, 200, r.text);
  return r.body as { rev: number; source: string };
};

test("prereq order and actions：Kumi 地址 / 没绑档案 / 等待登记 / 需要重新连接 / 套餐不含 / 套餐没读到 / 不能发布，按顺序取第一个，各带下一步动作", async () => {
  const prof = await seedProfile("顺序档案");
  const id = await newPage("顺序页", SECS);
  let p = await prereq(id);
  assert.equal(p.ok, false);
  assert.equal(p.code, "abtest_not_on_domain");
  assert.equal(p.reason, "not_published");
  assert.deepEqual(p.actions.map((a: any) => [a.kind, a.allowed]), [["publish", true]]);

  await publishOk(id);
  p = await prereq(id);
  assert.equal(p.code, "abtest_not_on_domain");
  assert.equal(p.reason, "kumi_address");
  assert.deepEqual(p.actions.map((a: any) => a.kind), ["publish_to_domain"]);

  const d = await activeDomain("lp.ab-order.com");
  await publishOk(id, { domainId: d, path: "/" });
  p = await prereq(id);
  assert.equal(p.code, "abtest_no_profile");
  assert.deepEqual(p.actions.map((a: any) => [a.kind, a.api]), [["choose_profile", `/domains/${d}`]]);

  const bind = await app.request(`/domains/${d}`, "PATCH", { profileAssetId: prof.id, confirm: true });
  assert.equal(bind.status, 200, bind.text);
  p = await prereq(id);
  assert.equal(p.code, "abtest_awaiting_registration");
  assert.deepEqual(p.actions.map((a: any) => a.kind), ["open_ptengine_settings", "recheck_registration"]);
  assert.deepEqual(p.profile, { id: prof.id, name: "顺序档案", sid: prof.sid });

  await covered(d);
  await repo(PtengineProfiles).update({ id: prof.id }, { status: "reconnect", statusReason: "expired" });
  p = await prereq(id);
  assert.equal(p.code, "abtest_profile_reconnect");
  assert.equal(p.reason, "expired");
  assert.deepEqual(p.actions.map((a: any) => [a.kind, a.allowed]), [["reconnect", true]]);
  // 没读到套餐之前不调 Ptengine
  assert.equal(backend.calls.filter((c) => /getProfileNpPackageInfo/.test(String(c.body?.query ?? ""))).length, 0);
  await repo(PtengineProfiles).update({ id: prof.id }, { status: "connected", statusReason: null });

  // 套餐不含 A/B（useCampaignAbTest: false）：到 Ptengine 升级 + 重新检查；读的是档案自己的 sid、固定文档
  backend.packages.set(prof.sid, { useCampaignAbTest: false });
  p = await prereq(id);
  assert.equal(p.code, "abtest_plan_excludes_ab");
  assert.equal(p.reason, null);
  assert.deepEqual(p.actions.map((a: any) => a.kind), ["upgrade_plan", "recheck_plan"]);
  assert.match(p.actions[0].href, new RegExp(prof.sid));
  assert.equal(p.actions[1].api, `/landing-pages/${id}/ab-test-prereq/recheck`);
  assert.equal(typeof p.planCheckedAt, "number");
  const pkgCalls = () => backend.calls.filter((c) => /getProfileNpPackageInfo/.test(String(c.body?.query ?? "")));
  assert.equal(pkgCalls().length, 1);
  assert.equal(pkgCalls()[0]!.body.variables.profileId, prof.sid);
  assert.equal(pkgCalls()[0]!.headers.sid, prof.sid);
  // 缓存：升级了也还是旧结论，直到「重新检查」（同一档案每分钟一次）
  backend.packages.set(prof.sid, { useCampaignAbTest: true });
  assert.equal((await prereq(id)).code, "abtest_plan_excludes_ab");
  assert.equal(pkgCalls().length, 1);
  await _resetRateLimitsForTests("abplan");
  const re = await app.request(`/landing-pages/${id}/ab-test-prereq/recheck`, "POST", {});
  assert.equal(re.status, 200, re.text);
  assert.equal(re.body.ok, true);
  assert.equal(re.body.engageVersion, "v4");
  const again = await app.request(`/landing-pages/${id}/ab-test-prereq/recheck`, "POST", {});
  assert.equal(again.status, 429);
  assert.equal(again.body.code, "abtest_plan_recheck_throttled");

  // 新套餐体系里没有这个档案（null）→ 读旧套餐（与站内触达同一份 ptxPackageOf）：useABTest false → 不含；true → 可以；
  // 旧套餐表里也没有 → 按 Ptengine 旧规则放行（建记录时 PTX_PACKAGE_LIMIT_ERROR 再兜底）；Ptengine 回错 → 没读到（不缓存，可重试）
  backend.packages.set(prof.sid, null);
  backend.legacyPackages.set(prof.sid, { campaigns: -1, useABTest: false });
  clearLiveCache();
  p = await prereq(id);
  assert.equal(p.code, "abtest_plan_excludes_ab");
  assert.equal(p.reason, null);
  backend.legacyPackages.set(prof.sid, { campaigns: -1, useABTest: true });
  clearLiveCache();
  assert.equal((await prereq(id)).ok, true, "旧套餐含 A/B");
  backend.legacyPackages.delete(prof.sid);
  clearLiveCache();
  assert.equal((await prereq(id)).ok, true, "旧套餐表里也没有：按旧规则放行");
  assert.ok(backend.calls.some((c) => /getProfilePackage\s*\(/.test(String(c.body?.query ?? ""))), "读了旧套餐");
  backend.packages.set(prof.sid, { useCampaignAbTest: true });
  clearLiveCache();
  backend.packageFail = "PTX_SERVICE_ERROR";
  p = await prereq(id);
  assert.equal(p.code, "abtest_plan_unchecked");
  assert.equal(p.reason, "PTX_SERVICE_ERROR");
  assert.deepEqual(p.actions.map((a: any) => a.kind), ["recheck_plan"]);
  backend.packages.delete(prof.sid);
  const before = pkgCalls().length;
  assert.equal((await prereq(id)).code, "abtest_plan_unchecked", "没读到的结论短缓存 30 秒");
  assert.equal(pkgCalls().length, before);
  clearLiveCache();
  assert.equal((await prereq(id)).ok, true, "过了短缓存就重新读");
  // 查看者不能重新检查（会去调 Ptengine）
  const viewer = await app.addMember("viewer");
  await app.request(`/assets/${id}/sharing`, "PUT", { visibility: "view" });
  const vr = await app.request(`/landing-pages/${id}/ab-test-prereq/recheck`, "POST", {}, viewer);
  assert.equal(vr.status, 403);

  // 不在 5.0 名单里、4.0 关着 → 这个档案还不能发布 A/B 测试
  process.env.PTENGINE_ABTEST_V4 = "off";
  try {
    p = await prereq(id);
    assert.equal(p.code, "abtest_profile_cannot_publish");
    assert.equal(p.reason, "v4_off");
    assert.deepEqual(p.actions, []);
    assert.equal(p.engageVersion, null);
  } finally {
    delete process.env.PTENGINE_ABTEST_V4;
  }
  // 前提不满足时新建 409，带前提检查结果
  await repo(PtengineProfiles).update({ id: prof.id }, { status: "reconnect", statusReason: "expired" });
  const r = await app.request(`/landing-pages/${id}/ab-tests`, "POST", {});
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "abtest_prereq");
  assert.equal(r.body.details.prereq.code, "abtest_profile_reconnect");
  await repo(PtengineProfiles).update({ id: prof.id }, { status: "connected", statusReason: null });
  // 读套餐时凭证被拒：档案标成需要重新连接，落到「需要重新连接」
  clearLiveCache();
  backend.packageFail = "PTX_UNAUTHORIZED";
  p = await prereq(id);
  assert.equal(p.code, "abtest_profile_reconnect");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id: prof.id }))!.status, "reconnect");
});

test("engage version v5 for listed sid else v4 else blocked：名单内走 5.0（没开通新版分析时退 4.0），名单外走 4.0，都不行不能发布；建测试时写进行、之后不变", async () => {
  const env = (o: Record<string, string>) => ({ ...o }) as NodeJS.ProcessEnv;
  assert.deepEqual(engageVersionFor("s1", null, env({})), { version: "v4", reason: null });
  assert.deepEqual(engageVersionFor("s1", null, env({ PTENGINE_V5_PUBLISH_SIDS: "s0, s1" })), { version: "v5", reason: null });
  assert.deepEqual(engageVersionFor("s1", "enabled", env({ PTENGINE_V5_PUBLISH_SIDS: "s1", PTENGINE_ABTEST_V4: "off" })), { version: "v5", reason: null });
  assert.deepEqual(engageVersionFor("s1", "not_enabled", env({ PTENGINE_V5_PUBLISH_SIDS: "s1" })), { version: "v4", reason: null });
  assert.deepEqual(engageVersionFor("s1", "not_enabled", env({ PTENGINE_V5_PUBLISH_SIDS: "s1", PTENGINE_ABTEST_V4: "off" })), { version: null, reason: "v5_not_enabled" });
  assert.deepEqual(engageVersionFor("s2", null, env({ PTENGINE_V5_PUBLISH_SIDS: "s1", PTENGINE_ABTEST_V4: "false" })), { version: null, reason: "v4_off" });
  // 配错拒绝启动
  assert.deepEqual(abtestConfigErrors({}), []);
  assert.equal(abtestConfigErrors({ PTENGINE_V5_PUBLISH_SIDS: "566d12f9,bad sid" }).length, 1);
  assert.equal(abtestConfigErrors({ PTENGINE_ABTEST_V4: "maybe" }).length, 1);

  const p = await readyPage("lp.ab-v5.com");
  process.env.PTENGINE_V5_PUBLISH_SIDS = `other01,${p.prof.sid}`;
  try {
    // 名单内、还没探测过新版分析：先只读探测一次（data-query traffic_insight），开通了才走 5.0
    assert.equal((await repo(PtengineProfiles).findOneBy({ id: p.prof.id }))!.v5Status, null);
    let pr = await prereq(p.id);
    assert.equal(pr.engageVersion, "v5");
    assert.equal((await repo(PtengineProfiles).findOneBy({ id: p.prof.id }))!.v5Status, "enabled");
    // 探测不成（Ptengine 回错）：拦住、引导重新检查；探测到没开通：退 4.0
    const q = await readyPage("lp.ab-v5probe.com");
    process.env.PTENGINE_V5_PUBLISH_SIDS = `${p.prof.sid},${q.prof.sid}`;
    backend.dataQueryError = { status: 500, code: "PTX_SERVICE_ERROR", times: 1, sid: q.prof.sid };
    pr = await prereq(q.id);
    assert.equal(pr.code, "abtest_profile_cannot_publish");
    assert.equal(pr.reason, "v5_unchecked");
    assert.deepEqual(pr.actions.map((a: any) => a.kind), ["recheck_plan"]);
    backend.v5Off.add(q.prof.sid);
    pr = await prereq(q.id);
    assert.equal(pr.engageVersion, "v4");
    assert.equal((await repo(PtengineProfiles).findOneBy({ id: q.prof.id }))!.v5Status, "not_enabled");
    process.env.PTENGINE_V5_PUBLISH_SIDS = `other01,${p.prof.sid}`;
    // 名单内但没开通新版分析、4.0 关着：给开通与重新检查
    await repo(PtengineProfiles).update({ id: p.prof.id }, { v5Status: "not_enabled" });
    process.env.PTENGINE_ABTEST_V4 = "off";
    pr = await prereq(p.id);
    assert.equal(pr.code, "abtest_profile_cannot_publish");
    assert.equal(pr.reason, "v5_not_enabled");
    assert.deepEqual(pr.actions.map((a: any) => a.kind), ["enable_v5", "recheck_v5"]);
    delete process.env.PTENGINE_ABTEST_V4;
    await repo(PtengineProfiles).update({ id: p.prof.id }, { v5Status: "enabled" });
    const t = await createTest(p.id);
    assert.equal(t.engageVersion, "v5");
    assert.deepEqual(t.profile, { id: p.prof.id, sid: p.prof.sid, name: "lp.ab-v5.com 档案" });
    // 名单变了：已建的测试不变
    process.env.PTENGINE_V5_PUBLISH_SIDS = "";
    assert.equal((await prereq(p.id)).engageVersion, "v4");
    assert.equal((await app.request(`/ab-tests/${t.id}`)).body.engageVersion, "v5");
    assert.equal((await repo(AbTests).findOneBy({ id: t.id }))!.engageVersion, "v5");
  } finally {
    delete process.env.PTENGINE_V5_PUBLISH_SIDS;
    delete process.env.PTENGINE_ABTEST_V4;
  }
});

test("one active ab test per page：同一页同时只有一个没结束的测试（并发新建只有一个成功）；进回收站让出这一页，恢复时被占了就拒绝；结束的不占", async () => {
  const p = await readyPage("lp.ab-one.com");
  const results = await Promise.all([1, 2, 3].map(() => app.request(`/landing-pages/${p.id}/ab-tests`, "POST", {})));
  const ok = results.filter((r) => r.status === 200);
  assert.equal(ok.length, 1, results.map((r) => `${r.status} ${r.body?.code}`).join(" / "));
  for (const r of results.filter((x) => x.status !== 200)) {
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "abtest_page_busy");
  }
  const first = ok[0]!.body;
  assert.equal(first.status, "draft");
  assert.equal(first.name, "「lp.ab-one.com」A/B 测试");
  assert.equal(first.variantRev, 1);
  assert.equal(first.baseVersion, 1);
  assert.deepEqual(first.settings, { hypothesis: "", traffic: { control: 50, b: 50 }, goal: null, winRule: { minConversions: 100, minDays: 7, minWinRate: 95 }, antiFlicker: true });
  assert.equal((await repo(AbTests).count({ where: { pageId: p.id } })), 1);
  const busy = await app.request(`/landing-pages/${p.id}/ab-tests`, "POST", {});
  assert.equal(busy.body.code, "abtest_page_busy");
  assert.equal(busy.body.details.id, first.id);
  // 资产库里：类型 A/B 测试、名字 = 测试名、摘要带状态
  const lib = await app.request(`/assets?kind=ab_test&flat=1`);
  assert.equal(lib.status, 200, lib.text);
  const item = lib.body.items.find((x: any) => x.id === first.id);
  assert.equal(item.kind, "ab_test");
  assert.equal(item.name, first.name);
  assert.deepEqual(item.summary, { pageId: p.id, status: "draft", engageVersion: "v4" });

  // 进回收站：让出这一页，能建新的
  const del = await app.request(`/assets/${first.id}`, "DELETE");
  assert.equal(del.status, 200, del.text);
  assert.equal((await repo(AbTests).findOneBy({ id: first.id }))!.activePageId, null);
  const second = await createTest(p.id);
  // 恢复旧的：这一页被占了 → 拒绝
  const back = await app.request(`/assets/${first.id}/restore`, "POST", {});
  assert.equal(back.status, 409);
  assert.equal(back.body.code, "abtest_page_busy");
  // 结束的不占（状态机：draft → publishing → running → stopped，条件写；不合法的转移直接报错）
  assert.equal(await AB.transitionAbTest(ws, second.id, "draft", "publishing", { stage: "deploy" }), true);
  assert.equal(await AB.transitionAbTest(ws, second.id, "draft", "publishing"), false, "已经不是 draft：条件写不生效");
  assert.equal(await AB.transitionAbTest(ws, second.id, "publishing", "running", { stage: null, engageId: "e-1" }), true);
  await assert.rejects(AB.transitionAbTest(ws, second.id, "running", "draft"), /不能从 running 转到 draft/);
  assert.equal(await AB.transitionAbTest(ws, second.id, "running", "stopped"), true);
  const ended = (await repo(AbTests).findOneBy({ id: second.id }))!;
  assert.equal(ended.activePageId, null);
  assert.ok(ended.endedAt);
  assert.equal(JSON.parse((await repo(Assets).findOneBy({ id: second.id }))!.summary).status, "stopped");
  const back2 = await app.request(`/assets/${first.id}/restore`, "POST", {});
  assert.equal(back2.status, 200, back2.text);
  assert.equal((await repo(AbTests).findOneBy({ id: first.id }))!.activePageId, p.id);
  const list = await app.request(`/landing-pages/${p.id}/ab-tests`);
  assert.deepEqual(list.body.tests.map((t: any) => [t.id, t.status]), [[second.id, "stopped"], [first.id, "draft"]]);
});

test("variant edits never touch original draft：版本 B 从线上版复制；经编辑层（part.variant = b）与编辑器保存都只写版本 B；两版共用的外壳跟着原版走", async () => {
  const p = await readyPage("lp.ab-iso.com");
  // 发布之后原版草稿又改了（没发布）：版本 B 仍从线上版复制
  const g = await app.request(`/landing-pages/${p.id}`);
  const edited = source("lp.ab-iso.com", [...SECS, { id: "faq", name: "常见问题" }]);
  assert.equal((await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: g.body.draftRev, source: edited })).status, 200);
  const t = await createTest(p.id);
  let v = await variantOf(t.id);
  assert.ok(!v.source.includes('data-pt-id="faq"'), "版本 B 是线上版，不含没发布的块");
  // 「B 改了」的基线是建测试时的线上版本：原版草稿里没发布的块不算版本 B 的改动
  assert.deepEqual((await app.request(`/ab-tests/${t.id}/changes`)).body.blocks, []);
  const before = await pageRow(p.id);
  const beforeDraft = await getBlobText(ws, before.draftSha);

  const r = await landingPageAdapter.applyChange(ctx, p.id, 1, [{ op: "set", id: "hero-t", text: "版本 B 的标语" }], "改首屏标语", { variant: "b" });
  assert.equal(r.rev, 2);
  assert.equal(r.revisionAssetId, t.id);
  assert.deepEqual((r.event as any).variant, "b");
  const after = await pageRow(p.id);
  assert.equal(after.draftRev, before.draftRev, "原版修订号不动");
  assert.equal(after.draftSha, before.draftSha, "原版草稿一个字节都不动");
  assert.equal(await getBlobText(ws, after.draftSha), beforeDraft);
  v = await variantOf(t.id);
  assert.equal(v.rev, 2);
  assert.match(v.source, /版本 B 的标语/);
  // 读：结构摘要与局部都是版本 B 的
  const read = await landingPageAdapter.read(ctx, p.id, { variant: "b" });
  assert.equal(read.rev, 2);
  assert.equal((read.content as any).variant, "b");
  const part = await landingPageAdapter.read(ctx, p.id, { variant: "b", part: "hero-t" });
  assert.match((part.content as any).html, /版本 B 的标语/);
  const orig = await landingPageAdapter.read(ctx, p.id, { part: "hero-t" });
  assert.doesNotMatch((orig.content as any).html, /版本 B 的标语/);

  // 编辑器保存版本 B：同样只写版本 B（记一条 user 修订在测试名下）
  const next = v.source.replace("痛点</h2>", "痛点（B）</h2>");
  const pageRevs = await repo(ModuleRevisions).count({ where: { assetId: p.id } });
  const put = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 2, source: next });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.body.rev, 3);
  assert.equal((await pageRow(p.id)).draftSha, before.draftSha);
  const revs = await repo(ModuleRevisions).find({ where: { assetId: t.id }, order: { rev: "ASC" } });
  assert.deepEqual(revs.map((x) => [x.rev, x.source]), [[3, "user"]]);
  assert.equal(await repo(ModuleRevisions).count({ where: { assetId: p.id } }), pageRevs, "页面自己的修订里没有版本 B 的");

  // 原版改了主题（两版共用）：版本 B 读出来跟着变，区块仍是版本 B 的
  const g2 = await app.request(`/landing-pages/${p.id}`);
  const themed = g2.body.draft.replace(THEME, "@theme { --color-brand: #f00; }");
  assert.equal((await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: g2.body.draftRev, source: themed })).status, 200);
  v = await variantOf(t.id);
  assert.match(v.source, /--color-brand: #f00/);
  assert.match(v.source, /痛点（B）/);
  assert.ok(!v.source.includes('data-pt-id="faq"'));
  // 纯函数：外壳取原版、区块取版本 B
  const composed = composeVariant(source("A", SECS, "@theme { --x: 1; }"), source("B", [{ id: "only", name: "唯一" }]));
  assert.match(composed, /<title>A<\/title>/);
  assert.match(composed, /--x: 1/);
  assert.match(composed, /data-pt-id="only"/);
  assert.ok(!composed.includes('data-pt-id="hero"'));
});

test("shared settings rejected on variant：SEO、代码标签、字体、主题与 <head> 两版共用，在版本 B 上改一律 400 abtest_variant_shared（说明改哪里）；什么都不写", async () => {
  const p = await readyPage("lp.ab-shared.com");
  const t = await createTest(p.id);
  const refuse = async (change: unknown, what: string) => {
    await assert.rejects(landingPageAdapter.applyChange(ctx, p.id, 1, change, "改共用项", { variant: "b" }), (e: any) => e.code === "abtest_variant_shared" && e.details?.what === what && e.status === 400);
  };
  await refuse({ settings: { title: "新标题" } }, "seo");
  await refuse({ code: { snippets: [] } }, "code");
  await refuse({ fonts: { add: [{ family: "Noto Sans JP" }] } }, "fonts");
  // 读共用项也说清楚（请读原版）
  await assert.rejects(landingPageAdapter.read(ctx, p.id, { variant: "b", part: "settings" }), (e: any) => e.code === "abtest_variant_shared" && e.details?.what === "seo");
  await assert.rejects(landingPageAdapter.read(ctx, p.id, { variant: "b", part: "theme" }), (e: any) => e.code === "abtest_variant_shared" && e.details?.what === "theme");
  // 编辑器保存时改了主题 / <head>
  const v = await variantOf(t.id);
  // 编辑器保存只收区块：交来的外壳和原版现在的不一样 → 409「原版的共用部分刚被改过，请刷新」，什么都不写
  const themed = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: v.source.replace(THEME, "@theme { --color-brand: #0f0; }") });
  assert.equal(themed.status, 409);
  assert.equal(themed.body.code, "abtest_shell_changed");
  assert.equal(themed.body.details.what, "theme");
  const titled = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: v.source.replace("<title>lp.ab-shared.com</title>", "<title>B 的标题</title>") });
  assert.equal(titled.body.code, "abtest_shell_changed");
  assert.equal(titled.body.details.what, "head");
  // 原版在编辑器打开之后改了主题：拿旧外壳交 → 同样提示刷新；刷新后照常保存
  const g = await app.request(`/landing-pages/${p.id}`);
  assert.equal((await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: g.body.draftRev, source: g.body.draft.replace(THEME, "@theme { --color-brand: #00f; }") })).status, 200);
  const stale = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: v.source.replace("首屏</h2>", "首屏 B</h2>") });
  assert.equal(stale.body.code, "abtest_shell_changed");
  const fresh = await variantOf(t.id);
  const saved = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: fresh.source.replace("首屏</h2>", "首屏 B</h2>") });
  assert.equal(saved.status, 200, saved.text);
  assert.match((await variantOf(t.id)).source, /--color-brand: #00f/);
  assert.equal((await repo(AbTests).findOneBy({ id: t.id }))!.variantDraftRev, 2, "被拦的几次什么都没写，只有刷新后那一次");
  // 原版的同样改动照常生效（只在版本 B 上拦）
  const s = await landingPageAdapter.applyChange(ctx, p.id, (await pageRow(p.id)).draftRev, { settings: { title: "原版标题" } }, "改标题");
  assert.ok(s.rev > 0);
});

test("variant stale rev rejected：版本 B 的修订号过期 409 stale_rev（带现在的修订号）；并发两笔同一基线只有一笔写成；发布后版本 B 锁定", async () => {
  const p = await readyPage("lp.ab-stale.com");
  const t = await createTest(p.id);
  await assert.rejects(landingPageAdapter.applyChange(ctx, p.id, 7, [{ op: "set", id: "hero-t", text: "x" }], "过期", { variant: "b" }), (e: any) => e.code === "stale_rev" && e.details?.currentRev === 1);
  const both = await Promise.allSettled([
    landingPageAdapter.applyChange(ctx, p.id, 1, [{ op: "set", id: "hero-t", text: "甲" }], "甲", { variant: "b" }),
    landingPageAdapter.applyChange(ctx, p.id, 1, [{ op: "set", id: "pain-t", text: "乙" }], "乙", { variant: "b" }),
  ]);
  assert.equal(both.filter((x) => x.status === "fulfilled").length, 1, JSON.stringify(both.map((x) => x.status)));
  assert.equal((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.code, "stale_rev");
  assert.equal((await repo(AbTests).findOneBy({ id: t.id }))!.variantDraftRev, 2);
  const v = await variantOf(t.id);
  const put = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: v.source });
  assert.equal(put.status, 409);
  assert.equal(put.body.code, "stale_rev");
  // 发布之后：版本 B 不能改（测试中的块两版都锁定）
  assert.equal(await AB.transitionAbTest(ws, t.id, "draft", "publishing"), true);
  await assert.rejects(landingPageAdapter.applyChange(ctx, p.id, 2, [{ op: "set", id: "hero-t", text: "丙" }], "丙", { variant: "b" }), (e: any) => e.code === "abtest_variant_locked");
  const locked = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 2, source: v.source });
  assert.equal(locked.body.code, "abtest_variant_locked");
});

test("variant revision undoable（编辑器一侧）：版本 B 的修订记在测试名下，撤回回到改之前；之后又有改动时拒绝、撤回那一笔不能再撤（经 module_edit / module_undo 的 AI 一侧见 landing-pages-block-ai「版本 B 经编辑层」）", async () => {
  const p = await readyPage("lp.ab-undo.com");
  const t = await createTest(p.id);
  const v1 = await variantOf(t.id);
  const pageBefore = await pageRow(p.id);
  // 编辑器改两笔
  const a = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: v1.source.replace("痛点</h2>", "痛点 B</h2>") });
  assert.equal(a.status, 200, a.text);
  const v2 = await variantOf(t.id);
  const b = await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 2, source: v2.source.replace("行动</h2>", "马上试用</h2>") });
  assert.equal(b.status, 200, b.text);
  // 撤回第 2 笔：后面还有第 3 笔 → 拒绝
  const blocked = await app.request(`/ab-tests/${t.id}/variant/revisions/2/undo`, "POST", {});
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "undo_blocked");
  const u3 = await app.request(`/ab-tests/${t.id}/variant/revisions/3/undo`, "POST", {});
  assert.equal(u3.status, 200, u3.text);
  assert.equal(u3.body.rev, 4);
  assert.match(u3.body.source, /行动<\/h2>/);
  assert.match(u3.body.source, /痛点 B<\/h2>/);
  // 撤回也是一笔：第 2 笔现在撤不了；撤回那一笔本身不能再撤
  assert.equal((await app.request(`/ab-tests/${t.id}/variant/revisions/2/undo`, "POST", {})).body.code, "undo_blocked");
  assert.equal((await app.request(`/ab-tests/${t.id}/variant/revisions/4/undo`, "POST", {})).body.code, "revision_not_found");
  const revs = await repo(ModuleRevisions).find({ where: { assetId: t.id }, order: { rev: "ASC" } });
  assert.deepEqual(revs.map((x) => [x.rev, x.label, x.source]), [[2, "编辑器里的修改", "user"], [3, "编辑器里的修改", "user"], [4, "撤回：编辑器里的修改", "user"]]);
  // 原版一个字节都没动
  const pageAfter = await pageRow(p.id);
  assert.equal(pageAfter.draftSha, pageBefore.draftSha);
  assert.equal(pageAfter.draftRev, pageBefore.draftRev);
});

test("settings schema has no audience：设置里没有受众（strict，带 audience 400）；流量合计必须 100%；只在草稿时能改，条件写", async () => {
  assert.ok(!("audience" in SCH.abTestSettingsSchema.shape));
  assert.deepEqual(Object.keys(SCH.abTestSettingsSchema.shape).sort(), ["antiFlicker", "goal", "hypothesis", "traffic", "winRule"]);
  assert.equal(SCH.abTestSettingsPatchSchema.safeParse({ audience: { kind: "all" } }).success, false);
  assert.equal(SCH.abTestSettingsSchema.safeParse({ ...SCH.defaultAbSettings(null), audience: "all" }).success, false);
  assert.equal(SCH.trafficProblem({ control: 60, b: 30 }), "sum");
  assert.equal(SCH.trafficProblem({ control: 30, b: 70 }), null);
  assert.equal(SCH.canTransition("draft", "publishing"), true);
  assert.equal(SCH.canTransition("draft", "running"), false);
  assert.equal(SCH.canTransition("promoting", "promoted"), true);

  const p = await readyPage("lp.ab-settings.com");
  const t = await createTest(p.id);
  const aud = await app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { audience: { segment: "x" } } });
  assert.equal(aud.status, 400, aud.text);
  const sum = await app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { traffic: { control: 60, b: 30 } } });
  assert.equal(sum.status, 400);
  assert.equal(sum.body.code, "abtest_traffic_sum");
  const ok = await app.request(`/ab-tests/${t.id}`, "PATCH", { name: "首屏信赖诉求", settings: { hypothesis: "信赖诉求比价格诉求更能留住人", traffic: { control: 30, b: 70 }, goal: { kind: "cta_click", ptId: "cta-t" }, winRule: { minConversions: 50, minDays: 14, minWinRate: 97 }, antiFlicker: false } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.name, "首屏信赖诉求");
  assert.deepEqual(ok.body.settings, { hypothesis: "信赖诉求比价格诉求更能留住人", traffic: { control: 30, b: 70 }, goal: { kind: "cta_click", ptId: "cta-t" }, winRule: { minConversions: 50, minDays: 14, minWinRate: 97 }, antiFlicker: false });
  assert.equal((await repo(Assets).findOneBy({ id: t.id }))!.name, "首屏信赖诉求", "资产名就是测试名");
  // 部分改：其余不动；并发两次都生效（条件写 + 重试）
  await Promise.all([app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { hypothesis: "h2" } }), app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { antiFlicker: true } })]);
  const now = (await app.request(`/ab-tests/${t.id}`)).body.settings;
  assert.equal(now.hypothesis, "h2");
  assert.equal(now.antiFlicker, true);
  assert.deepEqual(now.traffic, { control: 30, b: 70 });
  const badGoal = await app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { goal: { kind: "ptengine_goal", goalId: "not a goal" } } });
  assert.equal(badGoal.status, 400);
  // 发布之后不能改草稿设置
  assert.equal(await AB.transitionAbTest(ws, t.id, "draft", "publishing"), true);
  const late = await app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { hypothesis: "h3" } });
  assert.equal(late.status, 409);
  assert.equal(late.body.code, "abtest_not_draft");
});

test("ab test visibility follows page：看不到页面就看不到测试（详情、列表、资产库、版本 B 都 404）；页面给了查看才能看、给了编辑才能改；测试不能单独分享；页面进回收站后测试谁也看不到", async () => {
  const p = await readyPage("lp.ab-acl.com");
  const t = await createTest(p.id);
  const editor = await app.addMember("editor");
  const listed = async (as: As) => ((await app.request(`/assets?kind=ab_test&flat=1`, "GET", undefined, as)).body.items as any[]).some((x) => x.id === t.id);
  assert.equal((await app.request(`/ab-tests/${t.id}`, "GET", undefined, editor)).status, 404);
  assert.equal((await app.request(`/ab-tests/${t.id}/variant`, "GET", undefined, editor)).status, 404);
  assert.equal((await app.request(`/ab-tests/${t.id}/changes`, "GET", undefined, editor)).status, 404);
  assert.equal((await app.request(`/landing-pages/${p.id}/ab-tests`, "GET", undefined, editor)).status, 404);
  assert.equal((await app.request(`/landing-pages/${p.id}/ab-test-prereq`, "GET", undefined, editor)).status, 404);
  assert.equal(await listed(editor), false);
  // 测试资产自己的可见性与授权不起作用，也不能单独分享
  const share = await app.request(`/assets/${t.id}/sharing`, "PUT", { visibility: "edit" });
  assert.equal(share.status, 400);
  assert.equal(share.body.code, "abtest_visibility_follows_page");
  await repo(Assets).update({ id: t.id }, { visibility: "edit" });
  assert.equal((await app.request(`/ab-tests/${t.id}`, "GET", undefined, editor)).status, 404, "就算库里被改成对全员可编辑也不算");
  assert.equal(await listed(editor), false);
  // 页面对全员可查看：能看测试，不能改
  assert.equal((await app.request(`/assets/${p.id}/sharing`, "PUT", { visibility: "view" })).status, 200);
  const seen = await app.request(`/ab-tests/${t.id}`, "GET", undefined, editor);
  assert.equal(seen.status, 200, seen.text);
  assert.equal(seen.body.permission, "view");
  assert.equal(await listed(editor), true);
  assert.equal((await app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { hypothesis: "x" } }, editor)).status, 403);
  assert.equal((await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: (await variantOf(t.id)).source }, editor)).status, 403);
  assert.equal((await app.request(`/landing-pages/${p.id}/ab-tests`, "POST", {}, editor)).status, 403);
  // 页面对全员可编辑：能改测试
  assert.equal((await app.request(`/assets/${p.id}/sharing`, "PUT", { visibility: "edit" })).status, 200);
  const patched = await app.request(`/ab-tests/${t.id}`, "PATCH", { settings: { hypothesis: "编辑者写的假设" } }, editor);
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.body.permission, "edit");
  // 回收站里的测试只给能管理页面的人（编辑者对页面只有 edit，回收站里看不到；页面所有者看得到）
  assert.equal((await app.request(`/assets/${t.id}`, "DELETE", undefined, editor)).status, 403);
  // 页面进回收站：测试谁也看不到
  assert.equal((await app.request(`/assets/${p.id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/ab-tests/${t.id}`)).status, 404);
  assert.equal((await app.request(`/ab-tests/${t.id}`, "GET", undefined, editor)).status, 404);
  assert.equal(await listed(undefined), false);
  assert.equal((await app.request(`/assets/${p.id}/restore`, "POST", {})).status, 200);
  assert.equal((await app.request(`/ab-tests/${t.id}`)).status, 200);
});

test("trash and purge ab test asset：草稿进回收站 / 恢复 / 彻底删除（明细与版本 B 修订一起删）；进行中的拦下；页面有进行中的测试不能进回收站；彻底删除页面时测试一起删", async () => {
  const p = await readyPage("lp.ab-trash.com");
  const t = await createTest(p.id);
  const v = await variantOf(t.id);
  assert.equal((await app.request(`/ab-tests/${t.id}/variant`, "PUT", { baseRev: 1, source: v.source.replace("首屏</h2>", "B</h2>") })).status, 200);
  assert.equal(await repo(ModuleRevisions).count({ where: { assetId: t.id } }), 1);
  // 不能单独转移（可见范围跟随页面）
  await app.addMember("editor");
  const toUser = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "editor" }))!.userId;
  const tr = await app.request(`/assets/${t.id}/transfer`, "POST", { toUserId: toUser });
  assert.equal(tr.status, 400, tr.text);
  assert.equal(tr.body.code, "abtest_visibility_follows_page");
  // 回收站列表里能看到（页面所有者能管理）
  assert.equal((await app.request(`/assets/${t.id}`, "DELETE")).status, 200);
  const trash = await app.request(`/assets?scope=trash&kind=ab_test`);
  assert.ok(trash.body.items.some((x: any) => x.id === t.id));
  // 在回收站里的测试不能开始发布（从草稿出发的转移核对测试与页面都不在回收站里）
  assert.equal(await AB.transitionAbTest(ws, t.id, "draft", "publishing"), false);
  assert.equal((await app.request(`/assets/${t.id}/restore`, "POST", {})).status, 200);
  // 页面在回收站里：同样不能开始发布
  await repo(Assets).update({ id: p.id }, { deletedAt: Date.now() });
  assert.equal(await AB.transitionAbTest(ws, t.id, "draft", "publishing"), false);
  await repo(Assets).update({ id: p.id }, { deletedAt: null });
  // 进行中的：测试不能进回收站、不能彻底删除；页面也不能进回收站
  assert.equal(await AB.transitionAbTest(ws, t.id, "draft", "publishing"), true);
  assert.equal(await AB.transitionAbTest(ws, t.id, "publishing", "running"), true);
  const del = await app.request(`/assets/${t.id}`, "DELETE");
  assert.equal(del.status, 409);
  assert.equal(del.body.code, "abtest_running");
  assert.equal((await app.request(`/assets/${t.id}?purge=1`, "DELETE")).body.code, "abtest_running");
  const pageDel = await app.request(`/assets/${p.id}`, "DELETE");
  assert.equal(pageDel.status, 409);
  assert.equal(pageDel.body.code, "abtest_page_running");
  assert.equal((await pageRow(p.id)).publishedVersion, 1, "页面没下线");
  // 结束之后：进回收站 → 彻底删除（明细与修订一起删）
  assert.equal(await AB.transitionAbTest(ws, t.id, "running", "kept"), true);
  assert.equal((await app.request(`/assets/${t.id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/assets/${t.id}?purge=1`, "DELETE")).status, 200);
  assert.equal(await repo(AbTests).count({ where: { id: t.id } }), 0);
  assert.equal(await repo(ModuleRevisions).count({ where: { assetId: t.id } }), 0);
  assert.equal(await repo(Assets).count({ where: { id: t.id } }), 0);
  // 彻底删除页面：它的测试（含回收站里的）一起删
  const t2 = await createTest(p.id);
  assert.equal((await app.request(`/assets/${t2.id}`, "DELETE")).status, 200);
  const t3 = await createTest(p.id);
  assert.equal((await app.request(`/assets/${p.id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/assets/${p.id}?purge=1`, "DELETE")).status, 200, "页面在回收站里时它的草稿测试不拦");
  assert.equal(await repo(AbTests).count({ where: { pageId: p.id } }), 0);
  assert.equal(await repo(Assets).count({ where: { id: t2.id } }), 0);
  assert.equal(await repo(Assets).count({ where: { id: t3.id } }), 0);
});

test("changed blocks by data-pt-id：按 data-pt-id 比出改了内容 / 新增 / 删除 / 挪了位置的顶层区块（名字取 data-pt-name），接口 GET /ab-tests/:id/changes 同一结果", async () => {
  const base = source("页", [{ id: "a", name: "首屏" }, { id: "b", name: "痛点" }, { id: "c", name: "证据" }, { id: "d", name: "行动" }]);
  // 版本 B：首屏改文案、删掉痛点、行动挪到证据前面、末尾新增常见问题
  const variant = source("页", [{ id: "a", name: "首屏" }, { id: "d", name: "行动" }, { id: "c", name: "证据" }, { id: "e", name: "常见问题" }]).replace(">首屏</h2>", ">新首屏</h2>");
  assert.deepEqual(changedBlocks(base, variant), [
    { id: "a", name: "首屏", change: "modified", moved: false },
    { id: "d", name: "行动", change: "moved", moved: true },
    { id: "e", name: "常见问题", change: "added", moved: false },
    { id: "b", name: "痛点", change: "removed", moved: false },
  ]);
  assert.deepEqual(changedBlocks(base, base), []);
  // 改了内容又挪了位置：modified + moved
  const both = source("页", [{ id: "b", name: "痛点" }, { id: "a", name: "首屏" }, { id: "c", name: "证据" }, { id: "d", name: "行动" }]).replace(">痛点</h2>", ">痛点 B</h2>");
  assert.deepEqual(changedBlocks(base, both), [{ id: "b", name: "痛点", change: "modified", moved: true }]);

  const p = await readyPage("lp.ab-changes.com");
  const t = await createTest(p.id);
  assert.deepEqual((await app.request(`/ab-tests/${t.id}/changes`)).body.blocks, []);
  await landingPageAdapter.applyChange(ctx, p.id, 1, [{ op: "set", id: "hero-t", text: "B 的首屏" }, { op: "delete", id: "pain" }, { op: "insert", parentId: "root", index: 2, html: '<section data-pt-id="faq" data-pt-name="常见问题"><h2 data-pt-type="text" data-pt-id="faq-t">常见问题</h2></section>' }], "改三块", { variant: "b" });
  const c = await app.request(`/ab-tests/${t.id}/changes`);
  assert.equal(c.status, 200, c.text);
  assert.deepEqual(c.body.blocks.map((b: any) => [b.id, b.change]), [["hero", "modified"], ["faq", "added"], ["pain", "removed"]]);
});
