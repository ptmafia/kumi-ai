/**
 * 企划构成的上线数据（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 17；server/plans/handoff.ts planSectionMetrics、GET /plans/:id/section-metrics）：
 * 这份企划做成的页面（plans.handoffs）上线、区块数据接上后，每个企划段落对应区块的曝光率与平均停留——取数就是编辑器数据层那一份（block-metrics.ts blockMetrics），
 * 点数字去编辑器数据层的地址带同一设备、同一段日期并定位那一块（src/features/plans/outlineModel.ts sectionDataRoute → src/app/routes.ts）；
 * 没做成页面 / 没上线 / 没接上区块数据时什么都不给（构成照原样）；存回本体记成「数据洞察」。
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

const tmp = mkdtempSync(join(tmpdir(), "kumi-plan-secm-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "psm-token", accountId: "acc-psm", namespace: "ns-psm", zoneId: "zone-psm", kvNamespace: "kv-psm" };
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
await setupTestDb("plans-section-metrics");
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

const { casSettings } = await import("../server/landing-pages/seo.ts");
const { recordHandoff, planSectionMetrics, SECTION_METRICS_DAYS } = await import("../server/plans/handoff.ts");
const { sectionMetricRows } = await import("../server/plans/context.ts");
const { parseHash: routeOf, toHash: hrefOf } = await import("../src/app/routes.ts");
const { sectionDataRoute, sectionMetricView, sectionMetricsSource, unmatchedSections } = await import("../src/features/plans/outlineModel.ts");
const { fmtPct, fmtSec } = await import("../src/features/landing-pages/editor/block-data/model.ts");

const SECS = [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "close", name: "收尾" }];
async function newPlan(name: string): Promise<string> {
  const r = await app.request("/plans", "POST", { name });
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
}
/** 企划做成的页面：页面设置记着来源企划与段落（交接时 handoffSource 算的 { block, name }），发到档案下的域名、区块配置写进假后端、就绪 */
async function planPage(host: string, planId: string, o: { publish?: boolean } = {}) {
  const prof = await seedProfile(`${host} 档案`);
  const d = await activeDomain(host, prof.id);
  await covered(d);
  const id = await newPage(host, SECS.map((s) => ({ id: s.id, name: `块-${s.id}` })));
  await casSettings(ctx, id, (cur) => ({ ...cur, plan: { planAssetId: planId, planRev: 1, act: "wireframe", at: Date.now(), digest: "d", kickoffSha: null, kickoffFor: null, sections: SECS.map((s) => ({ block: s.id, name: s.name })) } }), { touch: false });
  await recordHandoff(ctx, planId, { pageId: id, planRev: 1, at: Date.now(), act: "wireframe" });
  const url = `https://${host}/`;
  if (o.publish === false) return { id, prof, url };
  setSwitch(true);
  try {
    await publishOk(id, { domainId: d, path: "/" });
    await drain();
  } finally {
    setSwitch(false);
  }
  assert.equal((await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!.status, "written");
  await age(id);
  return { id, prof, url };
}
const sectionMetrics = async (planId: string) => {
  await _resetRateLimitsForTests("ptengine");
  const r = await app.request(`/plans/${planId}/section-metrics`);
  assert.equal(r.status, 200, r.text);
  return r.body.metrics;
};

let planId = "";
let page: Awaited<ReturnType<typeof planPage>>;

test("outline shows section metrics via handoffs：企划做成的页面上线、区块数据接上后，每个企划段落对应区块的曝光率与平均停留；设备取看到首屏的人多的那种；出处写哪一页第几版、哪几天", async () => {
  planId = await newPlan("春季试用企划");
  page = await planPage("lp.psm-main.com", planId);
  const sid = page.prof.sid;
  backend.blockData.set(blockKey(sid, page.url, "pc", "块-hero"), { impressions: 300, exits: 60, staySec: 4 });
  backend.blockData.set(blockKey(sid, page.url, "pc", "块-pain"), { impressions: 150, exits: 30, staySec: 7.25 });
  backend.blockData.set(blockKey(sid, page.url, "phone", "块-hero"), { impressions: 900, exits: 300, staySec: 3 });
  backend.blockData.set(blockKey(sid, page.url, "phone", "块-pain"), { impressions: 450, exits: 90, staySec: 6 });
  backend.blockData.set(blockKey(sid, page.url, "phone", "块-close"), { impressions: 60, exits: 60, staySec: 2 });
  const q0 = dataQueries("page_block_metrics").length;
  const sm = await sectionMetrics(planId);
  assert.ok(sm, "有上线数据");
  assert.equal(dataQueries("page_block_metrics").length - q0, 2, "先按上线日期定范围，每种设备只取一次");
  assert.deepEqual([sm.pageId, sm.pageName, sm.version, sm.device, sm.range.kind], [page.id, "lp.psm-main.com", 1, "phone", "since_version"]);
  assert.deepEqual(
    sm.sections.map((x: any) => [x.section, x.blockId, x.position, x.status]),
    [
      ["首屏", "hero", 1, "ok"],
      ["痛点", "pain", 2, "ok"],
      ["收尾", "close", 3, "low_sample"],
    ],
  );
  // 界面上一段旁的数字与出处
  const v = sectionMetricView(sm, "痛点")!;
  assert.equal(v.blockId, "pain");
  assert.equal(v.text, `曝光 ${fmtPct(sm.sections[1].impressionRate)} · 停留 ${fmtSec(sm.sections[1].avgStaySec)}`);
  assert.equal(sectionMetricView(sm, "收尾")!.note, "样本不足");
  assert.equal(sectionMetricView(sm, "企划之后改了名的段落"), null, "对不上区块的段落不显示");
  // 企划之后改了段落名：出处行写「N 段已改名，对不上区块」
  assert.equal(unmatchedSections(sm, ["首屏", "痛点", "收尾"]), 0);
  assert.equal(unmatchedSections(sm, ["首屏 · 新名字", "痛点", "收尾（改）"]), 2);
  assert.match(sectionMetricsSource(sm), /^上线数据 · 落地页「lp\.psm-main\.com」第 1 版 · 这一版上线以来（.+ 起） · 手机$/);
  // 存回本体的「数据洞察」行：服务端现取的数，一段一条，没数的不记
  const rows = sectionMetricRows(sm, "zh");
  assert.equal(rows.length, 3);
  assert.equal(rows[0].aspect, "data");
  assert.match(String(rows[0].insight), /^「首屏」曝光率 \d+(\.\d)?%，平均停留 /);
  assert.match(String(rows[2].detail), /样本不足/);
});

test("numbers equal editor layer：点数字去的地址（编辑器数据层，同一设备、同一段日期、定位那一块）取到的数和构成旁的一模一样；这一版上线超过 14 天时按近 14 天", async () => {
  // 这一版上线超过 14 天：近 14 天（自定义日期），编辑器按同一段日期取
  await age(page.id, 20 * 86_400_000);
  clearLiveCache();
  const q0 = dataQueries("page_block_metrics").length;
  const sm = await sectionMetrics(planId);
  assert.equal(dataQueries("page_block_metrics").length - q0, 2, "上线超过 14 天：直接按近 14 天取，每种设备一次");
  assert.equal(sm.range.kind, "custom");
  assert.equal(addDays(sm.range.to, -(SECTION_METRICS_DAYS - 1)), sm.range.from);
  assert.match(sectionMetricsSource(sm), /· 近 14 天 · 手机$/);
  const route = sectionDataRoute(sm, "pain");
  const href = hrefOf(route);
  assert.equal(href, `#/landing-pages/${page.id}/edit/data?block=pain&device=phone&from=${sm.range.from}&to=${sm.range.to}`);
  const back = routeOf(href) as any;
  assert.deepEqual(back, { name: "landingPageEdit", id: page.id, section: "data", at: { block: "pain", device: "phone", from: sm.range.from, to: sm.range.to } });
  // 编辑器数据层按地址里的设备与日期取数（useDataLayer → GET /landing-pages/:id/block-metrics?device=&range=custom&from=&to=）
  const ed = await metrics(page.id, `device=${back.at.device}&range=custom&from=${back.at.from}&to=${back.at.to}`);
  for (const x of sm.sections) {
    const b = ed.blocks.find((y: any) => y.id === x.blockId);
    assert.equal(b.metrics?.impressionRate ?? null, x.impressionRate, x.section);
    assert.equal(b.metrics?.avgStaySec ?? null, x.avgStaySec, x.section);
    assert.equal(b.status, x.status);
  }
  // 「这一版上线以来」时地址不带日期（编辑器的默认范围就是它）
  const since = { ...sm, range: { kind: "since_version", from: sm.range.from, to: sm.range.to } };
  assert.equal(hrefOf(sectionDataRoute(since, "hero")), `#/landing-pages/${page.id}/edit/data?block=hero&device=phone`);
  // 只打开数据层（出处行的「在编辑器里看」）
  assert.equal(hrefOf(sectionDataRoute(since)), `#/landing-pages/${page.id}/edit/data?device=phone`);
  // 地址里乱写的参数不认
  assert.equal((routeOf(`#/landing-pages/${page.id}/edit/data?block=<x>&device=tv&from=2026-1-1`) as any).at, undefined);
});

test("plan without handoff shows nothing：没做成页面、页面没上线、没接上区块数据、页面看不到时都是 null（构成照原样）", async () => {
  const bare = await newPlan("还没做成页面的企划");
  assert.equal(await sectionMetrics(bare), null);
  assert.equal(await planSectionMetrics(ctx, bare), null);
  // 做成了但还没发布
  const p2 = await newPlan("没上线的企划");
  await planPage("lp.psm-draft.com", p2, { publish: false });
  assert.equal(await sectionMetrics(p2), null);
  // 发布了但区块配置没写进 Ptengine（开关关着：页面级）
  const p3 = await newPlan("没接上区块数据的企划");
  const prof = await seedProfile("psm-page 档案");
  const d = await activeDomain("lp.psm-page.com", prof.id);
  await covered(d);
  const id = await newPage("lp.psm-page.com", SECS);
  await casSettings(ctx, id, (cur) => ({ ...cur, plan: { planAssetId: p3, planRev: 1, act: "wireframe", at: Date.now(), digest: "d", kickoffSha: null, kickoffFor: null, sections: SECS.map((s) => ({ block: s.id, name: s.name })) } }), { touch: false });
  await recordHandoff(ctx, p3, { pageId: id, planRev: 1, at: Date.now(), act: "wireframe" });
  await publishOk(id, { domainId: d, path: "/" });
  await drain();
  assert.equal(await sectionMetrics(p3), null);
  // 看得到企划、看不到页面的人：null
  await app.addMember("viewer");
  const viewer = (await repo(Memberships).find({ where: { workspaceId: ws, role: "viewer" } })).at(-1)!;
  await shareAsset(ctx, planId, { grants: [{ userId: viewer.userId, permission: "view" }] });
  const vctx = { workspaceId: ws, userId: viewer.userId, role: "viewer" } as never;
  assert.equal(await planSectionMetrics(vctx, planId), null, "企划看得到、页面看不到");
  // 页面也分享给他：同样的数
  await shareAsset(ctx, page.id, { grants: [{ userId: viewer.userId, permission: "view" }] });
  assert.equal((await planSectionMetrics(vctx, planId))?.pageId, page.id);
});

test("存回本体：构成的上线数据记成「数据洞察」（服务端现取，不收界面传来的数字）；没有上线数据时 404", async () => {
  // 公共本体（发布落地页时官方模块已把「落地页」类型放进草稿）发布后才能加背景类型
  const { ensureCore } = await import("../server/ontology/defs.ts");
  await ensureCore(ctx, "zh");
  await (await import("../server/ontology/publish.ts")).publish(ctx, "core");
  const ok = await app.request(`/plans/${planId}/save-context`, "POST", { kind: "section_metrics" });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.body.inserted.length, ok.body.updated.length], [3, 0]);
  // 再存一次：同一页同一段改写，不另记
  const again = await app.request(`/plans/${planId}/save-context`, "POST", { kind: "section_metrics" });
  assert.deepEqual([again.body.inserted.length, again.body.updated.length], [0, 3]);
  const bare = await newPlan("没页面的企划 2");
  const r = await app.request(`/plans/${bare}/save-context`, "POST", { kind: "section_metrics" });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, "plan_item_missing");
  // 不收数字
  const bad = await app.request(`/plans/${planId}/save-context`, "POST", { kind: "section_metrics", sections: [{ impressionRate: 1 }] });
  assert.equal(bad.status, 400);
});
