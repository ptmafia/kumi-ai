/**
 * 站内触达资产、数据地基与前提（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 26；server/onsite/*、shared/onsite/*）。
 * 假 Cloudflare（自定义主机名）+ 假 DNS 文件 + 假 Ptengine 后端（档案套餐 getProfileNpPackageInfo 的 ptxPrivilege / ptxPrivilegeUsage 按 backend 源码语义建模）。
 * 不调用任何 Ptengine 写接口（建草稿一个 Ptengine 请求都不发）。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ONSITE_V5;
delete process.env.PTENGINE_TRACKING_DOMAINS_API;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-onsite-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "os-token", accountId: "acc-os", namespace: "ns-os", zoneId: "zone-os", kvNamespace: "kv-os" };
const TARGET = "domains.kumi-os.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-os.dev/",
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
await setupTestDb("onsite-model");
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
const { Memberships, Domains, PtengineProfiles, OnsiteMessages, ModuleRevisions, Assets, OntoObjects } = await import("../server/db/entities.ts");
const { buildEntities } = await import("../server/db/entities.ts");
const DS = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { clearLiveCache } = await import("../server/ontology/live-cache.ts");
const OS = await import("../server/onsite/service.ts");
const { onsiteEngageVersionFor } = await import("../server/onsite/prereq.ts");
const { abtestConfigErrors } = await import("../server/config.ts");
const { ONSITE_TRANSITIONS, canOnsiteTransition } = await import("../shared/onsite/schema.ts");
const { defaultRules } = await import("../shared/onsite/rules.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";
type As = { cookie: string } | undefined;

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
async function seedProfile(name: string, domains: string[] = []): Promise<{ id: string; sid: string }> {
  const sid = `os${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: domains.join(","), primaryDomain: domains[0] ?? "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}

const SOURCE = (title: string) =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="hero-t">${title}</h2></div></section></body></html>`;
async function newPage(name: string): Promise<string> {
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const s = await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: SOURCE(name) });
  assert.equal(s.status, 200, s.text);
  return r.body.id as string;
}
async function publishOn(id: string, domainId: string): Promise<void> {
  const r = await app.request(`/landing-pages/${id}/publish`, "POST", { domainId, path: "/" });
  assert.equal(r.status, 200, r.text);
}
async function create(body: Record<string, unknown>, as?: As): Promise<any> {
  const r = await app.request("/onsite-messages", "POST", body, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
}
async function prereq(id: string, as?: As): Promise<any> {
  const r = await app.request(`/onsite-messages/${id}/prereq`, "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const fresh = () => {
  clearLiveCache();
  _resetRateLimitsForTests();
};
const kinds = (p: any) => p.actions.map((a: any) => a.kind);
const ptengineCalls = () => backend.calls.filter((c) => c.path.includes("graphql") || c.path.includes("/api/v1/")).length;

test("draft from segment persona sentence：三个起点各建一条草稿（不调 Ptengine）；起点与引用核对；默认工作空间成员可编辑", async () => {
  // 工作空间里只有一个档案：网址推不出时就是它（全程不出现档案选择）
  const prof = await seedProfile("英国站", ["brand-uk.com"]);
  const before = ptengineCalls();
  // 本体人群（本体资产 + 一个人群对象）
  const onto = await createAsset(ctx, "ontology", "营销本体", { layer: "scenario", slug: "mkt", draft: { types: [{ name: "segment", title: "人群" }], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] }, published: null, v: 0, settings: {} });
  const t0 = Date.now();
  await repo(OntoObjects).insert({ id: "oo_seg_returning", workspaceId: ws, ontologyId: onto.id, type: "audience_segment", key: "returning", value: JSON.stringify({ name: "回访", site: prof.sid, segment_id: "ug-returning" }), valueHash: "h", origin: "native", sources: "[]", version: 1, createdAt: t0, updatedAt: t0, createdBy: owner, updatedBy: owner });
  const seg = await create({ start: "segment", ref: { ontologyId: onto.id, oid: "oo_seg_returning" }, target: { url: "https://www.brand-uk.com/trial" } });
  assert.equal(seg.status, "draft");
  assert.equal(seg.start, "segment");
  assert.deepEqual(seg.audience, { source: "segment", segment: { ontologyId: onto.id, oid: "oo_seg_returning" } });
  assert.equal(seg.form, "popup");
  assert.equal(seg.profile.id, prof.id);
  assert.equal(seg.profile.sid, prof.sid);
  assert.equal(seg.siteUrl, "https://www.brand-uk.com/trial");
  assert.deepEqual(seg.pageRefs, []);
  assert.deepEqual(seg.rules, defaultRules("popup", [{ kind: "url", match: "equals", value: "https://www.brand-uk.com/trial" }]));
  assert.equal(seg.creativeRev, 0);
  assert.equal(seg.engageId, null);
  assert.equal(seg.engageVersion, null);
  assert.equal(seg.name, "站内触达草稿");
  const row = (await repo(Assets).findOneBy({ id: seg.id }))!;
  assert.equal(row.kind, "onsite_message");
  assert.equal(row.visibility, "view", "默认工作空间成员可查看（改与发布要显式给编辑权限）");
  assert.deepEqual(JSON.parse(row.summary!), { form: "popup", status: "draft", profileAssetId: prof.id });
  // 人群对象不在 / 删了：404；起点与引用对不上：400
  const gone = await app.request("/onsite-messages", "POST", { start: "segment", ref: { ontologyId: onto.id, oid: "oo_nope" }, target: { url: "https://brand-uk.com/" } });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.code, "onsite_segment_not_found");
  const mismatch = await app.request("/onsite-messages", "POST", { start: "segment", ref: { planId: "plan_x", name: "A" }, target: { url: "https://brand-uk.com/" } });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.code, "onsite_ref_mismatch");

  // 企划画像
  const pl = await app.request("/plans", "POST", { name: "CICA 秋季投放", initial: { intake: { language: "zh" } } });
  assert.equal(pl.status, 201, pl.text);
  const plan = (await app.request(`/plans/${pl.body.id}`)).body;
  const put = await app.request(`/plans/${pl.body.id}/draft`, "PUT", { baseRev: plan.draftRev, messaging: { ...plan.draft.messaging, personas: [{ name: "换季敏感", analysis: [] }] } });
  assert.equal(put.status, 200, put.text);
  const per = await create({ start: "persona", ref: { planId: pl.body.id, name: "换季敏感" }, target: { url: "https://brand-uk.com/" }, form: "sticky_bar" });
  assert.equal(per.start, "persona");
  assert.deepEqual(per.audience, { source: "persona", persona: { planId: pl.body.id, name: "换季敏感" }, segment: null });
  assert.deepEqual(per.personaRef, { planId: pl.body.id, name: "换季敏感" });
  assert.equal(per.form, "sticky_bar");
  assert.equal(per.name, "「换季敏感」的站内触达");
  const enName = await app.request("/onsite-messages", "POST", { start: "persona", ref: { planId: pl.body.id, name: "换季敏感" }, target: { url: "https://brand-uk.com/" } }, { headers: { "x-locale": "en" } });
  assert.equal(enName.status, 200, enName.text);
  assert.equal(enName.body.name, "On-site message for “换季敏感”");
  const noPersona = await app.request("/onsite-messages", "POST", { start: "persona", ref: { planId: pl.body.id, name: "成分党" }, target: { url: "https://brand-uk.com/" } });
  assert.equal(noPersona.status, 404);
  assert.equal(noPersona.body.code, "onsite_persona_not_found");

  // 一句话
  const noBrief = await app.request("/onsite-messages", "POST", { start: "sentence", target: { url: "https://brand-uk.com/" } });
  assert.equal(noBrief.status, 400);
  assert.equal(noBrief.body.code, "onsite_brief_required");
  const sen = await create({ start: "sentence", brief: "给第一次来的 Meta 广告访客一个免运费的顶部条", target: { url: "https://brand-uk.com/" } });
  assert.equal(sen.start, "sentence");
  assert.equal(sen.brief, "给第一次来的 Meta 广告访客一个免运费的顶部条");
  assert.equal(sen.name, "给第一次来的 Meta 广告访客一个免运费的顶部条");
  assert.deepEqual(sen.audience, { source: "all" });
  // 多余的键一律 400（strict）
  assert.equal((await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://brand-uk.com/" }, audience: { source: "all" } })).status, 400);

  // 建草稿一个 Ptengine 请求都不发
  assert.equal(ptengineCalls(), before);
  // 查看者 / 成员不能建（编辑者以上）；编辑者能看到工作空间可编辑的草稿
  const viewer = await app.addMember("viewer");
  const member = await app.addMember("member");
  assert.equal((await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://brand-uk.com/" } }, viewer)).status, 403);
  assert.equal((await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://brand-uk.com/" } }, member)).status, 403);
  const seen = await app.request(`/onsite-messages/${sen.id}`, "GET", undefined, viewer);
  assert.equal(seen.status, 200, seen.text);
  assert.equal(seen.body.permission, "view", "查看者按角色封顶只读");
  const editor = await app.addMember("editor");
  const ed = await app.request(`/onsite-messages/${sen.id}`, "GET", undefined, editor);
  assert.equal(ed.body.permission, "view", "编辑者也只是能看：要改得有人显式给编辑权限");
  assert.equal((await app.request(`/assets/${sen.id}/sharing`, "PUT", { visibility: "edit" })).status, 200);
  assert.equal((await app.request(`/onsite-messages/${sen.id}`, "GET", undefined, editor)).body.permission, "edit");
  // 第三方站点（谁的采集域名都不覆盖）：就算工作空间只有一个档案也不替人猜，要人确认
  const third = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://thirdparty-shop.net/" } });
  assert.equal(third.status, 409, third.text);
  assert.equal(third.body.code, "onsite_profile_required");
  assert.deepEqual(third.body.details.candidates.map((c: any) => c.id), [prof.id]);
  const pfThird = (await app.request(`/onsite-messages/profile-for?url=${encodeURIComponent("https://thirdparty-shop.net/")}`)).body;
  assert.equal(pfThird.profile, null);
  assert.equal(pfThird.via, null);
  assert.equal((await create({ start: "sentence", brief: "x", target: { url: "https://thirdparty-shop.net/" }, profileId: prof.id })).profile.id, prof.id);
  // 资产库里列得出来（「类型」筛选此时还不出现站内触达，Task 30 接）
  const listed = await app.request(`/assets?kind=onsite_message&flat=1`);
  assert.ok((listed.body.items as any[]).some((x) => x.id === sen.id));
});

test("profile derived from page domain or url：页面 → 域名的档案；网址 → 同名域名 / 采集域名覆盖；推不出或多个时要选；选的不一致拒绝；看不到推出的档案拒绝", async () => {
  const A = await seedProfile("A 站", ["brand-a.com", "shared.com"]);
  const B = await seedProfile("B 站", ["brand-b.com", "shared.com"]);
  // 页面发布在 A 的域名上 → A
  const dA = await activeDomain("lp.brand-a.com", A.id);
  await covered(dA);
  const page = await newPage("A 页");
  await publishOn(page, dA);
  const pf = await app.request(`/onsite-messages/profile-for?pageId=${page}`);
  assert.equal(pf.status, 200, pf.text);
  assert.equal(pf.body.profile.id, A.id);
  assert.equal(pf.body.via, "page_domain");
  const onPage = await create({ start: "sentence", brief: "离开时提醒库存", target: { pageId: page } });
  assert.equal(onPage.profile.id, A.id);
  assert.deepEqual(onPage.pageRefs, [page]);
  assert.equal(onPage.siteUrl, null);
  assert.deepEqual(onPage.rules, defaultRules("popup", [{ kind: "kumi_page", pageId: page }]));
  // 选了别的档案：属于且只属于一个档案
  const mis = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { pageId: page }, profileId: B.id });
  assert.equal(mis.status, 400);
  assert.equal(mis.body.code, "onsite_profile_mismatch");
  assert.equal(mis.body.details.profile.id, A.id);
  // 网址：采集域名覆盖（只 A 覆盖）→ A；工作空间里同名域名绑了 B → B
  assert.equal((await create({ start: "sentence", brief: "x", target: { url: "https://shop.brand-a.com/sale?x=1#top" } })).profile.id, A.id);
  const viaCover = (await app.request(`/onsite-messages/profile-for?url=${encodeURIComponent("https://shop.brand-a.com/")}`)).body;
  assert.equal(viaCover.via, "covered");
  await activeDomain("promo.example-b.net", B.id);
  const viaDom = (await app.request(`/onsite-messages/profile-for?url=${encodeURIComponent("https://promo.example-b.net/x")}`)).body;
  assert.equal(viaDom.profile.id, B.id);
  assert.equal(viaDom.via, "site_domain");
  // 两个档案都覆盖：要选，只能从这两个里选
  const both = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://www.shared.com/" } });
  assert.equal(both.status, 409);
  assert.equal(both.body.code, "onsite_profile_required");
  assert.deepEqual(both.body.details.candidates.map((c: any) => c.id).sort(), [A.id, B.id].sort());
  const picked = await create({ start: "sentence", brief: "x", target: { url: "https://www.shared.com/" }, profileId: B.id });
  assert.equal(picked.profile.id, B.id);
  const other = await seedProfile("C 站", ["brand-c.com"]);
  const notCand = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://www.shared.com/" }, profileId: other.id });
  assert.equal(notCand.status, 400);
  assert.equal(notCand.body.code, "onsite_profile_mismatch");
  // 谁也不覆盖、有多个档案：要选（候选 = 看得到的全部档案）；页面还没发布（没有域名）同样
  const none = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://unknown-site.org/" } });
  assert.equal(none.body.code, "onsite_profile_required");
  assert.ok(none.body.details.candidates.length >= 3);
  const draftPage = await newPage("还没发布");
  assert.equal((await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { pageId: draftPage } })).body.code, "onsite_profile_required");
  assert.equal((await create({ start: "sentence", brief: "x", target: { pageId: draftPage }, profileId: other.id })).profile.id, other.id);
  // 网址不对
  for (const url of ["ftp://brand-a.com/", "https://127.0.0.1/", "https://brand-a.com:8443/", "not a url", "https://user:pw@brand-a.com/"]) {
    const r = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url } });
    assert.equal(r.status, 400, url);
    assert.equal(r.body.code, "onsite_invalid_url", url);
  }
  assert.equal((await app.request(`/onsite-messages/profile-for`)).body.code, "onsite_target_required");
  // 页面所在域名绑的档案编辑者看不到：推出来了但不能用
  const editor = await app.addMember("editor");
  const hiddenProf = await seedProfile("私有站", ["secret.com"]);
  await repo(Assets).update({ id: hiddenProf.id }, { visibility: "private" });
  const dH = await activeDomain("lp.secret.com", hiddenProf.id);
  const hp = await newPage("私有站的页");
  await publishOn(hp, dH);
  await app.request(`/assets/${hp}/sharing`, "PUT", { visibility: "view" });
  const hid = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { pageId: hp } }, editor);
  assert.equal(hid.status, 409, hid.text);
  assert.equal(hid.body.code, "onsite_profile_hidden");
  assert.equal(hid.body.details.target, "page");
  // 看不到的档案的采集域名覆盖这个网址：同样不能用（不替人猜）；网址的说法不同
  const hidUrl = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://shop.secret.com/" } }, editor);
  assert.equal(hidUrl.status, 409, hidUrl.text);
  assert.equal(hidUrl.body.code, "onsite_profile_hidden");
  assert.equal(hidUrl.body.details.target, "url");
  const hidEn = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { url: "https://shop.secret.com/" } }, { ...editor, headers: { "x-locale": "en" } });
  assert.match(hidEn.body.message ?? hidEn.body.error ?? hidEn.text, /This URL belongs to a Ptengine profile you can't see/);
  // 同名域名绑的档案在回收站里：不算，往下按采集域名覆盖推（这里 D 站覆盖 → D）
  const T = await seedProfile("回收站里的站", []);
  const D = await seedProfile("D 站", ["binned-host.com"]);
  await activeDomain("lp.binned-host.com", T.id);
  await repo(Assets).update({ id: T.id }, { deletedAt: Date.now() });
  const viaBin = (await app.request(`/onsite-messages/profile-for?url=${encodeURIComponent("https://lp.binned-host.com/")}`)).body;
  assert.equal(viaBin.profile.id, D.id);
  assert.equal(viaBin.via, "covered");
  await repo(Assets).update({ id: T.id }, { deletedAt: null });
  // 看不到的页面：404
  const priv = await newPage("私有页");
  assert.equal((await app.request("/onsite-messages", "POST", { start: "sentence", brief: "x", target: { pageId: priv } }, editor)).status, 404);
});

test("prereq reasons and actions：档案不在 / 回收站 / 看不到 / 需要重新连接；Kumi 页不在域名上 / 别的档案 / 等登记 / 不在了；客户站不在采集范围（重新检查重读采集域名）/ 未检测 / 没装；都满足给接口代际", async () => {
  fresh();
  const P = await seedProfile("前提站", ["pre.com"]);
  // 客户站：在采集范围、还没检测追踪代码 → 未检测（不是放行）
  const site = await create({ start: "sentence", brief: "x", target: { url: "https://www.pre.com/" } });
  let pr = await prereq(site.id);
  assert.equal(pr.ok, false);
  assert.equal(pr.code, "onsite_site_unchecked");
  assert.deepEqual(kinds(pr), ["check_site"]);
  assert.equal(pr.target.kind, "url");
  assert.equal(pr.target.covered, true);
  assert.equal(pr.profile.id, P.id);
  assert.ok(pr.plan, "套餐已读");
  await repo(OnsiteMessages).update({ id: site.id }, { siteCheck: "missing" });
  pr = await prereq(site.id);
  assert.equal(pr.code, "onsite_site_no_tracking");
  assert.deepEqual(kinds(pr), ["install_tracking", "mark_installed", "check_site"]);
  for (const ok of ["found", "manual"]) {
    await repo(OnsiteMessages).update({ id: site.id }, { siteCheck: ok });
    pr = await prereq(site.id);
    assert.equal(pr.ok, true, ok);
    assert.equal(pr.engageVersion, "v4");
    assert.deepEqual(pr.actions, []);
  }
  // 客户站不在采集范围 → 等登记；在 Ptengine 加上之后「重新检查」重读档案采集域名、写回档案
  const off = await create({ start: "sentence", brief: "x", target: { url: "https://shop.notyet.com/" }, profileId: P.id });
  await repo(OnsiteMessages).update({ id: off.id }, { siteCheck: "found" });
  pr = await prereq(off.id);
  assert.equal(pr.code, "onsite_awaiting_registration");
  assert.equal(pr.reason, "host_not_covered");
  assert.deepEqual(kinds(pr), ["open_ptengine_settings", "recheck_plan"]);
  assert.match(pr.actions[0].href, new RegExp(P.sid));
  assert.equal(pr.actions[1].api, `/onsite-messages/${off.id}/prereq/recheck`);
  backend.profiles.find((x) => x.sid === P.sid)!.domain = "pre.com,notyet.com";
  const re = await app.request(`/onsite-messages/${off.id}/prereq/recheck`, "POST", {});
  assert.equal(re.status, 200, re.text);
  assert.equal(re.body.ok, true);
  assert.deepEqual(JSON.parse((await repo(PtengineProfiles).findOneBy({ id: P.id }))!.domains), ["pre.com", "notyet.com"]);

  // Kumi 页：还没发布 → 不在档案域名上（动作沿用分析状态）
  const page = await newPage("前提页");
  const onPage = await create({ start: "sentence", brief: "x", target: { pageId: page }, profileId: P.id });
  pr = await prereq(onPage.id);
  assert.equal(pr.code, "onsite_page_not_on_domain");
  assert.equal(pr.reason, "not_published");
  assert.deepEqual(kinds(pr), ["publish"]);
  assert.equal(pr.target.kind, "page");
  assert.equal(pr.target.analysis, "not_published");
  // 发布到这个档案的域名、还没登记 → 等登记；登记后 → 满足
  const d = await activeDomain("lp.pre.com", P.id);
  await repo(Domains).update({ id: d }, { ptengineReg: "needs_action" });
  await publishOn(page, d);
  pr = await prereq(onPage.id);
  assert.equal(pr.code, "onsite_awaiting_registration");
  assert.equal(pr.reason, "awaiting_registration");
  assert.deepEqual(kinds(pr), ["open_ptengine_settings", "recheck_registration"]);
  await covered(d);
  pr = await prereq(onPage.id);
  assert.equal(pr.ok, true, JSON.stringify(pr));
  assert.equal(pr.target.name, "前提页");
  assert.match(pr.target.url, /lp\.pre\.com/);
  // 页面换到了别的档案的域名上 → 别的档案（这条属于建草稿时的档案）
  const Q = await seedProfile("另一个站", ["other-q.com"]);
  const dq = await activeDomain("lp.other-q.com", Q.id);
  await covered(dq);
  await publishOn(page, dq);
  pr = await prereq(onPage.id);
  assert.equal(pr.code, "onsite_page_other_profile");
  await publishOn(page, d);
  // 页面进回收站 → 页面不在了
  assert.equal((await app.request(`/assets/${page}`, "DELETE")).status, 200);
  pr = await prereq(onPage.id);
  assert.equal(pr.code, "onsite_page_missing");
  assert.equal((await app.request(`/assets/${page}/restore`, "POST", {})).status, 200);

  // 档案需要重新连接：所有者（manage）能重新连接；编辑者不能，找档案所有者
  await repo(PtengineProfiles).update({ id: P.id }, { status: "reconnect", statusReason: "expired" });
  pr = await prereq(site.id);
  assert.equal(pr.code, "onsite_profile_reconnect");
  assert.equal(pr.reason, "expired");
  assert.deepEqual(pr.actions.map((a: any) => [a.kind, a.allowed]), [["reconnect", true]]);
  const editor = await app.addMember("editor");
  const edPr = await prereq(site.id, editor);
  assert.deepEqual(edPr.actions.map((a: any) => [a.kind, a.allowed]), [["reconnect", false]]);
  assert.ok(edPr.actions[0].contact.name !== undefined);
  await repo(PtengineProfiles).update({ id: P.id }, { status: "connected", statusReason: null });
  // 读套餐时凭证被拒 → 档案标成需要重新连接，前提给重新连接
  fresh();
  const realSecret = (await repo(PtengineProfiles).findOneBy({ id: P.id }))!.secret;
  await repo(PtengineProfiles).update({ id: P.id }, { secret: encrypt("bad.token.value") });
  pr = await prereq(site.id);
  assert.equal(pr.code, "onsite_profile_reconnect", JSON.stringify(pr));
  await repo(PtengineProfiles).update({ id: P.id }, { status: "connected", statusReason: null, secret: realSecret });
  // 档案看不到（只对编辑者）→ 要查看权限；在回收站 → 恢复档案；不在了 → missing
  await repo(Assets).update({ id: P.id }, { visibility: "private" });
  pr = await prereq(site.id, editor);
  assert.equal(pr.code, "onsite_no_profile");
  assert.equal(pr.reason, "no_access");
  const hiddenView = (await app.request(`/onsite-messages/${site.id}`, "GET", undefined, editor)).body;
  assert.equal(hiddenView.profile.name, null, "看不到档案的人拿不到档案名");
  assert.equal((await app.request(`/onsite-messages/${site.id}`)).body.profile.name, "前提站");
  assert.deepEqual(pr.actions.map((a: any) => [a.kind, a.allowed]), [["request_access", false]]);
  await repo(Assets).update({ id: P.id }, { visibility: "view", deletedAt: Date.now() });
  pr = await prereq(site.id);
  assert.equal(pr.reason, "trashed");
  assert.deepEqual(pr.actions.map((a: any) => [a.kind, a.allowed, a.api]), [["restore_profile", true, `/assets/${P.id}/restore`]]);
  await repo(Assets).update({ id: P.id }, { deletedAt: null });
  await repo(OnsiteMessages).update({ id: site.id }, { profileAssetId: "ptengine_profile_gone0000" });
  pr = await prereq(site.id);
  assert.equal(pr.code, "onsite_no_profile");
  assert.equal(pr.reason, "missing");
  assert.equal(pr.profile, null);
  await repo(OnsiteMessages).update({ id: site.id }, { profileAssetId: P.id });
  // 看不到这条：404
  await repo(Assets).update({ id: site.id }, { visibility: "private" });
  assert.equal((await app.request(`/onsite-messages/${site.id}/prereq`, "GET", undefined, editor)).status, 404);
  assert.equal((await app.request(`/onsite-messages/${site.id}`, "GET", undefined, editor)).status, 404);
});

test("package capability gates：查不到套餐 / 施策数 0 / 施策数到上限（建过记录不查）/ 按人群投放 / JS 触发 / A/B 各自拦并给动作；没读到可重新检查（限流、查看者不能）；接口代际开关", async () => {
  fresh();
  const P = await seedProfile("套餐站", ["pkg.com"]);
  const m = await create({ start: "sentence", brief: "x", target: { url: "https://pkg.com/" } });
  await repo(OnsiteMessages).update({ id: m.id }, { siteCheck: "found" });
  // 这个档案的一个人群（本体「人群」对象，Task 28）
  const tx0 = Date.now();
  await repo(OntoObjects).insert({ id: "oo_x", workspaceId: ws, ontologyId: "ontology_x", type: "audience_segment", key: "x", value: JSON.stringify({ name: "回访", site: P.sid, segment_id: "ug-x" }), valueHash: "h", origin: "native", sources: "[]", version: 1, createdAt: tx0, updatedAt: tx0, createdBy: owner, updatedBy: owner });
  const siteRules = defaultRules("popup", [{ kind: "url", match: "equals", value: "https://pkg.com/" }]);
  // 页面事件只用在 Kumi 页上（规则里是 Kumi 页；目标那一步在套餐之后，这里只看套餐）
  const eventRules = { ...defaultRules("popup", [{ kind: "kumi_page", pageId: "landing_page_x" }]), start: { kind: "page_event", event: { type: "form_idle", seconds: 20 } } };
  const check = async (setup: () => void | Promise<void>) => {
    await setup();
    clearLiveCache();
    return prereq(m.id);
  };
  // 新套餐体系里没有这个档案（getProfileNpPackageInfo 返回 null）≠ 没权限：旧套餐也查不到 → 按旧规则放行（不说「升级」）
  let pr = await check(() => void backend.packages.set(P.sid, null));
  assert.equal(pr.ok, true, JSON.stringify(pr));
  assert.equal(pr.planState, "legacy_unknown");
  assert.equal(pr.plan, null);
  // 旧套餐读得到：按旧套餐映射——按人群投放、JS 触发旧规则不设门；A/B 看 useABTest；施策数同口径
  backend.legacyPackages.set(P.sid, { campaigns: 5, useABTest: false });
  await repo(OnsiteMessages).update({ id: m.id }, { audience: JSON.stringify({ source: "segment", segment: { ontologyId: "ontology_x", oid: "oo_x" } }), rules: JSON.stringify(eventRules) });
  pr = await check(() => undefined);
  assert.equal(pr.ok, true, JSON.stringify(pr));
  assert.equal(pr.planState, "read");
  assert.equal(pr.plan.scheme, "legacy");
  assert.deepEqual([pr.plan.audience, pr.plan.jsTrigger, pr.plan.abTest, pr.plan.campaigns, pr.plan.monthlyViewUsers], [true, true, false, 5, null]);
  await repo(OnsiteMessages).update({ id: m.id }, { rules: JSON.stringify({ ...siteRules, ab: { enabled: true, kind: "holdout", traffic: { control: 50, b: 50 }, winRule: { minConversions: 100, minDays: 7, minWinRate: 95 } } }) });
  pr = await check(() => undefined);
  assert.equal(pr.code, "onsite_plan_excludes_ab", "旧套餐的 A/B 按 useABTest");
  backend.legacyPackages.set(P.sid, { campaigns: 5, useABTest: true });
  pr = await check(() => undefined);
  assert.equal(pr.ok, true);
  backend.legacyPackages.set(P.sid, { campaigns: 2, campaignsUsed: 2, useABTest: true });
  pr = await check(() => undefined);
  assert.equal(pr.code, "onsite_plan_campaign_limit");
  backend.legacyPackages.set(P.sid, { campaigns: 0, useABTest: true });
  pr = await check(() => undefined);
  assert.equal(pr.code, "onsite_plan_excludes_onsite");
  assert.equal(pr.reason, "no_campaigns");
  backend.legacyPackages.delete(P.sid);
  await repo(OnsiteMessages).update({ id: m.id }, { audience: JSON.stringify({ source: "all" }), rules: JSON.stringify(siteRules) });
  // A/B 测试共用同一份读法：旧套餐的 abTest 来自 useABTest，查不到旧套餐是 legacy_unknown（不是「不含」）
  {
    const { ptxPackageOf } = await import("../server/integrations/ptengine/package.ts");
    const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
    const lp = await loadProfile(ctx, P.id, "view");
    clearLiveCache();
    assert.equal((await ptxPackageOf(ctx, lp)).state, "legacy_unknown");
    backend.legacyPackages.set(P.sid, { campaigns: -1, useABTest: true });
    const r = await ptxPackageOf(ctx, lp, { fresh: true });
    assert.ok(r.state === "read" && r.pkg.scheme === "legacy" && r.pkg.abTest === true && r.pkg.campaigns === -1);
    backend.packages.set(P.sid, { useCampaignAbTest: false });
    const n = await ptxPackageOf(ctx, lp, { fresh: true });
    assert.ok(n.state === "read" && n.pkg.scheme === "np" && n.pkg.abTest === false, "新套餐体系按 useCampaignAbTest");
    backend.legacyPackages.delete(P.sid);
  }
  // 人群读不出来（库里那一格坏了）：先拦，不当成全部访客；详情照常显示
  await repo(OnsiteMessages).update({ id: m.id }, { audience: '{"source":"segment"}' });
  pr = await check(() => void backend.packages.set(P.sid, {}));
  assert.equal(pr.code, "onsite_audience_invalid");
  assert.deepEqual(kinds(pr), ["use_all_visitors"]);
  assert.deepEqual((await app.request(`/onsite-messages/${m.id}`)).body.audience, { source: "all" }, "展示宽松读");
  await repo(OnsiteMessages).update({ id: m.id }, { audience: "not json" });
  assert.equal((await check(() => undefined)).code, "onsite_audience_invalid");
  await repo(OnsiteMessages).update({ id: m.id }, { audience: JSON.stringify({ source: "all" }) });
  // 施策数上限 0
  pr = await check(() => void backend.packages.set(P.sid, { campaigns: 0 }));
  assert.equal(pr.code, "onsite_plan_excludes_onsite");
  assert.equal(pr.reason, "no_campaigns");
  // 施策数到上限（Ptengine 前端 CREATE：usage < limit 才能建）；已在 Ptengine 建过记录的不查
  pr = await check(() => void backend.packages.set(P.sid, { campaigns: 3, campaignsUsed: 3 }));
  assert.equal(pr.code, "onsite_plan_campaign_limit");
  assert.equal(pr.plan.campaigns, 3);
  assert.equal(pr.plan.campaignsUsed, 3);
  pr = await check(() => void backend.packages.set(P.sid, { campaigns: 3, campaignsUsed: 2 }));
  assert.equal(pr.ok, true);
  pr = await check(async () => {
    backend.packages.set(P.sid, { campaigns: 3, campaignsUsed: 3 });
    await repo(OnsiteMessages).update({ id: m.id }, { engageId: "eng_existing" });
  });
  assert.equal(pr.ok, true, "建过记录的再发布不占新名额");
  await repo(OnsiteMessages).update({ id: m.id }, { engageId: null });
  pr = await check(() => void backend.packages.set(P.sid, { campaigns: -1, campaignsUsed: 999 }));
  assert.equal(pr.ok, true, "-1 不限");
  assert.equal(pr.plan.campaigns, -1);
  // 按人群投放：选了人群才要；全部访客不要
  pr = await check(() => void backend.packages.set(P.sid, { useCampaignUserGroupAndSession: false, useCampaignJSTrigger: false, useCampaignAbTest: false }));
  assert.equal(pr.ok, true, "全部访客、没用 JS 触发、没做 A/B：都不需要");
  assert.deepEqual(pr.needs, { audience: false, jsTrigger: false, abTest: false });
  assert.equal(pr.plan.audience, false);
  await repo(OnsiteMessages).update({ id: m.id }, { audience: JSON.stringify({ source: "segment", segment: { ontologyId: "ontology_x", oid: "oo_x" } }) });
  pr = await check(() => undefined);
  assert.equal(pr.code, "onsite_plan_excludes_audience");
  assert.deepEqual(kinds(pr), ["upgrade_plan", "use_all_visitors", "recheck_plan"]);
  assert.equal(pr.actions[1].allowed, true);
  const editorView = await app.addMember("editor");
  await repo(Assets).update({ id: m.id }, { visibility: "view" });
  const asEditor = await prereq(m.id, editorView);
  assert.deepEqual(asEditor.actions.map((a: any) => [a.kind, a.allowed]), [["upgrade_plan", true], ["use_all_visitors", false], ["recheck_plan", true]], "只能看这条的编辑者不能改人群");
  await repo(Assets).update({ id: m.id }, { visibility: "edit" });
  await repo(OnsiteMessages).update({ id: m.id }, { audience: JSON.stringify({ source: "all" }) });
  // 页面事件触发（Task 28 写 rules.start.kind = page_event）→ JS 触发
  await repo(OnsiteMessages).update({ id: m.id }, { rules: JSON.stringify(eventRules) });
  pr = await check(() => undefined);
  assert.equal(pr.code, "onsite_plan_excludes_js_trigger");
  assert.deepEqual(kinds(pr), ["upgrade_plan", "change_trigger", "recheck_plan"]);
  // 做成 A/B（Task 32 写 rules.ab.enabled）→ A/B
  await repo(OnsiteMessages).update({ id: m.id }, { rules: JSON.stringify({ ...siteRules, ab: { enabled: true, kind: "holdout", traffic: { control: 50, b: 50 }, winRule: { minConversions: 100, minDays: 7, minWinRate: 95 } } }) });
  pr = await check(() => undefined);
  assert.equal(pr.code, "onsite_plan_excludes_ab");
  assert.deepEqual(kinds(pr), ["upgrade_plan", "turn_off_ab", "recheck_plan"]);
  pr = await check(() => void backend.packages.set(P.sid, {}));
  assert.equal(pr.ok, true);
  assert.deepEqual(pr.needs, { audience: false, jsTrigger: false, abTest: true });
  await repo(OnsiteMessages).update({ id: m.id }, { rules: JSON.stringify(siteRules) });
  // 没读到（Ptengine 回错）→ 可重新检查；结论短缓存，重新检查让所有节点丢掉缓存再读；同一档案每分钟一次；查看者不能
  pr = await check(() => void (backend.packageFail = "PTX_SERVICE_ERROR"));
  assert.equal(pr.code, "onsite_plan_unchecked");
  assert.equal(pr.reason, "PTX_SERVICE_ERROR");
  assert.deepEqual(kinds(pr), ["recheck_plan"]);
  assert.equal((await prereq(m.id)).code, "onsite_plan_unchecked", "没读到的结论短缓存");
  _resetRateLimitsForTests();
  const re = await app.request(`/onsite-messages/${m.id}/prereq/recheck`, "POST", {});
  assert.equal(re.status, 200, re.text);
  assert.equal(re.body.ok, true);
  const again = await app.request(`/onsite-messages/${m.id}/prereq/recheck`, "POST", {});
  assert.equal(again.status, 429);
  assert.equal(again.body.code, "onsite_recheck_throttled");
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(`/onsite-messages/${m.id}/prereq/recheck`, "POST", {}, viewer)).status, 403);
  const vp = await prereq(m.id, viewer);
  assert.equal(vp.ok, true);
  // 读套餐只用固定文档（只取站内触达用得到的几项，不取价格、账单）
  const pkgCall = backend.calls.filter((c) => /getProfileNpPackageInfo/.test(c.raw)).pop()!;
  const { NP_PACKAGE_PTX_QUERY } = await import("../server/integrations/ptengine/client.ts");
  assert.equal(pkgCall.body.query, NP_PACKAGE_PTX_QUERY);
  // 接口代际（CP-18）：开关默认关 → v4；开着且档案在 5.0 名单、开通了新版分析 → v5
  assert.equal(onsiteEngageVersionFor(P.sid, "enabled", {}), "v4");
  assert.equal(onsiteEngageVersionFor(P.sid, "enabled", { PTENGINE_ONSITE_V5: "on", PTENGINE_V5_PUBLISH_SIDS: P.sid }), "v5");
  assert.equal(onsiteEngageVersionFor(P.sid, "not_enabled", { PTENGINE_ONSITE_V5: "on", PTENGINE_V5_PUBLISH_SIDS: P.sid }), "v4");
  assert.equal(onsiteEngageVersionFor(P.sid, null, { PTENGINE_ONSITE_V5: "on", PTENGINE_V5_PUBLISH_SIDS: P.sid }), "v4");
  assert.equal(onsiteEngageVersionFor(P.sid, "enabled", { PTENGINE_ONSITE_V5: "on", PTENGINE_V5_PUBLISH_SIDS: "other" }), "v4");
  assert.deepEqual(abtestConfigErrors({ PTENGINE_ONSITE_V5: "maybe" }), [`PTENGINE_ONSITE_V5 只能是 on / off（现在是 "maybe"）`]);
  assert.deepEqual(abtestConfigErrors({ PTENGINE_ONSITE_V5: "off" }), []);
});

test("visibility and trash（越权）：可见范围是自己的（私有后别人 404、可分享）；进回收站 / 恢复；投放中的不能进回收站、不能彻底删除，档案也不能；从草稿出发的转移核对不在回收站；转移表与条件写", async () => {
  fresh();
  const P = await seedProfile("回收站站", ["trash-os.com"]);
  const m = await create({ start: "sentence", brief: "x", target: { url: "https://trash-os.com/" } });
  const editor = await app.addMember("editor");
  // 私有：编辑者看不到（详情、前提、资产库）
  assert.equal((await app.request(`/assets/${m.id}/sharing`, "PUT", { visibility: "private" })).status, 200);
  assert.equal((await app.request(`/onsite-messages/${m.id}`, "GET", undefined, editor)).status, 404);
  assert.equal((await app.request(`/onsite-messages/${m.id}/prereq`, "GET", undefined, editor)).status, 404);
  const listed = async (as: As) => ((await app.request(`/assets?kind=onsite_message&flat=1`, "GET", undefined, as)).body.items as any[]).some((x) => x.id === m.id);
  assert.equal(await listed(editor), false);
  // 可查看：能看，不能删
  assert.equal((await app.request(`/assets/${m.id}/sharing`, "PUT", { visibility: "view" })).status, 200);
  const seen = await app.request(`/onsite-messages/${m.id}`, "GET", undefined, editor);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.permission, "view");
  assert.equal(await listed(editor), true);
  assert.equal((await app.request(`/assets/${m.id}`, "DELETE", undefined, editor)).status, 403);
  // 草稿进回收站 / 恢复；回收站里不能开始发布；档案在回收站里也不能
  assert.equal((await app.request(`/assets/${m.id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/onsite-messages/${m.id}`)).status, 404);
  assert.ok(((await app.request(`/assets?scope=trash&kind=onsite_message`)).body.items as any[]).some((x) => x.id === m.id));
  assert.equal(await OS.transitionOnsite(ws, m.id, "draft", "publishing"), false);
  assert.equal((await app.request(`/assets/${m.id}/restore`, "POST", {})).status, 200);
  await repo(Assets).update({ id: P.id }, { deletedAt: Date.now() });
  assert.equal(await OS.transitionOnsite(ws, m.id, "draft", "publishing"), false);
  await repo(Assets).update({ id: P.id }, { deletedAt: null });
  // 转移表：不合法的直接抛；并发开始发布只有一个成功；摘要跟着改
  await assert.rejects(OS.transitionOnsite(ws, m.id, "draft", "live"));
  const race = await Promise.all([OS.transitionOnsite(ws, m.id, "draft", "publishing"), OS.transitionOnsite(ws, m.id, "draft", "publishing"), OS.transitionOnsite(ws, m.id, "draft", "publishing")]);
  assert.equal(race.filter(Boolean).length, 1);
  assert.equal(JSON.parse((await repo(Assets).findOneBy({ id: m.id }))!.summary!).status, "publishing");
  assert.equal(await OS.noteOnsiteStage(ws, m.id, "publishing", "create_record", { code: "ptengine_unreachable", message: "连不上 Ptengine，稍后再试", stage: "create_record", at: 1 }), true);
  assert.equal(await OS.noteOnsiteStage(ws, m.id, "draft", "x", null), false, "状态不对不写");
  const v = (await app.request(`/onsite-messages/${m.id}`, "GET", undefined, { headers: { "x-locale": "en" } })).body;
  assert.equal(v.stage, "create_record");
  assert.equal(v.error.code, "ptengine_unreachable");
  assert.equal(v.error.message, "Couldn't reach Ptengine. Try again later");
  // 投放中（发布中 / 已排期 / 投放中 / 更新投放中）：不能进回收站、不能彻底删除；档案也不能进回收站
  for (const [from, to] of [["publishing", "scheduled"], ["scheduled", "live"], ["live", "updating"]] as const) {
    const del = await app.request(`/assets/${m.id}`, "DELETE");
    assert.equal(del.status, 409, from);
    assert.equal(del.body.code, "onsite_live");
    assert.equal((await app.request(`/assets/${m.id}?purge=1`, "DELETE")).body.code, "onsite_live");
    const pd = await app.request(`/assets/${P.id}`, "DELETE");
    assert.equal(pd.status, 409, pd.text);
    assert.equal(pd.body.code, "profile_has_live_onsite");
    assert.equal(await OS.transitionOnsite(ws, m.id, from, to), true);
  }
  assert.equal(await OS.transitionOnsite(ws, m.id, "updating", "live"), true);
  assert.equal(await OS.transitionOnsite(ws, m.id, "live", "stopped"), true);
  const stopped = (await repo(OnsiteMessages).findOneBy({ id: m.id }))!;
  assert.equal(stopped.status, "stopped");
  assert.ok(Number(stopped.stoppedAt) > 0);
  // 停止后：可以重新开始（再走发布），也可以进回收站
  assert.ok(canOnsiteTransition("stopped", "publishing"));
  assert.deepEqual(ONSITE_TRANSITIONS.draft, ["publishing"]);
  assert.equal((await app.request(`/assets/${m.id}`, "DELETE")).status, 200);
  assert.equal(await OS.transitionOnsite(ws, m.id, "stopped", "publishing"), false, "回收站里的不能重新开始");
  assert.equal((await app.request(`/assets/${m.id}/restore`, "POST", {})).status, 200);
});

test("purge clears row：草稿彻底删除连同明细与创意修订一起删；停止后的同样能删；档案在没有投放中的站内触达时照常进回收站", async () => {
  fresh();
  const P = await seedProfile("删除站", ["purge-os.com"]);
  const m = await create({ start: "sentence", brief: "x", target: { url: "https://purge-os.com/" } });
  const { recordRevision } = await import("../server/modules/revisions.ts");
  await recordRevision(ctx, { assetId: m.id, rev: 1, label: "创意", source: "ai", snapshot: "<div>弹窗</div>" });
  assert.equal(await repo(ModuleRevisions).count({ where: { assetId: m.id } }), 1);
  assert.equal((await app.request(`/assets/${m.id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/assets/${m.id}?purge=1`, "DELETE")).status, 200);
  assert.equal(await repo(OnsiteMessages).count({ where: { id: m.id } }), 0);
  assert.equal(await repo(ModuleRevisions).count({ where: { assetId: m.id } }), 0);
  assert.equal(await repo(Assets).count({ where: { id: m.id } }), 0);
  // 直接彻底删除（不经回收站）、停止后的
  const m2 = await create({ start: "sentence", brief: "y", target: { url: "https://purge-os.com/" } });
  assert.equal(await OS.transitionOnsite(ws, m2.id, "draft", "publishing"), true);
  assert.equal(await OS.transitionOnsite(ws, m2.id, "publishing", "live"), true);
  assert.equal(await OS.transitionOnsite(ws, m2.id, "live", "stopped"), true);
  // 停止后「重新开始」又没发成：回到已停止
  assert.equal(await OS.transitionOnsite(ws, m2.id, "stopped", "publishing"), true);
  assert.equal(await OS.transitionOnsite(ws, m2.id, "publishing", "stopped"), true);
  assert.equal((await app.request(`/assets/${m2.id}?purge=1`, "DELETE")).status, 200);
  assert.equal(await repo(OnsiteMessages).count({ where: { id: m2.id } }), 0);
  // 草稿不拦档案进回收站
  await create({ start: "sentence", brief: "z", target: { url: "https://purge-os.com/" } });
  const pd = await app.request(`/assets/${P.id}`, "DELETE");
  assert.equal(pd.status, 200, pd.text);
});

test("db-entities：onsite_messages 实体与索引（幂等键唯一、按档案与状态查）", () => {
  const e = buildEntities("better-sqlite3").find((x: any) => x.options.name === "onsite_messages") as any;
  assert.ok(e, "onsite_messages 已登记");
  assert.deepEqual(
    e.options.indices.map((i: any) => [i.name, i.unique === true]),
    [
      ["uq_onsite_messages_idem", true],
      ["idx_onsite_messages_profile", false],
      ["idx_onsite_messages_status", false],
    ],
  );
  for (const c of ["profileAssetId", "sid", "engageId", "engageVersion", "form", "status", "creativeSha", "creativeRev", "rules", "audience", "personaRef", "pageRefs", "publishedRev", "idemKey", "stage", "error", "siteUrl", "siteCheck"]) assert.ok(e.options.columns[c], c);
});
