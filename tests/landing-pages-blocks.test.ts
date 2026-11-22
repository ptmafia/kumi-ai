/**
 * 落地页的区块标记、区块清单、Ptengine 区块配置（后台任务 lp_block_config）与信标的 ptengine.track（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 12；检查点 CP-4、CP-8）。
 * 假 Cloudflare（脚本 + 自定义主机名 + KV）+ 假 DNS 文件 + 假 Ptengine 后端（tests/helpers/fake-ptengine-backend.ts，含 LPO 区块配置三个接口）。sqlite 与 pg 都跑。
 * 双节点「做到一半节点死了」在 tests/landing-pages-blocks-cluster.test.ts（只在 pg）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";

const tmp = mkdtempSync(join(tmpdir(), "kumi-lp-blocks-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "lp-blk-token", accountId: "acc-lp-blk", namespace: "ns-lp-blk", zoneId: "zone-lp-blk", kvNamespace: "kv-lp-blk" };
const TARGET = "domains.kumi-lpblk.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lpblk.dev/",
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
await setupTestDb("lp-blocks");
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
const { Memberships, Domains, LandingPages, LandingPageVersions, LandingPageBlockConfigs, PtengineProfiles, Audit } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const B = await import("../server/landing-pages/blocks.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { getBlobText } = await import("../server/blobs/store.ts");
const { createAsset, shareAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
const { callInternalGraphql } = await import("../server/integrations/ptengine/proxy.ts");
const { LPO_CONFIGS_QUERY, LPO_CREATE_MUTATION, LPO_SAVE_MUTATION } = await import("../server/integrations/ptengine/client.ts");
const { beaconScript } = await import("../server/landing-pages/compile.ts");
const { handoffSource } = await import("../server/plans/wireframe.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { _setSchedulerClock, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await B.registerBlockConfigJob();

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const setSwitch = (on: boolean) => {
  if (on) process.env.PTENGINE_BLOCK_CONFIG_WRITE = "on";
  else delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
};
const lpoCalls = () => backend.calls.filter((c) => /LpoConfig/.test(String(c.body?.query ?? "")));
const lpoWrites = () => backend.calls.filter((c) => /createLpoConfig|saveLpoConfig/.test(String(c.body?.query ?? "")));
async function drain(): Promise<void> {
  await _resetRateLimitsForTests("ptengine");
  for (let i = 0; i < 80 && (await _tickSchedulerOnce(T)) > 0; i++);
}

const dns: Record<string, unknown> = {};
function prove(host: string) {
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
}
/** 添加并走到「已连接」（as：以别的成员添加） */
async function activeDomain(host: string, profileAssetId: string | null = null, as?: { cookie: string }): Promise<string> {
  const r = await app.request("/domains", "POST", { host, ...(profileAssetId ? { profileAssetId } : {}) }, as);
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  prove(host);
  await S.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}
let seq = 0;
/** 一个真实连着假后端的档案（导入账号 ops 看得到这个站点；凭证是假后端认的令牌） */
async function seedProfile(name: string): Promise<{ id: string; sid: string }> {
  const sid = `blk${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}

type Sec = { id: string; name?: string; heading?: string };
/** 一份 v4 源：顶层区块就是这几个 <section>（id 固定，便于比对） */
const source = (title: string, secs: Sec[]) =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  secs
    .map(
      (s) =>
        `<section data-pt-id="${s.id}"${s.name ? ` data-pt-name="${s.name}"` : ""}><div data-pt-type="container" data-pt-id="${s.id}-c" class="min-h-[120px]">` +
        (s.heading ? `<h2 data-pt-type="text" data-pt-id="${s.id}-t" class="text-2xl">${s.heading}</h2>` : `<p data-pt-type="text" data-pt-id="${s.id}-t">${title}</p>`) +
        `</div></section>`,
    )
    .join("") +
  `</body></html>`;
async function newPage(name: string, secs: Sec[], as?: { cookie: string }): Promise<{ id: string }> {
  const r = await app.request("/landing-pages", "POST", { name }, as);
  assert.equal(r.status, 200, r.text);
  const s = await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: source(name, secs) }, as);
  assert.equal(s.status, 200, s.text);
  return { id: r.body.id as string };
}
async function editPage(id: string, name: string, secs: Sec[]): Promise<void> {
  const g = await app.request(`/landing-pages/${id}`);
  assert.equal(g.status, 200, g.text);
  const s = await app.request(`/landing-pages/${id}/draft`, "PUT", { baseRev: g.body.draftRev, source: source(name, secs) });
  assert.equal(s.status, 200, s.text);
}
const publish = (id: string, body: Record<string, unknown> = {}, as?: { cookie: string }) => app.request(`/landing-pages/${id}/publish`, "POST", body, as);
async function publishOk(id: string, body: Record<string, unknown> = {}, as?: { cookie: string }): Promise<any> {
  const r = await publish(id, body, as);
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const siteHtml = (p: { id: string }) => fake.fetchApp(pageScriptName(p.id), "/")!.body;
const stateOf = async (pageId: string) => repo(LandingPageBlockConfigs).findOneBy({ pageId });
const blockAttrs = (html: string) => [...html.matchAll(/data-pt-block="([^"]+)"/g)].map((m) => m[1]);
const configsOf = (sid: string, url: string) => [...backend.lpo.values()].filter((c) => c.profileId === sid && c.url === url).sort((a, b) => a.deviceType.localeCompare(b.deviceType));

test("top-level blocks get stable data-pt-block：成品里每个顶层区块带 data-pt-block=<data-pt-id>，嵌套元素不带；改版后同一块的值不变；源与编辑器不带", async () => {
  const prof = await seedProfile("区块甲站");
  const d = await activeDomain("lp.blocks-mark.com", prof.id);
  const p = await newPage("区块甲", [{ id: "hero", name: "首屏", heading: "标题" }, { id: "pain", heading: "痛点" }]);
  await publishOk(p.id, { domainId: d, path: "/a" });
  const html = siteHtml(p);
  assert.deepEqual(blockAttrs(html), ["hero", "pain"]);
  assert.match(html, /<section[^>]*data-pt-block="hero"/);
  assert.doesNotMatch(html, /<(?:div|h2|p)[^>]*data-pt-block=/, "只有顶层区块带");
  // 成品只多这一个属性：版本里的成品去掉它之后，与同一份源不加标记直接导出的一致（data-pt-id 照旧在）
  assert.match(html, /<section[^>]*data-pt-id="hero"/);
  const ver = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: 1 }))!;
  const doc = core.parse(source("区块甲", [{ id: "hero", name: "首屏", heading: "标题" }, { id: "pain", heading: "痛点" }]));
  core.normalize(doc);
  const plain = (await core.exportDocument(doc)).document;
  assert.equal((await getBlobText(ws, ver.compiledSha!)).replace(/ data-pt-block="[^"]+"/g, ""), plain);
  // 源 / 编辑器草稿不带
  const g = await app.request(`/landing-pages/${p.id}`);
  assert.ok(!String(g.body.draft).includes("data-pt-block"));
  // 改版：中间插一块、改标题——原来的块 id 不变，新块有自己的
  await editPage(p.id, "区块甲", [{ id: "hero", name: "首屏", heading: "新标题" }, { id: "offer", heading: "优惠" }, { id: "pain", heading: "痛点" }]);
  await publishOk(p.id);
  assert.deepEqual(blockAttrs(siteHtml(p)), ["hero", "offer", "pain"]);
  // 不在客户域名上的页面成品也带（同一个编译结果）
  const q = await newPage("区块乙", [{ id: "solo", heading: "只有一块" }]);
  await publishOk(q.id);
  const qv = (await repo(LandingPageVersions).findOneBy({ pageId: q.id, version: 1 }))!;
  assert.deepEqual(blockAttrs(await getBlobText(ws, qv.compiledSha!)), ["solo"]);
  await drain();
  assert.equal(await stateOf(q.id), null, "不在客户域名上：没有区块配置");
});

test("block list versioned in blob：版本行记区块清单（区块名、选择器、对应企划段落）的 sha，内容在对象存储；做成页面时按线框顺序记下企划段落", async () => {
  const p = await newPage("清单页", [{ id: "hero", name: "首屏", heading: "标题" }, { id: "pain", heading: "痛点在这" }, { id: "cta" }]);
  // 做成页面时记下的企划段落 ↔ 区块（server/plans/handoff.ts 写进页面设置 plan.sections）
  const row = (await repo(LandingPages).findOneBy({ id: p.id }))!;
  const settings = JSON.parse(row.settings || "{}");
  settings.plan = { planAssetId: "plan_test", planRev: 1, act: "wireframe", at: 1, digest: "d1", sections: [{ block: "pain", name: "痛点段落" }, { block: "hero", name: "首屏段落" }, { block: "BAD ID", name: "x" }] };
  await repo(LandingPages).update({ id: p.id }, { settings: JSON.stringify(settings) });
  const v = await app.request(`/landing-pages/${p.id}/versions`, "POST", { note: "清单" });
  assert.equal(v.status, 200, v.text);
  const ver = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: v.body.version }))!;
  assert.match(String(ver.blocksSha), /^[a-f0-9]{64}$/);
  const list = JSON.parse(await getBlobText(ws, ver.blocksSha!));
  assert.deepEqual(list, {
    v: 1,
    blocks: [
      { id: "hero", name: "首屏", selector: '[data-pt-block="hero"]', section: "首屏段落" },
      { id: "pain", name: "痛点段落", selector: '[data-pt-block="pain"]', section: "痛点段落" },
      { id: "cta", name: "#3", selector: '[data-pt-block="cta"]', section: null },
    ],
  });
  assert.deepEqual(await B.versionBlocks(ver), list);
  // 线框交接：线框第 i 块 = 页面第 i 个顶层区块（名字与构成逐字一致）；数量对不上不记
  const wf = handoffSource([
    { name: "首屏", html: `<section data-pt-type="section"><div data-pt-type="container"><h1 data-pt-type="text">A</h1></div></section>` },
    { name: "痛点", html: `<section data-pt-type="section"><div data-pt-type="container"><p data-pt-type="text">B</p></div></section>` },
  ]);
  const ids = [...wf.source.matchAll(/<section[^>]*data-pt-id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, 2);
  assert.deepEqual(wf.sections, [{ block: ids[0], name: "首屏" }, { block: ids[1], name: "痛点" }]);
  // 没有区块的版本不存
  assert.equal(await B.storeBlockList(ws, { v: 1, blocks: [] }), null);
});

test("switch off computes without write：开关关着发布只计算、存快照（status computed），不调 Ptengine 任何区块配置接口；内部写被拒、不发出", async () => {
  setSwitch(false);
  const prof = await seedProfile("关开关站");
  const d = await activeDomain("lp.blocks-off.com", prof.id);
  const p = await newPage("关开关页", [{ id: "hero", name: "首屏", heading: "标题" }, { id: "pain", heading: "痛点" }]);
  backend.calls.length = 0;
  const r = await publishOk(p.id, { domainId: d, path: "/off" });
  // 发布结果与原来一致（后台步骤不进结果）
  assert.deepEqual(Object.keys(r).sort(), ["domain", "host", "routes", "tracking", "url", "version"]);
  await drain();
  const st = (await stateOf(p.id))!;
  assert.equal(st.status, "computed");
  assert.equal(st.version, r.version);
  assert.equal(st.sid, prof.sid);
  assert.equal(st.url, "https://lp.blocks-off.com/off/");
  assert.equal(st.blocks, 2);
  assert.equal(st.requestedBy, owner);
  assert.deepEqual(JSON.parse(await getBlobText(ws, st.configSha)), {
    sid: prof.sid,
    url: "https://lp.blocks-off.com/off/",
    version: r.version,
    name: "关开关页",
    blocks: [
      { name: "首屏", selectors: ['[data-pt-block="hero"]'] },
      { name: "痛点", selectors: ['[data-pt-block="pain"]'] },
    ],
  });
  assert.equal(lpoCalls().length, 0, "开关关着不调 Ptengine");
  // 再排一次：同一份结论，不重写状态
  const before = st.updatedAt;
  T += 1000;
  await B.queueBlockConfig(ctx, p.id);
  await drain();
  assert.equal((await stateOf(p.id))!.updatedAt, before);
  // 服务端内部写：开关关着 409、不发出
  const lp = await loadProfile(ctx, prof.id, "edit");
  await assert.rejects(callInternalGraphql(ctx, lp, { query: LPO_SAVE_MUTATION, variables: { input: { id: "lpo_x", name: "x", blocks: [] } } }), (e: any) => e.code === "ptengine_block_config_off");
  assert.equal(lpoCalls().length, 0);
});

test("switch on writes via adapter：开关打开后以发布人的身份写进档案（PC、手机各一份 LPO 配置，选择器 [data-pt-block]），带档案自己的 sid，审计", async () => {
  setSwitch(true);
  try {
    const prof = await seedProfile("写入站");
    const d = await activeDomain("lp.blocks-on.com", prof.id);
    const p = await newPage("写入页", [{ id: "hero", name: "首屏", heading: "标题" }, { id: "pain", heading: "痛点" }]);
    backend.calls.length = 0;
    const r = await publishOk(p.id, { domainId: d, path: "/on" });
    await drain();
    const st = (await stateOf(p.id))!;
    assert.equal(st.status, "written", JSON.stringify(st));
    assert.ok(st.writtenAt);
    const url = "https://lp.blocks-on.com/on/";
    const cfgs = configsOf(prof.sid, url);
    assert.deepEqual(cfgs.map((c) => c.deviceType), ["MOBILE", "PC"]);
    for (const c of cfgs) {
      assert.equal(c.name, "写入页");
      assert.deepEqual(c.blocks, [
        { name: "首屏", selectors: ['[data-pt-block="hero"]'] },
        { name: "痛点", selectors: ['[data-pt-block="pain"]'] },
      ]);
    }
    // 每次调用都带档案自己的 sid（服务端补的身份头）
    assert.ok(lpoCalls().length >= 4);
    assert.ok(lpoCalls().every((c) => c.headers.sid === prof.sid));
    const a = await repo(Audit).findOne({ where: { workspaceId: ws, action: "landing_page.block_config", target: p.id } });
    assert.ok(a);
    assert.equal(a!.userId, owner);
    const detail = JSON.parse(String((a as any).detail ?? "{}"));
    assert.equal(detail.result, "written");
    assert.equal(detail.sid, prof.sid);
    assert.equal(detail.version, r.version);
  } finally {
    setSwitch(false);
  }
});

test("block config job idempotent and overwrites whole set：同一版再排不再调 Ptengine；改版再发布整份覆盖同一份配置，不留旧区块", async () => {
  setSwitch(true);
  try {
    const prof = await seedProfile("覆盖站");
    const d = await activeDomain("lp.blocks-over.com", prof.id);
    const p = await newPage("覆盖页", [{ id: "hero", name: "首屏", heading: "标题" }, { id: "pain", heading: "痛点" }]);
    const v1 = await publishOk(p.id, { domainId: d, path: "/" });
    await drain();
    const url = "https://lp.blocks-over.com/";
    const ids = configsOf(prof.sid, url).map((c) => c.id);
    assert.equal(ids.length, 2);
    // 同一版：重新发布同一版、再排一次 → 一次 Ptengine 调用都没有
    backend.calls.length = 0;
    await publishOk(p.id, { version: v1.version });
    await B.queueBlockConfig(ctx, p.id);
    await drain();
    assert.equal(lpoCalls().length, 0);
    assert.equal((await stateOf(p.id))!.status, "written");
    // 改版：去掉「痛点」、加「优惠」→ 同一份配置（按 id 保存，不新建）整份换成新区块
    await editPage(p.id, "覆盖页", [{ id: "hero", name: "首屏", heading: "标题" }, { id: "offer", heading: "优惠" }]);
    const v2 = await publishOk(p.id);
    assert.ok(v2.version > v1.version);
    await drain();
    const after = configsOf(prof.sid, url);
    assert.deepEqual(after.map((c) => c.id).sort(), [...ids].sort(), "没有新建配置");
    for (const c of after)
      assert.deepEqual(c.blocks, [
        { name: "首屏", selectors: ['[data-pt-block="hero"]'] },
        { name: "优惠", selectors: ['[data-pt-block="offer"]'] },
      ]);
    assert.equal(lpoWrites().filter((c) => /createLpoConfig/.test(c.body.query)).length, 0);
    const st = (await stateOf(p.id))!;
    assert.equal(st.version, v2.version);
    assert.equal(st.status, "written");
    // 下线：状态清掉（没有要写的区块配置）
    assert.equal((await app.request(`/landing-pages/${p.id}/unpublish`, "POST", {})).status, 200);
    await drain();
    assert.equal(await stateOf(p.id), null);
  } finally {
    setSwitch(false);
  }
});

test("forged sid rejected：内部写的 sid 与档案不符被拒；正文只收区块配置字段与 Kumi 选择器；HTTP 代理收不到写接口；Ptengine 回别的档案的配置时不写", async () => {
  setSwitch(true);
  try {
    const prof = await seedProfile("伪造站");
    const other = await seedProfile("别人的站");
    const lp = await loadProfile(ctx, prof.id, "edit");
    backend.calls.length = 0;
    const url = "https://lp.blocks-forged.com/";
    const create = (input: Record<string, unknown>) => callInternalGraphql(ctx, lp, { query: LPO_CREATE_MUTATION, variables: { input } });
    await assert.rejects(create({ profileId: other.sid, url, deviceType: "PC", name: "x", blocks: [] }), (e: any) => e.code === "ptengine_sid_mismatch");
    await assert.rejects(callInternalGraphql(ctx, lp, { query: LPO_CONFIGS_QUERY, variables: { where: [{ profileId: other.sid, url, deviceType: "PC" }] } }), (e: any) => e.code === "ptengine_sid_mismatch");
    // 只收区块配置那几个字段、Kumi 自己的选择器、逐字一致的文档
    await assert.rejects(callInternalGraphql(ctx, lp, { query: LPO_SAVE_MUTATION, variables: { input: { id: "lpo_1", blocks: [], elements: [] } } }), (e: any) => e.code === "ptengine_denied");
    await assert.rejects(create({ profileId: prof.sid, url, deviceType: "PC", name: "x", blocks: [{ name: "a", selectors: ["body"] }] }), (e: any) => e.code === "ptengine_denied");
    await assert.rejects(create({ profileId: prof.sid, url, deviceType: "PC", name: "x", blocks: [], historyHeatmap: "h" }), (e: any) => e.code === "ptengine_denied");
    await assert.rejects(callInternalGraphql(ctx, lp, { query: "mutation saveLpoConfig($input: LpoConfigSavingInput!) { saveLpoConfig(input: $input) deleteLpoBE(input: []) }", variables: { input: { id: "x", blocks: [] } } }), (e: any) => e.code === "ptengine_denied");
    await assert.rejects(callInternalGraphql(ctx, lp, { query: "mutation u($input: PageAnalysisConfigSavingInput!) { updateSlpoConfig(input: $input) }", variables: { input: { id: 1 } } }), (e: any) => e.code === "ptengine_denied");
    // HTTP 代理：写接口一律 403
    const viaProxy = await app.request(`/ptengine/${prof.id}/graphql`, "POST", { query: LPO_SAVE_MUTATION, variables: { input: { id: "lpo_1", name: "x", blocks: [] } } });
    assert.equal(viaProxy.status, 403);
    assert.equal(viaProxy.body.code, "ptengine_denied");
    assert.equal(lpoWrites().length, 0);
    // Ptengine 回来一份别的档案的配置（只认配置 id 的 saveLpoConfig 会写到别人那里）：不写，记 failed
    backend.lpoForeign = true;
    const d = await activeDomain("lp.blocks-forged.com", prof.id);
    const p = await newPage("伪造页", [{ id: "hero", heading: "标题" }]);
    await publishOk(p.id, { domainId: d, path: "/" });
    await drain();
    const st = (await stateOf(p.id))!;
    assert.equal(st.status, "failed");
    assert.equal(st.reason, "FOREIGN_CONFIG");
    assert.equal(lpoWrites().length, 0);
  } finally {
    backend.lpoForeign = false;
    setSwitch(false);
  }
});

test("view-only profile cannot trigger write：发布人对档案只有查看权限 → denied、不写；内部写以他的身份被拒；给了档案 edit 后再发布才写入", async () => {
  setSwitch(true);
  try {
    const prof = await seedProfile("只读档案站");
    const editor = await app.addMember("editor");
    const editorId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "editor" }))!.userId;
    const d = await activeDomain("lp.blocks-view.com", null, editor);
    // 所有者把编辑者的域名绑到档案上（编辑者对档案只有查看权限）
    const bound = await app.request(`/domains/${d}`, "PATCH", { profileAssetId: prof.id });
    assert.equal(bound.status, 200, bound.text);
    const p = await newPage("只读页", [{ id: "hero", heading: "标题" }], editor);
    backend.calls.length = 0;
    await publishOk(p.id, { domainId: d, path: "/" }, editor);
    await drain();
    const st = (await stateOf(p.id))!;
    assert.equal(st.status, "denied");
    assert.equal(st.reason, "profile_edit");
    assert.equal(st.requestedBy, editorId);
    assert.equal(lpoCalls().length, 0);
    // 以编辑者身份直接调内部写：要档案 edit
    const ectx = { workspaceId: ws, userId: editorId, role: "editor" as const };
    const lp = await loadProfile(ectx, prof.id, "view");
    await assert.rejects(callInternalGraphql(ectx, lp, { query: LPO_SAVE_MUTATION, variables: { input: { id: "lpo_1", name: "x", blocks: [] } } }), (e: any) => e.status === 403);
    // 查看者 / API Key 也不行
    await assert.rejects(callInternalGraphql({ ...ctx, apiKeyId: "key_1" }, await loadProfile(ctx, prof.id, "edit"), { query: LPO_SAVE_MUTATION, variables: { input: { id: "lpo_1", name: "x", blocks: [] } } }), (e: any) => e.status === 403);
    assert.equal(lpoWrites().length, 0);
    // 所有者把档案的编辑权限给他之后，他再发布一次就以他的身份写进去
    await shareAsset(ctx, prof.id, { grants: [{ userId: editorId, permission: "edit" }] });
    await publishOk(p.id, {}, editor);
    await drain();
    assert.equal((await stateOf(p.id))!.status, "written");
    assert.equal((await stateOf(p.id))!.requestedBy, editorId);
  } finally {
    setSwitch(false);
  }
});

test("beacon also calls ptengine.track when present：埋点点击在有 window.ptengine 时同时 track(埋点名, 属性)；没有时照常只发信标；表单提交只发信标（kumi_form_submit 由表单运行时在宿主上发）", async () => {
  const html =
    `<!doctype html><html><body><section data-pt-id="hero"><button data-pt-id="btn1" data-pt-track='{"eventName":"cta_click","properties":[{"key":"plan","value":"pro"},{"key":"ref","valueType":"variable","value":"cookie:x"}]}'>立即 <b>购买</b></button>` +
    `<a data-pt-track="plain_link" href="#">看看</a><iframe></iframe></section></body></html>`;
  const run = (withPt: boolean) => {
    const dom = new JSDOM(html, { runScripts: "outside-only" });
    const w = dom.window as any;
    const sent: any[] = [];
    const tracked: any[] = [];
    w.fetch = (_u: string, o: { body: string }) => {
      sent.push(JSON.parse(o.body));
      return Promise.resolve({});
    };
    if (withPt) w.ptengine = { track: (n: string, p: unknown) => tracked.push([n, p]) };
    w.eval(beaconScript("https://kumi.example/api/public/landing-pages/lp_1/events"));
    w.document.querySelector("b").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    w.document.querySelector("a").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    w.dispatchEvent(new w.MessageEvent("message", { data: { __kumiform: 1, type: "submitted", code: "abcdefghij" }, source: w.document.querySelector("iframe").contentWindow }));
    return { sent, tracked };
  };
  const a = JSON.parse(JSON.stringify(run(true)));
  assert.deepEqual(a.sent, [{ kind: "view" }, { kind: "click", key: "cta_click" }, { kind: "click", key: "plain_link" }, { kind: "submit", key: "abcdefghij" }]);
  assert.deepEqual(a.tracked, [
    ["cta_click", { plan: "pro", label: "立即 购买", id: "btn1" }],
    ["plain_link", { label: "看看" }],
  ]);
  const b = JSON.parse(JSON.stringify(run(false)));
  assert.deepEqual(b, { sent: a.sent, tracked: [] });
  // 表单运行时的内置事件在宿主上统一叫 kumi_form_submit / kumi_form_step_complete（嵌入脚本里同一份）
  const runtime = readFileSync(new URL("../server/forms/runtime.generated.ts", import.meta.url), "utf8");
  assert.ok(runtime.includes("kumi_form_"), "内置事件名 kumi_form_<trigger>");
  assert.ok(!readFileSync(new URL("../server/forms/runtime/src/index.ts", import.meta.url), "utf8").includes("name: `kumi-form:${trigger}`"), "旧的 kumi-form:<trigger> 不再派发");
});
