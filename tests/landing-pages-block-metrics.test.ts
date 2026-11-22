/**
 * 落地页的 Ptengine 分析状态与区块数据（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 13；server/landing-pages/block-metrics.ts）。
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

const tmp = mkdtempSync(join(tmpdir(), "kumi-lp-bm-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "lp-bm-token", accountId: "acc-lp-bm", namespace: "ns-lp-bm", zoneId: "zone-lp-bm", kvNamespace: "kv-lp-bm" };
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
await setupTestDb("lp-block-metrics");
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

test("seven states derived correctly：Kumi 地址 / 域名没绑档案 / 等待登记 / 未开通新版分析 / 采集中 / 就绪 / 需要重新连接，各带下一步动作；没发布、域名出问题也有状态", async () => {
  const prof = await seedProfile("七态档案");
  const id = await newPage("七态页", [{ id: "hero", name: "首屏" }]);
  let s = await analysis(id);
  assert.equal(s.state, "not_published");
  assert.equal(s.level, "none");
  assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed]), [["publish", true]]);

  await publishOk(id);
  s = await analysis(id);
  assert.equal(s.state, "kumi_address");
  assert.deepEqual(s.actions.map((a: any) => a.kind), ["publish_to_domain"]);

  // 域名没绑档案
  const d = await activeDomain("lp.bm-seven.com");
  await publishOk(id, { domainId: d, path: "/" });
  s = await analysis(id);
  assert.equal(s.state, "no_profile");
  assert.deepEqual(s.domain, { id: d, host: "lp.bm-seven.com" });
  assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed, a.api]), [["choose_profile", true, `/domains/${d}`]]);

  // 绑上档案：档案的采集域名没覆盖 → 等待登记（打开 Ptengine 档案设置 / 重新检查）
  const bind = await app.request(`/domains/${d}`, "PATCH", { profileAssetId: prof.id, confirm: true });
  assert.equal(bind.status, 200, bind.text);
  s = await analysis(id);
  assert.equal(s.state, "awaiting_registration");
  assert.deepEqual(s.profile, { id: prof.id, name: "七态档案", sid: prof.sid });
  assert.deepEqual(s.actions.map((a: any) => a.kind), ["open_ptengine_settings", "recheck_registration"]);
  assert.match(s.actions[0].href, new RegExp(`/${prof.sid}$`));
  assert.equal(s.actions[1].api, `/domains/${d}/ptengine/recheck`);

  // 覆盖了、但档案没开通新版分析
  await covered(d);
  await repo(PtengineProfiles).update({ id: prof.id }, { v5Status: "not_enabled" });
  s = await analysis(id);
  assert.equal(s.state, "v5_not_enabled");
  assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed]), [["enable_v5", true], ["recheck_v5", true]]);
  assert.equal(s.actions[1].api, `/landing-pages/${id}/analysis/recheck`);
  await repo(PtengineProfiles).update({ id: prof.id }, { v5Status: "enabled" });

  // 开通了：区块配置写进去后先是「采集中」（readyAt = 写入 + BLOCK_DATA_DELAY_MIN），过了这段时间就绪
  setSwitch(true);
  let pub: any;
  try {
    pub = await publishOk(id);
    s = await analysis(id);
    assert.equal(s.state, "blocks_pending", "后台还没写");
    assert.equal(s.pending, true);
    assert.deepEqual(s.actions, []);
    assert.equal(s.level, "page");
    await drain();
  } finally {
    setSwitch(false);
  }
  s = await analysis(id);
  assert.equal(s.state, "collecting");
  assert.equal(s.level, "blocks");
  assert.equal(s.blocks, 1);
  const st = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: id }))!;
  assert.equal(s.readyAt, Math.max(Number(s.publishedAt), Number(st.writtenAt)) + BLOCK_DATA_DELAY_MIN * 60_000);
  await age(id);
  s = await analysis(id);
  assert.equal(s.state, "ready");
  assert.deepEqual(s.actions.map((a: any) => a.kind), ["view_data", "open_ptengine"]);
  assert.equal(s.version, pub.version);
  assert.equal(s.url, "https://lp.bm-seven.com/");
  assert.equal(s.draftChanged, false);
  await editPage(id, "七态页", [{ id: "hero", name: "首屏改" }]);
  assert.equal((await analysis(id)).draftChanged, true);

  // 档案需要重新连接：所有者能重新连接；别人看到该找谁
  await repo(PtengineProfiles).update({ id: prof.id }, { status: "reconnect", statusReason: "expired" });
  s = await analysis(id);
  assert.equal(s.state, "reconnect");
  assert.equal(s.reason, "expired");
  assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed]), [["reconnect", true]]);
  const viewer = await app.addMember("viewer");
  await shareAsset(ctx, id, { visibility: "view" });
  const vs = await analysis(id, viewer);
  assert.deepEqual(vs.actions.map((a: any) => [a.kind, a.allowed]), [["reconnect", false]]);
  assert.ok(vs.actions[0].contact.name, "给出档案所有者的名字");
  await repo(PtengineProfiles).update({ id: prof.id }, { status: "connected", statusReason: null });

  // 域名现在不可用
  await repo(Domains).update({ id: d }, { status: "attention" });
  assert.equal((await analysis(id)).state, "domain_issue");
  await repo(Domains).update({ id: d }, { status: "active" });
});

test("block config states：开关关着 → 等待 Ptengine（页面级）；冲突 → 接管；发布人没档案权限 → 有权限的人重新写；写失败带原因；开关打开后补写一次", async () => {
  const prof = await seedProfile("区块态档案");
  const d = await activeDomain("lp.bm-cfg.com", prof.id);
  await covered(d);
  // 开关关着：只算不写
  const id = await newPage("区块态页", [{ id: "hero", name: "首屏" }]);
  await publishOk(id, { domainId: d, path: "/a" });
  await drain();
  let s = await analysis(id);
  assert.equal(s.state, "blocks_waiting_ptengine");
  assert.equal(s.level, "page");
  assert.deepEqual(s.actions, []);
  // 开关打开后：状态行还是 computed → 需要触发一次（retry_blocks），触发后写成
  setSwitch(true);
  try {
    s = await analysis(id);
    assert.equal(s.state, "blocks_pending");
    assert.equal(s.pending, false);
    assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed, a.api]), [["retry_blocks", true, `/landing-pages/${id}/block-config/retry`]]);
    const r = await app.request(`/landing-pages/${id}/block-config/retry`, "POST", {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.state, "blocks_pending");
    assert.equal(r.body.pending, true);
    await drain();
    assert.equal((await analysis(id)).state, "collecting");

    // 冲突：地址上已有别人配的区块
    backend.seedSlpo({ profileId: prof.sid, url: "https://lp.bm-cfg.com/b", deviceType: "PC", name: "别人的", blocks: [{ name: "人工块", yStart: 0, yEnd: 300, elements: [{ selector: ".hero", content: "x", bottom: 300 }] }] });
    const c = await newPage("冲突页", [{ id: "hero", name: "首屏" }]);
    await publishOk(c, { domainId: d, path: "/b" });
    await drain();
    s = await analysis(c);
    assert.equal(s.state, "blocks_conflict");
    assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed, a.api]), [
      ["takeover_blocks", true, `/landing-pages/${c}/block-config/takeover`],
      ["keep_blocks", true, `/landing-pages/${c}/block-config/keep`],
    ]);

    // 发布人对档案只有查看权限 → denied；他自己不能重写（该找档案所有者），所有者重写后写成
    const editor = await app.addMember("editor");
    const e = await newPage("只读发布页", [{ id: "hero", name: "首屏" }], editor);
    await publishOk(e, { domainId: d, path: "/e" }, editor);
    await drain();
    s = await analysis(e, editor);
    assert.equal(s.state, "blocks_denied");
    assert.equal(s.reason, "profile_edit");
    assert.equal(s.actions[0].kind, "retry_blocks");
    assert.equal(s.actions[0].allowed, false);
    assert.ok(s.actions[0].contact.name);
    const editorId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "editor" }))!.userId;
    await shareAsset({ workspaceId: ws, userId: editorId, role: "editor" }, e, { visibility: "edit" });
    const denied = await app.request(`/landing-pages/${e}/block-config/retry`, "POST", {}, editor);
    assert.equal(denied.status, 403, "对档案没有 edit 的人不能触发写");
    assert.equal((await app.request(`/landing-pages/${e}/block-config/retry`, "POST", {})).status, 200);
    await drain();
    assert.equal((await repo(LandingPageBlockConfigs).findOneBy({ pageId: e }))!.status, "written");
    assert.equal((await repo(LandingPageBlockConfigs).findOneBy({ pageId: e }))!.requestedBy, owner);

    // 写失败：带原因、给重试
    await repo(LandingPageBlockConfigs).update({ pageId: e }, { status: "failed", reason: "measure_timeout" });
    s = await analysis(e);
    assert.equal(s.state, "blocks_failed");
    assert.equal(s.reason, "measure_timeout");
    assert.equal(s.actions[0].kind, "retry_blocks");
    // 不在可重写的状态时原样返回
    await repo(LandingPageBlockConfigs).update({ pageId: e }, { status: "written", reason: null });
    const same = await app.request(`/landing-pages/${e}/block-config/retry`, "POST", {});
    assert.equal(same.body.state, "collecting");
  } finally {
    setSwitch(false);
  }
});

test("since-version range uses publishedAt：默认从这一版上线那天（档案时区）到今天；7 天 / 30 天 / 自定义按日期；起点早于上线日标 spansVersions", async () => {
  const p = await readyPage("lp.bm-range.com");
  // 这一版上线在东京时间 2026-11-02 05:00（UTC 11-01 20:00）
  const st = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!;
  await repo(LandingPageVersions).update({ pageId: p.id, version: st.version }, { publishedAt: Date.parse("2026-11-01T20:00:00Z") });
  const today = tokyoDay(Date.now());
  backend.calls.length = 0;
  let r = await metrics(p.id, "device=pc");
  assert.deepEqual(r.range, { kind: "since_version", from: "2026-11-02", to: today, spansVersions: false });
  const call = dataQueries("page_block_metrics")[0]!;
  assert.deepEqual(call.body.params.timeRange, { key: "custom", startTime: "2026-11-02", endTime: today });
  assert.deepEqual(call.body.params.pageUrls, [p.url]);
  assert.deepEqual(call.body.params.deviceType, ["pc"]);
  assert.equal(call.body.profile_id, p.prof.sid);
  assert.deepEqual(dataQueries("page_insight")[0]!.body.params.timeRange, { key: "custom", startTime: "2026-11-02", endTime: today });

  r = await metrics(p.id, "device=pc&range=7d");
  assert.deepEqual(r.range, { kind: "7d", from: addDays(today, -6), to: today, spansVersions: addDays(today, -6) < "2026-11-02" });
  r = await metrics(p.id, "device=phone&range=30d");
  assert.deepEqual(r.range, { kind: "30d", from: addDays(today, -29), to: today, spansVersions: true });
  r = await metrics(p.id, "device=pc&range=custom&from=2026-10-20&to=2026-10-25");
  assert.deepEqual(r.range, { kind: "custom", from: "2026-10-20", to: "2026-10-25", spansVersions: true });
  // 自定义范围不完整 / 倒过来 / 日期不存在 → 400
  for (const qs of ["range=custom&from=2026-10-20", "range=custom&from=2026-10-25&to=2026-10-20", "range=custom&from=2026-02-30&to=2026-03-01"]) {
    const bad = await app.request(`/landing-pages/${p.id}/block-metrics?device=pc&${qs}`);
    assert.equal(bad.status, 400, qs);
    assert.equal(bad.body.code, "invalid_range");
  }
  // 以前的版本只能看它在线的那段
  assert.equal((await app.request(`/landing-pages/${p.id}/block-metrics?device=pc&version=99`)).body.code, "invalid_version");
});

test("metrics mapped by data-pt-block with page average：Ptengine 按块名返回，对回 data-pt-block；全页平均（停留按曝光加权）、页面级指标、选了转化目标时的转化率", async () => {
  const p = await readyPage("lp.bm-map.com", [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "cta", name: "行动" }]);
  const sid = p.prof.sid;
  backend.devicePv.set(`${sid}|${handleUrl(p.url)}|pc`, 1000);
  const goal = "3941887a-ec17-4dc5-919e-777a2dd2ad0b";
  backend.goals.push({ goal_id: goal, name: "购买" });
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 1000, exits: 200, staySec: 4, cv: { [goal]: 0.05 } });
  backend.blockData.set(blockKey(sid, p.url, "pc", "痛点"), { impressions: 600, exits: 150, staySec: 8, cv: { [goal]: 0.08 } });
  backend.blockData.set(blockKey(sid, p.url, "pc", "行动"), { impressions: 300, exits: 30, staySec: 12, cv: { [goal]: 0.2 } });
  backend.pageData.set(`${sid}|${handleUrl(p.url)}`, { visits: 900, pv: 1200, visitors: 800, avgDuration: 35.5, bounceRate: 0.42, exitRate: 0.6, cv: { [goal]: 0.07 } });
  const r = await metrics(p.id, "device=pc");
  assert.equal(r.level, "blocks");
  assert.equal(r.fallback, null);
  assert.equal(r.version, 1);
  assert.deepEqual(
    r.blocks.map((b: any) => [b.id, b.name, b.status, b.isNew, b.metrics?.impressions, b.metrics?.impressionRate, b.metrics?.exitRate, b.metrics?.avgStaySec, b.metrics?.conversionRate]),
    [
      ["hero", "首屏", "ok", false, 1000, 1, 0.2, 4, null],
      ["pain", "痛点", "ok", false, 600, 0.6, 0.15, 8, null],
      ["cta", "行动", "ok", false, 300, 0.3, 0.03, 12, null],
    ],
  );
  // 全页平均：比率算术平均；停留按曝光加权 (4×1000 + 8×600 + 12×300) / 1900
  assert.equal(r.average.impressionRate, Math.round(((1 + 0.6 + 0.3) / 3) * 10_000) / 10_000);
  assert.equal(r.average.exitRate, Math.round(((0.2 + 0.15 + 0.03) / 3) * 10_000) / 10_000);
  assert.equal(r.average.avgStaySec, Math.round(((4 * 1000 + 8 * 600 + 12 * 300) / 1900) * 10_000) / 10_000);
  assert.deepEqual(r.page, { visits: 900, pv: 1200, visitors: 800, avgDurationSec: 35.5, bounceRate: 0.42, exitRate: 0.6, conversionRate: null });
  assert.equal(r.insufficient, false);
  assert.equal(r.previous, null, "第一版没有上一版");
  assert.ok(r.fetchedAt > 0);
  // 选了转化目标：区块转化率、页面转化率
  const g = await metrics(p.id, `device=pc&goal=${goal}`);
  assert.deepEqual(g.blocks.map((b: any) => b.metrics.conversionRate), [0.05, 0.08, 0.2]);
  assert.equal(g.page.conversionRate, 0.07);
  assert.equal(g.average.conversionRate, 0.11);
  assert.deepEqual(dataQueries("page_block_metrics").at(-1)!.body.params.conversions, [goal]);
  assert.equal((await app.request(`/landing-pages/${p.id}/block-metrics?device=pc&goal=x;drop`)).body.code, "invalid_goal");
  // Ptengine 认不出的转化目标（metadata.warnings 列出编号）→ 400 invalid_goal
  const unknown = await app.request(`/landing-pages/${p.id}/block-metrics?device=pc&goal=0b8a7c6d-0000-4000-8000-000000000000`);
  assert.equal(unknown.status, 400, unknown.text);
  assert.equal(unknown.body.code, "invalid_goal");
  // 手机：配置里的是手机那份（同名块），这段时间没人看到 → no_data
  const ph = await metrics(p.id, "device=phone");
  assert.equal(ph.level, "blocks");
  assert.deepEqual(ph.blocks.map((b: any) => [b.id, b.status, b.metrics]), [["hero", "no_data", null], ["pain", "no_data", null], ["cta", "no_data", null]]);
  assert.equal(ph.insufficient, true);
});

test("sample under 100 flagged：曝光不到 100 的块标 low_sample（数字照给）；全部不到 100 时整页 insufficient", async () => {
  const p = await readyPage("lp.bm-sample.com");
  const sid = p.prof.sid;
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 150, exits: 10, staySec: 3 });
  backend.blockData.set(blockKey(sid, p.url, "pc", "痛点"), { impressions: 99, exits: 5, staySec: 6 });
  let r = await metrics(p.id, "device=pc");
  assert.deepEqual(r.blocks.map((b: any) => [b.id, b.status, b.metrics.impressions]), [["hero", "ok", 150], ["pain", "low_sample", 99]]);
  assert.equal(r.insufficient, false);
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 40, exits: 10, staySec: 3 });
  r = await metrics(p.id, "device=pc&fresh=1");
  assert.deepEqual(r.blocks.map((b: any) => b.status), ["low_sample", "low_sample"]);
  assert.equal(r.insufficient, true);
});

test("new block has no data：改版加了一块 → isNew、没有数据；上一版的区块数据在写入新配置前冻结，与上一版对比；以前的版本看冻结的数据", async () => {
  const p = await readyPage("lp.bm-new.com");
  const sid = p.prof.sid;
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 800, exits: 100, staySec: 5 });
  backend.blockData.set(blockKey(sid, p.url, "pc", "痛点"), { impressions: 500, exits: 200, staySec: 7 });
  // 改版：加一块 FAQ
  await editPage(p.id, p.url, [{ id: "hero", name: "首屏" }, { id: "faq", name: "常见问题" }, { id: "pain", name: "痛点" }]);
  setSwitch(true);
  try {
    // 真实流程：lp_block_config 覆盖 Ptengine 里的配置之前先冻结上一版（blocks.ts runBlockConfig → freezeVersionMetrics）
    await publishOk(p.id);
    await drain();
  } finally {
    setSwitch(false);
  }
  const v1 = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!;
  assert.ok(v1.blockMetricsSha, "上一版冻结了");
  await age(p.id);
  // 第二版上线后：首屏数据变了，常见问题还没人看到
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 900, exits: 90, staySec: 6 });
  backend.blockData.delete(blockKey(sid, p.url, "pc", "痛点"));
  backend.pageData.set(`${sid}|${handleUrl(p.url)}`, { visits: 500, pv: 600, visitors: 450, avgDuration: 20, bounceRate: 0.5, exitRate: 0.5 });
  const r = await metrics(p.id, "device=pc");
  assert.equal(r.version, 2);
  assert.deepEqual(
    r.blocks.map((b: any) => [b.id, b.isNew, b.status, b.metrics?.impressions ?? null, b.previous?.impressions ?? null]),
    [
      ["hero", false, "ok", 900, 800],
      ["faq", true, "no_data", null, null],
      ["pain", false, "no_data", null, 500],
    ],
  );
  assert.equal(r.previous.version, 1);
  assert.ok(r.previous.frozenAt > 0);
  assert.equal(r.previous.average.impressions, 650);
  assert.deepEqual(r.previous.page, { visits: 500, pv: 600, visitors: 450, avgDurationSec: 20, bounceRate: 0.5, exitRate: 0.5, conversionRate: null });
  // 看上一版：用冻结的数据，时间是它在线的那几天，不再问 Ptengine 的区块数据
  const before = dataQueries("page_block_metrics").length;
  const old = await metrics(p.id, "device=pc&version=1");
  assert.equal(old.version, 1);
  assert.equal(old.level, "blocks");
  assert.deepEqual(old.blocks.map((b: any) => [b.id, b.metrics?.impressions ?? null]), [["hero", 800], ["pain", 500]]);
  assert.equal(dataQueries("page_block_metrics").length, before);
  assert.equal((await app.request(`/landing-pages/${p.id}/block-metrics?device=pc&version=1&range=7d`)).body.code, "invalid_range");
  // 已冻结的不再取
  await BM.freezeVersionMetrics(ws, { pageId: p.id, version: 1, profileAssetId: p.prof.id, sid, url: p.url, configSha: "x" });
  assert.equal((await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha, v1.blockMetricsSha);
});

test("falls back to page level when blocks unmatched：Ptengine 里的区块被人改名 / 删掉 → 页面级 + unmatched；区块配置不是 written 时也只给页面级", async () => {
  const p = await readyPage("lp.bm-unmatched.com");
  const sid = p.prof.sid;
  backend.pageData.set(`${sid}|${handleUrl(p.url)}`, { visits: 50, pv: 60, visitors: 40, avgDuration: 10, bounceRate: 0.3, exitRate: 0.4 });
  for (const c of backend.slpo.values()) if (c.profileId === sid) for (const b of c.blocks) b.name = `人工-${b.name}`;
  backend.blockData.set(blockKey(sid, p.url, "pc", "人工-首屏"), { impressions: 999, exits: 1, staySec: 1 });
  let r = await metrics(p.id, "device=pc");
  assert.equal(r.level, "page");
  assert.equal(r.fallback, "unmatched");
  assert.deepEqual(r.blocks, []);
  assert.equal(r.page.pv, 60);
  assert.equal(r.insufficient, true, "页面浏览不到 100");
  // 区块配置被删光（issues：没有任何区块配置）同样退到页面级
  for (const [k, c] of backend.slpo) if (c.profileId === sid) backend.slpo.delete(k);
  r = await metrics(p.id, "device=pc&fresh=1");
  assert.equal(r.fallback, "no_config", "Ptengine 里一份配置都没有，与对不上区分开");
  // 区块配置冲突待定、Ptengine 里也不是这一版的配置：页面级，原因是状态
  await repo(LandingPageBlockConfigs).update({ pageId: p.id }, { status: "conflict", writtenVersion: null, writtenConfigSha: null });
  backend.calls.length = 0;
  r = await metrics(p.id, "device=pc");
  assert.equal(r.level, "page");
  assert.equal(r.fallback, "blocks_conflict");
  assert.equal(dataQueries("page_block_metrics").length, 0, "不问区块数据");
  assert.equal(r.state.state, "blocks_conflict");
});

test("profile view required：对页面有 view、看不到档案的人 → no_access（该找档案所有者），不给数据也不问 Ptengine；看不到页面 → 404", async () => {
  const p = await readyPage("lp.bm-access.com");
  await shareAsset(ctx, p.prof.id, { visibility: "private" });
  await shareAsset(ctx, p.id, { visibility: "view" });
  const member = await app.addMember("member");
  const s = await analysis(p.id, member);
  assert.equal(s.state, "no_access");
  assert.equal(s.profile, null);
  assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed]), [["request_access", false]]);
  assert.ok(s.actions[0].contact.name);
  backend.calls.length = 0;
  const r = await metrics(p.id, "device=pc", member);
  assert.equal(r.level, "none");
  assert.equal(r.fallback, "no_access");
  assert.equal(r.page, null);
  assert.equal(dataQueries().length, 0);
  // 页面本身设成私有：看不到页面 → 404
  await shareAsset(ctx, p.id, { visibility: "private" });
  assert.equal((await app.request(`/landing-pages/${p.id}/block-metrics?device=pc`, "GET", undefined, member)).status, 404);
  assert.equal((await app.request(`/landing-pages/${p.id}/analysis`, "GET", undefined, member)).status, 404);
  await shareAsset(ctx, p.prof.id, { visibility: "view" });
});

test("forged sid in body rejected：接口不收调用方给的站点；取数一律用页面所在域名的档案 sid；正文里塞别的站点经代理也被拒", async () => {
  const p = await readyPage("lp.bm-forged.com");
  for (const qs of ["sid=site0009", "profile_id=site0009", "profileId=site0009"]) {
    const r = await app.request(`/landing-pages/${p.id}/block-metrics?device=pc&${qs}`);
    assert.equal(r.status, 400, qs);
  }
  backend.calls.length = 0;
  await metrics(p.id, "device=pc&fresh=1");
  assert.ok(dataQueries().length >= 2);
  for (const c of dataQueries()) {
    assert.equal(c.body.profile_id, p.prof.sid);
    assert.equal(c.headers.sid, p.prof.sid);
  }
  const prof = await loadProfile(ctx, p.prof.id, "view");
  await assert.rejects(
    callProfileJson(ctx, prof, { kind: "rest", method: "POST", path: "/api/v1/data-query", body: { profile_id: "site0009", scenario: "page_block_metrics", params: { pageUrls: [p.url], deviceType: ["pc"] } } }),
    (e: any) => e.status === 403,
  );
});

test("cache shared and invalidated across nodes（单节点部分）：同参数 5 分钟内不同的人共用一份、不再问 Ptengine；刷新（fresh）整页失效重取", async () => {
  const p = await readyPage("lp.bm-cache.com");
  clearLiveCache();
  backend.calls.length = 0;
  const a = await metrics(p.id, "device=pc");
  const n = dataQueries().length;
  assert.equal(n, 2, "区块 + 页面级各一次");
  const viewer = await app.addMember("viewer");
  await shareAsset(ctx, p.id, { visibility: "view" });
  const b = await metrics(p.id, "device=pc", viewer);
  assert.equal(dataQueries().length, n, "另一个人同参数命中缓存");
  assert.equal(b.fetchedAt, a.fetchedAt);
  await metrics(p.id, "device=phone");
  assert.equal(dataQueries().length, n + 1, "换设备只多问区块（页面级同参数）");
  const c = await metrics(p.id, "device=pc&fresh=1");
  assert.equal(dataQueries().length, n + 3, "刷新：区块 + 页面级重取");
  assert.ok(c.fetchedAt >= a.fetchedAt);
});

test("reconnect state on credential rejected：取数时 Ptengine 说凭证不认了 → 档案标需要重新连接，返回 reconnect 状态；没开通新版分析 → 记到档案、返回 v5_not_enabled", async () => {
  const p = await readyPage("lp.bm-reconnect.com");
  backend.v5Off.add(p.prof.sid);
  let r = await metrics(p.id, "device=pc&fresh=1");
  assert.equal(r.level, "none");
  assert.equal(r.state.state, "v5_not_enabled");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id: p.prof.id }))!.v5Status, "not_enabled");
  backend.v5Off.delete(p.prof.sid);
  await repo(PtengineProfiles).update({ id: p.prof.id }, { v5Status: "enabled" });

  backend.valid.delete(p.prof.token);
  r = await metrics(p.id, "device=pc&fresh=1");
  assert.equal(r.level, "none");
  assert.equal(r.state.state, "reconnect");
  assert.equal(r.state.reason, "rejected");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id: p.prof.id }))!.status, "reconnect");
});

test("freeze before overwrite survives a reconnect in between：上一版写进 Ptengine 后，改版时档案恰好要重新连接（不冻结也不覆盖）→ 连上后再发布前先冻结上一版、再整份覆盖；上一版区块级 previous 有值", async () => {
  const p = await readyPage("lp.bm-freeze-reconnect.com");
  const sid = p.prof.sid;
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 700, exits: 70, staySec: 4 });
  backend.blockData.set(blockKey(sid, p.url, "pc", "痛点"), { impressions: 300, exits: 90, staySec: 6 });
  await editPage(p.id, p.url, [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "faq", name: "常见问题" }]);
  setSwitch(true);
  try {
    await repo(PtengineProfiles).update({ id: p.prof.id }, { status: "reconnect", statusReason: "expired" });
    await publishOk(p.id);
    await drain();
    const mid = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!;
    assert.equal(mid.status, "reconnect");
    assert.equal(mid.writtenVersion, 1, "Ptengine 里仍是第 1 版的配置");
    const marker = JSON.parse(await getBlobText(ws, (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha!));
    assert.equal(marker.unavailable, "reconnect", "档案要重新连接时只记原因、不取数");
    assert.equal(marker.devices, undefined);
    // 连上之后：先冻结第 1 版，再写第 2 版
    await repo(PtengineProfiles).update({ id: p.prof.id }, { status: "connected", statusReason: null });
    await B.queueBlockConfig({ workspaceId: ws, userId: owner, role: "owner" }, p.id);
    await drain();
  } finally {
    setSwitch(false);
  }
  const st = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!;
  assert.equal(st.status, "written");
  assert.equal(st.writtenVersion, 2);
  const frozen1 = JSON.parse(await getBlobText(ws, (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha!));
  assert.ok(frozen1.devices, "连上后覆盖前重新冻结了第 1 版（reconnect 不算定论）");
  await age(p.id);
  const r = await metrics(p.id, "device=pc");
  assert.equal(r.version, 2);
  assert.deepEqual(
    r.blocks.map((b: any) => [b.id, b.previous?.impressions ?? null]),
    [
      ["hero", 700],
      ["pain", 300],
      ["faq", null],
    ],
  );
});

test("freeze hook gating：开关关着时不冻结（也不覆盖）；冻结暂时失败计入任务失败次数、退避重排且先不覆盖，连续 MEASURE_FAILS_MAX 次后放行写入", async () => {
  const p = await readyPage("lp.bm-freeze-gate.com");
  const sid = p.prof.sid;
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 600, exits: 60, staySec: 4 });
  // 开关关着：改版发布 → 只算区块清单，不冻结、不问 Ptengine 区块数据
  await editPage(p.id, p.url, [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "cta", name: "行动" }]);
  const before = dataQueries("page_block_metrics").length;
  await publishOk(p.id);
  await drain();
  assert.equal((await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha ?? null, null, "开关关着不冻结");
  assert.equal(dataQueries("page_block_metrics").length, before);
  const off = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!;
  assert.equal(off.status, "computed");
  assert.equal(off.writtenVersion, 1, "Ptengine 里仍是第 1 版");
  // 开关打开、Ptengine 的数据接口暂时不通：冻结失败 → 退避重排，不覆盖
  setSwitch(true);
  backend.dataQueryError = { status: 502, code: "BAD_GATEWAY", times: 1000, sid };
  try {
    const r1 = await B.runBlockConfig(ws, p.id, JSON.stringify({ by: owner }));
    assert.equal(r1.status, "retry");
    assert.equal(r1.retry!.fails, 1);
    assert.equal((await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!.writtenVersion, 1, "冻结没成先不覆盖");
    const r2 = await B.runBlockConfig(ws, p.id, JSON.stringify({ by: owner, fails: 1 }));
    assert.equal(r2.status, "retry");
    assert.equal(r2.retry!.fails, 2);
    // 第 MEASURE_FAILS_MAX 次仍失败：放行写入（上一版的区块级对比缺失，页面级照常）
    // 第 MEASURE_FAILS_MAX 次（attempt = fails 由同一计数驱动）：冻结函数记 transient_exhausted 后正常返回 → 放行写入（上一版区块级对比缺失，页面级照常）
    const r3 = await B.runBlockConfig(ws, p.id, JSON.stringify({ by: owner, fails: B.MEASURE_FAILS_MAX - 1 }));
    assert.equal(r3.status, "written");
    const st = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!;
    assert.equal(st.writtenVersion, 2);
    const v1 = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!;
    assert.ok(v1.blockMetricsSha, "到上限也记一份（原因）");
    const { getBlobText } = await import("../server/blobs/store.ts");
    assert.equal(JSON.parse(await getBlobText(ws, v1.blockMetricsSha!)).unavailable, "transient_exhausted");
  } finally {
    backend.dataQueryError = null;
    setSwitch(false);
  }
});

test("publishedAt only restarts when the live version changes：原样再发布不重置采集中；v1 → v2 → v1 回滚是一段新的在线，冻结按「版本 + 这段起点」重新冻结覆盖", async () => {
  const p = await readyPage("lp.bm-rollback.com");
  const at1 = Number((await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.publishedAt);
  // 原样再发布：同一版，上线时间不动，状态仍是就绪（不回到采集中）
  const again = await publishOk(p.id);
  assert.equal(again.version, 1);
  assert.equal(Number((await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.publishedAt), at1);
  assert.equal((await analysis(p.id)).state, "ready");
  const v1 = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!;
  assert.equal(v1.liveUrl, p.url);
  // 改版 v2（覆盖前冻结 v1，起点 at1）
  await editPage(p.id, p.url, [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点改" }]);
  setSwitch(true);
  try {
    await publishOk(p.id);
    await drain();
    const f1 = JSON.parse(await getBlobText(ws, (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha!));
    assert.equal(f1.since, at1);
    // 回滚到 v1：v1 的上线时间重新起算
    await new Promise((r) => setTimeout(r, 5));
    await publishOk(p.id, { version: 1 });
    await drain();
    const at1b = Number((await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.publishedAt);
    assert.ok(at1b > at1, "回滚是新的一段在线");
    assert.equal((await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!.writtenVersion, 1);
    // 再发 v2：覆盖前按 v1 这一段（起点 at1b）重新冻结，覆盖旧的
    await new Promise((r) => setTimeout(r, 5));
    await publishOk(p.id, { version: 2 });
    await drain();
    const f1b = JSON.parse(await getBlobText(ws, (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha!));
    assert.equal(f1b.since, at1b);
  } finally {
    setSwitch(false);
  }
});

test("previous only at the same address：上一版不在现在这个地址 → 不给上一版页面级与区块级对比", async () => {
  const p = await readyPage("lp.bm-moved.com");
  backend.blockData.set(blockKey(p.prof.sid, p.url, "pc", "首屏"), { impressions: 500, exits: 50, staySec: 4 });
  await editPage(p.id, p.url, [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "faq", name: "常见问题" }]);
  setSwitch(true);
  try {
    await publishOk(p.id, { domainId: p.domainId, path: "/moved" });
    await drain();
  } finally {
    setSwitch(false);
  }
  await age(p.id);
  const r = await metrics(p.id, "device=pc");
  assert.equal(r.version, 2);
  assert.equal(r.previous.version, 1);
  assert.equal(r.previous.page, null, "上一版在别的地址");
  assert.equal(r.previous.frozenAt, null);
  assert.ok(r.blocks.every((b: any) => b.previous === null));
});

test("freeze keeps raw counts with profile goals：冻结带档案转化目标（Kumi 表单提交在前、最多 20 个），上一版区块对比也有转化率；只在线一天以内的上一版标 overlap", async () => {
  const p = await readyPage("lp.bm-freeze-goals.com");
  const sid = p.prof.sid;
  const g = "7f1c2b9e-1111-4222-8333-944455556666";
  backend.goals.push({ goal_id: g, name: "kumi_form_submit" });
  backend.devicePv.set(`${sid}|${handleUrl(p.url)}|pc`, 2000);
  backend.blockData.set(blockKey(sid, p.url, "pc", "首屏"), { impressions: 1000, exits: 100, staySec: 5, cv: { [g]: 0.04 } });
  await editPage(p.id, p.url, [{ id: "hero", name: "首屏" }, { id: "faq", name: "常见问题" }]);
  setSwitch(true);
  try {
    await publishOk(p.id);
    await drain();
  } finally {
    setSwitch(false);
  }
  const f = JSON.parse(await getBlobText(ws, (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha!));
  assert.equal(f.goals[0], g, "Kumi 表单提交排在最前");
  assert.ok(f.goals.length <= 20);
  const hero = f.devices.pc.rows.find((x: any) => x.id === "hero");
  assert.deepEqual([hero.impressions, hero.exits, hero.devicePv, hero.goals[g]], [1000, 100, 2000, { count: 40, rate: 0.04 }]);
  await age(p.id);
  const r = await metrics(p.id, `device=pc&goal=${g}`);
  const prev = r.blocks.find((b: any) => b.id === "hero").previous;
  assert.deepEqual([prev.impressionRate, prev.exitRate, prev.conversionRate], [0.5, 0.05, 0.04]);
  // 两版在同一天上线：上一版的日期就是那一天，标 overlap
  assert.equal(r.previous.overlap, true);
  assert.equal(r.previous.from, r.previous.to);
});

test("freeze retry rules：UPSTREAM_ERROR 可重试到上限后记 transient_exhausted；INTERNAL_ERROR 只重试一次；参数错误直接记上游错误码；信封 retryable 优先", async () => {
  assert.equal(upstreamRetry({ status: "error", error: { code: "INTERNAL_ERROR", retryable: false } }, 201), "no");
  assert.equal(upstreamRetry({ status: "error", error: { code: "INVALID_PARAMS", retryable: true } }, 201), "yes");
  assert.equal(upstreamRetry({ status: "error", error: { code: "UPSTREAM_ERROR" } }, 201), "yes");
  assert.equal(upstreamRetry({ status: "error", error: { code: "TIMEOUT" } }, 201), "yes");
  assert.equal(upstreamRetry({ status: "error", error: { code: "LLM_ERROR" } }, 201), "yes");
  assert.equal(upstreamRetry({ status: "error", error: { code: "INTERNAL_ERROR" } }, 201), "once");
  assert.equal(upstreamRetry({ status: "error", error: { code: "INVALID_PARAMS" } }, 201), "no");
  const run = async (host: string, code: string, attempts: number[]) => {
    const p = await readyPage(host);
    const st = (await repo(LandingPageBlockConfigs).findOneBy({ pageId: p.id }))!;
    const cfg = { pageId: p.id, version: st.writtenVersion!, profileAssetId: st.profileAssetId, sid: st.sid, url: st.url, configSha: st.writtenConfigSha! };
    const out: string[] = [];
    for (const attempt of attempts) {
      backend.dataQueryError = { status: 201, code, times: 1, sid: p.prof.sid };
      try {
        await BM.freezeVersionMetrics(ws, cfg, { attempt });
        const sha = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!.blockMetricsSha;
        out.push(sha ? JSON.parse(await getBlobText(ws, sha)).unavailable : "none");
      } catch (e: any) {
        out.push(e.name);
      } finally {
        backend.dataQueryError = null;
      }
    }
    return out;
  };
  assert.deepEqual(await run("lp.bm-retry-up.com", "UPSTREAM_ERROR", [0, B.MEASURE_FAILS_MAX - 1]), ["FreezeTransient", "transient_exhausted"]);
  assert.deepEqual(await run("lp.bm-retry-int.com", "INTERNAL_ERROR", [0, 1]), ["FreezeTransient", "transient_exhausted"]);
  assert.deepEqual(await run("lp.bm-retry-bad.com", "INVALID_PARAMS", [0]), ["INVALID_PARAMS"]);
});

test("v5 recheck and domain visibility：档案标着未开通且检查已久 → 取数时顺带只读探测；对档案有 view 的人能手动只读重新检查（每分钟一次）；看不到域名的人拿不到域名 id、打开域名时该找域名所有者", async () => {
  const p = await readyPage("lp.bm-v5.com");
  await repo(PtengineProfiles).update({ id: p.prof.id }, { v5Status: "not_enabled", v5CheckedAt: Date.now() - 3_600_000 });
  const r = await metrics(p.id, "device=pc");
  assert.equal(r.state.state, "ready", "顺带探测后发现已开通");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id: p.prof.id }))!.v5Status, "enabled");
  // 刚检查过（检查时间新）就不顺带探测
  await repo(PtengineProfiles).update({ id: p.prof.id }, { v5Status: "not_enabled", v5CheckedAt: Date.now() });
  assert.equal((await metrics(p.id, "device=pc")).state.state, "v5_not_enabled");
  // 查看者手动只读重新检查
  await shareAsset(ctx, p.id, { visibility: "view" });
  const viewer = await app.addMember("viewer");
  await _resetRateLimitsForTests("lp-v5-recheck");
  const s = await analysis(p.id, viewer);
  assert.deepEqual(s.actions.map((a: any) => [a.kind, a.allowed, a.api ?? null]), [["enable_v5", true, null], ["recheck_v5", true, `/landing-pages/${p.id}/analysis/recheck`]]);
  const rc = await app.request(`/landing-pages/${p.id}/analysis/recheck`, "POST", {}, viewer);
  assert.equal(rc.status, 200, rc.text);
  assert.equal(rc.body.state, "ready");
  await repo(PtengineProfiles).update({ id: p.prof.id }, { v5Status: "not_enabled", v5CheckedAt: Date.now() });
  const again = await app.request(`/landing-pages/${p.id}/analysis/recheck`, "POST", {}, viewer);
  assert.equal(again.status, 429);
  assert.equal(again.body.code, "lp_v5_recheck_throttled");
  await repo(PtengineProfiles).update({ id: p.prof.id }, { v5Status: "enabled" });
  // 域名设成私有：查看者只看到主机名；域名不可用时「打开域名」不能做、该找域名所有者
  await shareAsset(ctx, p.domainId, { visibility: "private" });
  const hidden = await analysis(p.id, viewer);
  assert.deepEqual(hidden.domain, { id: null, host: "lp.bm-v5.com" });
  await repo(Domains).update({ id: p.domainId }, { status: "attention" });
  const di = await analysis(p.id, viewer);
  assert.equal(di.state, "domain_issue");
  assert.deepEqual(di.actions.map((a: any) => [a.kind, a.allowed]), [["open_domain", false]]);
  assert.ok(di.actions[0].contact.name);
  assert.deepEqual((await analysis(p.id)).actions.map((a: any) => [a.kind, a.allowed]), [["open_domain", true]]);
  await repo(Domains).update({ id: p.domainId }, { status: "active" });
});

