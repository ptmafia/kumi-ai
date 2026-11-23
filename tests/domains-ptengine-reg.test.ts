/**
 * Ptengine 采集登记（ptengineReg；计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 6；设计 2026-11-22-domains.md §3.5、§5；检查点 CP-1 / CP-2 / CP-3）。
 * 假 Cloudflare + 假 DNS 文件（域名本身的检测）+ 假 Ptengine 后端（tests/helpers/fake-ptengine-backend.ts，含 §5 三个接口草案）。sqlite 与 pg 都跑。
 * - 添加 / 绑定档案时按档案的采集域名算：上级域名命中 → covered；没命中 → needs_action（记要登记的主域）；
 * - 「重新检查」重新取档案的采集域名再比（跨节点 10 秒一次）；凭证失效 → 说明要重新连接；
 * - 添加 24 小时后仍是 needs_action 提醒一次（domain_check 顺带）；
 * - 开关 PTENGINE_TRACKING_DOMAINS_API 关着时任何路径都不调写接口；打开后「服务端内部写」：编辑者 + 档案 edit + 明确勾选 + 审计，failed 可重试；
 * - 越权：代理收不到写接口、伪造 sid 被拒、档案只读不能触发写；删除时「同时从档案移除」只在 Kumi 登记且没有同主域的别的域名时可用。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_TRACKING_DOMAINS_API;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-domains-ptreg-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "dom-reg-token", accountId: "acc-dom-reg", namespace: "ns-dom-reg", zoneId: "zone-dom-reg", kvNamespace: "kv-dom-reg" };
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-test.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: "domains.kumi-test.dev",
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("domains-ptengine-reg");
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
const { Assets, Memberships, Domains, Notifications, PtengineProfiles, Audit } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const R = await import("../server/domains/ptengine-reg.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { _setSchedulerClock, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { createAsset, purgeAsset, restoreAsset, trashAsset } = await import("../server/assets/repo.ts");
const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
const { callInternalGraphql } = await import("../server/integrations/ptengine/proxy.ts");
const { encrypt } = await import("../server/store");
registerDomainJobs();

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const HOUR = 3_600_000;

const setSwitch = (on: boolean) => {
  if (on) process.env.PTENGINE_TRACKING_DOMAINS_API = "on";
  else delete process.env.PTENGINE_TRACKING_DOMAINS_API;
};
const rowOf = async (id: string) => (await repo(Domains).findOneBy({ id }))!;
const writeCalls = () => backend.calls.filter((c) => /addProfileTrackingDomain|removeProfileTrackingDomain/.test(String(c.body?.query ?? "")));
const add = (host: string, body: Record<string, unknown> = {}, as?: { cookie: string }) => app.request("/domains", "POST", { host, ...body }, as);
async function addOk(host: string, body: Record<string, unknown> = {}): Promise<any> {
  const r = await add(host, body);
  assert.equal(r.status, 200, r.text);
  return r.body;
}
async function drain(): Promise<void> {
  for (let i = 0; i < 80 && (await _tickSchedulerOnce(T)) > 0; i++);
}
let seq = 0;
/**
 * 一个真实连着假后端的档案：假后端里加一个站点（采集域名 = domains），导入账号 ops 能看到；Kumi 里建档案资产，凭证是假后端认的令牌
 */
async function seedProfile(name: string, domains: string[]): Promise<{ id: string; sid: string; token: string }> {
  const sid = `reg${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: domains.join(","), primaryDomain: domains[0] ?? "", timeZone: "Asia/Tokyo" });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid, token };
}
const setBackendDomains = (sid: string, domains: string[]) => {
  backend.profiles.find((p) => p.sid === sid)!.domain = domains.join(",");
};
const recheck = async (id: string, as?: { cookie: string }) => {
  await _resetRateLimitsForTests("domain-ptreg");
  return app.request(`/domains/${id}/ptengine/recheck`, "POST", undefined, as);
};

test("covered by parent domain：档案采集域名里有上级域名就是 covered；没绑档案是 none；后来绑上档案时重新计算", async () => {
  const p = await seedProfile("覆盖站", ["brand-cov.com", "https://secure-cov.com"]);
  const a = await addOk("lp.brand-cov.com", { profileAssetId: p.id });
  assert.equal(a.ptengineReg, "covered");
  assert.equal(a.ptengineRegDomain, "brand-cov.com");
  assert.equal(a.ptengine.apiEnabled, false);
  assert.equal(a.ptengine.canRegister, false);
  // 多级子域、https:// 写法也算（与 SDK 同口径）；brand-cov.com.cn 不被 brand-cov.com 覆盖
  assert.equal((await addOk("a.b.secure-cov.com", { profileAssetId: p.id })).ptengineReg, "covered");
  assert.equal((await addOk("lp.brand-cov.com.cn", { profileAssetId: p.id })).ptengineReg, "needs_action");
  // 没绑档案 → none；绑上 → 重新计算
  const free = await addOk("go.brand-cov.com");
  assert.equal(free.ptengineReg, "none");
  assert.equal(free.ptengine.settingsUrl, null);
  const bound = await app.request(`/domains/${free.id}`, "PATCH", { profileAssetId: p.id });
  assert.equal(bound.status, 200, bound.text);
  assert.equal(bound.body.ptengineReg, "covered");
  assert.equal((await rowOf(free.id)).ptengineReg, "covered");
  // 解绑 → none
  const unbound = await app.request(`/domains/${free.id}`, "PATCH", { profileAssetId: null });
  assert.equal(unbound.body.ptengineReg, "none");
  assert.equal(unbound.body.ptengineRegDomain, null);
  // 资产列表上的摘要同步
  const list = await app.request("/domains");
  assert.equal(list.body.items.find((x: any) => x.id === a.id).ptengineReg, "covered");
});

test("needs action when not covered：没命中 → needs_action，记下要登记的主域（公共后缀）；给出 Ptengine 档案设置地址与「通常 N 分钟」常量", async () => {
  const p = await seedProfile("待登记站", ["brand-na.com"]);
  const v = await addOk("lp.shop-na.co.uk", { profileAssetId: p.id });
  assert.equal(v.ptengineReg, "needs_action");
  assert.equal(v.ptengineRegDomain, "shop-na.co.uk");
  assert.ok(String(v.ptengine.settingsUrl).includes(p.sid));
  assert.equal(v.ptengine.delayMinutes, R.PTENGINE_REG_DELAY_MIN);
  assert.equal(v.ptengine.apiEnabled, false);
  assert.equal(v.ptengine.canRegister, false);
  assert.equal(v.ptengine.removeOption, false);
  // 开关关着时勾了「登记」也不写，照样 needs_action
  backend.calls.length = 0;
  const ticked = await addOk("www.shop-na2.com", { profileAssetId: p.id, registerPtengine: true });
  assert.equal(ticked.ptengineReg, "needs_action");
  assert.equal(writeCalls().length, 0);
});

test("recheck turns covered after profile domains change：Ptengine 那边加上主域后「重新检查」→ covered；同档案的别的域名一起更新；10 秒一次（跨节点计数）", async () => {
  const p = await seedProfile("重新检查站", ["brand-rc.com"]);
  const a = await addOk("lp.shop-rc.com", { profileAssetId: p.id });
  const b = await addOk("www.shop-rc.com", { profileAssetId: p.id });
  assert.equal(a.ptengineReg, "needs_action");
  // 还没加：结论是「档案设置里还没看到」，带「通常 N 分钟」
  let r = await recheck(a.id);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.recheck.result, "not_found");
  assert.equal(r.body.recheck.domain, "shop-rc.com");
  assert.ok(r.body.recheck.message.includes("shop-rc.com"));
  assert.ok(r.body.recheck.message.includes(String(R.PTENGINE_REG_DELAY_MIN)));
  assert.equal(r.body.ptengineReg, "needs_action");
  // 英文请求语言给英文结论
  await _resetRateLimitsForTests("domain-ptreg");
  const en = await app.request(`/domains/${a.id}/ptengine/recheck`, "POST", undefined, { headers: { "x-locale": "en" } });
  assert.equal(en.status, 200, en.text);
  assert.match(en.body.recheck.message, /Ptengine/);
  assert.ok(!/[一-鿿]/.test(en.body.recheck.message), en.body.recheck.message);
  // 在 Ptengine 档案设置里加上 shop-rc.com
  setBackendDomains(p.sid, ["brand-rc.com", "shop-rc.com"]);
  r = await recheck(a.id);
  assert.equal(r.body.recheck.result, "covered");
  assert.equal(r.body.ptengineReg, "covered");
  assert.equal(r.body.ptengineRegDomain, "shop-rc.com");
  assert.deepEqual(JSON.parse((await repo(PtengineProfiles).findOneBy({ id: p.id }))!.domains), ["brand-rc.com", "shop-rc.com"]);
  // 同一档案下的另一个域名一起变 covered
  assert.equal((await rowOf(b.id)).ptengineReg, "covered");
  // 10 秒内再点 → 429
  const again = await app.request(`/domains/${a.id}/ptengine/recheck`, "POST");
  assert.equal(again.status, 429);
  assert.equal(again.body.code, "domain_ptreg_throttled");
  // 档案里又去掉了 → 回到 needs_action
  setBackendDomains(p.sid, ["brand-rc.com"]);
  r = await recheck(a.id);
  assert.equal(r.body.ptengineReg, "needs_action");
  // 没绑档案的域名不能重新检查
  const free = await addOk("x.free-rc.com");
  assert.equal((await recheck(free.id)).body.code, "domain_no_profile");
  // 查看者不能点；成员可以
  const viewer = await app.addMember("viewer");
  assert.equal((await recheck(a.id, viewer)).status, 403);
});

test("recheck reports reconnect when credential rejected：Ptengine 不认凭证 → 结论是要重新连接、档案标需要重新连接并通知；之后不再去 Ptengine", async () => {
  const p = await seedProfile("失效站", ["brand-rj.com"]);
  const a = await addOk("lp.shop-rj.com", { profileAssetId: p.id });
  backend.valid.delete(p.token);
  let r = await recheck(a.id);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.recheck.result, "reconnect");
  assert.ok(r.body.recheck.message.includes("失效站"));
  assert.equal(r.body.ptengineReg, "needs_action");
  assert.equal(r.body.ptengine.profileStatus, "reconnect");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id: p.id }))!.status, "reconnect");
  assert.ok((await repo(Notifications).count({ where: { assetId: p.id, kind: "ptengine_reconnect" } })) >= 1);
  backend.calls.length = 0;
  r = await recheck(a.id);
  assert.equal(r.body.recheck.result, "reconnect");
  assert.equal(backend.calls.length, 0);
});

test("reminder once after 24h：添加 24 小时后仍是 needs_action 提醒一次（domain_check 顺带）；covered 不提醒；并发也只一次", async () => {
  const p = await seedProfile("提醒站", ["brand-rm.com"]);
  const a = await addOk("lp.shop-rm.com", { profileAssetId: p.id });
  const c = await addOk("lp.brand-rm.com", { profileAssetId: p.id });
  const count = (id: string) => repo(Notifications).count({ where: { assetId: id, kind: "domain_ptengine_reg" } });
  await drain();
  T += 23 * HOUR;
  await drain();
  assert.equal(await count(a.id), 0);
  T += 1 * HOUR + 60_000;
  await Promise.all([S.runCheck(ws, a.id), S.runCheck(ws, a.id), drain()]);
  await drain();
  assert.equal(await count(a.id), 1);
  const n = await repo(Notifications).findOneBy({ assetId: a.id, kind: "domain_ptengine_reg" });
  assert.equal(JSON.parse(String(n!.data)).domain, "shop-rm.com");
  assert.ok((await rowOf(a.id)).ptengineRemindedAt);
  T += 2 * HOUR;
  await drain();
  assert.equal(await count(a.id), 1);
  assert.equal(await count(c.id), 0);
  // 换个档案又变成 needs_action：重新计时，24 小时后再提醒一次
  const q = await seedProfile("提醒站二", ["other-rm.com"]);
  const re = await app.request(`/domains/${c.id}`, "PATCH", { profileAssetId: q.id });
  assert.equal(re.body.ptengineReg, "needs_action");
  T += 24 * HOUR + 60_000;
  await drain();
  assert.equal(await count(c.id), 1);
});

test("switch off never calls write：开关关着时添加勾选、手动登记、删除时移除都不调写接口；重新检查只读 profilesByPermission", async () => {
  setSwitch(false);
  const p = await seedProfile("开关关站", ["brand-off.com"]);
  backend.calls.length = 0;
  const a = await addOk("lp.shop-off.com", { profileAssetId: p.id, registerPtengine: true });
  assert.equal(a.ptengineReg, "needs_action");
  const reg = await app.request(`/domains/${a.id}/ptengine/register`, "POST", { confirm: true });
  assert.equal(reg.status, 409);
  assert.equal(reg.body.code, "ptengine_reg_unavailable");
  const swap = await seedProfile("开关关站二", ["x-off.com"]);
  assert.equal((await app.request(`/domains/${a.id}`, "PATCH", { profileAssetId: swap.id, registerPtengine: true })).body.ptengineReg, "needs_action");
  await recheck(a.id);
  assert.equal(backend.calls.filter((c) => /profileTrackingDomains/.test(String(c.body?.query ?? ""))).length, 0);
  // 服务端内部写本身也拒绝（开关关着）
  await assert.rejects(
    callInternalGraphql(ctx, await loadProfile(ctx, swap.id, "edit"), { query: "mutation addProfileTrackingDomain($sid: String!, $domain: String!) { addProfileTrackingDomain(sid: $sid, domain: $domain) { covered } }", variables: { sid: swap.sid, domain: "shop-off.com" } }),
    (e: any) => e.code === "ptengine_reg_unavailable",
  );
  const del = await app.request(`/domains/${a.id}?removeFromProfile=1`, "DELETE");
  assert.equal(del.status, 409);
  assert.equal(del.body.code, "ptengine_reg_unavailable");
  assert.equal(writeCalls().length, 0);
});

test("switch on registers and failed can retry：打开开关后勾选登记 → registered（按档案自己的 sid、记审计）；Ptengine 报错 → failed，域名照常可用，「重试登记」成功", async () => {
  setSwitch(true);
  try {
    const p = await seedProfile("开关开站", ["brand-on.com"]);
    backend.calls.length = 0;
    const a = await addOk("lp.shop-on.com", { profileAssetId: p.id, registerPtengine: true });
    // 登记来源与覆盖状态分开（批次 3 评审 I2）：Kumi 登记成功 → covered + ptengineRegisteredAt
    assert.equal(a.ptengineReg, "covered");
    assert.ok(a.ptengineRegisteredAt);
    assert.equal(a.ptengineRegDomain, "shop-on.com");
    const calls = writeCalls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.variables.sid, p.sid);
    assert.equal(calls[0].body.variables.domain, "shop-on.com");
    assert.equal(calls[0].headers.sid, p.sid);
    const au = await repo(Audit).findOneBy({ workspaceId: ws, action: "domain.ptengine_register", target: a.id });
    assert.ok(au);
    const detail = JSON.parse(String(au!.detail));
    assert.equal(detail.result, "registered");
    assert.equal(detail.sid, p.sid);
    assert.equal(detail.profileAssetId, p.id);
    assert.equal(detail.domain, "shop-on.com");
    // 没勾选：不写，needs_action，给「登记」按钮
    const b = await addOk("lp.shop-on2.com", { profileAssetId: p.id });
    assert.equal(b.ptengineReg, "needs_action");
    assert.equal(b.ptengine.canRegister, true);
    assert.equal(writeCalls().length, 1);
    // 不带明确勾选 → 400
    const noConfirm = await app.request(`/domains/${b.id}/ptengine/register`, "POST", {});
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.body.code, "ptengine_reg_confirm_required");
    // Ptengine 报错 → failed；域名照常（状态机不受影响）
    backend.trackingFail = { code: "PTX_SERVICE_ERROR", times: 1 };
    await _resetRateLimitsForTests("domain-ptreg");
    const failed = await app.request(`/domains/${b.id}/ptengine/register`, "POST", { confirm: true });
    assert.equal(failed.status, 200, failed.text);
    assert.equal(failed.body.ptengineReg, "failed");
    assert.equal(failed.body.status, "dns_pending");
    assert.equal(failed.body.ptengine.canRegister, true);
    // 重新检查没看到这个主域：failed 保留（还能「重试登记」），不被改回 needs_action
    const keep = await recheck(b.id);
    assert.equal(keep.body.ptengineReg, "failed");
    assert.equal(JSON.parse(String((await repo(Audit).findOne({ where: { workspaceId: ws, action: "domain.ptengine_register", target: b.id }, order: { seq: "DESC" } as never }))!.detail)).result, "failed");
    // 重试登记
    await _resetRateLimitsForTests("domain-ptreg");
    const retry = await app.request(`/domains/${b.id}/ptengine/register`, "POST", { confirm: true });
    assert.equal(retry.body.ptengineReg, "covered");
    assert.ok(retry.body.ptengineRegisteredAt);
    // 已经登记好了再点 → 409
    await _resetRateLimitsForTests("domain-ptreg");
    assert.equal((await app.request(`/domains/${b.id}/ptengine/register`, "POST", { confirm: true })).body.code, "ptengine_reg_not_needed");
    // 开关开时重新检查读 profileTrackingDomains（SDK 白名单的真实来源）
    backend.calls.length = 0;
    const rc = await recheck(b.id);
    assert.equal(rc.status, 200, rc.text);
    assert.ok(backend.calls.some((c) => /profileTrackingDomains/.test(String(c.body?.query ?? ""))));
  } finally {
    setSwitch(false);
  }
});

test("forged sid rejected：代理收不到写接口与内部读接口；内部写的 sid 与档案不符被拒、不发出；登记接口不收 sid", async () => {
  setSwitch(true);
  try {
    const p = await seedProfile("伪造站", ["brand-fg.com"]);
    const other = await seedProfile("别的站", ["brand-fg2.com"]);
    backend.calls.length = 0;
    // 经 HTTP 代理：mutation、内部读字段一律 403
    const viaProxy = await app.request(`/ptengine/${p.id}/graphql`, "POST", { query: "mutation addProfileTrackingDomain($sid: String!, $domain: String!) { addProfileTrackingDomain(sid: $sid, domain: $domain) { covered } }", variables: { sid: p.sid, domain: "evil.com" } });
    assert.equal(viaProxy.status, 403);
    assert.equal(viaProxy.body.code, "ptengine_denied");
    const readProxy = await app.request(`/ptengine/${p.id}/graphql`, "POST", { query: "query q($sid: String!) { profileTrackingDomains(sid: $sid) { sid } }", variables: { sid: p.sid } });
    assert.equal(readProxy.status, 403);
    // 服务端内部写：变量 / 字面量里的 sid 与档案不符 → 403，不发出
    const prof = await loadProfile(ctx, p.id, "edit");
    const { ADD_TRACKING_DOMAIN_MUTATION, REMOVE_TRACKING_DOMAIN_MUTATION } = await import("../server/integrations/ptengine/client.ts");
    for (const query of [ADD_TRACKING_DOMAIN_MUTATION, REMOVE_TRACKING_DOMAIN_MUTATION])
      await assert.rejects(callInternalGraphql(ctx, prof, { query, variables: { sid: other.sid, domain: "evil.com" } }), (e: any) => e.code === "ptengine_sid_mismatch");
    // 正文只收固定文档与 { sid, domain }：别的写法（字面量 sid、改了取回字段）、多带变量一律拒绝
    await assert.rejects(
      callInternalGraphql(ctx, prof, { query: `mutation { addProfileTrackingDomain(sid: "${other.sid}", domain: "evil.com") { covered } }`, variables: {} }),
      (e: any) => e.code === "ptengine_denied",
    );
    await assert.rejects(
      callInternalGraphql(ctx, prof, { query: "mutation m($sid: String!, $domain: String!) { addProfileTrackingDomain(sid: $sid, domain: $domain) { covered } }", variables: { sid: p.sid, domain: "evil.com" } }),
      (e: any) => e.code === "ptengine_denied",
    );
    await assert.rejects(callInternalGraphql(ctx, prof, { query: ADD_TRACKING_DOMAIN_MUTATION, variables: { sid: p.sid, domain: "evil.com", extra: 1 } }), (e: any) => e.code === "ptengine_denied");
    // domain 按主机名规则：协议、路径、端口、通配符、IP、大写 / 结尾的点（没规范化）、空串、非字符串都拒绝
    for (const query of [ADD_TRACKING_DOMAIN_MUTATION, REMOVE_TRACKING_DOMAIN_MUTATION])
      for (const domain of ["https://evil.com", "evil.com/x", "evil.com:8080", "*.evil.com", "1.2.3.4", "EVIL.com", "evil.com.", "", "localhost", "a b.com", 42, null])
        await assert.rejects(callInternalGraphql(ctx, prof, { query, variables: { sid: p.sid, domain } }), (e: any) => e.code === "ptengine_denied", `${String(domain)} 应被拒`);
    // 内部写只收两个登记字段
    await assert.rejects(
      callInternalGraphql(ctx, prof, { query: "mutation m($sid: String!) { updateProfile(where: { sid: $sid }) { sid } }", variables: { sid: p.sid } }),
      (e: any) => e.code === "ptengine_denied",
    );
    assert.equal(writeCalls().length, 0);
    // 登记接口的正文不收 sid（服务端只用档案自己的）
    const a = await addOk("lp.shop-fg.com", { profileAssetId: p.id });
    const forged = await app.request(`/domains/${a.id}/ptengine/register`, "POST", { confirm: true, sid: other.sid });
    assert.equal(forged.status, 400);
    assert.equal(writeCalls().length, 0);
  } finally {
    setSwitch(false);
  }
});

test("view-only profile cannot trigger write：对档案只有查看权限（编辑者自己的域名）/ 查看者 → 403，不发出", async () => {
  setSwitch(true);
  try {
    const p = await seedProfile("只读站", ["brand-vo.com"]);
    const editor = await app.addMember("editor");
    const mine = await add("lp.shop-vo.com", {}, editor);
    assert.equal(mine.status, 200, mine.text);
    // 所有者把编辑者的域名绑到档案上（编辑者对档案只有查看权限）
    const bound = await app.request(`/domains/${mine.body.id}`, "PATCH", { profileAssetId: p.id });
    assert.equal(bound.status, 200, bound.text);
    assert.equal(bound.body.ptengineReg, "needs_action");
    backend.calls.length = 0;
    const asEditor = await app.request(`/domains/${mine.body.id}`, "GET", undefined, editor);
    assert.equal(asEditor.body.ptengine.canRegister, false);
    const denied = await app.request(`/domains/${mine.body.id}/ptengine/register`, "POST", { confirm: true }, editor);
    assert.equal(denied.status, 403, denied.text);
    const viewer = await app.addMember("viewer");
    assert.equal((await app.request(`/domains/${mine.body.id}/ptengine/register`, "POST", { confirm: true }, viewer)).status, 403);
    // 编辑者添加时勾登记、选只读档案 → 403（Task 3 已有：要档案 edit）
    assert.equal((await add("lp.shop-vo2.com", { profileAssetId: p.id, registerPtengine: true }, editor)).status, 403);
    assert.equal(writeCalls().length, 0);
    assert.equal((await rowOf(mine.body.id)).ptengineReg, "needs_action");
  } finally {
    setSwitch(false);
  }
});

test("remove option only when kumi registered and no sibling：Kumi 登记的主域、工作空间里没有同主域的别的域名时才可「同时从档案移除」，默认不移除", async () => {
  setSwitch(true);
  try {
    const p = await seedProfile("移除站", ["brand-rmv.com"]);
    const a = await addOk("lp.shop-rmv.com", { profileAssetId: p.id, registerPtengine: true });
    assert.equal(a.ptengineReg, "covered");
    assert.ok(a.ptengineRegisteredAt);
    assert.equal(a.ptengine.removeOption, true);
    // covered 的域名不给（主域不是 Kumi 登记的）
    assert.equal((await addOk("lp.brand-rmv.com", { profileAssetId: p.id })).ptengine.removeOption, false);
    // 同主域下有别的域名 → 不给，硬要移除 409
    const sib = await addOk("www.shop-rmv.com", { profileAssetId: p.id });
    assert.equal((await app.request(`/domains/${a.id}`)).body.ptengine.removeOption, false);
    const blocked = await app.request(`/domains/${a.id}?removeFromProfile=1`, "DELETE");
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "ptengine_remove_not_allowed");
    // 别的域名彻底删掉后才给
    assert.equal((await app.request(`/domains/${sib.id}`, "DELETE")).status, 200);
    assert.equal((await app.request(`/domains/${a.id}`)).body.ptengine.removeOption, false);
    await purgeAsset(ctx, sib.id);
    assert.equal((await app.request(`/domains/${a.id}`)).body.ptengine.removeOption, true);
    // 默认不移除：删一个同样条件的域名不带选项 → 不调 remove
    const b = await addOk("lp.keep-rmv.com", { profileAssetId: p.id, registerPtengine: true });
    backend.calls.length = 0;
    assert.equal((await app.request(`/domains/${b.id}`, "DELETE")).status, 200);
    assert.equal(writeCalls().length, 0);
    // 带选项 → 删除并从档案移除 shop-rmv.com，记审计
    const del = await app.request(`/domains/${a.id}?removeFromProfile=1`, "DELETE");
    assert.equal(del.status, 200, del.text);
    assert.equal(del.body.ptengineRemove, "removed");
    const calls = writeCalls();
    assert.equal(calls.length, 1);
    assert.match(String(calls[0].body.query), /removeProfileTrackingDomain/);
    assert.equal(calls[0].body.variables.sid, p.sid);
    assert.equal(calls[0].body.variables.domain, "shop-rmv.com");
    assert.ok(await repo(Audit).findOneBy({ workspaceId: ws, action: "domain.ptengine_remove", target: a.id }));
    // 移除后域名行回到 needs_action（重新计时），从回收站恢复后照实显示需要登记、不再给移除选项
    const after = await rowOf(a.id);
    assert.equal(after.ptengineReg, "needs_action");
    assert.equal(after.ptengineRegDomain, "shop-rmv.com");
    assert.equal(after.ptengineRemindedAt, null);
    assert.equal(after.ptengineRegisteredAt, null);
    await restoreAsset(ctx, a.id);
    const restored = await app.request(`/domains/${a.id}`);
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.body.ptengineReg, "needs_action");
    assert.equal(restored.body.ptengine.removeOption, false);
    // 开关关了就不给
    setSwitch(false);
    const c = await addOk("lp.off-rmv.com", { profileAssetId: p.id });
    assert.equal(c.ptengine.removeOption, false);
  } finally {
    setSwitch(false);
  }
});

test("review fixes：crossAnyDomain 判 covered；Ptengine 说已覆盖时记命中的采集域名；档案需要重新连接时不能登记", async () => {
  // 前面的用例已经接近每个工作空间 20 个的上限：先清掉
  for (const d of await repo(Domains).find({ where: { workspaceId: ws } })) {
    await trashAsset(ctx, d.id).catch(() => undefined);
    await purgeAsset(ctx, d.id);
  }
  setSwitch(true);
  try {
    // 档案开了「不限域名」：重新检查（读 profileTrackingDomains）→ covered，regDomain 是主机的主域
    const p = await seedProfile("不限域名站", ["brand-any.com"]);
    const a = await addOk("lp.shop-any.com", { profileAssetId: p.id });
    assert.equal(a.ptengineReg, "needs_action");
    backend.crossAny.add(p.sid);
    const r = await recheck(a.id);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.recheck.result, "covered");
    assert.equal(r.body.ptengineReg, "covered");
    assert.equal(r.body.ptengineRegDomain, "shop-any.com");
    // Ptengine 那边已覆盖（库里的档案域名还没刷新）：登记回 covered，ptengineRegDomain 记命中的那条
    const q = await seedProfile("已覆盖站", ["brand-cv.com"]);
    backend.tracking.set(q.sid, [{ domain: "cv-on.com", primaryDomain: "cv-on.com", protocolType: 2 }]);
    backend.calls.length = 0;
    const b = await addOk("a.lp.cv-on.com", { profileAssetId: q.id, registerPtengine: true });
    assert.equal(b.ptengineReg, "covered");
    assert.equal(b.ptengineRegDomain, "cv-on.com");
    assert.equal(writeCalls().length, 1);
    // 档案需要重新连接：canRegister = false，登记 409 ptengine_reconnect
    const z = await seedProfile("断开站", ["brand-dc.com"]);
    const c = await addOk("lp.shop-dc.com", { profileAssetId: z.id });
    assert.equal(c.ptengine.canRegister, true);
    await repo(PtengineProfiles).update({ id: z.id }, { status: "reconnect" });
    const v = await app.request(`/domains/${c.id}`);
    assert.equal(v.body.ptengine.canRegister, false);
    backend.calls.length = 0;
    await _resetRateLimitsForTests("domain-ptreg");
    const reg = await app.request(`/domains/${c.id}/ptengine/register`, "POST", { confirm: true });
    assert.equal(reg.status, 409);
    assert.equal(reg.body.code, "ptengine_reconnect");
    assert.equal(writeCalls().length, 0);
  } finally {
    setSwitch(false);
  }
});

/** 登录假后端到选档案那一步（ops 账号没有二次验证） */
async function loginPick(): Promise<{ ticket: string }> {
  const r = await app.request("/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const summaryDomains = async (id: string) => JSON.parse((await repo(Assets).findOneBy({ id }))!.summary as unknown as string).domains as string[];

test("reconnect and re-import resettle registration（A6）：重新连接、重复导入读到的采集域名经唯一写口写回，档案下域名的登记状态跟着重算；摘要只有 domains", async () => {
  const p = await seedProfile("重连站", ["brand-rx.com"]);
  const a = await addOk("lp.shop-rx.com", { profileAssetId: p.id });
  assert.equal(a.ptengineReg, "needs_action");
  // Ptengine 档案设置里加上了 shop-rx.com → 重新连接后 covered（不用再点「重新检查」）
  setBackendDomains(p.sid, ["brand-rx.com", "shop-rx.com"]);
  const re = await app.request(`/ptengine/profiles/${p.id}/reconnect`, "POST", { ticket: (await loginPick()).ticket });
  assert.equal(re.status, 200, re.text);
  let row = await rowOf(a.id);
  assert.equal(row.ptengineReg, "covered");
  assert.equal(row.ptengineRegDomain, "shop-rx.com");
  const prof = (await repo(PtengineProfiles).findOneBy({ id: p.id }))!;
  assert.deepEqual(JSON.parse(prof.domains), ["brand-rx.com", "shop-rx.com"]);
  assert.ok(Number(prof.domainsReadAt) > 0);
  // 资产摘要只有 domains（A9：没有 domain）
  const summary = JSON.parse((await repo(Assets).findOneBy({ id: p.id }))!.summary as unknown as string);
  assert.deepEqual(summary.domains, ["brand-rx.com", "shop-rx.com"]);
  assert.equal("domain" in summary, false);
  // 又从 Ptengine 档案里去掉了 → 重复导入（已导入过，跳过建档案）也把读到的列表写回 → needs_action
  setBackendDomains(p.sid, ["brand-rx.com"]);
  const imp = await app.request("/ptengine/import", "POST", { ticket: (await loginPick()).ticket, sids: [p.sid] });
  assert.equal(imp.status, 200, imp.text);
  assert.equal(imp.body.skipped[0]?.reason, "exists");
  row = await rowOf(a.id);
  assert.equal(row.ptengineReg, "needs_action");
  assert.deepEqual(await summaryDomains(p.id), ["brand-rx.com"]);
});

test("concurrent writes never regress（A6）：读得早的采集域名写不进；按旧列表算的登记状态也写不进；并发两次写以读得晚的为准", async () => {
  const { setProfileDomains } = await import("../server/integrations/ptengine/profiles.ts");
  const p = await seedProfile("并发站", ["brand-cc.com"]);
  const a = await addOk("lp.shop-cc.com", { profileAssetId: p.id });
  const b = await addOk("www.shop-cc.com", { profileAssetId: p.id });
  // 读取时间用过去的时刻（之后真实的「重新检查」读得更晚）
  const t0 = Date.now() - 60_000;
  // 后读的（t0 + 2，列表里有 shop-cc.com）先写上
  assert.equal(await setProfileDomains(ws, p.id, { domains: ["brand-cc.com", "shop-cc.com"] }, t0 + 2), true);
  assert.equal((await rowOf(a.id)).ptengineReg, "covered");
  // 先读的（t0 + 1，旧列表）后返回：写不进，登记状态不回退
  assert.equal(await setProfileDomains(ws, p.id, { domains: ["brand-cc.com"] }, t0 + 1), false);
  assert.deepEqual(JSON.parse((await repo(PtengineProfiles).findOneBy({ id: p.id }))!.domains), ["brand-cc.com", "shop-cc.com"]);
  assert.equal((await rowOf(a.id)).ptengineReg, "covered");
  assert.equal((await rowOf(b.id)).ptengineReg, "covered");
  // 直接按旧列表重算（读取时间对不上档案上那份）：writeReg 的读取时间条件挡住
  await R.resettleProfile(ws, p.id, { domains: ["brand-cc.com"] }, t0 + 1);
  assert.equal((await rowOf(a.id)).ptengineReg, "covered");
  // 并发两次（一个新、一个旧）：不管谁先到，最后都是读得晚的那份
  await Promise.all([
    setProfileDomains(ws, p.id, { domains: ["brand-cc.com"] }, t0 + 4),
    setProfileDomains(ws, p.id, { domains: ["brand-cc.com", "shop-cc.com"] }, t0 + 3),
  ]);
  assert.deepEqual(JSON.parse((await repo(PtengineProfiles).findOneBy({ id: p.id }))!.domains), ["brand-cc.com"]);
  assert.equal((await rowOf(a.id)).ptengineReg, "needs_action");
  assert.equal((await rowOf(b.id)).ptengineReg, "needs_action");
  // 两个域名同时「重新检查」（同一档案）：都按 Ptengine 此刻的列表，结果一致
  setBackendDomains(p.sid, ["brand-cc.com", "shop-cc.com"]);
  await _resetRateLimitsForTests("domain-ptreg");
  const [x, y] = await Promise.all([app.request(`/domains/${a.id}/ptengine/recheck`, "POST"), app.request(`/domains/${b.id}/ptengine/recheck`, "POST")]);
  assert.equal(x.status, 200, x.text);
  assert.equal(y.status, 200, y.text);
  assert.equal((await rowOf(a.id)).ptengineReg, "covered");
  assert.equal((await rowOf(b.id)).ptengineReg, "covered");
});

test("recheck message follows newest stored list（评审 M2）：这次读到的比库里那份早、写不进时，结论按库里最新的采集域名写", async () => {
  const p = await seedProfile("新列表站", ["brand-nl.com"]);
  const a = await addOk("lp.shop-nl.com", { profileAssetId: p.id });
  // 库里已经有一份更晚读到的列表（含 shop-nl.com）；Ptengine 这次回的是旧的
  await repo(PtengineProfiles).update({ id: p.id }, { domains: JSON.stringify(["brand-nl.com", "shop-nl.com"]), domainsReadAt: Date.now() + 3_600_000 });
  setBackendDomains(p.sid, ["brand-nl.com"]);
  const r = await recheck(a.id);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.recheck.result, "covered");
  assert.deepEqual(r.body.recheck.seen, ["brand-nl.com", "shop-nl.com"]);
  assert.deepEqual(JSON.parse((await repo(PtengineProfiles).findOneBy({ id: p.id }))!.domains), ["brand-nl.com", "shop-nl.com"], "旧列表没写进去");
});

test("kumi registered then removed in Ptengine（批次 3 评审 I2）：Kumi 登记过的主域在 Ptengine 那边被删掉，重新检查退回 needs_action、清掉「Kumi 登记的」、重新计时提醒", async () => {
  setSwitch(true);
  try {
    const p = await seedProfile("被删站", ["brand-del.com"]);
    const a = await addOk("lp.shop-del.com", { profileAssetId: p.id, registerPtengine: true });
    assert.equal(a.ptengineReg, "covered");
    assert.ok(a.ptengineRegisteredAt);
    assert.equal(a.ptengine.removeOption, true);
    await repo(Domains).update({ id: a.id }, { ptengineRemindedAt: 1 });
    // Ptengine 那边删掉 shop-del.com
    backend.tracking.set(p.sid, backend.tracking.get(p.sid)!.filter((d) => d.domain !== "shop-del.com"));
    const r = await recheck(a.id);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.ptengineReg, "needs_action");
    assert.equal(r.body.ptengineRegisteredAt, null);
    assert.equal(r.body.ptengine.removeOption, false);
    const row = await rowOf(a.id);
    assert.equal(row.ptengineRemindedAt, null, "重新计时提醒");
  } finally {
    setSwitch(false);
  }
});
