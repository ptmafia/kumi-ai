/**
 * 发布页「Ptengine 分析」的服务端部分（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 14）：区块配置冲突时「保留」记在服务端（blocks.ts keepBlockConfig、
 * 保留期间不写入）、算转化率用的转化目标是页面设置（settings.analysisGoal）、页面级热图深链（server/landing-pages/heatmap.ts，服务端内部写 setHeatMapWithToken，
 * 开关 PTENGINE_HEATMAP_LINK）。搭法照 tests/landing-pages-block-metrics.test.ts（Task 13）：
 * 假 Cloudflare（脚本 + 自定义主机名 + KV）+ 假 DNS 文件 + 假 Ptengine 后端（tests/helpers/fake-ptengine-backend.ts：区块配置 + page_block_metrics / page_insight，
 * 返回形状按测试环境实测）。区块配置由后台任务 lp_block_config 真实写进假后端（测量用替身）。sqlite 与 pg 都跑。
 * 双节点「缓存跨节点失效」在 tests/landing-pages-block-metrics-cluster.test.ts（只在 pg）。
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

const tmp = mkdtempSync(join(tmpdir(), "kumi-lp-pa-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "lp-pa-token", accountId: "acc-lp-pa", namespace: "ns-lp-pa", zoneId: "zone-lp-pa", kvNamespace: "kv-lp-pa" };
const TARGET = "domains.kumi-lppa.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lppa.dev/",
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
await setupTestDb("lp-ptengine-analysis");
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
const { Memberships, Domains, LandingPageVersions, LandingPageBlockConfigs, PtengineProfiles, Audit } = await import("../server/db/entities.ts");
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

delete process.env.PTENGINE_HEATMAP_LINK;
const H = await import("../server/integrations/ptengine/heatmap.ts");
const { zonedMidnight } = await import("../server/landing-pages/heatmap.ts");
const auditsOf = async (pageId: string, action: string) => (await repo(Audit).find({ where: { workspaceId: ws, action, target: pageId } })).map((a: any) => JSON.parse(String(a.detail ?? "{}")));
const writes = () => backend.calls.filter((c) => c.path === "/graphql" && /createSlpoConfig|updateSlpoConfig/.test(String(c.body?.query ?? ""))).length;
const heatOn = (on: boolean) => {
  if (on) process.env.PTENGINE_HEATMAP_LINK = "on";
  else delete process.env.PTENGINE_HEATMAP_LINK;
};
const keep = (id: string, on: boolean, as?: As) => app.request(`/landing-pages/${id}/block-config/keep`, "POST", { keep: on }, as);

test("keep decision persisted：冲突时「保留」记在服务端（谁、什么时候），大家看到同一个；保留期间改版发布不测量不写入；能撤回、能改为接管；权限同接管；审计", async () => {
  const prof = await seedProfile("保留档案");
  const d = await activeDomain("lp.pa-keep.com", prof.id);
  await covered(d);
  backend.seedSlpo({ profileId: prof.sid, url: "https://lp.pa-keep.com/k", deviceType: "PC", name: "别人的", blocks: [{ name: "人工块", yStart: 0, yEnd: 300, elements: [{ selector: ".hero", content: "x", bottom: 300 }] }] });
  const id = await newPage("保留页", [{ id: "hero", name: "首屏" }]);
  setSwitch(true);
  try {
    await publishOk(id, { domainId: d, path: "/k" });
    await drain();
    let s = await analysis(id);
    assert.equal(s.state, "blocks_conflict");
    assert.equal(s.kept, null);
    assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed, a.api]), [
      ["takeover_blocks", true, `/landing-pages/${id}/block-config/takeover`],
      ["keep_blocks", true, `/landing-pages/${id}/block-config/keep`],
    ]);
    // 编辑者、对档案只有查看权限：看得到但不能决定（该找档案所有者），接口 403
    const editor = await app.addMember("editor");
    const editorId = (await repo(Memberships).find({ where: { workspaceId: ws, role: "editor" } })).at(-1)!.userId;
    await shareAsset(ctx, id, { visibility: "edit" });
    const se = await analysis(id, editor);
    assert.deepEqual(se.actions.map((a: any) => [a.kind, a.allowed]), [["takeover_blocks", false], ["keep_blocks", false]]);
    assert.ok(se.actions[1].contact.name);
    assert.equal((await keep(id, true, editor)).status, 403);
    void editorId;
    // 所有者保留：记下人与时间，所有人看到同一个结论；只剩「改为接管」
    const r = await keep(id, true);
    assert.equal(r.status, 200, r.text);
    const row = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!;
    assert.equal(row.keptBy, owner);
    assert.ok(Number(row.keptAt) > 0);
    s = await analysis(id);
    assert.equal(s.state, "blocks_conflict");
    assert.ok(s.kept.by);
    assert.deepEqual(s.actions.map((a: any) => a.kind), ["takeover_blocks"]);
    assert.deepEqual((await analysis(id, editor)).kept, s.kept, "别的人看到同一个保留结论");
    assert.equal((await auditsOf(id, "landing_page.block_config_keep"))[0].keep, true);
    // 保留期间改版再发布：不测量、不写 Ptengine，状态跟到新版本、仍是保留
    const before = writes();
    await editPage(id, "保留页 v2", [{ id: "hero", name: "首屏" }, { id: "faq", name: "常见问题" }]);
    await publishOk(id);
    await drain();
    const row2 = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!;
    assert.equal(writes(), before, "保留期间不写入");
    assert.equal(row2.status, "conflict");
    assert.equal(row2.version, 2);
    assert.equal(row2.keptBy, owner);
    // 撤回保留：回到要你决定
    assert.equal((await keep(id, false)).status, 200);
    s = await analysis(id);
    assert.equal(s.kept, null);
    assert.deepEqual(s.actions.map((a: any) => a.kind), ["takeover_blocks", "keep_blocks"]);
    assert.equal((await auditsOf(id, "landing_page.block_config_keep")).length, 2);
    // 再保留，然后改为接管：保留清掉、写进 Ptengine
    await keep(id, true);
    const t = await app.request(`/landing-pages/${id}/block-config/takeover`, "POST", { confirm: true });
    assert.equal(t.status, 200, t.text);
    assert.equal((await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!.keptAt, null);
    await drain();
    const row3 = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!;
    assert.equal(row3.status, "written");
    assert.equal(row3.keptBy, null);
    // 不是冲突时原样返回现在的状态、不记
    const same = await keep(id, true);
    assert.equal(same.body.status, "written");
    assert.equal((await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!.keptBy, null);
    // 参数严格
    assert.equal((await app.request(`/landing-pages/${id}/block-config/keep`, "POST", {})).status, 400);
  } finally {
    setSwitch(false);
  }
});

test("analysis goal is a page setting：算转化率用的转化目标存在页面设置（有页面 edit 才能改，查看者看到同一个）；编号要像 Ptengine 的 goal_id；null 回到默认", async () => {
  const id = await newPage("目标页", [{ id: "hero", name: "首屏" }]);
  const g0 = await app.request(`/landing-pages/${id}`);
  assert.equal(g0.body.settings.analysisGoal, null);
  const ok = await app.request(`/landing-pages/${id}/settings`, "PUT", { settings: { analysisGoal: "101" } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.settings.analysisGoal, "101");
  await shareAsset(ctx, id, { visibility: "view" });
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(`/landing-pages/${id}`, "GET", undefined, viewer)).body.settings.analysisGoal, "101", "查看者看到同一个");
  assert.equal((await app.request(`/landing-pages/${id}/settings`, "PUT", { settings: { analysisGoal: "102" } }, viewer)).status, 403);
  assert.equal((await app.request(`/landing-pages/${id}/settings`, "PUT", { settings: { analysisGoal: "not a goal" } })).status, 400);
  const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.equal((await app.request(`/landing-pages/${id}/settings`, "PUT", { settings: { analysisGoal: uuid } })).body.settings.analysisGoal, uuid);
  // 别的设置照常保存、不动它
  assert.equal((await app.request(`/landing-pages/${id}/settings`, "PUT", { settings: { goal: "领取试用装" } })).body.settings.analysisGoal, uuid);
  assert.equal((await app.request(`/landing-pages/${id}/settings`, "PUT", { settings: { analysisGoal: null } })).body.settings.analysisGoal, null);
});

test("heatmap link gated and page-level：开关关着 → 就绪给「在 Ptengine 打开」、接口 409 不调 Ptengine；开着 → 「打开热图」，服务端以档案凭证调 setHeatMapWithToken，回带令牌与 pt_sid 的客户页面地址", async () => {
  const p = await readyPage("lp.pa-heat.com");
  try {
    let s = await analysis(p.id);
    assert.deepEqual(s.actions.map((a: any) => a.kind), ["view_data", "open_ptengine"]);
    backend.calls.length = 0;
    const off = await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "pc" });
    assert.equal(off.status, 409);
    assert.equal(off.body.code, "ptengine_heatmap_link_off");
    assert.equal(backend.calls.filter((c) => c.path === "/graphql").length, 0, "开关关着不调 Ptengine");

    heatOn(true);
    s = await analysis(p.id);
    assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed, a.api ?? null]), [["view_data", true, null], ["open_heatmap", true, `/landing-pages/${p.id}/heatmap-link`]]);
    backend.heatmapOrigin.set(handleUrl(p.url), "https://lp.pa-heat.com/?utm_source=ad");
    const r = await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "phone" }, { headers: { "x-locale": "ja" } });
    assert.equal(r.status, 200, r.text);
    const u = new URL(r.body.url);
    assert.equal(`${u.origin}${u.pathname}`, "https://lp.pa-heat.com/");
    assert.equal(u.searchParams.get("utm_source"), "ad", "原始地址的查询串保留，令牌追加在后");
    const token = u.searchParams.get("ptengine_heatmap_token")!;
    assert.match(token, H.HEATMAP_TOKEN_RE);
    assert.equal(token[0], "5", "本地后端按 .com 生产的区域前缀");
    assert.equal(u.searchParams.get("pt_sid"), p.prof.sid);
    assert.equal(u.searchParams.get("pt_lang"), "ja");
    assert.equal(u.searchParams.get("pt_slpo"), "2", "区块热图（与 Ptengine 落地页列表打开热图同一参数）");
    assert.equal(r.body.device, "phone");
    // Ptengine 收到的配置：档案自己的 sid、手机、合并地址、这一版上线那天（档案时区）零点起到今天结束
    const cfg = backend.heatmapLinks.get(token);
    assert.equal(cfg.dataParameter.sid, p.prof.sid);
    assert.equal(cfg.dataParameter.deviceType, "MOBILE");
    assert.equal(cfg.dataParameter.rangeType, "MERGE_URL");
    assert.equal(cfg.dataParameter.urlParam, p.url);
    assert.equal(cfg.dataParameter.timeZone, TZ);
    const v = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!;
    assert.equal(cfg.dataParameter.startTime, zonedMidnight(tokyoDay(Number(v.publishedAt)), TZ));
    assert.equal(r.body.from, tokyoDay(Number(v.publishedAt)));
    assert.equal(cfg.pageInfo.heatmapType, "click");
    assert.equal((await auditsOf(p.id, "landing_page.heatmap_link"))[0].device, "MOBILE");

    // 链接长期有效、可转发 → 生成按「分享」授权：页面只有 view 的人不行（该找页面所有者），页面 edit + 档案 view 的编辑者可以；看不到档案 → 409，不调 Ptengine
    await shareAsset(ctx, p.id, { visibility: "view" });
    await shareAsset(ctx, p.prof.id, { visibility: "view" });
    const viewer = await app.addMember("viewer");
    const sv = await analysis(p.id, viewer);
    const hv = sv.actions.find((a: any) => a.kind === "open_heatmap");
    assert.equal(hv.allowed, false);
    assert.ok(hv.contact.name);
    assert.ok(String(sv.ptengineUrl).endsWith(`/${p.prof.sid}`), "分析状态带档案首页地址");
    backend.calls.length = 0;
    assert.equal((await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "pc" }, viewer)).status, 403);
    assert.equal(backend.calls.filter((c) => c.path === "/graphql").length, 0);
    const editor = await app.addMember("editor");
    await shareAsset(ctx, p.id, { visibility: "edit" });
    assert.equal((await analysis(p.id, editor)).actions.find((a: any) => a.kind === "open_heatmap").allowed, true);
    assert.equal((await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "pc" }, editor)).status, 200, "档案只有 view 也行（不改档案）");
    await shareAsset(ctx, p.prof.id, { visibility: "private" });
    backend.calls.length = 0;
    const hidden = await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "pc" }, editor);
    assert.equal(hidden.status, 409);
    assert.equal(hidden.body.code, "ptengine_heatmap_not_ready");
    assert.equal(backend.calls.filter((c) => c.path === "/graphql").length, 0);
    await shareAsset(ctx, p.prof.id, { visibility: "view" });
    await shareAsset(ctx, p.id, { visibility: "private" });

    // Ptengine 回错：502 带上游错误码
    backend.heatmapFail = "PTX_SERVICE_ERROR";
    const bad = await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "pc" });
    assert.equal(bad.status, 502);
    assert.equal(bad.body.code, "ptengine_heatmap_failed");
    // 每人每页每分钟 6 次
    await _resetRateLimitsForTests("lp-heatmap");
    for (let i = 0; i < 6; i++) assert.equal((await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "pc" })).status, 200);
    const many = await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "pc" });
    assert.equal(many.status, 429);
    assert.equal(many.body.code, "lp_heatmap_throttled");
    // 参数严格；没有可看的数据（区块配置之外的状态，例如 Kumi 地址）→ 409
    assert.equal((await app.request(`/landing-pages/${p.id}/heatmap-link`, "POST", { device: "tablet" })).status, 400);
    const kumi = await newPage("热图 Kumi 地址页", [{ id: "hero", name: "首屏" }]);
    await publishOk(kumi);
    assert.equal((await app.request(`/landing-pages/${kumi}/heatmap-link`, "POST", { device: "pc" })).body.code, "ptengine_heatmap_not_ready");
    // 页面级以上的其他状态也给「打开热图」（排在本来的动作后面）
    await repo(LandingPageBlockConfigs).update({ pageId: p.id }, { status: "failed", reason: "measure_timeout" });
    assert.deepEqual((await analysis(p.id)).actions.map((a: any) => a.kind), ["retry_blocks", "open_heatmap"]);
    await repo(LandingPageBlockConfigs).update({ pageId: p.id }, { status: "written", reason: null });
  } finally {
    heatOn(false);
  }
});

test("heatmap internal write is gated and checked：开关关着 409 不发出；只收那一个文档与生成的字段；sid 必须是档案自己的；查看者（档案 view）可以、API Key 不行", async () => {
  const prof = await seedProfile("热图内部写档案");
  const p = await loadProfile(ctx, prof.id, "view");
  const input = (sid = prof.sid) => ({
    token: H.heatmapToken(sid, "https://lp.pa-int.com/"),
    config: H.heatmapConfig({ sid, url: "https://lp.pa-int.com/", device: "PC", startTime: 1, endTime: 2, timeZone: TZ, profileName: "x", days: 1 }),
  });
  const { callInternalGraphql } = await import("../server/integrations/ptengine/proxy.ts");
  await assert.rejects(callInternalGraphql(ctx, p, { query: H.HEATMAP_LINK_MUTATION, variables: { input: input() } }), (e: any) => e.code === "ptengine_heatmap_link_off");
  heatOn(true);
  try {
    const r = await callInternalGraphql(ctx, p, { query: H.HEATMAP_LINK_MUTATION, variables: { input: input() } });
    assert.equal((r.json as any).data.setHeatMapWithToken, "https://lp.pa-int.com/");
    // 别的档案的 sid：拒绝（Ptengine 自己不比对账号能不能看这个 sid）
    await assert.rejects(callInternalGraphql(ctx, p, { query: H.HEATMAP_LINK_MUTATION, variables: { input: input("site0009") } }), (e: any) => e.status === 403);
    // 多塞字段 / 改文档：拒绝
    const extra = input();
    (extra.config.dataParameter as any).conversionId = "1";
    await assert.rejects(callInternalGraphql(ctx, p, { query: H.HEATMAP_LINK_MUTATION, variables: { input: extra } }), (e: any) => e.code === "ptengine_denied");
    await assert.rejects(callInternalGraphql(ctx, p, { query: "mutation { setHeatMapWithToken(input: {token: \"x\"}) }", variables: {} }), (e: any) => e.code === "ptengine_denied");
    // 查看者（档案 view、不是编辑者）可以；API Key 不行
    const viewerId = (await repo(Memberships).find({ where: { workspaceId: ws, role: "viewer" } })).at(-1)?.userId;
    if (viewerId) {
      await shareAsset(ctx, prof.id, { visibility: "view" });
      const vctx = { workspaceId: ws, userId: viewerId, role: "viewer" as const };
      const vp = await loadProfile(vctx, prof.id, "view");
      assert.equal(((await callInternalGraphql(vctx, vp, { query: H.HEATMAP_LINK_MUTATION, variables: { input: input() } })).json as any).data.setHeatMapWithToken, "https://lp.pa-int.com/");
    }
    await assert.rejects(callInternalGraphql({ ...ctx, apiKeyId: "key_x" } as any, p, { query: H.HEATMAP_LINK_MUTATION, variables: { input: input() } }), (e: any) => e.status === 403);
  } finally {
    heatOn(false);
  }
});

test("heatmap token, area, time and overlay url（纯函数）", () => {
  assert.match(H.heatmapToken("abc", "https://x.com/"), /^[0-9a-z][0-9a-f]{32}$/);
  assert.equal(H.heatmapArea({ PTENGINE_BACKEND_URL: "https://devxbackend.ptengine.cn" }), "1");
  assert.equal(H.heatmapArea({ PTENGINE_BACKEND_URL: "https://xbackend.ptengine.jp" }), "4");
  assert.equal(H.heatmapArea({ PTENGINE_BACKEND_URL: "https://xbackend.ptengine.com" }), "5");
  assert.equal(H.heatmapArea({ PTENGINE_BACKEND_URL: "https://xbackend.ptengine.com", PTENGINE_HEATMAP_AREA: "2" }), "2");
  assert.equal(zonedMidnight("2026-11-10", "Asia/Tokyo"), Date.parse("2026-11-09T15:00:00Z"));
  assert.equal(zonedMidnight("2026-03-08", "America/New_York"), Date.parse("2026-03-08T05:00:00Z"));
  assert.equal(zonedMidnight("2026-03-09", "America/New_York"), Date.parse("2026-03-09T04:00:00Z"), "夏令时开始后的那天");
  assert.equal(zonedMidnight("2026-11-10", "Bad/Zone"), Date.parse("2026-11-10T00:00:00Z"));
  assert.equal(H.overlayUrl("https://lp.x.com/a b", "5" + "0".repeat(32), "s1", "zh"), `https://lp.x.com/a%20b?ptengine_heatmap_token=5${"0".repeat(32)}&pt_sid=s1&pt_lang=zh-cn&pt_slpo=2`);
  assert.equal(H.overlayUrl("lp.x.com/p?q=1#h", "t", "s1", "en"), "https://lp.x.com/p?q=1&ptengine_heatmap_token=t&pt_sid=s1&pt_lang=en&pt_slpo=2#h");
  const good = { input: { token: "5" + "a".repeat(32), config: H.heatmapConfig({ sid: "s1", url: "https://lp.x.com/", device: "MOBILE", startTime: 1, endTime: 2, timeZone: "UTC", profileName: "p", days: 3 }) } };
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, good), null);
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, { input: { ...good.input, token: "bad" } }), "token");
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, { input: { ...good.input, config: { ...good.input.config, dataParameter: { ...good.input.config.dataParameter, endTime: 0 } } } }), "time");
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, { input: { ...good.input, config: { ...good.input.config, dataParameter: { ...good.input.config.dataParameter, filter: [{ a: 1 }] } } } }), "filter");
  // pageInfo 逐键核对；地址绑定本页
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, { input: { ...good.input, config: { ...good.input.config, pageInfo: { ...good.input.config.pageInfo, extra: 1 } } } }), "pageInfo");
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, { input: { ...good.input, config: { ...good.input.config, pageInfo: { ...good.input.config.pageInfo, deviceTypeName: "PC" } } } }), "pageInfo");
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, good, { url: "https://lp.x.com/" }), null);
  assert.equal(H.heatmapLinkInputProblem(H.HEATMAP_LINK_MUTATION, good, { url: "https://lp.other.com/" }), "url");
});
