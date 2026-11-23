/**
 * 本体的「落地页区块」与区块指标（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 17；Ptengine 数据包 v3 server/ontology/packs/ptengine.ts，
 * 来源 List-Page-Blocks 由 Kumi 自己答：server/landing-pages/ontology.ts blockRecords → 服务端内部调用 block-metrics.ts blockMetrics，与编辑器数据层同一份数），
 * 自动规则与「今天」读到「第 N 块流失率比上一版高 12 个百分点」；数据包 v2 → v3 的升级路径保留已有指标。
 * 夹具与 tests/landing-pages-block-metrics.test.ts 相同：假 Cloudflare + 假 DNS + 假 Ptengine 后端，区块配置由 lp_block_config 真实写进假后端（测量用替身）。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-onto-blocks-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "ob-token", accountId: "acc-ob", namespace: "ns-ob", zoneId: "zone-ob", kvNamespace: "kv-ob" };
const TARGET = "domains.kumi-lpbm.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lpbm.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend, handleUrl } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("onto-block-metrics");
await import("../server/ontology/instance-hooks.ts");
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
const { Memberships, Domains, LandingPageVersions, LandingPageBlockConfigs, PtengineProfiles } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const B = await import("../server/landing-pages/blocks.ts");
const BM = await import("../server/landing-pages/block-metrics.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset, shareAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
const { callProfileJson } = await import("../server/integrations/ptengine/proxy.ts");
const M = await import("../server/landing-pages/block-measure.ts");
const { _setSchedulerClock, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { clearLiveCache } = await import("../server/ontology/live-cache.ts");
const { getBlobText } = await import("../server/blobs/store.ts");
const { upstreamRetry } = await import("../server/integrations/ptengine/source.ts");
const { BLOCK_DATA_DELAY_MIN } = await import("../shared/landing-pages/block-metrics.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await B.registerBlockConfigJob();

/** 测量替身：按 data-pt-block 在成品里出现的顺序，PC 每块 400px、手机每块 600px */
M._setBlockMeasurerForTests(async (input) => {
  const index = input.resources.find((r) => r.url === new URL("index.html", input.pageUrl).toString())!;
  const ids = [...new TextDecoder().decode(index.body).matchAll(/data-pt-block="([^"]+)"/g)].map((m) => m[1]!);
  const at = (h: number) => ids.map((id, i) => ({ id, yStart: i * h, yEnd: (i + 1) * h }));
  return { PC: { width: 1440, height: ids.length * 400, stable: true, blocks: at(400) }, MOBILE: { width: 375, height: ids.length * 600, stable: true, blocks: at(600) } };
});

const T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";
const tokyoDay = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const setSwitch = (on: boolean) => {
  if (on) process.env.PTENGINE_BLOCK_CONFIG_WRITE = "on";
  else delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
};
async function drain(): Promise<void> {
  await _resetRateLimitsForTests("ptengine");
  for (let i = 0; i < 80 && (await _tickSchedulerOnce(T)) > 0; i++);
}
const dataQueries = (scenario?: string) => backend.calls.filter((c) => c.path === "/api/v1/data-query" && (!scenario || c.body?.scenario === scenario));

const dns: Record<string, unknown> = {};
/** 添加并走到「已连接」 */
async function activeDomain(host: string, profileAssetId: string | null = null): Promise<string> {
  const r = await app.request("/domains", "POST", { host, ...(profileAssetId ? { profileAssetId } : {}) });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await S.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}
/** 采集已覆盖（真实流程里是档案的采集域名包含这个主机名；这里直接置状态） */
const covered = (domainId: string) => repo(Domains).update({ id: domainId }, { ptengineReg: "covered" });
let seq = 0;
/** 一个真实连着假后端的档案（令牌是假后端认的） */
async function seedProfile(name: string): Promise<{ id: string; sid: string; token: string }> {
  const sid = `bm${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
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
  return { id: a.id, sid, token };
}

type Sec = { id: string; name: string };
const source = (title: string, secs: Sec[]) =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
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
async function editPage(id: string, name: string, secs: Sec[]): Promise<void> {
  const g = await app.request(`/landing-pages/${id}`);
  const s = await app.request(`/landing-pages/${id}/draft`, "PUT", { baseRev: g.body.draftRev, source: source(name, secs) });
  assert.equal(s.status, 200, s.text);
}
async function publishOk(id: string, body: Record<string, unknown> = {}, as?: As): Promise<any> {
  const r = await app.request(`/landing-pages/${id}/publish`, "POST", body, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const analysis = async (id: string, as?: As) => {
  const r = await app.request(`/landing-pages/${id}/analysis`, "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
const metrics = async (id: string, qs: string, as?: As) => {
  await _resetRateLimitsForTests("ptengine");
  const r = await app.request(`/landing-pages/${id}/block-metrics?${qs}`, "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
/** 区块配置写成后，把这一版的上线时间与写入时间推到 BLOCK_DATA_DELAY_MIN 之前（就绪） */
async function age(pageId: string, by = (BLOCK_DATA_DELAY_MIN + 1) * 60_000): Promise<void> {
  const st = (await repo(LandingPageBlockConfigs).findOneBy({ pageId }))!;
  const v = (await repo(LandingPageVersions).findOneBy({ pageId, version: st.version }))!;
  await repo(LandingPageVersions).update({ pageId, version: st.version }, { publishedAt: Number(v.publishedAt) - by });
  await repo(LandingPageBlockConfigs).update({ pageId }, { writtenAt: Number(st.writtenAt) - by });
}
/** 一个就绪的页面：档案 + 已覆盖的域名 + 两块（首屏 / 痛点）+ 区块配置写进假后端 */
async function readyPage(host: string, secs: Sec[] = [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }]) {
  const prof = await seedProfile(`${host} 档案`);
  const d = await activeDomain(host, prof.id);
  await covered(d);
  const id = await newPage(host, secs);
  setSwitch(true);
  try {
    await publishOk(id, { domainId: d, path: "/" });
    await drain();
  } finally {
    setSwitch(false);
  }
  const st = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!;
  assert.equal(st.status, "written");
  await age(id);
  return { id, prof, domainId: d, url: `https://${host}/` };
}
const blockKey = (sid: string, url: string, device: string, name: string) => `${sid}|${handleUrl(url)}|${device}|${name}`;

const { getOntology, saveDraft, ensureCore, writeOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { ptenginePack, PTENGINE_PACK_VERSION, BLOCK_TYPE, BLOCK_PAGE_LINK } = await import("../server/ontology/packs/ptengine.ts");
const { upgradePlatformPack } = await import("../server/ontology/default-core.ts");
const R = await import("../server/ontology/rules.ts");
const D = await import("../server/today/detect.ts");
const { briefItemOf } = await import("../server/today/brief.ts");
const { metricTimeless, runtimeTimeLookup } = await import("../shared/ontology/metric-time.ts");
const { todayView, todayItem } = await import("../shared/today.ts");
const { translate } = await import("../shared/i18n/index.ts");
type Def = import("../shared/ontology/types.ts").OntologyDef;

const coreId = async () => (await getOntology(ctx, "core")).id;
const rt = async () => loadRuntime(ctx, { ids: [await coreId()] });
async function saveAndPublish(def: Def): Promise<void> {
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
}
const published = async () => (await getOntology(ctx, "core")).data.published as Def;

// 公共本体：Ptengine 数据包（现在的版本 v3）。发布落地页时官方模块再补「落地页」类型，并连上「落地页区块」
await ensureCore(ctx, "zh");
const prof0 = await seedProfile("本体档案");
await saveAndPublish(ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: prof0.sid }, locale: "zh", timezone: TZ }));

/** 一页两版：v1 首屏 1000 曝光 200 流失（20%），v2 首屏 1000 曝光 320 流失（32%，高 12 个百分点）、痛点不变、加了 FAQ */
async function twoVersions(host: string) {
  const p = await readyPage(host);
  const sid = p.prof.sid;
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 1000, exits: 200, staySec: 4 });
  backend.blockData.set(blockKey(sid, p.url, "pc", "痛点"), { impressions: 500, exits: 100, staySec: 7 });
  await editPage(p.id, p.url, [{ id: "hero", name: "首屏" }, { id: "faq", name: "常见问题" }, { id: "pain", name: "痛点" }]);
  setSwitch(true);
  try {
    await publishOk(p.id);
    await drain();
  } finally {
    setSwitch(false);
  }
  await age(p.id);
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 1000, exits: 320, staySec: 3 });
  backend.blockData.set(blockKey(sid, p.url, "pc", "痛点"), { impressions: 400, exits: 80, staySec: 9 });
  backend.pageData.set(`${sid}|${handleUrl(p.url)}`, { visits: 900, pv: 1000, visitors: 800, avgDuration: 20, bounceRate: 0.4, exitRate: 0.4 });
  await _resetRateLimitsForTests("ptengine");
  clearLiveCache();
  invalidateLiveCache(ws);
  return p;
}

let page: Awaited<ReturnType<typeof twoVersions>>;
const HOST = "lp.ob-main.com";
/** 区块对象的标题：落地页名 · #第几块 区块名（页面名就是主机名） */
const HERO = `${HOST} · #1 首屏 · PC`;
async function memberCtx(role: "viewer" | "editor") {
  await app.addMember(role);
  const m = (await repo(Memberships).find({ where: { workspaceId: ws, role } })).at(-1)!;
  return { workspaceId: ws, userId: m.userId, role } as never;
}

test("ontology block metrics via server-side read：落地页区块按页面所在档案经服务端内部调用取数（与编辑器数据层同一份数），区块属性组（区块名、第几块、选择器、对应企划段落）+ 与上一版对比；连上「落地页」", async () => {
  page = await twoVersions(HOST);
  const def = await published();
  assert.ok(def.types.some((t) => t.name === "landing_page"), "发布落地页时补了「落地页」");
  assert.ok(def.links.some((l) => l.name === BLOCK_PAGE_LINK && l.from === BLOCK_TYPE && l.to === "landing_page"), "区块连上落地页");
  const before = dataQueries("page_block_metrics").length;
  const live = await fetchLive(ctx, await rt(), BLOCK_TYPE);
  assert.deepEqual(live.sources.filter((x) => x.error), []);
  const rows = live.rows.filter((r: any) => r.page_id === page.id);
  assert.equal(rows.length, 6, "3 块 × 2 种设备");
  const hero = rows.find((r: any) => r.block_id === "hero" && r.device === "pc") as any;
  assert.deepEqual(
    [hero.position, hero.block_name, hero.selector, hero.status, hero.version, hero.site, hero.site_name, hero.label],
    [1, "首屏", '[data-pt-block="hero"]', "ok", 2, page.prof.sid, `${HOST} 档案`, HERO],
  );
  assert.deepEqual([hero.exit_rate, hero.prev_exit_rate, hero.exit_rate_change, hero.impressions, hero.exits, hero.prev_impressions, hero.prev_exits, hero.is_new], [32, 20, 12, 1000, 320, 1000, 200, false]);
  const faq = rows.find((r: any) => r.block_id === "faq" && r.device === "pc") as any;
  assert.deepEqual([faq.position, faq.status, faq.is_new, faq.exit_rate ?? null, faq.exit_rate_change ?? null], [2, "no_data", true, null, null]);
  const phone = rows.find((r: any) => r.block_id === "hero" && r.device === "phone") as any;
  assert.equal(phone.status, "no_data");
  // 与编辑器数据层同一份数：同样的查询命中同一份缓存（不再问 Ptengine）
  assert.ok(dataQueries("page_block_metrics").length > before);
  const mid = dataQueries("page_block_metrics").length;
  const editor = await metrics(page.id, "device=pc");
  assert.equal(dataQueries("page_block_metrics").length, mid, "编辑器数据层命中同一份缓存");
  const eh = editor.blocks.find((b: any) => b.id === "hero");
  assert.equal(hero.exit_rate, Math.round(eh.metrics.exitRate * 1000) / 10);
  assert.equal(hero.impression_rate, Math.round(eh.metrics.impressionRate * 1000) / 10);
  assert.equal(hero.avg_stay_seconds, Math.round(eh.metrics.avgStaySec * 10) / 10);
  // 区块指标：按区块分组（本体的指标机制，没有时间维度）
  const m = await computeMetric(ctx, await rt(), { metric: "block_exit_rate", period: "last_7_days", groupBy: [BLOCK_TYPE], filters: { page_id: page.id, device: "pc" } });
  const byTitle = Object.fromEntries(m.rows.map((r: any) => [r.group[BLOCK_TYPE].title, r.value]));
  assert.equal(byTitle[HERO], 0.32);
  const ch = await computeMetric(ctx, await rt(), { metric: "block_exit_rate_change", period: "last_7_days", groupBy: [BLOCK_TYPE], filters: { page_id: page.id, device: "pc" } });
  assert.equal(Object.fromEntries(ch.rows.map((r: any) => [r.group[BLOCK_TYPE].title, r.value]))[HERO], 12);
  // 按页面合计的「比上一版」：只算两版都有数的区块（首屏 320/1000 + 痛点 80/400 对 200/1000 + 100/500；新加的常见问题不进分子分母）
  const byPage = await computeMetric(ctx, await rt(), { metric: "block_exit_rate_change", period: "last_7_days", groupBy: ["page_name"], filters: { page_id: page.id, device: "pc" } });
  const pv = byPage.rows.find((r: any) => r.group.page_name === HOST)!.value!;
  assert.ok(Math.abs(pv - (400 / 1400 - 300 / 1500) * 100) < 0.01, String(pv));
});

test("只出区块数据接上了的页面；按落地页筛选下推（只取那一页）；页面多于上限时结果写明「只看了最近 N 页」", async () => {
  const BR = await import("../server/landing-pages/ontology.ts");
  // 发布到档案下的域名、但区块配置没写（开关关着）：页面级，不出区块行
  const prof = await seedProfile("ob-off 档案");
  const d = await activeDomain("lp.ob-off.com", prof.id);
  await covered(d);
  const off = await newPage("lp.ob-off.com", [{ id: "hero", name: "首屏" }]);
  await publishOk(off, { domainId: d, path: "/" });
  await drain();
  const all = await BR.blockRecords(ctx);
  assert.ok(!all.records.some((r) => r.page_id === off), "区块数据没接上的页面不出行");
  // 下推：本体按落地页筛选 → 来源只取这一页
  const two = await twoVersions("lp.ob-second.com");
  clearLiveCache();
  invalidateLiveCache(ws);
  const before = dataQueries("page_block_metrics").length;
  const one = await fetchLive(ctx, await rt(), BLOCK_TYPE, { where: { page_id: two.id } });
  assert.ok(one.rows.length > 0 && one.rows.every((r: any) => r.page_id === two.id));
  const calls = dataQueries("page_block_metrics").slice(before);
  assert.ok(calls.length > 0 && calls.every((c) => handleUrl(c.body.params.pageUrls[0]) === handleUrl(two.url)), "只为这一页问 Ptengine");
  // 上限：只看最近更新的 1 页 → 结果标不完整、说明给到模型
  process.env.KUMI_BLOCK_PAGES_MAX = "1";
  try {
    invalidateLiveCache(ws);
    const cut = await fetchLive(ctx, await rt(), BLOCK_TYPE);
    assert.equal(cut.truncated, true);
    assert.ok(cut.warnings.some((w) => w.message === "区块数据只看了最近更新的 {n} 个落地页；要看别的页，按落地页问" && w.params?.n === 1), JSON.stringify(cut.warnings));
    assert.equal(new Set(cut.rows.map((r: any) => r.page_id)).size, 1);
  } finally {
    delete process.env.KUMI_BLOCK_PAGES_MAX;
  }
});

test("自动规则与「今天」：「区块流失率比上一版高 10 个百分点以上、曝光不少于 100」命中首屏，提醒进「今天」，看看的表里是 12", async () => {
  // 与发布页「建一条提醒」预填的同一个条件（样本不足的区块不提醒）
  const rule = await R.createRule(ctx, "core", { title: "区块流失率比上一版高 10 个百分点以上", when: { where: "metric('block_exit_rate_change') >= 10 && impressions >= 100", type: BLOCK_TYPE }, then: [{ notify: ["creator"] }] }, { mode: "tool" });
  const now = Date.now();
  await R.checkRuleNow(ctx, rule.id, { now });
  await R.checkDueRules({ ...ctx, system: true } as never, await coreId(), now);
  const { OntoRuleRuns } = await import("../server/db/entities.ts");
  const runs = await repo(OntoRuleRuns).find({ where: { workspaceId: ws, ruleId: rule.id } });
  assert.deepEqual(runs.map((x) => [x.status, x.error]), [["ok", null]], JSON.stringify(runs));
  const got = (await D.detectRules(ctx, now)) as any[];
  const item = got.find((x) => x.ruleId === rule.id);
  assert.ok(item, JSON.stringify([got, runs.map((x) => x.fired)]));
  // 两页的首屏（主页与上一个用例的第二页数据相同）都比上一版高 12 个百分点
  assert.ok(item.objects.some((o: any) => o.title === HERO), JSON.stringify(item.objects));
  const tr = (s: string, p?: Record<string, unknown>) => translate("zh", s, p as never);
  const v = todayView(todayItem(item), { tr, locale: "zh", now });
  assert.equal(v.title, `${item.count} 个落地页区块：区块流失率比上一版高 10 个百分点以上`);
  assert.ok(v.list!.includes(HERO));
  const r0 = await rt();
  const brief = briefItemOf(todayItem(item), { locale: "zh", now, metric: (n) => { const x = r0.metrics.get(n); return x ? { title: x.def.title, format: x.def.format, ...(metricTimeless(x.def, runtimeTimeLookup(r0)) ? { timeless: true } : {}) } : null; } });
  assert.equal(brief.columns![0].label, "区块流失率比上一版（百分点）", "没有日期维度：列名不带期间、保留单位");
  assert.ok(brief.objects!.every((o) => o.v1 === 12));
});

test("自动规则的条件里写了类型上没有的属性（把关系那头的类型名当属性比）：出卡前退回并列出能用的属性；句子里没有日期维度的指标不写「最近 7 天」", async () => {
  await assert.rejects(
    R.createRule(ctx, "core", { title: "x", when: { where: `landing_page == '${HOST}' && metric('block_exit_rate_change') >= 10`, type: BLOCK_TYPE }, then: [{ notify: ["creator"] }] }, { mode: "tool" }),
    (e: any) => e.code === "rule_unknown_property" && e.details.properties.some((p: any) => p.name === "page_name"),
  );
  const ok = await R.computeHits(ctx, await rt(), { when: { where: `page_name == '${HOST}' && metric('block_exit_rate_change') >= 10 && impressions >= 100`, type: BLOCK_TYPE }, ontologyId: await coreId(), createdBy: ctx.userId, lastCheckAt: null } as never, TZ, Date.now());
  assert.equal(ok.oids.size, 1, "按落地页名筛 + 比上一版高 10 个百分点：首屏（PC）");
  const { segmentCondition } = await import("../shared/ontology/readable.ts");
  const text = segmentCondition({ on: BLOCK_TYPE, where: `page_name == '${HOST}' && metric('block_exit_rate_change') >= 10` }, { def: await published(), core: null } as never, "zh")!;
  assert.ok(text.includes("区块流失率比上一版") && !text.includes("最近 7 天"), text);
});

test("看不到页面的人：区块对象里没有那一页（权限按调用者）", async () => {
  const rows = await (await import("../server/landing-pages/ontology.ts")).blockRecords(await memberCtx("viewer"));
  assert.ok(!rows.records.some((r) => r.page_id === page.id), "没分享给他的页面不出");
});

/** 把公共本体退回「v2 的样子」：去掉区块类型与指标、来源记 v2、设置里的版本记录写成 2（老工作空间） */
async function asV2(edit?: (d: Def) => void, basis?: "default"): Promise<Def> {
  const cur = await published();
  const v2: Def = structuredClone(cur);
  v2.types = v2.types.filter((t) => t.name !== BLOCK_TYPE).map((t) => ({ ...t, ...(t.sources ? { sources: t.sources.map((s) => (s.pack?.platform === "ptengine" ? { ...s, pack: { ...s.pack, version: "2" } } : s)) } : {}) }));
  v2.links = v2.links.filter((l) => l.name !== BLOCK_PAGE_LINK);
  v2.measures = v2.measures.filter((m) => m.on !== BLOCK_TYPE);
  v2.metrics = v2.metrics.filter((m: any) => !String(m.name).startsWith("block_"));
  v2.guidance = v2.guidance.filter((g) => g.on !== BLOCK_TYPE);
  edit?.(v2);
  await saveAndPublish(v2);
  const a = await getOntology(ctx, "core", { need: "edit" });
  const st = a.data.settings!;
  await writeOntology(ctx, a, { settings: { ...st, packs: { ...(st.packs ?? {}), ptengine: { version: "2", at: 1 } }, ...(basis ? { defaultBasis: { state: "default", platforms: ["ptengine"], at: 1, v: a.data.v } } : { defaultBasis: undefined }) } });
  return published();
}
const packRecord = async () => (await getOntology(ctx, "core")).data.settings?.packs?.ptengine;

test("pack upgrade keeps existing metrics：人确认过 / 人搭过的 v2 本体升级到 v3 进草稿评审（不悄悄发布）：来源换成新的、补上区块类型与指标、连上落地页，人改的与自加的指标原样保留；草稿里说明「数据包已升级」；确认发布后照常取数", async () => {
  const before = await asV2((v2) => {
    const visits = v2.metrics.find((m: any) => m.name === "site_visits") as any;
    visits.description = "团队口径：只算真实访问（人改过）";
    visits.synonyms = ["团队访问口径"];
    v2.metrics.push({ ...visits, name: "team_visits", title: "团队访问", description: "团队自己加的指标", synonyms: [] });
  });
  assert.ok(!before.types.some((t) => t.name === BLOCK_TYPE));
  const up = await upgradePlatformPack(ctx, "ptengine", "zh");
  assert.equal(up.status, "draft");
  assert.deepEqual([(up as any).from, (up as any).to], ["2", PTENGINE_PACK_VERSION]);
  assert.ok((up as any).changes > 0);
  assert.deepEqual(await published(), before, "已发布的没动");
  // 版本已记下（进草稿也记）、说明按草稿推出来
  const rec = await packRecord();
  assert.equal(rec?.version, PTENGINE_PACK_VERSION);
  assert.deepEqual(rec?.upgrade && [rec.upgrade.from, rec.upgrade.to, rec.upgrade.changes], ["2", PTENGINE_PACK_VERSION, (up as any).changes]);
  const { packUpgradeNotices } = await import("../shared/ontology/pack-upgrade.ts");
  assert.deepEqual(packUpgradeNotices((await getOntology(ctx, "core")).data).map((n) => [n.platform, n.from, n.to]), [["ptengine", "2", PTENGINE_PACK_VERSION]]);
  // 「等你处理」里那一条说的是数据包升级
  const { decisionSource } = await import("../server/decisions/registry.ts");
  await import("../server/decisions/sources/index.ts");
  const items = await decisionSource("ontology_change")!.list(ctx, Date.now());
  assert.ok(items.some((x) => x.title.m === "decisions::「{name}」{platform} 数据包已升级，新增 {n} 项待确认"), JSON.stringify(items.map((x) => x.title)));
  // 再调用：版本已是新的 → none，草稿不会被反复加回
  assert.deepEqual(await upgradePlatformPack(ctx, "ptengine", "zh"), { status: "none" });
  // 能发布的人确认（发布草稿）：来源换成新版本；区块类型、指标、度量、说明、关系都补上；已有的指标原样保留
  await publish(ctx, "core");
  const after = await published();
  for (const t of after.types) for (const s of t.sources ?? []) if (s.pack?.platform === "ptengine") assert.equal(s.pack.version, PTENGINE_PACK_VERSION, `${t.name}/${s.id}`);
  assert.ok(after.types.some((t) => t.name === BLOCK_TYPE));
  for (const n of ["block_exit_rate", "block_impression_rate", "block_avg_stay", "block_prev_exit_rate", "block_exit_rate_change"]) assert.ok(after.metrics.some((m: any) => m.name === n), n);
  assert.ok(after.links.some((l) => l.name === BLOCK_PAGE_LINK));
  const kept = after.metrics.find((m: any) => m.name === "site_visits") as any;
  assert.equal(kept.description, "团队口径：只算真实访问（人改过）");
  assert.deepEqual(kept.synonyms, ["团队访问口径"]);
  assert.ok(after.metrics.some((m: any) => m.name === "team_visits"));
  for (const m of before.metrics as any[]) assert.ok(after.metrics.some((x: any) => x.name === m.name), `保留 ${m.name}`);
  assert.deepEqual(packUpgradeNotices((await getOntology(ctx, "core")).data), [], "发布后不再说明");
  invalidateLiveCache(ws);
  const live = await fetchLive(ctx, await rt(), BLOCK_TYPE);
  assert.ok(live.rows.some((r: any) => r.page_id === page.id && r.block_id === "hero" && r.exit_rate_change === 12));
});

test("pack upgrade：草稿被拒掉后不再加回；混有人自建的 Ptengine 来源时第二次调用 none、版本号不变", async () => {
  await asV2((v2) => {
    // 人自建的来源，带着旧的数据包标记（不能拿来源推版本）
    const t = v2.types.find((x) => x.name === "site_visit_daily")!;
    t.sources!.push({ ...t.sources![0], id: "team_custom_daily", pack: { platform: "ptengine", version: "1" } });
  });
  const r = await upgradePlatformPack(ctx, "ptengine", "zh");
  assert.equal(r.status, "draft");
  const at = (await packRecord())!.at;
  // 人把草稿全拒掉（草稿回到已发布）
  const a = await getOntology(ctx, "core", { need: "edit" });
  await saveDraft(ctx, "core", { definition: a.data.published, expectedDraftHash: a.data.draftHash });
  assert.deepEqual(await upgradePlatformPack(ctx, "ptengine", "zh"), { status: "none" });
  assert.deepEqual([(await packRecord())!.version, (await packRecord())!.at], [PTENGINE_PACK_VERSION, at], "版本号不变");
  const draft = (await getOntology(ctx, "core")).data.draft as Def;
  assert.ok(!draft.types.some((t) => t.name === BLOCK_TYPE), "没有加回草稿");
});

test("pack upgrade：还没人确认过的默认本体、能发布的人触发时直接发布；合并后与已发布相同时不发布、只记版本", async () => {
  await asV2(undefined, "default");
  const v0 = (await getOntology(ctx, "core")).data.v;
  const up = await upgradePlatformPack(ctx, "ptengine", "zh");
  assert.deepEqual(up, { status: "published", from: "2", to: PTENGINE_PACK_VERSION });
  assert.ok((await published()).types.some((t) => t.name === BLOCK_TYPE));
  const v1 = (await getOntology(ctx, "core")).data.v;
  assert.equal(v1, v0 + 1);
  // 版本记录没了（例如老数据）、定义已经是新的：不发布，只补记录
  const a = await getOntology(ctx, "core", { need: "edit" });
  await writeOntology(ctx, a, { settings: { ...a.data.settings!, packs: {} } });
  assert.deepEqual(await upgradePlatformPack(ctx, "ptengine", "zh"), { status: "none" });
  assert.equal((await getOntology(ctx, "core")).data.v, v1, "没有多发一版");
  assert.equal((await packRecord())?.version, PTENGINE_PACK_VERSION);
  // 不能发布的编辑者触发：进草稿（即使是默认本体也不替他发布）
  await asV2(undefined, "default");
  assert.equal((await upgradePlatformPack(await memberCtx("editor"), "ptengine", "zh")).status, "draft");
});
