/**
 * 站内触达的人群与投放规则（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 28；server/onsite/{audience,rules,sitecheck}.ts、shared/onsite/rules.ts）。
 * 假 Cloudflare + 假 DNS 文件 + 假 Ptengine 后端（档案分群 getUserGroupListByProfileId 按 backend usergroup.graphql 建模）+ 本机假客户站。
 * 不调用任何 Ptengine 写接口。sqlite 与 pg 都跑。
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

const tmp = mkdtempSync(join(tmpdir(), "kumi-onsite-rules-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "or-token", accountId: "acc-or", namespace: "ns-or", zoneId: "zone-or", kvNamespace: "kv-or" };
const TARGET = "domains.kumi-or.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-or.dev/",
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
await setupTestDb("onsite-rules");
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
const { In } = await import("typeorm");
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


const http = await import("node:http");
const NET = await import("../server/network.ts");
const RULES = await import("../shared/onsite/rules.ts");
const SR = await import("../server/onsite/rules.ts");
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { ptenginePack, AUDIENCE_TYPE } = await import("../server/ontology/packs/ptengine.ts");

// 公共本体：Ptengine 数据包 v5 的「人群」类型
await ensureCore(ctx, "zh");
{
  // 只发布「人群」这一类（其余类型的来源要导入档案时建的集成，这里用不到）
  const frag = ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: "seed" }, locale: "zh", timezone: TZ }) as any;
  const only = Object.fromEntries(Object.entries(frag).map(([k, v]) => [k, Array.isArray(v) ? (k === "types" ? v.filter((t: any) => t.name === AUDIENCE_TYPE) : []) : v]));
  await saveDraft(ctx, "core", { definition: only as any, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
}
await publishOntology(ctx, "core");
const coreId = (await getOntology(ctx, "core")).id;

// 假 DNS：客户站是公网地址；intra.* 解析到内网
const { lookup } = await import("node:dns/promises");
NET._setDnsLookupForTests(async (host) => (/brand-uk\.com$/.test(host) ? [{ address: /^intra\./.test(host) ? "10.1.2.3" : "93.184.216.34", family: 4 }] : lookup(host, { all: true })));
// 本机假客户站：按路径给不同的页面
const pages: Record<string, string> = {};
let siteHits = 0;
const site = http.createServer((req, res) => {
  siteHits++;
  const body = pages[req.url ?? "/"];
  if (body === undefined) return void res.writeHead(404).end("nope");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
const sitePort = (site.address() as { port: number }).port;
NET._setUrlRewriteForTests((u) => u.replace(/^https:\/\/shop\.brand-uk\.com/, `http://127.0.0.1:${sitePort}`));
after(async () => {
  NET._setUrlRewriteForTests(undefined);
  NET._setDnsLookupForTests(undefined);
  _setCompleteOnceForTests(null);
  await new Promise<void>((r) => site.close(() => r()));
});

const audiences = async (profileId: string, as?: As) => {
  _resetRateLimitsForTests();
  const r = await app.request(`/onsite-messages/audiences?profileId=${profileId}`, "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
const targeting = (id: string, body: Record<string, unknown>) => app.request(`/onsite-messages/${id}/targeting`, "PUT", body);
const rowOf = async (id: string) => (await repo(OnsiteMessages).findOneBy({ id }))!;
const env = (pageUrls: Record<string, string | null> = {}) => ({ pageUrls, timeZone: "Asia/Tokyo", now: Date.parse("2026-11-23T00:00:00Z") });
const R0 = (over: Partial<import("../shared/onsite/rules.ts").OnsiteRules> = {}) => ({ ...RULES.defaultRules("popup", [{ kind: "url", match: "equals", value: "https://shop.brand-uk.com/trial" }]), ...over });

let uk: { id: string; sid: string };
let jp: { id: string; sid: string };
test("segment maps to user group by id：档案的分群进本体「人群」（不含全部访客），从本体人群建的草稿按分群编号投（USER_GROUP）；不是人群 / 别的档案的人群拒绝；Ptengine 里删了的分群对象软删、前提检查给原因", async () => {
  uk = await seedProfile("英国站", ["brand-uk.com"]);
  jp = await seedProfile("日本站", ["brand-jp.com"]);
  backend.userGroups.set(uk.sid, [
    { id: "ug-all", name: "All visitors", source: "default" },
    { id: "ug-all-2", name: "全部访客", source: "default" },
    { id: "ug-returning", name: "换季敏感 · 回访未领取", description: "来过 ≥ 2 次 · 看过 CICA 试用装 · 没提交领取表单" },
    { id: "ug-member", name: "会员" },
    { id: "ug-off", name: "停用的", status: 0 },
  ]);
  backend.userGroups.set(jp.sid, [{ id: "ug-jp", name: "日本 · 新访客" }]);
  const before = backend.calls.length;
  const list = await audiences(uk.id);
  assert.equal(list.ontology, "ready");
  assert.equal(list.stale, null);
  assert.deepEqual(list.items.map((x: any) => [x.name, x.segmentId, x.rule]), [["会员", "ug-member", null], ["换季敏感 · 回访未领取", "ug-returning", "来过 ≥ 2 次 · 看过 CICA 试用装 · 没提交领取表单"]]);
  assert.ok(list.items.every((x: any) => x.ref.ontologyId === coreId));
  const calls = backend.calls.slice(before).filter((c) => /getUserGroupListByProfileId/.test(String(c.body?.query ?? "")));
  assert.equal(calls.length, 1, "以档案凭证读一次分群列表");
  assert.ok(backend.calls.slice(before).every((c) => !/mutation/.test(String(c.body?.query ?? ""))), "不调任何写接口");
  // 一分钟内再读不再调 Ptengine（跨节点限流），直接给本体里的
  const again = await app.request(`/onsite-messages/audiences?profileId=${uk.id}`);
  assert.equal(again.body.items.length, 2);
  assert.equal(backend.calls.slice(before).filter((c) => /getUserGroupListByProfileId/.test(String(c.body?.query ?? ""))).length, 1);
  const obj = (await repo(OntoObjects).findOneBy({ id: list.items.find((x: any) => x.segmentId === "ug-returning").ref.oid }))!;
  assert.equal(obj.type, AUDIENCE_TYPE);
  assert.deepEqual(JSON.parse(obj.value), { name: "换季敏感 · 回访未领取", rule: "来过 ≥ 2 次 · 看过 CICA 试用装 · 没提交领取表单", site: uk.sid, site_name: "英国站", segment_id: "ug-returning" });

  const returning = list.items.find((x: any) => x.segmentId === "ug-returning").ref;
  const d = await create({ start: "segment", ref: returning, target: { url: "https://shop.brand-uk.com/trial" } });
  assert.deepEqual(d.audience, { source: "segment", segment: returning });
  assert.deepEqual(d.rules, RULES.defaultRules("popup", [{ kind: "url", match: "equals", value: "https://shop.brand-uk.com/trial" }]));
  const t = await SR.onsiteEngageTargeting(ws, await rowOf(d.id), Date.parse("2026-11-23T00:00:00Z"));
  assert.ok(t.ok);
  assert.deepEqual(t.ok && t.value.usergroups, [{ type: "USER_GROUP", value: ["ug-returning"] }]);

  // 别的档案的人群（访客身份按档案算）、不是人群的对象
  const jpList = await audiences(jp.id);
  const other = await app.request("/onsite-messages", "POST", { start: "segment", ref: jpList.items[0].ref, target: { url: "https://shop.brand-uk.com/trial" } });
  assert.equal(other.status, 400, other.text);
  assert.equal(other.body.code, "onsite_segment_other_profile");
  const t0 = Date.now();
  await repo(OntoObjects).insert({ id: "oo_not_audience", workspaceId: ws, ontologyId: coreId, type: "site_visit_daily", key: "x", value: "{}", valueHash: "h", origin: "native", sources: "[]", version: 1, createdAt: t0, updatedAt: t0, createdBy: owner, updatedBy: owner });
  const notAud = await app.request("/onsite-messages", "POST", { start: "segment", ref: { ontologyId: coreId, oid: "oo_not_audience" }, target: { url: "https://shop.brand-uk.com/trial" } });
  assert.equal(notAud.status, 400);
  assert.equal(notAud.body.code, "onsite_segment_not_audience");
  const swap = await targeting(d.id, { audience: { source: "segment", segment: jpList.items[0].ref } });
  assert.equal(swap.status, 400);
  assert.equal(swap.body.code, "onsite_segment_other_profile");

  // Ptengine 里删了这个分群：再同步时对象软删，前提检查给 onsite_segment_missing（动作：换人群 / 全部访客）
  await repo(OnsiteMessages).update({ id: d.id }, { siteCheck: "found", siteCheckedAt: Date.now() });
  fresh();
  assert.equal((await prereq(d.id)).ok, true);
  backend.userGroups.set(uk.sid, [{ id: "ug-member", name: "会员" }]);
  assert.equal((await audiences(uk.id)).items.length, 1);
  assert.ok((await repo(OntoObjects).findOneBy({ id: returning.oid }))!.deletedAt);
  fresh();
  const p = await prereq(d.id);
  assert.equal(p.code, "onsite_segment_missing");
  assert.deepEqual(kinds(p), ["choose_audience", "use_all_visitors"]);
  assert.equal(p.actions[0].api, `/onsite-messages/audiences?profileId=${encodeURIComponent(uk.id)}`);
});

test("persona without link suggests and writes back undoable：画像没关联人群时 AI 推荐 1–3 个（附依据，编号不在列表里的丢掉）；采用后画像记下关联（一笔企划修订，可撤回）、这条的人群一起改；没有关联时企划正文不带这一项", async () => {
  backend.userGroups.set(uk.sid, [
    { id: "ug-member", name: "会员" },
    { id: "ug-dry", name: "保湿乳 · 回访未购", description: "看过保湿乳 ≥ 2 次 · 没下单" },
  ]);
  const list = await audiences(uk.id);
  const dry = list.items.find((x: any) => x.segmentId === "ug-dry");
  const pl = await app.request("/plans", "POST", { name: "春季投放", initial: { intake: { language: "zh" } } });
  const plan = (await app.request(`/plans/${pl.body.id}`)).body;
  await app.request(`/plans/${pl.body.id}/draft`, "PUT", { baseRev: plan.draftRev, messaging: { ...plan.draft.messaging, personas: [{ name: "春季干燥", analysis: [{ key: "situation", bullet: "JTBD", point: "天一干就紧绷，想要一用就润的" }] }, { name: "成分党", analysis: [] }] } });
  const textOf = async () => {
    const r = await app.request(`/plans/${pl.body.id}`);
    return r.body.draft;
  };
  assert.equal("personaAudiences" in (await textOf()), false, "没有关联时企划与现在一致");
  const d = await create({ start: "persona", ref: { planId: pl.body.id, name: "春季干燥" }, target: { url: "https://shop.brand-uk.com/" } });
  assert.deepEqual(d.audience, { source: "persona", persona: { planId: pl.body.id, name: "春季干燥" }, segment: null });
  await repo(OnsiteMessages).update({ id: d.id }, { siteCheck: "found", siteCheckedAt: Date.now() });
  fresh();
  const p0 = await prereq(d.id);
  assert.equal(p0.code, "onsite_persona_unlinked");

  let seen = "";
  _setCompleteOnceForTests(async (_c, prompt) => {
    seen = String(prompt.user);
    return JSON.stringify({ segments: [{ id: dry.ref.oid, reason: "画像怕干、这群人反复看保湿乳没下单" }, { id: "oo_made_up", reason: "编的" }], conditions: { conditions: [{ field: "visitor", is: "returning" }], reason: "回访的人" } });
  });
  const sg = await app.request("/onsite-messages/persona-suggestions", "POST", { planId: pl.body.id, persona: "春季干燥", profileId: uk.id });
  assert.equal(sg.status, 200, sg.text);
  assert.match(seen, /天一干就紧绷/);
  assert.match(seen, /保湿乳 · 回访未购/);
  assert.equal(sg.body.linked, null);
  assert.deepEqual(sg.body.segments.map((x: any) => [x.segmentId, x.reason]), [["ug-dry", "画像怕干、这群人反复看保湿乳没下单"]]);
  assert.deepEqual(sg.body.conditions, { conditions: [{ field: "visitor", is: "returning" }], reason: "回访的人" });

  // 别的档案的人群不能关联到这条（先核对，这条与企划都不写）
  const jpRef = (await audiences(jp.id)).items[0].ref;
  const bad = await app.request("/onsite-messages/persona-link", "POST", { planId: pl.body.id, persona: "春季干燥", segment: jpRef, onsiteId: d.id });
  assert.equal(bad.body.code, "onsite_segment_other_profile");
  assert.equal("personaAudiences" in (await textOf()), false);
  assert.equal(JSON.parse((await rowOf(d.id)).audience).segment, null);
  const revsBefore = (await app.request(`/plans/${pl.body.id}/revisions`)).body.revisions.length;
  const link = await app.request("/onsite-messages/persona-link", "POST", { planId: pl.body.id, persona: "春季干燥", segment: dry.ref, onsiteId: d.id });
  assert.equal(link.status, 200, link.text);
  assert.equal(link.body.changed, true);
  assert.deepEqual(link.body.view.audience, { source: "persona", persona: { planId: pl.body.id, name: "春季干燥" }, segment: dry.ref });
  assert.deepEqual((await textOf()).personaAudiences, [{ persona: "春季干燥", segment: dry.ref, name: "保湿乳 · 回访未购" }]);
  const revs = (await app.request(`/plans/${pl.body.id}/revisions`)).body.revisions;
  assert.equal(revs.length, revsBefore + 1);
  assert.equal(revs[0].label, "画像「春季干燥」关联人群「保湿乳 · 回访未购」");
  fresh();
  assert.equal((await prereq(d.id)).ok, true);
  const t = await SR.onsiteEngageTargeting(ws, await rowOf(d.id));
  assert.deepEqual(t.ok && t.value.usergroups, [{ type: "USER_GROUP", value: ["ug-dry"] }]);
  // 下一次从这个画像出发直接带上
  const d2 = await create({ start: "persona", ref: { planId: pl.body.id, name: "春季干燥" }, target: { url: "https://shop.brand-uk.com/" } });
  assert.deepEqual(d2.audience.segment, dry.ref);
  // 再推荐：直接给已关联的
  assert.deepEqual((await app.request("/onsite-messages/persona-suggestions", "POST", { planId: pl.body.id, persona: "春季干燥", profileId: uk.id })).body.linked.segment, dry.ref);
  // 自己另选了人群的草稿不跟着画像关联走
  const member = list.items.find((x: any) => x.segmentId === "ug-member").ref;
  const d3 = await create({ start: "persona", ref: { planId: pl.body.id, name: "春季干燥" }, target: { url: "https://shop.brand-uk.com/" } });
  assert.equal((await targeting(d3.id, { audience: { source: "persona", persona: { planId: pl.body.id, name: "春季干燥" }, segment: member } })).status, 200);
  // 撤回：回到关联之前——企划关联没了，跟着关联走的两条草稿人群一起回到「还没选」，自己选过的不动
  const cur = (await app.request(`/plans/${pl.body.id}`)).body;
  const undo = await app.request(`/plans/${pl.body.id}/revisions/${revs[0].rev}/restore`, "POST", { baseRev: cur.draftRev });
  assert.equal(undo.status, 200, undo.text);
  assert.equal("personaAudiences" in (await textOf()), false);
  assert.equal(JSON.parse((await rowOf(d.id)).audience).segment, null);
  assert.equal(JSON.parse((await rowOf(d2.id)).audience).segment, null);
  assert.deepEqual(JSON.parse((await rowOf(d3.id)).audience).segment, member);
  fresh();
  assert.equal((await prereq(d.id)).code, "onsite_persona_unlinked");
  // 再关联（只关联画像、不带这条）：跟着走的草稿一起带上
  const relink = await app.request("/onsite-messages/persona-link", "POST", { planId: pl.body.id, persona: "春季干燥", segment: dry.ref });
  assert.equal(relink.body.changed, true);
  assert.deepEqual(JSON.parse((await rowOf(d.id)).audience).segment, dry.ref);
  assert.deepEqual(JSON.parse((await rowOf(d3.id)).audience).segment, member);
  // 画像改名：前提检查给 onsite_persona_missing（不按旧画像投）
  const cur2 = (await app.request(`/plans/${pl.body.id}`)).body;
  await app.request(`/plans/${pl.body.id}/draft`, "PUT", { baseRev: cur2.draftRev, messaging: { ...cur2.draft.messaging, personas: cur2.draft.messaging.personas.map((x: any) => (x.name === "春季干燥" ? { ...x, name: "秋冬干燥" } : x)) } });
  fresh();
  assert.equal((await prereq(d.id)).code, "onsite_persona_missing");
  // 推荐按人 + 企划限流
  _resetRateLimitsForTests();
  for (let k = 0; k < 20; k++) assert.equal((await app.request("/onsite-messages/persona-suggestions", "POST", { planId: pl.body.id, persona: "成分党", profileId: uk.id })).status, 200);
  const tooMany = await app.request("/onsite-messages/persona-suggestions", "POST", { planId: pl.body.id, persona: "成分党", profileId: uk.id });
  assert.equal(tooMany.status, 429);
  assert.equal(tooMany.body.code, "onsite_suggest_throttled");
});

test("condition audience limited field set：条件人群只收新访客 / 回访、来源、UTM、着陆页、设备、国家 / 地区；翻译成 Ptengine 的 CONDITION 条目（多个条件之间「且」）", async () => {
  const d = await create({ start: "sentence", brief: "给第一次来的 Meta 广告访客一个免运费的顶部条", target: { url: "https://shop.brand-uk.com/" }, form: "sticky_bar" });
  const conditions = [
    { field: "visitor", is: "new" },
    { field: "utm_source", op: "is", values: ["meta"] },
    { field: "source", op: "is", values: ["ad", "social"] },
    { field: "landing_page", op: "is", values: ["https://shop.brand-uk.com/?utm_source=meta"] },
    { field: "device", values: ["mobile"] },
    { field: "country", op: "is", values: ["United Kingdom"] },
  ];
  const ok = await targeting(d.id, { audience: { source: "condition", conditions } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.body.view.audience, { source: "condition", conditions });
  for (const bad of [[{ field: "city", op: "is", values: ["Tokyo"] }], [{ field: "visitor", is: "new", extra: 1 }], [{ field: "utm_source", op: "regex", values: ["x"] }], []]) {
    const r = await targeting(d.id, { audience: { source: "condition", conditions: bad } });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  const t = await SR.onsiteEngageTargeting(ws, await rowOf(d.id));
  assert.ok(t.ok);
  const items = (t.ok ? t.value.usergroups : []).map((u: any) => [u.type, u.value.type, u.value.condition, u.value.value, u.value.subType ?? null, u.value.patternType]);
  assert.deepEqual(items, [
    ["CONDITION", "visitType", "==", ["NV"], null, "STRING-B"],
    ["CONDITION", "utmSource", "==", ["meta"], null, "STRING-A"],
    ["CONDITION", "sourceType", "==", ["Campaign", "SocialSite"], null, "STRING-B"],
    ["CONDITION", "entryPage", "==", ["https://shop.brand-uk.com/"], "combinedPage", "STRING-C"],
    ["CONDITION", "terminalType", "==", ["1"], null, "STRING-B"],
    ["CONDITION", "country", "==", ["United Kingdom"], null, "STRING-C"],
  ]);
  assert.ok((t.ok ? t.value.usergroups : []).every((u: any) => u.value.matchRange === "current_session"));
  // 5.0 节点同一组条件
  const v5 = RULES.v5AudienceNode({ kind: "conditions", conditions: conditions as any }) as any;
  assert.deepEqual(v5.node.segmentDefinition.conditions[0], { fieldCategory: "visitProperty", field: "pt:visitUserType", operator: "equal", value: ["1"], timeRange: { key: "current_session" } });
  assert.deepEqual(RULES.v5AudienceNode({ kind: "conditions", conditions: [{ field: "landing_page", op: "starts_with", values: ["https://a.com/"] }] }), { ok: false, problem: { code: "onsite_v5_condition_unsupported", params: { field: "landing_page" } } });
  // 5.0 的分群编号与 4.0 不是同一套：按分群投一律翻不了（不静默误投）；全部访客照常
  assert.deepEqual(RULES.v5AudienceNode({ kind: "group", groupId: "ug-returning" }), { ok: false, problem: { code: "onsite_v5_segment_unsupported" } });
  assert.equal((RULES.v5AudienceNode({ kind: "all" }) as any).node.userSegmentId, "");
  // 套餐不含按人群投放时：前提检查给原因（可改成全部访客）
  await repo(OnsiteMessages).update({ id: d.id }, { siteCheck: "found", siteCheckedAt: Date.now() });
  backend.packages.set(uk.sid, { useCampaignUserGroupAndSession: false });
  fresh();
  assert.equal((await prereq(d.id)).code, "onsite_plan_excludes_audience");
  backend.packages.delete(uk.sid);
});

test("rules translate to ptengine fields：页面（等于 / 包含 / 开头是 + 排除）、出现时机（秒 / 滚动 / 无操作 / 页面事件）、之后不再出现、频次、排期（档案时区）、设备、目标，每类一条", () => {
  const T = (r: any, a: any = { kind: "all" }, e = env()) => {
    const x = RULES.engageTargeting(r, r.placement === "top" || r.placement === "bottom" ? "sticky_bar" : "popup", a, e);
    assert.ok(x.ok, JSON.stringify(!x.ok && x.problem));
    return (x as any).value;
  };
  // 页面：外层「或」、排除每组都带
  const pagesR = T(R0({ pages: [{ kind: "url", match: "equals", value: "https://shop.brand-uk.com/trial?x=1#a" }, { kind: "url", match: "contains", value: "/cica" }, { kind: "url", match: "starts_with", value: "https://shop.brand-uk.com/blog/" }], exclude: ["/checkout"] }));
  const ex = { type: "URL", condition: "![()]", value: ["/checkout"] };
  assert.deepEqual(pagesR.conditions, [
    { when: [{ type: "CombinedPage", condition: "==", value: "https://shop.brand-uk.com/trial" }, ex] },
    { when: [{ type: "URL", condition: "[()]", value: ["/cica"] }, ex] },
    { when: [{ type: "URL", condition: "[(", value: "https://shop.brand-uk.com/blog/" }, ex] },
  ]);
  // 人群：全部访客不限
  assert.deepEqual(pagesR.usergroups, []);
  // 出现时机
  assert.deepEqual(T(R0()).trigger.start, [{ type: "UserStay", value: "5", condition: ">=" }]);
  assert.deepEqual(T(R0({ start: { kind: "delay", seconds: 0 } })).trigger.start, []);
  assert.deepEqual(T(R0({ start: { kind: "scroll", percent: 50 } })).trigger.start, [{ type: "ScrollMatch", value: "50%", condition: ">=" }]);
  assert.deepEqual(T(R0({ start: { kind: "idle", seconds: 20 } })).trigger.start, [{ type: "UserStop", value: "20", condition: ">=" }]);
  const ev = T(R0({ pages: [{ kind: "kumi_page", pageId: "landing_page_x" }], start: { kind: "page_event", event: { type: "form_idle", seconds: 20 } } }), { kind: "all" }, env({ landing_page_x: "https://lp.brand-uk.com/trial" }));
  assert.deepEqual(ev.trigger.start, [{ type: "ShownByJs", value: true, condition: "" }]);
  assert.equal(ev.jsTrigger, true);
  // 频次与之后不再出现
  assert.deepEqual(T(R0()).trigger.frequency, { type: "session", times: 1 });
  assert.deepEqual(T(R0()).trigger.stop, []);
  const once = T(R0({ frequency: "per_visitor", stop: { closed: true, clicked: true, submitted: true } }));
  assert.deepEqual(once.trigger.frequency, { type: "default" });
  assert.deepEqual(once.trigger.stop, [
    { type: "SeenTimes", value: 1, condition: ">" },
    { type: "CloseTimes", value: "1", condition: ">" },
    { type: "ClickButton", value: true, condition: "==" },
    { type: "FormSubmitted", value: true, condition: "==" },
  ]);
  assert.deepEqual(T(R0({ frequency: "every_view" })).trigger.frequency, { type: "default" });
  // 排期：立即 / 不结束
  const imm = T(R0()).schedule[0];
  assert.equal(imm.versionMeta.start, "1");
  assert.equal(imm.versionMeta.stop, "1");
  assert.deepEqual(imm.timezone, { profile: "Asia/Tokyo", useVisitor: false });
  assert.deepEqual(imm.versionData, [{ type: "Dater", value: [String(Math.floor((env().now - 2 * 86_400_000) / 1000))], condition: "" }]);
  assert.equal(T(R0()).startsLater, false);
  // 指定开始与结束（东京时间）
  const sch = T(R0({ schedule: { start: "2026-12-01T09:00", end: "2026-12-31T23:59" } }));
  const s0 = sch.schedule[0];
  assert.equal(s0.versionMeta.start, "2");
  assert.equal(s0.versionMeta.stop, "2");
  assert.equal(s0.versionMeta.startDateStr, "2026-12-01 09:00:00");
  assert.equal(s0.versionMeta.stopDateStr, "2026-12-31 23:59:00");
  assert.deepEqual(s0.versionData[0].value, [String(Date.parse("2026-12-01T00:00:00Z") / 1000), String(Date.parse("2026-12-31T14:59:00Z") / 1000)]);
  assert.equal(sch.startsLater, true);
  // 夏令时时区
  assert.equal(RULES.localToInstant("2026-07-01T09:00", "Europe/London"), Date.parse("2026-07-01T08:00:00Z"));
  assert.equal(RULES.localToInstant("2026-01-01T09:00", "Europe/London"), Date.parse("2026-01-01T09:00:00Z"));
  // 结束时间已过、结束早于开始、Kumi 页还没发布在域名上：翻不了
  const no = (r: any, e = env()) => RULES.engageTargeting(r, "popup", { kind: "all" }, e) as any;
  assert.equal(no(R0({ schedule: { start: null, end: "2026-11-01T00:00" } })).problem.code, "onsite_rules_end_passed");
  assert.equal(no(R0({ schedule: { start: "2026-12-02T00:00", end: "2026-12-01T00:00" } })).problem.code, "onsite_rules_end_before_start");
  assert.equal(no(R0({ pages: [{ kind: "kumi_page", pageId: "landing_page_x" }] }), env({ landing_page_x: null })).problem.code, "onsite_rules_page_unpublished");
  assert.equal(no(R0({ pages: [{ kind: "kumi_page", pageId: "landing_page_x" }, { kind: "url", match: "contains", value: "/a" }] })).problem.code, "onsite_rules_mixed_pages");
  assert.equal(no(R0({ start: { kind: "page_event", event: { type: "click", elementId: "cta" } } })).problem.code, "onsite_rules_page_event_site");
  assert.equal(no(R0({ placement: "top" })).problem.code, "onsite_rules_placement");
  // 档案时区读坏了：给原因码，不抛错
  assert.deepEqual(no(R0({ schedule: { start: "2026-12-01T09:00", end: null } }), { ...env(), timeZone: "Not/AZone" }).problem, { code: "onsite_rules_bad_timezone", params: { value: "Not/AZone" } });
  // 设备
  assert.deepEqual(T(R0()).terminals, [{ type: 2, status: 1 }, { type: 1, status: 1 }]);
  assert.deepEqual(T(R0({ device: "pc" })).terminals, [{ type: 2, status: 1 }, { type: 1, status: 0 }]);
  assert.deepEqual(T(R0({ device: "mobile" })).terminals, [{ type: 2, status: 0 }, { type: 1, status: 1 }]);
  // 目标
  assert.deepEqual(T(R0({ goal: { kind: "ptengine_goal", goalId: "g1" } })).goals, [{ id: "g1", mode: "impression" }]);
  const fg = T(R0({ goal: { kind: "form", formId: "form_abc" } }));
  assert.deepEqual([fg.goals, fg.formGoal], [[], "form_abc"]);
  // 「每 N 天」「N 秒后自动收起」Ptengine 投放端不执行：规则里没有这两项
  assert.equal(RULES.rulesSchema.safeParse({ ...R0(), frequency: "every_days" }).success, false);
  assert.equal(RULES.rulesSchema.safeParse({ ...R0(), stop: { closed: false, clicked: false, submitted: false, afterSeconds: 10 } }).success, false);
});

test("exit intent becomes dwell on mobile：想离开只在电脑上能判断；只投手机时换成停留 N 秒，投全部设备时两个条件取先到的（并如实标出）", () => {
  const e = (device: "all" | "pc" | "mobile") => (RULES.engageTargeting(R0({ device, start: { kind: "exit_intent", mobileSeconds: 15 } }), "popup", { kind: "all" }, env()) as any).value;
  assert.deepEqual(e("pc").trigger.start, [{ type: "UserBlur", value: true, condition: "==" }]);
  assert.deepEqual(e("pc").notes, []);
  assert.deepEqual(e("mobile").trigger.start, [{ type: "UserStay", value: "15", condition: ">=" }]);
  assert.deepEqual(e("mobile").notes, ["exit_intent_mobile_dwell"]);
  assert.deepEqual(e("all").trigger.start, [{ type: "UserBlur", value: true, condition: "==" }, { type: "UserStay", value: "15", condition: ">=" }]);
  assert.deepEqual(e("all").notes, ["exit_intent_mobile_dwell", "exit_intent_pc_dwell"]);
});

test("kumi page rule follows address change：Kumi 页的规则只记页面，翻译时按页面现在的地址（完全匹配、去掉查询参数）；换地址后跟着走；pageRefs 跟规则一致", async () => {
  const dom = await activeDomain("lp.brand-uk.com", uk.id);
  await covered(dom);
  const page = await newPage("CICA 试用装");
  await publishOn(page, dom);
  const d = await create({ start: "sentence", brief: "离开时提醒库存", target: { pageId: page } });
  assert.deepEqual(d.pageRefs, [page]);
  const url1 = (await repo((await import("../server/db/entities.ts")).LandingPages).findOneBy({ id: page }))!.publishedUrl!;
  const t1 = await SR.onsiteEngageTargeting(ws, await rowOf(d.id));
  assert.ok(t1.ok);
  assert.deepEqual(t1.ok && t1.value.conditions, [{ when: [{ type: "CombinedPage", condition: "==", value: RULES.exactPageUrl(url1) }] }]);
  // 换地址（同一域名换路径）
  const mv = await app.request(`/landing-pages/${page}/publish`, "POST", { domainId: dom, path: "/trial" });
  assert.equal(mv.status, 200, mv.text);
  const url2 = (await repo((await import("../server/db/entities.ts")).LandingPages).findOneBy({ id: page }))!.publishedUrl!;
  assert.notEqual(url2, url1);
  const t2 = await SR.onsiteEngageTargeting(ws, await rowOf(d.id));
  assert.deepEqual(t2.ok && t2.value.conditions, [{ when: [{ type: "CombinedPage", condition: "==", value: RULES.exactPageUrl(url2) }] }]);
  // 投放中的那几条由发布编排在换地址后排更新投放（列得出来）
  await repo(OnsiteMessages).update({ id: d.id }, { status: "live" });
  assert.deepEqual((await (await import("../server/onsite/publish.ts")).onsiteOnPage(ws, page)).map((o) => [o.id, o.onlyThisPage]), [[d.id, true]]);
  await repo(OnsiteMessages).update({ id: d.id }, { status: "draft" });
  // 改规则：再加一页（两页都要在档案域名上），pageRefs 跟着
  const page2 = await newPage("第二页");
  const r = await targeting(d.id, { rules: { ...d.rules, pages: [{ kind: "kumi_page", pageId: page }, { kind: "kumi_page", pageId: page2 }] } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.view.pageRefs, [page, page2]);
  fresh();
  const p = await prereq(d.id);
  assert.equal(p.code, "onsite_page_not_on_domain");
  assert.equal(p.target.pageId, page2);
  // Kumi 页上不能加排除、不能混客户站地址
  assert.equal((await targeting(d.id, { rules: { ...d.rules, exclude: ["/x"] } })).body.code, "onsite_rules_exclude_kumi");
  assert.equal((await targeting(d.id, { rules: { ...d.rules, pages: [{ kind: "kumi_page", pageId: page }, { kind: "url", match: "equals", value: "https://shop.brand-uk.com/" }] } })).body.code, "onsite_rules_mixed_pages");
  // 看不到的页面不能放进规则
  assert.equal((await targeting(d.id, { rules: { ...d.rules, pages: [{ kind: "kumi_page", pageId: "landing_page_nope0000" }] } })).status, 404);
});

test("conflict warn popup and block sticky same slot：同页同人群已有投放中的弹窗 → 提醒；同页同位置已有悬浮条 → 阻止（前提检查 onsite_sticky_slot_taken）；换位置就好", async () => {
  const live = async (body: Record<string, unknown>) => {
    const d = await create(body);
    await repo(OnsiteMessages).update({ id: d.id }, { status: "live", siteCheck: "found", siteCheckedAt: Date.now() });
    return d;
  };
  const p1 = await live({ start: "sentence", brief: "还有疑问？", target: { url: "https://shop.brand-uk.com/cica" }, name: "常见问题弹窗" });
  const s1 = await live({ start: "sentence", brief: "首次免运费", target: { url: "https://shop.brand-uk.com/cica" }, form: "sticky_bar", name: "免运费顶部条" });
  // 新弹窗：同页（开头是覆盖到那一页）、同人群（都是全部访客）→ 提醒
  const p2 = await create({ start: "sentence", brief: "试用装只剩 300 份", target: { url: "https://shop.brand-uk.com/cica" } });
  const r = await targeting(p2.id, { rules: { ...p2.rules, pages: [{ kind: "url", match: "starts_with", value: "https://shop.brand-uk.com/" }] } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.conflicts, [{ kind: "popup_same_audience", level: "warn", with: { id: p1.id, name: "常见问题弹窗" } }]);
  await repo(OnsiteMessages).update({ id: p2.id }, { siteCheck: "found", siteCheckedAt: Date.now() });
  fresh();
  const pp = await prereq(p2.id);
  assert.equal(pp.ok, true, "弹窗冲突只提醒");
  assert.equal(pp.conflicts.length, 1);
  // 人群不同，但那条是全部访客（包含这群人）：同样提醒
  const r2 = await targeting(p2.id, { audience: { source: "condition", conditions: [{ field: "visitor", is: "returning" }] } });
  assert.deepEqual(r2.body.conflicts, [{ kind: "popup_overlapping_audience", level: "warn", with: { id: p1.id, name: "常见问题弹窗" } }]);
  // 两边都是不同的具体人群：不提醒
  await repo(OnsiteMessages).update({ id: p1.id }, { audience: JSON.stringify({ source: "condition", conditions: [{ field: "visitor", is: "new" }] }) });
  assert.deepEqual((await targeting(p2.id, { rules: (await app.request(`/onsite-messages/${p2.id}`)).body.rules })).body.conflicts, []);
  await repo(OnsiteMessages).update({ id: p1.id }, { audience: JSON.stringify({ source: "all" }) });
  // 别的页面不算
  const elsewhere = await create({ start: "sentence", brief: "x", target: { url: "https://shop.brand-uk.com/other" }, form: "sticky_bar" });
  assert.deepEqual((await targeting(elsewhere.id, { rules: elsewhere.rules })).body.conflicts, []);
  // 新悬浮条：同页同位置（顶部）→ 阻止
  const s2 = await create({ start: "sentence", brief: "会员日", target: { url: "https://shop.brand-uk.com/cica" }, form: "sticky_bar" });
  await repo(OnsiteMessages).update({ id: s2.id }, { siteCheck: "found", siteCheckedAt: Date.now() });
  const rs = await targeting(s2.id, { rules: s2.rules });
  assert.deepEqual(rs.body.conflicts, [{ kind: "sticky_same_slot", level: "block", with: { id: s1.id, name: "免运费顶部条" } }]);
  fresh();
  const ps = await prereq(s2.id);
  assert.equal(ps.code, "onsite_sticky_slot_taken");
  assert.deepEqual(kinds(ps), ["change_placement"]);
  // 发布编排在转进发布中后复查占位（两条同时发布时都会被拦）
  await assert.rejects(SR.assertNoBlockingConflict(ws, s2.id), (e: any) => e.code === "onsite_sticky_slot_taken");
  // 规则里客户站地址的主机名要在档案采集范围里
  const off = await targeting(s2.id, { rules: { ...s2.rules, pages: [{ kind: "url", match: "starts_with", value: "https://elsewhere.example.org/" }] } });
  assert.equal(off.status, 400, off.text);
  assert.equal(off.body.code, "onsite_rules_host_not_covered");
  assert.equal(off.body.details.host, "elsewhere.example.org");
  // 放到底部
  const moved = await targeting(s2.id, { rules: { ...s2.rules, placement: "bottom" } });
  assert.deepEqual(moved.body.conflicts, []);
  fresh();
  assert.equal((await prereq(s2.id)).ok, true);
  await SR.assertNoBlockingConflict(ws, s2.id);
  // 投放中的不能直接改（走更新投放卡）
  const liveEdit = await targeting(p1.id, { rules: p1.rules });
  assert.equal(liveEdit.status, 409);
  assert.equal(liveEdit.body.code, "onsite_live_edit");
  // 并发：读到的 updatedAt 过期了
  const stale = await targeting(s2.id, { baseUpdatedAt: 1, rules: s2.rules });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "onsite_stale");
  // 回到草稿，免得影响后面的用例
  await repo(OnsiteMessages).update({ id: In([p1.id, s1.id]) as any }, { status: "stopped" });
});

test("site check finds tracking code or not：抓一次客户站页面找这个档案的追踪代码；找到 / 找不到 / 我已通过标签管理器安装，三态记在行上；前提检查跟着走", async () => {
  pages["/found"] = `<html><head><!-- Ptengine Tag --><script src="https://js.ptengine.jp/${uk.sid}.js"></script></head><body>hi</body></html>`;
  pages["/missing"] = `<html><head><!-- <script src="https://js.ptengine.jp/${uk.sid}.js"></script> --><script src="https://js.ptengine.jp/other123.js"></script><script async src="https://www.googletagmanager.com/gtm.js?id=GTM-ABC123"></script></head></html>`;
  const d = await create({ start: "sentence", brief: "x", target: { url: "https://shop.brand-uk.com/found" } });
  fresh();
  const p0 = await prereq(d.id);
  assert.equal(p0.code, "onsite_site_unchecked");
  assert.equal(p0.actions[0].api, `/onsite-messages/${d.id}/site-check`);
  const hits = siteHits;
  const c1 = await app.request(`/onsite-messages/${d.id}/site-check`, "POST", {});
  assert.equal(c1.status, 200, c1.text);
  assert.equal(c1.body.outcome, "found");
  assert.equal(c1.body.siteCheck, "found");
  assert.equal(siteHits, hits + 1, "抓一次");
  assert.equal((await rowOf(d.id)).siteCheck, "found");
  fresh();
  assert.equal((await prereq(d.id)).ok, true);
  // 换成没装的页面：网址变了结论回到未检测；检测出没找到（注释里的不算、别的档案的不算），页面有标签管理器
  const sw = await targeting(d.id, { siteUrl: "https://shop.brand-uk.com/missing" });
  assert.equal(sw.status, 200, sw.text);
  assert.equal(sw.body.view.siteCheck, null);
  const c2 = await app.request(`/onsite-messages/${d.id}/site-check`, "POST", {});
  assert.equal(c2.body.outcome, "missing");
  assert.equal(c2.body.tagManager, true);
  fresh();
  const p2 = await prereq(d.id);
  assert.equal(p2.code, "onsite_site_no_tracking");
  assert.deepEqual(kinds(p2), ["install_tracking", "mark_installed", "check_site"]);
  assert.equal(p2.actions[1].api, `/onsite-messages/${d.id}/site-check/manual`);
  // 我已通过标签管理器安装
  const m = await app.request(`/onsite-messages/${d.id}/site-check/manual`, "POST", { installed: true });
  assert.equal(m.body.siteCheck, "manual");
  fresh();
  assert.equal((await prereq(d.id)).ok, true);
  const un = await app.request(`/onsite-messages/${d.id}/site-check/manual`, "POST", { installed: false });
  assert.equal(un.body.siteCheck, null);
  // 打不开：结论不变，如实给原因
  await targeting(d.id, { siteUrl: "https://shop.brand-uk.com/gone" });
  const c3 = await app.request(`/onsite-messages/${d.id}/site-check`, "POST", {});
  assert.deepEqual([c3.body.outcome, c3.body.reason, c3.body.siteCheck], ["unreachable", "HTTP_404", null]);
  // Kumi 页上的不用检测；查看者不能检测
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(`/onsite-messages/${d.id}/site-check`, "POST", {}, viewer)).status, 403);
});

test("site check refuses private addresses：网址解析到内网地址时拒绝（safeFetch 规则），一个请求都不发", async () => {
  const d = await create({ start: "sentence", brief: "x", target: { url: "https://intra.brand-uk.com/" } });
  const hits = siteHits;
  const r = await app.request(`/onsite-messages/${d.id}/site-check`, "POST", {});
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, "onsite_site_private");
  assert.equal(siteHits, hits);
  assert.equal((await rowOf(d.id)).siteCheck, null);
});

test("persona batch creates one per persona：企划里给所有画像各建一条（CP-20），共用投到哪、形式与出现时机，人群各自是画像；有一个建不了就都不建", async () => {
  const pl = await app.request("/plans", "POST", { name: "秋季投放", initial: { intake: { language: "zh" } } });
  const plan = (await app.request(`/plans/${pl.body.id}`)).body;
  await app.request(`/plans/${pl.body.id}/draft`, "PUT", { baseRev: plan.draftRev, messaging: { ...plan.draft.messaging, personas: ["换季敏感", "成分党", "送礼"].map((name) => ({ name, analysis: [] })) } });
  const count = async () => (await repo(OnsiteMessages).find({ where: { workspaceId: ws } })).length;
  const n0 = await count();
  const bad = await app.request("/onsite-messages/personas", "POST", { planId: pl.body.id, personas: ["换季敏感", "不存在的画像"], target: { url: "https://shop.brand-uk.com/" } });
  assert.equal(bad.status, 404, bad.text);
  assert.equal(await count(), n0, "整批不建");
  const dup = await app.request("/onsite-messages/personas", "POST", { planId: pl.body.id, personas: ["成分党", "成分党"], target: { url: "https://shop.brand-uk.com/" } });
  assert.equal(dup.body.code, "onsite_persona_duplicate");
  const r = await app.request("/onsite-messages/personas", "POST", { planId: pl.body.id, personas: ["换季敏感", "成分党", "送礼"], target: { url: "https://shop.brand-uk.com/" }, form: "sticky_bar", start: { kind: "scroll", percent: 50 } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.items.length, 3);
  assert.deepEqual(r.body.items.map((x: any) => x.audience.persona.name), ["换季敏感", "成分党", "送礼"]);
  assert.ok(r.body.items.every((x: any) => x.form === "sticky_bar" && x.siteUrl === "https://shop.brand-uk.com/" && x.rules.start.kind === "scroll" && x.rules.start.percent === 50 && x.profile.id === uk.id));
  assert.equal(new Set(r.body.items.map((x: any) => x.id)).size, 3);
  assert.equal(await count(), n0 + 3);
  // 页面事件只给 Kumi 页：客户站批量建时拒绝、整批不建
  const pe = await app.request("/onsite-messages/personas", "POST", { planId: pl.body.id, personas: ["换季敏感"], target: { url: "https://shop.brand-uk.com/" }, start: { kind: "page_event", event: { type: "form_idle", seconds: 20 } } });
  assert.equal(pe.body.code, "onsite_rules_page_event_site");
  assert.equal(await count(), n0 + 3);
});

test("tracking tag scan is linear：代码标签与客户站共用的追踪代码识别不用回溯正则；识别口径不变（注释里的不算、别的档案不算、旧写法）；各类病态输入都在 100ms 内", async () => {
  const { hasPtengineTag } = await import("../server/landing-pages/code.ts");
  const sid = "sab1";
  const yes = [
    `<script src="https://js.ptengine.jp/sab1.js"></script>`,
    `<SCRIPT async SRC='https://devjs.ptengine.com/SAB1.js'></SCRIPT>`,
    `<script type="text/javascript" src = https://js.ptengine.com/sab1.js></script>`,
    `<!-- a --><script src="https://js.ptengine.jp/sab1.js"></script>`,
    `<script>window._pt_sp_2=[];_pt_sp_2.push('setAccount,sab1');</script>`,
    `<script>_pt_sp_2.push('setAccount , sab1')</script>`,
    // 不带引号、= 后紧跟地址
    `<script src=https://js.ptengine.jp/sab1.js></script>`,
    `<script src=//js.ptengine.jp/sab1.js></script>`,
    `<script async src=https://js.ptengine.com/sab1.js></script>`,
    // 注释按浏览器规则结束：--!>、<!-->、<!---> 之后的代码不在注释里
    `<!-- x --!><script src="https://js.ptengine.jp/sab1.js"></script>`,
    `<!--><script src="https://js.ptengine.jp/sab1.js"></script>`,
    `<!---><script src="https://js.ptengine.jp/sab1.js"></script>`,
  ];
  const no = [
    `<!-- <script src="https://js.ptengine.jp/sab1.js"></script> -->`,
    `<!-- 没闭合的注释 <script src="https://js.ptengine.jp/sab1.js"></script>`,
    `<p>https://js.ptengine.jp/sab1.js</p>`,
    `<script src="https://js.ptengine.jp/sab12.js"></script>`,
    `<script src="https://cdn.example.com/sab1.js"></script>`,
    `<scripts src="https://js.ptengine.jp/sab1.js"></scripts>`,
    `<script><p data-src="x"> https://js.ptengine.jp/sab1.js</script>`,
    `<script>_pt_sp_2.push('setAccount,sab12');</script>`,
    `<!-- setAccount,sab1 -->`,
    `<!-- a -- b <script src="https://js.ptengine.jp/sab1.js"></script> --!>`,
    // 超过窗口上限的不认（地址 512、标签头 1024）
    `<script src="https://js.ptengine.jp/${"a".repeat(600)}/sab1.js"></script>`,
    `<script ${"x".repeat(1100)} src="https://js.ptengine.jp/sab1.js"></script>`,
  ];
  for (const c of yes) assert.equal(hasPtengineTag(c, sid), true, c);
  for (const c of no) assert.equal(hasPtengineTag(c, sid), false, c);
  const N = 256 * 1024;
  const cases: Record<string, string> = {
    "<script 不闭合": "<script " + "a".repeat(N),
    "src= 重复": "<script " + "src=".repeat(N / 4),
    "ptengine 重复": "<script src=" + "ptengine".repeat(N / 8),
    "命中点密集": "<script src=https://js.ptengine.jp" + "/sab1.js".repeat(N / 8),
    "命中点 + 长地址": ("x".repeat(600) + "/sab1.js ").repeat(N / 610),
    "注释开头重复": "<!--".repeat(N / 4) + `<script src="https://js.ptengine.jp/sab1.js">`,
    "注释成对重复": "<!---->".repeat(N / 7) + "/sab1.js",
    "注释开头 + 一个结尾": "<!-- ".repeat(N / 5) + "--!>",
    "立即结束的注释重复": "<!-->".repeat(N / 5) + "<!--->".repeat(N / 6),
    "不带引号 src= 重复": "<script " + "src=src=".repeat(N / 8) + "/sab1.js",
    "setAccount 重复": "setAccount".repeat(N / 10),
    "setAccount + 空白": ("setAccount" + " ".repeat(200) + ",").repeat(N / 211),
    "引号与空白交错": "<script src='\" ".repeat(N / 15),
  };
  for (const [name, input] of Object.entries(cases)) {
    const t0 = performance.now();
    hasPtengineTag(input, sid);
    const ms = performance.now() - t0;
    assert.ok(ms <= 100, `${name}: ${ms.toFixed(1)}ms`);
  }
  // 客户站只扫前 256KB
  const { trackingInHtml } = await import("../server/onsite/sitecheck.ts");
  const late = "x".repeat(300 * 1024) + `<script src="https://js.ptengine.jp/sab1.js"></script>`;
  assert.equal((await trackingInHtml(late, sid)).found, false);
});

test("private addresses include 6to4 and Teredo：IPv6 只放行全球单播，文档段、6to4（2002::/16）、Teredo（2001:0::/32）都按内网拒绝", () => {
  for (const a of ["2002:0a00:0001::1", "2002::1", "2001:0:4136:e378::1", "2001:0000:4136::1", "2001::1", "2001:db8::1", "::1", "fe80::1", "fc00::1", "127.0.0.1", "10.0.0.1"]) assert.equal(NET.isPrivateAddress(a), true, a);
  for (const a of ["2001:4860:4860::8888", "2606:4700::1111", "8.8.8.8"]) assert.equal(NET.isPrivateAddress(a), false, a);
});
