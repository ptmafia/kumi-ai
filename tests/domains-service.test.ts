/**
 * 客户自定义域名的状态机、后台检测、权限与通知（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 3；设计 2026-11-22-domains.md §3.3–§3.9）。
 * 假 Cloudflare（sandbox/local-cloud/cf-api.mjs）+ 假 DNS 文件（KUMI_FAKE_DNS_FILE）；检测由测试时钟驱动（_tickSchedulerOnce / runCheck）。sqlite 与 pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-domains-service-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "dom-svc-token", accountId: "acc-dom-svc", namespace: "ns-dom-svc", zoneId: "zone-dom-svc", kvNamespace: "kv-dom-svc" };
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
const TARGET = "domains.kumi-test.dev";

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, seedWorkspace } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
// 证书默认很久才生效：由测试用 setHostname 决定什么时候生效
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
await setupTestDb("domains-service");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, DomainClaims, Notifications, ScheduledJobs, LandingPages, PtengineProfiles } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { _setSchedulerClock, _tickSchedulerOnce, getJob } = await import("../server/engine/scheduler.ts");
const { _resetRateLimitsForTests, tryAcquire, giveBack } = await import("../server/cluster/ratelimit.ts");
const { createAsset, patchAsset } = await import("../server/assets/repo.ts");
const { deleteHostname } = await import("../server/domains/cloudflare.ts");
const { encrypt } = await import("../server/store");
registerDomainJobs();

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = ownerRow!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const B = await seedWorkspace({ workspaceId: "ws_dom_b", userId: "u_dom_b", name: "B" });

/** 假 DNS：主机 → { txt, cname }（txt 记在 _kumi-verify.<host>） */
const dns: Record<string, { txt?: string[]; cname?: string; a?: string[] }> = {};
function setDns(host: string, o: { txt?: string[]; cname?: string | null }) {
  if (o.txt !== undefined) dns[`_kumi-verify.${host}`] = { txt: o.txt };
  if (o.cname !== undefined) dns[host] = o.cname ? { cname: o.cname } : {};
  writeFileSync(dnsFile, JSON.stringify(dns));
}
const proveOwnership = (host: string, workspaceId = ws) => setDns(host, { txt: [verifyValue(workspaceId, host)], cname: TARGET });
const rowOf = async (id: string) => (await repo(Domains).findOneBy({ id }))!;
const check = (id: string, workspaceId = ws) => S.runCheck(workspaceId, id);
const add = async (host: string, body: Record<string, unknown> = {}, as?: { cookie: string }) => app.request("/domains", "POST", { host, ...body }, as);
async function addOk(host: string): Promise<string> {
  const r = await add(host);
  assert.equal(r.status, 200, r.text);
  return r.body.id as string;
}
/** 跑到这一刻到点的检测都跑完（每轮最多认领几个） */
async function drain(): Promise<void> {
  for (let i = 0; i < 50 && (await _tickSchedulerOnce(T)) > 0; i++);
}
const notes = (id: string, kind: string) => repo(Notifications).count({ where: { assetId: id, kind } });

async function seedProfile(name: string, domains: string[] = []): Promise<string> {
  const a = await createAsset(ctx, "ptengine_profile", name, { sid: `s${Math.random().toString(36).slice(2, 9)}`, area: "JP", status: "connected", domain: domains[0] ?? "" });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid: a.summary.sid as string, area: "JP", accountId: "acc", accountUid: "uid", accountEmail: "ops@example.test", timeZone: "Asia/Tokyo",
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt("tok"), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return a.id;
}

test("state machine every edge：TXT 未见 / 不对 → 通过建主机名 → 证书就绪 → CNAME 被撤 / 证书过期 / 签发失败 → 重新签发恢复；续期中不降级；7 天过期释放；重新开始", async () => {
  const host = "lp.edge-a.com";
  const r = await add(host);
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  assert.equal(r.body.status, "dns_pending");
  assert.deepEqual(r.body.records.map((x: any) => x.type), ["TXT", "CNAME"]);
  assert.equal(r.body.records[1].value, TARGET);
  assert.equal(r.body.nextAction, "set_dns");
  assert.ok(r.body.expiresAt > T);
  // 添加后马上排了检测
  const job = await getJob(ws, S.CHECK_JOB, id);
  assert.ok(job && Number(job.nextRunAt) <= T);

  // TXT 还没设置：后台任务跑一次，记 OWNERSHIP_NOT_FOUND，一分钟后再来
  await drain();
  let row = await rowOf(id);
  assert.equal(row.status, "dns_pending");
  assert.equal(row.lastCheckCode, "OWNERSHIP_NOT_FOUND");
  assert.equal(Number((await getJob(ws, S.CHECK_JOB, id))!.nextRunAt), T + 60_000);
  assert.equal(JSON.parse(row.lastCheckDetail!).cname, "missing");

  // 值不对（别的工作空间的 token）
  setDns(host, { txt: [verifyValue("ws_other", host)] });
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, "OWNERSHIP_MISMATCH");

  // TXT 通过 → 认领、建主机名、签发中
  proveOwnership(host);
  await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "issuing");
  assert.ok(row.ownershipAt && row.cfHostnameId);
  assert.equal(row.cfStatus, "pending");
  assert.equal((await repo(DomainClaims).findOneBy({ host }))?.domainId, id);
  assert.ok(fake.hostname(host));

  // 证书就绪 → 已连接，边缘 KV 写了空表，通知添加人一次
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "active");
  assert.ok(row.activeAt);
  assert.deepEqual(JSON.parse(fake.kvGet(`host:${host}`)!).routes, {});
  assert.equal(await notes(id, "domain_active"), 1);
  assert.equal((await S.domainView(ctx, id)).nextAction, "publish");
  // 已连接后每天巡检
  const after = await check(id);
  assert.equal(after.nextRunAt, T + 86_400_000);

  // 续期中 phase 短暂回签发中：不降级
  fake.setHostname(host, { status: "active", sslStatus: "pending_validation" });
  await check(id);
  assert.equal((await rowOf(id)).status, "active");

  // CNAME 被撤（Cloudflare 报 moved）→ 需要处理；恢复后回到已连接，不再发「已连接」
  fake.setHostname(host, { status: "moved", sslStatus: "active" });
  await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "attention");
  assert.equal(row.lastCheckCode, "CNAME_WRONG_TARGET");
  assert.equal((await S.domainView(ctx, id)).nextAction, "fix_dns");
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  assert.equal((await rowOf(id)).status, "active");
  assert.equal(await notes(id, "domain_active"), 1);

  // 证书过期 → 需要处理（重新签发）→ PATCH 后回到签发中 → 生效
  fake.setHostname(host, { status: "active", sslStatus: "expired" });
  await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "attention");
  assert.equal(row.lastCheckCode, "SSL_EXPIRED");
  assert.equal((await S.domainView(ctx, id)).nextAction, "reissue");
  const re = await app.request(`/domains/${id}/reissue`, "POST");
  assert.equal(re.status, 200, re.text);
  assert.equal(re.body.status, "issuing");
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  assert.equal((await rowOf(id)).status, "active");

  // 签发失败 → 需要处理 → 重新签发恢复
  fake.setHostname(host, { status: "active", sslStatus: "validation_timed_out" });
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, "SSL_FAILED");
  assert.equal((await app.request(`/domains/${id}/reissue`, "POST")).status, 200);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  assert.equal((await rowOf(id)).status, "active");

  // 被策略封禁：需要处理，不给重新签发
  fake.setHostname(host, { status: "blocked", sslStatus: "active" });
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, "HOSTNAME_BLOCKED");
  assert.equal((await S.domainView(ctx, id)).nextAction, "contact_support");
  assert.equal((await app.request(`/domains/${id}/reissue`, "POST")).body.code, "domain_blocked");

  // 7 天过期：签发中（持有认领与主机名）的域名到期 → 释放主机名、KV、认领，资产保留；通知一次；任务删掉
  const h2 = "lp.edge-b.com";
  const id2 = await addOk(h2);
  proveOwnership(h2);
  setDns(h2, { cname: null });
  await check(id2);
  assert.equal((await rowOf(id2)).status, "issuing");
  const T0 = T;
  T += 7 * 86_400_000 + 1000;
  await drain();
  const r2 = await rowOf(id2);
  assert.equal(r2.status, "expired");
  assert.equal(r2.cfHostnameId, null);
  assert.equal(fake.hostname(h2), undefined);
  assert.equal(await repo(DomainClaims).findOneBy({ host: h2 }), null);
  assert.equal(await getJob(ws, S.CHECK_JOB, id2), null);
  assert.equal(await notes(id2, "domain_expired"), 1);
  assert.equal((await S.domainView(ctx, id2)).nextAction, "restart");
  // 重新开始：回到等待 DNS，计时重来，马上检测
  const rs = await app.request(`/domains/${id2}/restart`, "POST");
  assert.equal(rs.status, 200, rs.text);
  assert.equal(rs.body.status, "dns_pending");
  assert.equal(rs.body.expiresAt, T + 7 * 86_400_000);
  assert.ok(Number((await getJob(ws, S.CHECK_JOB, id2))!.nextRunAt) <= T);
  assert.equal((await app.request(`/domains/${id2}/restart`, "POST")).body.code, "domain_not_expired");
  await check(id2);
  assert.equal((await rowOf(id2)).status, "issuing");
  void T0;
});

test("first ownership proof wins across workspaces：两个工作空间都加了同一个主机名，先证明所有权的得到，后来的说明被占用；新的添加直接拒绝", async () => {
  const host = "lp.race-a.com";
  const idA = await addOk(host);
  const vB = await S.addDomain(B.ctx, { host });
  // B 先放了 TXT
  setDns(host, { txt: [verifyValue(B.workspaceId, host)], cname: TARGET });
  await check(vB.id, B.workspaceId);
  assert.equal((await rowOf(vB.id)).status, "issuing");
  // A 的 TXT 也在了，但主机名已经被 B 认领
  setDns(host, { txt: [verifyValue(B.workspaceId, host), verifyValue(ws, host)] });
  await check(idA);
  const a = await rowOf(idA);
  assert.equal(a.status, "dns_pending");
  assert.equal(a.lastCheckCode, "HOSTNAME_TAKEN_KUMI");
  assert.equal((await S.domainView(ctx, idA)).nextAction, "resolve_conflict");
  assert.equal(fake.hostnameNames().filter((h) => h === host).length, 1);
  // 第三个工作空间再加：直接拒绝
  const C = await seedWorkspace({ workspaceId: "ws_dom_c", userId: "u_dom_c", name: "C" });
  await assert.rejects(S.addDomain(C.ctx, { host }), (e: any) => e.code === "domain_taken_kumi");
});

test("unverified rows do not occupy host：没验证的行不占主机名，别的工作空间照样能加", async () => {
  const host = "lp.free-a.com";
  await addOk(host);
  const vB = await S.addDomain(B.ctx, { host });
  assert.equal(vB.status, "dns_pending");
  assert.equal(await repo(DomainClaims).findOneBy({ host }), null);
  // 本空间重复添加：拒绝
  assert.equal((await add(host)).body.code, "domain_exists");
});

/** 每个工作空间最多 20 个域名：前面用例的域名直接标进回收站腾名额（只改资产行，不跑钩子） */
async function freeSlots(): Promise<void> {
  const { Assets } = await import("../server/db/entities.ts");
  const { IsNull } = await import("typeorm");
  await repo(Assets).update({ workspaceId: ws, kind: "domain", deletedAt: IsNull() }, { deletedAt: Date.now() });
}

/** 假 DNS 里加一条 TXT（预验证的 _cf-custom-hostname / _acme-challenge） */
function addTxt(name: string, value: string) {
  dns[name] = { txt: [...(dns[name]?.txt ?? []), value] };
  writeFileSync(dnsFile, JSON.stringify(dns));
}

test("prevalidation migrates without downtime（C3 + 评审 I-1）：主机名正在别处使用 → 先只给 Kumi 的 TXT、不建主机名 → TXT 通过认领后才建主机名并给出两条 TXT → 证书签好但 CNAME 没切 → cert_ready 并通知 → 切 CNAME → active", async () => {
  await freeSlots();
  const host = "lp.moving-a.com";
  setDns(host, { cname: "lp.brand.example-lp-platform.com" });
  // 添加前（确认卡）与添加后第一屏（还没检测过）就按预验证说：CNAME 标「证书签好再切」，不会先叫人切 CNAME（批次 4b）
  const pre = await S.checkAddDomain(ctx, { host });
  assert.equal(pre.validation, "txt");
  assert.equal(pre.records.find((r) => r.purpose === "cname")!.afterCert, true);
  const id = await addOk(host);
  const first = await S.domainView(ctx, id);
  assert.equal(first.check.at, null, "还没检测过");
  assert.equal(first.validation, "txt");
  assert.equal(first.records.find((r) => r.purpose === "cname")!.afterCert, true);
  assert.equal((await S.listDomains(ctx)).items.find((d) => d.id === id)!.validation, "txt");
  // 还没有 Kumi 的 TXT：不建主机名（不消耗 SaaS 配额），记录分阶段——先只有 verify + cname（afterCert）
  await check(id);
  let row = await rowOf(id);
  assert.equal(row.status, "dns_pending");
  assert.equal(row.lastCheckCode, "OWNERSHIP_NOT_FOUND");
  assert.equal(row.cfHostnameId, null, "没证明所有权不建主机名");
  assert.equal(fake.hostname(host), undefined);
  let v = await S.domainView(ctx, id);
  assert.equal(v.validation, "txt");
  assert.deepEqual(v.records.map((r) => r.purpose), ["verify", "cname"]);
  assert.equal(v.records[1].afterCert, true);
  assert.deepEqual(v.pendingRecords, ["cf_ownership", "ssl"]);
  // Kumi 的 TXT 到了：认领、建主机名（txt），进签发中；主机名 TXT 先给出，证书 TXT 再检测一次补上
  setDns(host, { txt: [verifyValue(ws, host)] });
  const claimed = await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "issuing");
  assert.equal(row.lastCheckCode, "CF_OWNERSHIP_PENDING");
  assert.equal(fake.hostname(host)!.ssl.method, "txt");
  assert.equal(S.nextActionOf(row), "set_dns");
  // 证书 TXT 还没有值：十秒后自动再检测一次补上（不等下一轮常规检测）
  assert.deepEqual((await S.domainView(ctx, id)).pendingRecords, ["ssl"]);
  assert.ok(claimed.nextRunAt != null && claimed.nextRunAt - Number(row.lastCheckAt) <= 10_000, `下一次检测应在 10 秒内：${claimed.nextRunAt! - Number(row.lastCheckAt)}`);
  await check(id);
  v = await S.domainView(ctx, id);
  assert.deepEqual(v.records.map((r) => r.purpose), ["verify", "cf_ownership", "ssl", "cname"]);
  assert.deepEqual(v.pendingRecords, []);
  const own = v.records.find((r) => r.purpose === "cf_ownership")!;
  const ssl = v.records.find((r) => r.purpose === "ssl")!;
  assert.equal(own.name, `_cf-custom-hostname.${host}`);
  assert.equal(own.hostLabel, "_cf-custom-hostname.lp");
  assert.equal(ssl.name, `_acme-challenge.${host}`);
  addTxt(own.name, own.value);
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, "SSL_TXT_PENDING");
  addTxt(ssl.name, ssl.value);
  await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "cert_ready", "证书签好了，访客还在原来的网站上");
  assert.equal(row.lastCheckCode, "CNAME_SWITCH_PENDING");
  assert.equal(Number(row.verifySince), T, "等切 CNAME 的 7 天从现在算");
  v = await S.domainView(ctx, id);
  assert.equal(v.nextAction, "switch_cname");
  assert.ok(v.expiresAt);
  assert.equal(await notes(id, "domain_cert_ready"), 1);
  assert.equal(fake.kvGet(`host:${host}`), undefined, "切 CNAME 之前不写路径表");
  await check(id);
  assert.equal(await notes(id, "domain_cert_ready"), 1, "只通知一次");
  // 重新签发沿用 txt（评审 I-2）
  setDns(host, { cname: TARGET });
  await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "active");
  assert.ok(fake.kvGet(`host:${host}`), "连上时写了路径表");
  assert.equal(await notes(id, "domain_active"), 1);
  await repo(Domains).update({ id }, { status: "attention", lastCheckCode: "SSL_FAILED" });
  const re = await app.request(`/domains/${id}/reissue`, "POST");
  assert.equal(re.status, 200, re.text);
  assert.equal(fake.hostname(host)!.ssl.method, "txt", "重新签发按建主机名时的验证方式");
  assert.equal(JSON.parse((await rowOf(id)).cfValidation!).method, "txt");
  await S.deleteDomain(ctx, id, {}, "zh"); // 不占后面用例的 20 个名额
});

test("prevalidation: new subdomain stays http；o2o 不支持预验证改 http", async () => {
  await freeSlots();
  // 新子域名（没有记录）：http，只有 Kumi TXT + CNAME 两条，主机名等 TXT 通过才建
  const fresh = "lp.newsub-a.com";
  const fid = await addOk(fresh);
  await check(fid);
  assert.equal((await rowOf(fid)).cfHostnameId, null);
  const fv = await S.domainView(ctx, fid);
  assert.deepEqual(fv.records.map((r) => r.purpose), ["verify", "cname"]);
  assert.deepEqual(fv.pendingRecords, []);
  proveOwnership(fresh);
  await check(fid);
  assert.equal(fake.hostname(fresh)!.ssl.method, "http");

  // 客户自己的 Cloudflare 区（o2o-）：官方不支持预验证 → 改成 http，原因码给出，切 CNAME 后照常连上
  const o2o = "o2o-shop.brand-c.com";
  setDns(o2o, { cname: "brand-c.com.cdn.cloudflare.net", txt: [verifyValue(ws, o2o)] });
  const oid = await addOk(o2o);
  await check(oid);
  let row = await rowOf(oid);
  assert.equal(row.status, "issuing");
  assert.equal(row.lastCheckCode, "PREVALIDATION_UNSUPPORTED");
  assert.equal(fake.hostname(o2o)!.ssl.method, "http", "改成了 http 验证");
  assert.equal((await S.domainView(ctx, oid)).validation, "http");
  setDns(o2o, { cname: TARGET });
  fake.setHostname(o2o, { status: "active", sslStatus: "active" });
  await check(oid);
  assert.equal((await rowOf(oid)).status, "active");
  for (const d of [fid, oid]) await S.deleteDomain(ctx, d, {}, "zh");
});

test("hostname belongs to the claim holder（评审 C-1）：B 先加未验证、A 验证上线；B 彻底删除 / B 的工作空间删除都不动 A 的主机名", async () => {
  await freeSlots();
  const host = "lp.shared-a.com";
  // B 先添加（没证明所有权）：不建主机名、不记 cfHostnameId
  const B2 = await seedWorkspace({ workspaceId: "ws_dom_b2", userId: "u_dom_b2", name: "B2" });
  const bctx = { workspaceId: B2.workspaceId, userId: B2.userId, role: "owner" as const };
  const b1 = await S.addDomain(bctx, { host });
  await S.runCheck(B2.workspaceId, b1.id);
  assert.equal((await rowOf(b1.id)).cfHostnameId, null);
  const B3 = await seedWorkspace({ workspaceId: "ws_dom_b3", userId: "u_dom_b3", name: "B3" });
  const b3ctx = { workspaceId: B3.workspaceId, userId: B3.userId, role: "owner" as const };
  const b2 = await S.addDomain(b3ctx, { host });
  // A 验证、认领、建主机名、上线
  const a = await activeDomain(host);
  const hid = (await rowOf(a)).cfHostnameId!;
  assert.ok(fake.hostname(host));
  // B 再检测：被 A 认领 → HOSTNAME_TAKEN_KUMI，清掉自己的引用（模拟一份旧引用也会被清掉）
  await repo(Domains).update({ id: b1.id }, { cfHostnameId: hid });
  setDns(host, { txt: [verifyValue(B2.workspaceId, host)], cname: TARGET });
  await S.runCheck(B2.workspaceId, b1.id);
  const brow = await rowOf(b1.id);
  assert.equal(brow.lastCheckCode, "HOSTNAME_TAKEN_KUMI");
  assert.equal(brow.cfHostnameId, null);
  // 就算 B 的行还留着同一个主机名的引用：彻底删除不碰 A 的主机名
  await repo(Domains).update({ id: b1.id }, { cfHostnameId: hid });
  const { purgeAsset } = await import("../server/assets/repo.ts");
  await purgeAsset(bctx, b1.id);
  assert.ok(fake.hostname(host), "B 彻底删除不删 A 的主机名");
  assert.equal(fake.hostname(host)!.id, hid);
  // 另一个工作空间 B3 也早早加了同一主机名并留着旧引用：删除它的工作空间也不碰
  await repo(Domains).update({ id: b2.id }, { cfHostnameId: hid });
  const { deleteWorkspace } = await import("../server/workspace-delete.ts");
  await deleteWorkspace(B3.userId, B3.workspaceId, { confirmName: "B3" }, { lang: "zh" });
  assert.ok(fake.hostname(host), "删除 B 的工作空间不删 A 的主机名");
  assert.equal((await repo(DomainClaims).findOneBy({ host }))?.domainId, a);
  assert.equal((await rowOf(a)).status, "active");
  await S.deleteDomain(ctx, a, {}, "zh");
});

test("CF unavailable postpones without state change：5xx / 限流只推迟（限流按 Retry-After），不改状态", async () => {
  const host = "lp.flaky-a.com";
  const id = await addOk(host);
  proveOwnership(host);
  await check(id);
  assert.equal((await rowOf(id)).status, "issuing");
  fake.failNext(2, 503);
  const r1 = await check(id);
  let row = await rowOf(id);
  assert.equal(row.status, "issuing");
  assert.equal(row.lastCheckCode, "CF_UNAVAILABLE");
  assert.equal(r1.nextRunAt, T + 60_000);
  fake.rateLimitNext(1, 120);
  const r2 = await check(id);
  assert.equal(r2.nextRunAt, T + 120_000);
  assert.equal((await rowOf(id)).status, "issuing");
  // 等待 DNS 阶段建主机名时不通：同样不改状态
  const h2 = "lp.flaky-b.com";
  const id2 = await addOk(h2);
  proveOwnership(h2);
  fake.failNext(2, 502);
  await check(id2);
  row = await rowOf(id2);
  assert.equal(row.status, "dns_pending");
  assert.equal(row.lastCheckCode, "CF_UNAVAILABLE");
  await check(id2);
  assert.equal((await rowOf(id2)).status, "issuing");
});

test("viewer cannot add, profile edit required：查看者 / 成员不能添加；对档案只有查看权限不能绑定；立即检测 10 秒一次", async () => {
  const viewer = await app.addMember("viewer");
  assert.equal((await add("lp.perm-a.com", {}, viewer)).status, 403);
  const member = await app.addMember("member");
  assert.equal((await add("lp.perm-a.com", {}, member)).status, 403);
  const profile = await seedProfile("英国站", ["brand-perm.com"]);
  const editor = await app.addMember("editor");
  const denied = await add("lp.perm-a.com", { profileAssetId: profile }, editor);
  assert.equal(denied.status, 403, denied.text);
  const ok = await add("lp.perm-a.com", { profileAssetId: profile });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.profile.id, profile);
  assert.equal(ok.body.profile.name, "英国站");
  // 格式与保留名
  assert.equal((await add("https://*.brand.com/")).body.code, "domain_host_invalid");
  assert.equal((await add("x.kumi-test.dev")).body.details.reason, "reserved");
  assert.equal((await add("10.0.0.1")).body.details.reason, "ip");
  // 编辑者看得到（工作空间可见）但不能改档案、不能删；能点立即检测（10 秒一次）
  const id = ok.body.id;
  assert.equal((await app.request(`/domains/${id}`, "GET", undefined, editor)).status, 200);
  assert.equal((await app.request(`/domains/${id}`, "PATCH", { profileAssetId: null }, editor)).status, 403);
  assert.equal((await app.request(`/domains/${id}`, "DELETE", undefined, editor)).status, 403);
  await _resetRateLimitsForTests("domain-check:");
  assert.equal((await app.request(`/domains/${id}/check`, "POST", undefined, editor)).status, 200);
  const again = await app.request(`/domains/${id}/check`, "POST");
  assert.equal(again.status, 429);
  assert.equal(again.body.code, "domain_check_throttled");
  assert.equal((await app.request(`/domains/${id}/check`, "POST", undefined, viewer)).status, 403);
});

test("delete blocked with pages, takeDownAll then delete：有已发布页面 409 列出页面；全部下线后删除（进回收站、释放主机名）", async () => {
  const host = "lp.pages-a.com";
  const id = await addOk(host);
  proveOwnership(host);
  await check(id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  const page = await app.request("/landing-pages", "POST", { name: "春季活动" });
  assert.equal(page.status, 200, page.text);
  await repo(LandingPages).update({ id: page.body.id }, { publishedVersion: 1, host: "kumi", domainId: id, path: "/spring", publishedUrl: `https://${host}/spring/` });
  const blocked = await app.request(`/domains/${id}`, "DELETE");
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "domain_has_pages");
  assert.deepEqual(blocked.body.details.pages.map((p: any) => [p.name, p.path]), [["春季活动", "/spring"]]);
  // 走资产回收站也一样拦
  assert.equal((await app.request(`/assets/${id}`, "DELETE")).status, 409);
  const v = await S.domainView(ctx, id);
  assert.equal(v.pages.length, 1);
  const done = await app.request(`/domains/${id}?takeDownAll=1`, "DELETE");
  assert.equal(done.status, 200, done.text);
  assert.equal((await repo(LandingPages).findOneBy({ id: page.body.id }))!.publishedVersion, null);
  // 进了回收站：后台检测释放主机名、KV、认领
  await drain();
  const row = await rowOf(id);
  assert.equal(row.cfHostnameId, null);
  assert.equal(fake.hostname(host), undefined);
  assert.equal(fake.kvGet(`host:${host}`), undefined);
  assert.equal(await repo(DomainClaims).findOneBy({ host }), null);
});

test("restore from trash rechecks claim：恢复后重新检测，主机名期间被别的工作空间认领就说明被占用", async () => {
  const host = "lp.restore-a.com";
  const id = await addOk(host);
  proveOwnership(host);
  await check(id);
  assert.equal((await rowOf(id)).status, "issuing");
  assert.equal((await app.request(`/assets/${id}`, "DELETE")).status, 200);
  await drain();
  assert.equal(await repo(DomainClaims).findOneBy({ host }), null);
  assert.equal((await rowOf(id)).status, "dns_pending");
  // 期间 B 认领了
  const vB = await S.addDomain(B.ctx, { host });
  setDns(host, { txt: [verifyValue(B.workspaceId, host), verifyValue(ws, host)] });
  await check(vB.id, B.workspaceId);
  assert.equal((await rowOf(vB.id)).status, "issuing");
  const restored = await app.request(`/assets/${id}/restore`, "POST");
  assert.equal(restored.status, 200, restored.text);
  assert.ok(Number((await getJob(ws, S.CHECK_JOB, id))!.nextRunAt) <= T);
  await drain();
  const row = await rowOf(id);
  assert.equal(row.status, "dns_pending");
  assert.equal(row.lastCheckCode, "HOSTNAME_TAKEN_KUMI");
  // 彻底删除：认领与明细一起删，B 的认领不受影响
  assert.equal((await app.request(`/assets/${id}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/assets/${id}?purge=1`, "DELETE")).status, 200);
  assert.equal(await repo(Domains).findOneBy({ id }), null);
  assert.equal((await repo(DomainClaims).findOneBy({ host }))?.domainId, vB.id);
  assert.equal(await repo(ScheduledJobs).findOneBy({ workspaceId: ws, kind: S.CHECK_JOB, key: id }), null);
});

test("profile trash blocked while domains bound：档案下还有域名就不能进回收站，列出域名", async () => {
  const profile = await seedProfile("日本站");
  const r = await add("lp.prof-a.com", { profileAssetId: profile });
  assert.equal(r.status, 200, r.text);
  const blocked = await app.request(`/assets/${profile}`, "DELETE");
  assert.equal(blocked.status, 409, blocked.text);
  assert.equal(blocked.body.code, "profile_has_domains");
  assert.deepEqual(blocked.body.details.domains.map((d: any) => d.name), ["lp.prof-a.com"]);
  // 改成不绑档案（没有已发布页面，不用确认）后就能删
  const p = await app.request(`/domains/${r.body.id}`, "PATCH", { profileAssetId: null });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.profile, null);
  assert.equal((await app.request(`/assets/${profile}`, "DELETE")).status, 200);
});

test("notifications once per transition：同一次迁移只通知一次（重复检测、两路并发检测都一样）", async () => {
  const host = "lp.notify-a.com";
  const id = await addOk(host);
  proveOwnership(host);
  await check(id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await Promise.all([check(id), check(id), S.runCheck(ws, id)]);
  await check(id);
  assert.equal(await notes(id, "domain_active"), 1);
  fake.setHostname(host, { status: "moved", sslStatus: "active" });
  await Promise.all([check(id), check(id)]);
  await check(id);
  await check(id);
  assert.equal(await notes(id, "domain_attention"), 1);
  const n = await repo(Notifications).findOneBy({ assetId: id, kind: "domain_attention" });
  assert.equal(n!.userId, owner);
  assert.equal(JSON.parse(n!.data).name, host);
});

/** 加一个域名并走到已连接 */
async function activeDomain(host: string): Promise<string> {
  const id = await addOk(host);
  proveOwnership(host);
  await check(id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  assert.equal((await rowOf(id)).status, "active");
  return id;
}

test("connected or live domains never expire：曾连上过 / 有已发布页面的域名超过 7 天转「需要处理」不释放；CNAME 类问题不给重新签发", async () => {
  const host = "lp.keep-a.com";
  const id = await activeDomain(host);
  fake.setHostname(host, { status: "active", sslStatus: "expired" });
  await check(id);
  assert.equal((await app.request(`/domains/${id}/reissue`, "POST")).status, 200);
  assert.equal((await rowOf(id)).status, "issuing");
  fake.setHostname(host, { status: "pending", sslStatus: "pending_validation" });
  T += 7 * 86_400_000 + 1000;
  await check(id);
  const row = await rowOf(id);
  assert.equal(row.status, "attention");
  assert.ok(row.cfHostnameId && fake.hostname(host), "主机名还在");
  assert.equal((await repo(DomainClaims).findOneBy({ host }))?.domainId, id);
  // 从没连上、但上面有已发布页面（数据层面）：同样不过期
  const h2 = "lp.keep-b.com";
  const id2 = await addOk(h2);
  proveOwnership(h2);
  await check(id2);
  const page = await app.request("/landing-pages", "POST", { name: "保留页" });
  await repo(LandingPages).update({ id: page.body.id }, { publishedVersion: 1, host: "kumi", domainId: id2, path: "/", publishedUrl: `https://${h2}/` });
  T += 7 * 86_400_000 + 1000;
  await check(id2);
  assert.equal((await rowOf(id2)).status, "attention");
  await repo(LandingPages).update({ id: page.body.id }, { publishedVersion: null, domainId: null, path: null });
  // CNAME 被撤的「需要处理」：重新签发 409，提示去改 DNS
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  fake.setHostname(host, { status: "moved", sslStatus: "active" });
  await check(id);
  const re = await app.request(`/domains/${id}/reissue`, "POST");
  assert.equal(re.status, 409);
  assert.equal(re.body.code, "domain_fix_dns_first");
});

test("restore in folder schedules check and does not expire：目录里的域名随目录恢复后有检测任务、7 天重新计时；释放没跑就恢复，彻底删除仍删主机名", async () => {
  const host = "lp.folder-a.com";
  const id = await activeDomain(host);
  const folder = await createAsset(ctx, "folder", "域名目录", {});
  await patchAsset(ctx, id, { parentId: folder.id });
  assert.equal((await app.request(`/assets/${folder.id}`, "DELETE")).status, 200);
  await drain();
  assert.equal(await getJob(ws, S.CHECK_JOB, id), null, "释放后检测任务结束");
  assert.equal(fake.hostname(host), undefined);
  T += 8 * 86_400_000;
  assert.equal((await app.request(`/assets/${folder.id}/restore`, "POST")).status, 200);
  const job = await getJob(ws, S.CHECK_JOB, id);
  assert.ok(job, "恢复后排了检测");
  assert.equal(Number((await rowOf(id)).verifySince), T, "7 天从恢复时重新计时（domains.verifySince）");
  await drain();
  const row = await rowOf(id);
  assert.notEqual(row.status, "expired");
  assert.equal(row.status, "issuing");

  // 进回收站后释放还没跑就恢复：cfHostnameId 留着，之后彻底删除照样删掉主机名
  const h2 = "lp.folder-b.com";
  const id2 = await activeDomain(h2);
  assert.equal((await app.request(`/assets/${id2}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/assets/${id2}/restore`, "POST")).status, 200);
  const r2 = await rowOf(id2);
  assert.equal(r2.status, "dns_pending");
  assert.ok(r2.cfHostnameId);
  assert.equal((await app.request(`/assets/${id2}?purge=1`, "DELETE")).status, 200);
  assert.equal(fake.hostname(h2), undefined);
  assert.equal(await repo(DomainClaims).findOneBy({ host: h2 }), null);
});

test("released hostname not resurrected：主机名被释放（认领已不是自己的）后，拿着旧行的检测不按名重建", async () => {
  const host = "lp.zombie-a.com";
  const id = await addOk(host);
  proveOwnership(host);
  await check(id);
  const row = await rowOf(id);
  // 模拟另一路刚释放：删了主机名与认领，这一路手里还是旧的 cfHostnameId
  await deleteHostname(row.cfHostnameId!, host);
  await repo(DomainClaims).delete({ host });
  await check(id);
  assert.equal(fake.hostname(host), undefined, "没有复活");
  assert.equal((await rowOf(id)).status, "issuing");
});

test("profile change redeploys in background：有已发布页面时换档案要确认，确认后排后台重新部署（与代码标签同一任务）", async () => {
  const host = "lp.redeploy-a.com";
  const id = await activeDomain(host);
  const profile = await seedProfile("美国站");
  const page = await app.request("/landing-pages", "POST", { name: "边缘页" });
  await repo(LandingPages).update({ id: page.body.id }, { publishedVersion: 1, host: "edge", domainId: id, path: "/", publishedUrl: `https://${host}/` });
  const ask = await app.request(`/domains/${id}`, "PATCH", { profileAssetId: profile });
  assert.equal(ask.status, 409);
  assert.equal(ask.body.code, "domain_profile_confirm");
  const ok = await app.request(`/domains/${id}`, "PATCH", { profileAssetId: profile, confirm: true });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.profile.id, profile);
  assert.equal(ok.body.redeploy.status, "queued");
  assert.equal(ok.body.redeploy.total, 1);
  assert.ok(await getJob(ws, "lp_code_redeploy", id));
  await repo(LandingPages).update({ id: page.body.id }, { publishedVersion: null, domainId: null, path: null });
});

test("check now while background check running：后台正在检测时立即检测回 409 domain_busy，不占名额", async () => {
  const id = await addOk("lp.busy-a.com");
  await _resetRateLimitsForTests("domain-check:");
  const lease = `domain-check-run:${id}`;
  assert.ok(await tryAcquire(lease, 1, 90_000));
  const r = await app.request(`/domains/${id}/check`, "POST");
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "domain_busy");
  await giveBack(lease);
  assert.equal((await app.request(`/domains/${id}/check`, "POST")).status, 200);
});

test("moving a domain into a folder does not redeploy its pages：域名资产拖进目录走子树语义，不排 lp_code_redeploy、不动重新部署进度", async () => {
  const host = "lp.move-a.com";
  const id = await activeDomain(host);
  const page = await app.request("/landing-pages", "POST", { name: "移动页" });
  await repo(LandingPages).update({ id: page.body.id }, { publishedVersion: 1, host: "edge", domainId: id, path: "/", publishedUrl: `https://${host}/` });
  const folder = await createAsset(ctx, "folder", "移动目录", {});
  await patchAsset(ctx, id, { parentId: folder.id });
  await patchAsset(ctx, id, { parentId: null });
  assert.equal(await getJob(ws, "lp_code_redeploy", id), null);
  assert.equal((await S.domainView(ctx, id)).redeploy, null);
  await repo(LandingPages).update({ id: page.body.id }, { publishedVersion: null, domainId: null, path: null });
});

test("trash during a running check reruns at once：检测进行中进回收站，那一轮写回后马上再跑去释放主机名", async () => {
  const host = "lp.midtrash-a.com";
  const id = await activeDomain(host);
  await drain();
  await repo(ScheduledJobs).update({ workspaceId: ws, kind: S.CHECK_JOB, key: id }, { nextRunAt: T });
  // 读主机名时被限流 1 秒（请求内等一次再试）：检测这段时间里进回收站
  fake.rateLimitNext(1, 1);
  const running = _tickSchedulerOnce(T);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await app.request(`/assets/${id}`, "DELETE")).status, 200);
  await running;
  const job = await getJob(ws, S.CHECK_JOB, id);
  assert.ok(job && Number(job.nextRunAt) <= T + 1000, "马上再跑");
  T += 1000;
  await drain();
  assert.equal(fake.hostname(host), undefined);
  assert.equal(await repo(DomainClaims).findOneBy({ host }), null);
});

test("delete or rebind needs edit on the bound profile：没有所绑档案编辑权限时删除（含资产回收站路径）与换档案都 403", async () => {
  const editor = await app.addMember("editor");
  const profile = await seedProfile("受限站");
  const r = await add("lp.boundperm-a.com", {}, editor);
  assert.equal(r.status, 200, r.text);
  await repo(Domains).update({ id: r.body.id }, { profileAssetId: profile });
  assert.equal((await app.request(`/domains/${r.body.id}`, "DELETE", undefined, editor)).status, 403);
  assert.equal((await app.request(`/assets/${r.body.id}`, "DELETE", undefined, editor)).status, 403);
  assert.equal((await app.request(`/domains/${r.body.id}`, "PATCH", { profileAssetId: null }, editor)).status, 403);
  // 有权限的人（所有者）能删
  await repo(Domains).update({ id: r.body.id }, { profileAssetId: null });
  assert.equal((await app.request(`/domains/${r.body.id}`, "DELETE", undefined, editor)).status, 200);
});

test("limit 20 per workspace：最多 20 个（不含回收站），满了 409；回收站里的恢复时也算", async () => {
  // 目录里有一个域名在回收站：满了以后随目录恢复也算上限
  const parked = await S.addDomain(ctx, { host: "lp.parked-a.com" });
  const folder = await createAsset(ctx, "folder", "停放", {});
  await patchAsset(ctx, parked.id, { parentId: folder.id });
  assert.equal((await app.request(`/assets/${folder.id}`, "DELETE")).status, 200);
  const used = (await app.request("/domains")).body.used as number;
  assert.equal((await app.request("/domains")).body.limit, 20);
  const ids: string[] = [];
  for (let i = used; i < 20; i++) ids.push((await S.addDomain(ctx, { host: `lp${i}.limit-a.com` })).id);
  const full = await add("lp.limit-over.com");
  assert.equal(full.status, 409);
  assert.equal(full.body.code, "domain_limit");
  const list = await app.request("/domains");
  assert.equal(list.body.used, 20);
  assert.equal(list.body.enabled, true);
  // 资产库域名列表（Task 7）：即时校验的格式规则与服务端同一份；每行带检测时间 / 逐条结果、下一步、过期时间
  assert.ok(list.body.rules.reserved.includes(TARGET), "Kumi 自己的主机名在保留名单里");
  assert.equal(list.body.ptengineApi, false);
  const fresh = list.body.items.find((d: any) => d.host === "lp19.limit-a.com" || d.id === ids.at(-1));
  assert.equal(fresh.nextAction, "set_dns");
  assert.ok(fresh.expiresAt > fresh.createdAt, "没连上的域名给出过期时间");
  assert.ok("checkAt" in fresh && "checkDetail" in fresh);
  // 删一个就能再加；回收站里那个恢复时超了上限
  assert.equal((await app.request(`/domains/${ids[0]}`, "DELETE")).status, 200);
  assert.equal((await add("lp.limit-over.com")).status, 200);
  assert.equal((await app.request(`/assets/${ids[0]}/restore`, "POST")).body.code, "domain_limit");
  assert.equal((await app.request(`/assets/${folder.id}/restore`, "POST")).body.code, "domain_limit");
});

test("profile change computes registration inside the transaction：换档案与别处刷新档案采集域名并发时，登记状态按最新那份算（不写进旧结论）", async () => {
  // 前面用例占满了 20 个名额：直接标进回收站腾一个（只改资产行）
  const { Assets } = await import("../server/db/entities.ts");
  const { IsNull } = await import("typeorm");
  await repo(Assets).update({ workspaceId: ws, kind: "domain", deletedAt: IsNull() }, { deletedAt: Date.now() });
  const prof = await seedProfile("并发档案", []);
  const host = "lp.profrace-a.com";
  const id = await addOk(host);
  const { setProfileDomains } = await import("../server/integrations/ptengine/profiles.ts");
  // 换档案的请求已经读过库、事务还没开始：这时别处刷新了档案的采集域名（覆盖了这个主机）
  S._setProfileTxHookForTests(async () => {
    S._setProfileTxHookForTests(undefined);
    assert.equal(await setProfileDomains(ws, prof, { domains: ["profrace-a.com"] }, Date.now()), true);
  });
  try {
    const v = await S.setDomainProfile(ctx, id, { profileAssetId: prof }, "zh");
    assert.equal(v.ptengineReg, "covered", "按刷新后的采集域名算");
  } finally {
    S._setProfileTxHookForTests(undefined);
  }
  const row = await rowOf(id);
  assert.equal(row.ptengineReg, "covered");
  assert.equal(row.profileAssignedVia, "manual");
  await S.deleteDomain(ctx, id, {}, "zh");
});

test("mismatch only looks at the host's own record（批次 4b 评审 I1）：主域上的值属于别的工作空间的根域名 / 同空间兄弟子域名时算「还没有」，主机名自己那条值不对才算「不一致」；本行的值放在主域上照样通过", async () => {
  await freeSlots();
  const apex = "brand-i1.com";
  const host = `lp.${apex}`;
  // 别的工作空间接入了根域名，它的验证值在 _kumi-verify.brand-i1.com
  setDns(apex, { txt: [verifyValue(B.workspaceId, apex)] });
  const id = await addOk(host);
  await check(id);
  let row = await rowOf(id);
  assert.equal(row.lastCheckCode, "OWNERSHIP_NOT_FOUND", "主域上别人的值不算不一致");
  assert.equal(JSON.parse(row.lastCheckDetail!).ownership, "missing");
  // 同空间兄弟子域名的值放在主域上
  setDns(apex, { txt: [verifyValue(ws, `shop.${apex}`)] });
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, "OWNERSHIP_NOT_FOUND");
  // 主机名自己那条的值不对：不一致
  setDns(host, { txt: [verifyValue(B.workspaceId, host)] });
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, "OWNERSHIP_MISMATCH");
  // 本行的值放在主域上（一个主域下多个子域名只放一条）：通过
  setDns(host, { txt: [] });
  setDns(apex, { txt: [verifyValue(B.workspaceId, apex), verifyValue(ws, host)] });
  await check(id);
  row = await rowOf(id);
  assert.notEqual(row.ownershipAt, null);
  // 纯函数：根域名自己那条照常
  const look = { txt: [verifyValue(ws, apex)], apexTxt: [], cname: null, a: [], aaaa: [], failed: false };
  assert.equal(S.diagnose(ws, apex, TARGET, look).ownership, "found");
});

test("taken by another workspace beats value mismatch（第 1 期验收走查）：对方已认领时，后来的工作空间看到 TXT 是对方的值也直接说被占用，不说「值不一致」", async () => {
  await freeSlots();
  const host = "lp.dup-walk.com";
  const idA = await addOk(host);
  const vB = await S.addDomain(B.ctx, { host });
  proveOwnership(host, B.workspaceId);
  await check(vB.id, B.workspaceId);
  assert.equal((await rowOf(vB.id)).status, "issuing");
  // A 这边查到的 TXT 只有 B 的值（以前报 OWNERSHIP_MISMATCH，让人去改对方的记录）
  await check(idA);
  const a = await rowOf(idA);
  assert.equal(a.lastCheckCode, "HOSTNAME_TAKEN_KUMI");
  assert.equal((await S.domainView(ctx, idA)).nextAction, "resolve_conflict");
  await S.deleteDomain(ctx, idA, {}, "zh");
});

test("taken on another platform after grace（第 1 期验收走查）：CNAME 已指向 Kumi、域名服务 15 分钟后仍说没 CNAME 到本区 → HOSTNAME_TAKEN_EXTERNAL / resolve_conflict；对方释放后照常连上", async () => {
  await freeSlots();
  const host = "taken-lp.ext-walk.com";
  const id = await addOk(host);
  proveOwnership(host);
  await check(id);
  let row = await rowOf(id);
  assert.equal(row.status, "issuing");
  assert.equal(fake.hostname(host)!.status, "pending");
  // 宽限期内：照常「签发中」
  T += 5 * 60_000;
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, null);
  assert.equal((await S.domainView(ctx, id)).nextAction, "wait");
  // 过了宽限期仍没生效
  T += S.TAKEN_EXTERNAL_AFTER_MS;
  await check(id);
  row = await rowOf(id);
  assert.equal(row.status, "issuing");
  assert.equal(row.lastCheckCode, "HOSTNAME_TAKEN_EXTERNAL");
  assert.equal((await S.domainView(ctx, id)).nextAction, "resolve_conflict");
  // CNAME 不指向 Kumi 时不这么判（那是 CNAME 的问题）
  setDns(host, { cname: "old.example.net" });
  await check(id);
  assert.equal((await rowOf(id)).lastCheckCode, "CNAME_WRONG_TARGET");
  // 原平台删掉后生效 → 已连接
  setDns(host, { cname: TARGET });
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  assert.equal((await rowOf(id)).status, "active");
  await S.deleteDomain(ctx, id, {}, "zh");
});

test("prevalidation switches to http once cname points to kumi（第 1 期验收走查）：提前签发途中客户已切 CNAME → 证书改 http 验证，不再等证书 TXT", async () => {
  await freeSlots();
  const host = "shop.early-switch.com";
  dns[host] = { a: ["198.51.100.30"] };
  writeFileSync(dnsFile, JSON.stringify(dns));
  const id = await addOk(host);
  setDns(host, { txt: [verifyValue(ws, host)] });
  await check(id);
  assert.equal(fake.hostname(host)!.ssl.method, "txt");
  assert.equal((await S.domainView(ctx, id)).validation, "txt");
  // 没加证书 TXT 就把 CNAME 切过来了
  setDns(host, { cname: TARGET });
  await check(id);
  assert.equal(fake.hostname(host)!.ssl.method, "http", "改成 http 验证：切过来后自动签发");
  const v = await S.domainView(ctx, id);
  assert.equal(v.validation, "http");
  assert.equal(v.status, "issuing");
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await check(id);
  assert.equal((await rowOf(id)).status, "active");
  await S.deleteDomain(ctx, id, {}, "zh");
});
