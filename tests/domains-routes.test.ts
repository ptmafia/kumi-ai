/**
 * 客户自定义域名的路径表同步与对账（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 4；设计 2026-11-22-domains.md §3.6、§3.9）。
 * 假 Cloudflare（自定义主机名 + KV + 分发 Worker 设置）+ 假 DNS 文件；「发布到域名」用「事务里改 landing_pages + bumpRoutesRev」代替。
 * 路径表值格式、metadata、按前缀枚举的对账、域名健康报告见第 1 期整改 A2 / A11 / A15 / C2 / C4（docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md）。
 * sqlite 与 pg 都跑；双节点并发（两个独立进程连同一个 pg）只在 TEST_DB=pg 时跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const tmp = mkdtempSync(join(tmpdir(), "kumi-domains-routes-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "dom-rt-token", accountId: "acc-dom-rt", namespace: "ns-dom-rt", zoneId: "zone-dom-rt", kvNamespace: "kv-dom-rt" };
const TARGET = "domains.kumi-routes.dev";
const cfEnv = {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-routes.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
};
Object.assign(process.env, cfEnv);

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, testDialect, seedWorkspace } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
await setupTestDb("domains-routes");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.PLATFORM_ADMIN_USER_IDS;
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, DomainClaims, LandingPages, LandingPageVersions, ScheduledJobs } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const R = await import("../server/domains/routes.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { ensureHostname, deleteHostname } = await import("../server/domains/cloudflare.ts");
const { putRoutes } = await import("../server/domains/kv.ts");
const { _setSchedulerClock, _tickSchedulerOnce, getJob } = await import("../server/engine/scheduler.ts");
const { createPage } = await import("../server/landing-pages/service.ts");
const { trashAsset } = await import("../server/assets/repo.ts");
const { transaction } = await import("../server/store");
registerDomainJobs();

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const dns: Record<string, unknown> = {};
function prove(host: string) {
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
}
/** 添加并走到「已连接」（认领、建主机名、证书生效；进 active 时会同步一次路径表） */
async function activeDomain(host: string): Promise<string> {
  const r = await app.request("/domains", "POST", { host });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  prove(host);
  await S.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}
const page = async (name: string) => (await createPage(ctx, { name }, "zh")).id;
/** Task 5 之前的「发布到域名 / 下线」：同一事务里改 landing_pages 并 routesRev + 1 */
async function publishTo(domainId: string, pageId: string, path: string | null) {
  await transaction(async () => {
    await repo(LandingPages).update({ id: pageId }, path === null ? { domainId: null, path: null, publishedVersion: null } : { domainId, path, publishedVersion: 1 });
    await R.bumpRoutesRev(domainId);
  });
}
const kv = (host: string) => {
  const v = fake.kvGet(`host:${host}`);
  return v === undefined ? undefined : JSON.parse(v);
};
/** 跑到这一刻到点的任务都跑完（每轮最多认领几个） */
async function drain(): Promise<void> {
  for (let i = 0; i < 50 && (await _tickSchedulerOnce(T)) > 0; i++);
}
const rev = async (id: string) => (await repo(Domains).findOneBy({ id }))!.routesRev;
const meta = (host: string) => fake.kvMeta(`host:${host}`);
const kvPuts = (host: string) => fake.calls.filter((c: { method: string; path: string }) => c.method === "PUT" && c.path.endsWith(encodeURIComponent(`host:${host}`))).length;

const { pageScriptName } = await import("../shared/landing-pages/source.ts");
const route = async (pageId: string, extra: Record<string, unknown> = {}) => ({ script: pageScriptName(pageId), ...extra });

test("sync writes whole table from db：根 + /spring + /spring-sale，每条带脚本 / noindex / lastmod，metadata 带版本与哈希；下线 / 进回收站的页面去掉；没认领的域名不写 KV", async () => {
  const host = "lp.sync-a.com";
  const id = await activeDomain(host);
  assert.deepEqual(kv(host), { routes: {} }, "连上时写了空表");
  assert.deepEqual(meta(host), { v: 0, h: R.routesHash({ routes: {} }) });
  const [a, b, c] = [await page("根"), await page("春季"), await page("春季促销")];
  await publishTo(id, a, "/");
  await publishTo(id, b, "/spring");
  await publishTo(id, c, "/spring-sale");
  // 线上那一版：b 关了收录，a 有发布时间（c 的版本行不在：只写脚本）
  const at = Date.UTC(2026, 10, 20, 8, 0, 0, 123);
  const ver = (pageId: string, extra: Record<string, unknown>) => repo(LandingPageVersions).insert({ pageId, version: 1, workspaceId: ws, sourceSha: "", sourceSize: 0, compilerVersion: "x", issues: "[]", trackKeys: null, note: null, createdBy: owner, createdAt: at, published: 1, ...extra });
  await ver(a, { publishedAt: at });
  await ver(b, { noIndex: 1, publishedAt: at + 1000 });
  const r = await R.syncDomainRoutes(id);
  assert.deepEqual(r, { status: "synced", v: 3, count: 3 });
  const want = { routes: { "/": await route(a, { lastmod: "2026-11-20T08:00:00Z" }), "/spring": await route(b, { noindex: true, lastmod: "2026-11-20T08:00:01Z" }), "/spring-sale": await route(c) } };
  assert.deepEqual(kv(host), want);
  assert.deepEqual(meta(host), { v: 3, h: R.routesHash(want) });
  // 下线一页、另一页进回收站：整份重推导
  await publishTo(id, b, null);
  await trashAsset(ctx, c);
  await R.bumpRoutesRev(id);
  assert.equal((await R.syncDomainRoutes(id)).status, "synced");
  assert.deepEqual(Object.keys(kv(host).routes), ["/"]);
  assert.equal(meta(host).v, await rev(id));

  // 还没通过所有权验证（没有认领）：不写 host:<host>，哪怕库里有页面指着它
  const pending = await app.request("/domains", "POST", { host: "lp.sync-pending.com" });
  const pid = pending.body.id as string;
  await publishTo(pid, await page("待验证"), "/");
  assert.deepEqual(await R.syncDomainRoutes(pid), { status: "skipped", reason: "not_claimed" });
  assert.equal(kv("lp.sync-pending.com"), undefined);
  assert.deepEqual(await R.syncDomainRoutes("domain_doesnotexist"), { status: "skipped", reason: "gone" });
});

test("derive 的域名级设置（C2 / C4）：redirectHost → 只写 redirect；notFoundPageId 是本域名上的页面 → notFound 是它的脚本，不在本域名上 / 不合法的跳转目标不写", async () => {
  const host = "lp.edge-a.com";
  const id = await activeDomain(host);
  const [home, lost, other] = [await page("首页"), await page("找不到"), await page("别处")];
  await publishTo(id, home, "/");
  await publishTo(id, lost, "/lost");
  const row = (await repo(Domains).findOneBy({ id }))!;
  assert.deepEqual(await R.derive(row, { redirectHost: "WWW.Edge-A.com" }), { routes: {}, redirect: "www.edge-a.com" });
  assert.deepEqual(await R.derive(row, { notFoundPageId: lost }), { routes: { "/": await route(home), "/lost": await route(lost) }, notFound: pageScriptName(lost) });
  assert.deepEqual(await R.derive(row, { notFoundPageId: other }), { routes: { "/": await route(home), "/lost": await route(lost) } }, "404 页没发布在本域名上不写");
  for (const bad of ["http://evil.com/", "lp.edge-a.com", "no-dot"]) assert.deepEqual(Object.keys((await R.derive(row, { redirectHost: bad })) as object), ["routes"], bad);
  // 缺省从 domains 行上的同名字段读（字段由批次 2 加列）
  assert.deepEqual(await R.derive({ ...row, redirectHost: "www.edge-a.com" } as typeof row), { routes: {}, redirect: "www.edge-a.com" });
  // 没认领 / 在回收站：不写
  assert.equal(await R.derive({ ...row, host: "lp.unclaimed.com" }), "not_claimed");
});

test("syncs for one host coalesce：一个在跑时后来的共享一个在等的；在等的那次拿到锁之后才推导，包含跑的期间发的页；同节点 200 次并发只写 ≤ 2 次", async () => {
  const host = "lp.serial-a.com";
  const id = await activeDomain(host);
  const [a, b, c] = [await page("一"), await page("二"), await page("三")];
  await publishTo(id, a, "/");
  await publishTo(id, b, "/two");

  // 第一次同步停在写之前；这时别的请求发了 /three 并要求同步（两次），它们共享一个在等的
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let paused!: () => void;
  const atGate = new Promise<void>((r) => (paused = r));
  const order: number[] = [];
  R._setSyncHookForTests(async (stage, did, v) => {
    if (stage !== "beforePut" || did !== id) return;
    order.push(v);
    if (order.length === 1) {
      paused();
      await gate;
    }
  });
  const before = kvPuts(host);
  const first = R.syncDomainRoutes(id);
  await atGate;
  await publishTo(id, c, "/three");
  const [x, y] = [R.syncDomainRoutes(id), R.syncDomainRoutes(id)];
  release();
  const [r1, r2, r3] = await Promise.all([first, x, y]);
  R._setSyncHookForTests(undefined);
  const v = await rev(id);
  assert.deepEqual(r1, { status: "synced", v: v - 1, count: 2 }, "第一次写的是它推导的那一版，不重试");
  assert.deepEqual(r2, { status: "synced", v, count: 3 });
  assert.deepEqual(r3, r2, "后来的两次共享同一个结果");
  assert.deepEqual(order, [v - 1, v], "在等的那次排在后面、包含跑的期间发的页");
  assert.equal(kvPuts(host) - before, 2);
  assert.deepEqual(Object.keys(kv(host).routes).sort(), ["/", "/three", "/two"]);
  assert.equal(meta(host).v, v);

  // 200 次并发：最多一个在跑、一个在等，只推导 / 写 ≤ 2 次
  let derived = 0;
  R._setSyncHookForTests(async (stage, did) => {
    if (stage === "beforePut" && did === id) derived++;
  });
  const p0 = kvPuts(host);
  const all = await Promise.all(Array.from({ length: 200 }, () => R.syncDomainRoutes(id)));
  R._setSyncHookForTests(undefined);
  assert.ok(all.every((r) => r.status === "synced"));
  assert.ok(derived <= 2, `推导写入了 ${derived} 次`);
  assert.ok(kvPuts(host) - p0 <= 2);

  // 在同步里又要求同步同一主机（例如钩子里）：不排队等自己，改排 domain_sync 返回 queued
  let nested: unknown;
  R._setSyncHookForTests(async (stage, did) => {
    if (stage === "beforePut" && did === id && !nested) nested = await R.syncDomainRoutes(id);
  });
  assert.equal((await R.syncDomainRoutes(id)).status, "synced");
  R._setSyncHookForTests(undefined);
  assert.equal((nested as { status: string; code: string }).status, "queued");
  assert.equal((nested as { code: string }).code, "SYNC_BUSY");
  await repo(ScheduledJobs).delete({ kind: R.SYNC_JOB, key: R.syncJobKey(host) });
});

test("another node holds the host lock：1 秒内拿不到跨节点锁就不等，排 domain_sync 返回 queued；锁放开后任务写好、最终收敛", async () => {
  const host = "lp.busy-a.com";
  const id = await activeDomain(host);
  const p = await page("忙");
  await publishTo(id, p, "/busy");
  // 模拟别的节点拿着这个主机的锁（publish_locks 一行，没过期）
  const { PublishLocks } = await import("../server/db/entities.ts");
  await repo(PublishLocks).insert({ lockKey: `domain-routes:${host}`, holder: "other-node:x", expiresAt: Date.now() + 60_000 });
  const t0 = Date.now();
  const r = await R.syncDomainRoutes(id);
  assert.ok(Date.now() - t0 < 2_500, "不阻塞");
  assert.equal(r.status, "queued");
  assert.equal((r as { code: string }).code, "SYNC_BUSY");
  assert.equal((r as { retryAt: number }).retryAt, T + 2_000);
  assert.deepEqual(kv(host).routes, {}, "没写");
  const job = await getJob(R.RECONCILE_WORKSPACE, R.SYNC_JOB, R.syncJobKey(host));
  assert.ok(job);
  assert.equal(JSON.parse(job!.payload).key, `host:${host}`);
  // 锁还在：任务推迟 2 秒，不算失败
  await repo(ScheduledJobs).createQueryBuilder().update().set({ nextRunAt: T + 10 * 86_400_000 }).where("kind <> :k OR key <> :key", { k: R.SYNC_JOB, key: R.syncJobKey(host) }).execute();
  T += 2_000;
  await drain();
  const again = await getJob(R.RECONCILE_WORKSPACE, R.SYNC_JOB, R.syncJobKey(host));
  assert.equal(Number(again!.nextRunAt), T + 2_000);
  assert.equal(again!.attempts, 0);
  // 别的节点写完放锁：任务写好、删掉
  await repo(PublishLocks).delete({ lockKey: `domain-routes:${host}` });
  T += 2_000;
  await drain();
  assert.equal(await getJob(R.RECONCILE_WORKSPACE, R.SYNC_JOB, R.syncJobKey(host)), null);
  assert.deepEqual(Object.keys(kv(host).routes), ["/busy"]);
  assert.equal(meta(host).v, await rev(id));
});

test("noIndex backfill：迁移按版本的 SEO 快照回填（关了收录的写 1，没快照 / 允许收录的不动），可重复执行", async () => {
  const { putBlob } = await import("../server/blobs/store.ts");
  const { backfillNoIndex } = await import("../server/db/migrations/1758000082300-LandingPageVersionNoIndex.ts");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const [x, y, z] = [await page("回填甲"), await page("回填乙"), await page("回填丙")];
  const snap = async (noIndex: boolean) => (await putBlob(ws, JSON.stringify({ seo: { title: "t", noIndex }, seoFixes: null, favicon: null }))).sha;
  const base = { version: 7, workspaceId: ws, sourceSha: "", sourceSize: 0, compilerVersion: "x", issues: "[]", trackKeys: null, note: null, createdBy: owner, createdAt: Date.now(), published: 1 };
  await repo(LandingPageVersions).insert({ ...base, pageId: x, settingsSha: await snap(true) });
  await repo(LandingPageVersions).insert({ ...base, pageId: y, settingsSha: await snap(false) });
  await repo(LandingPageVersions).insert({ ...base, pageId: z });
  const qr = getDataSource().createQueryRunner();
  try {
    assert.equal(await backfillNoIndex(qr), 1);
    assert.equal(await backfillNoIndex(qr), 0, "再跑一次不改");
  } finally {
    await qr.release();
  }
  const got = async (pid: string) => Number((await repo(LandingPageVersions).findOneBy({ pageId: pid, version: 7 }))!.noIndex);
  assert.deepEqual([await got(x), await got(y), await got(z)], [1, 0, 0]);
});

test("sync failure queues retry and recovers：KV 不通排 domain_sync（1 分钟后）；限流按 Retry-After 推迟且不算失败；到点整份写好、任务结束", async () => {
  const host = "lp.retry-a.com";
  const id = await activeDomain(host);
  const p = await page("重试");
  await publishTo(id, p, "/");
  // 5xx 两次（适配器内重试一次后放弃）
  fake.failNext(2, 503);
  const r = await R.syncDomainRoutes(id);
  assert.equal(r.status, "queued");
  assert.equal((r as { code: string }).code, "CF_UNAVAILABLE");
  assert.deepEqual(kv(host).routes, {});
  let job = await getJob(R.RECONCILE_WORKSPACE, R.SYNC_JOB, R.syncJobKey(host));
  assert.equal(Number(job!.nextRunAt), T + 60_000);

  // 到点之前又发了一页：任务跑的时候按库整份写
  const q = await page("又一页");
  await publishTo(id, q, "/more");
  // 到点时 KV 限流（Retry-After 30 秒）：推迟 30 秒，attempts 不加（别的检测任务挪开，免得它们吃掉注入的限流）
  T += 60_000;
  await repo(ScheduledJobs).update({ kind: S.CHECK_JOB }, { nextRunAt: T + 10 * 86_400_000 });
  // 前面用例里页面进回收站排下的别的域名的同步（回收站钩子在事务里，路径表交给 domain_sync）也挪开
  await repo(ScheduledJobs).createQueryBuilder().update().set({ nextRunAt: T + 10 * 86_400_000 }).where("kind = :k AND key <> :key", { k: R.SYNC_JOB, key: R.syncJobKey(host) }).execute();
  fake.rateLimitNext(1, 30);
  await drain();
  job = await getJob(R.RECONCILE_WORKSPACE, R.SYNC_JOB, R.syncJobKey(host));
  assert.equal(job?.status, "idle");
  assert.equal(Number(job!.nextRunAt), T + 30_000);
  assert.equal(job!.attempts, 0, "限流不算失败");
  assert.deepEqual(kv(host).routes, {});
  // 恢复：写好，任务删掉
  T += 30_000;
  await drain();
  assert.equal(await getJob(R.RECONCILE_WORKSPACE, R.SYNC_JOB, R.syncJobKey(host)), null);
  assert.deepEqual(Object.keys(kv(host).routes).sort(), ["/", "/more"]);
  assert.equal(meta(host).v, await rev(id));
});

const kvUrl = (host: string) => `${fake.base}/accounts/${CF.accountId}/storage/kv/namespaces/${CF.kvNamespace}/values/${encodeURIComponent(`host:${host}`)}`;
const putRaw = (host: string, text: string) => fetch(kvUrl(host), { method: "PUT", body: text, headers: { authorization: `Bearer ${CF.token}`, "content-type": "application/octet-stream" } });

test("reconcile by listing keys：按 host: 前缀枚举、比 metadata 哈希（不逐个读值）——改坏的 / 丢了的 / 没 metadata 的按库重写，没人认领的与库里没有的主机的键删掉；区里少了的排检测；孤儿主机名进报告，不通知、不删", async () => {
  const good = "lp.rec-good.com";
  const lost = "lp.rec-lost.com";
  const gone = "lp.rec-gone.com";
  const bare = "lp.rec-bare.com";
  const [gid, lid, xid, bid] = [await activeDomain(good), await activeDomain(lost), await activeDomain(gone), await activeDomain(bare)];
  const p = await page("对账");
  await publishTo(gid, p, "/spring");
  await R.syncDomainRoutes(gid);
  const want = kv(good);
  // 改坏 good（值与 metadata 都旧）、删掉 lost 的键、bare 的值对但写时没带 metadata、gone 的自定义主机名被人在区里删了
  await putRoutes(good, { routes: { "/": { script: "lpp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } } }, { v: 0, h: "stale" });
  await fetch(kvUrl(lost), { method: "DELETE", headers: { authorization: `Bearer ${CF.token}` } });
  await putRaw(bare, JSON.stringify(kv(bare)));
  await deleteHostname((await repo(Domains).findOneBy({ id: xid }))!.cfHostnameId!, gone);
  // 没人认领的主机名留着 KV（释放时删 KV 失败）：库里有这个域名、但认领已经没了；库里根本没有的主机也留着键（值不是 JSON）
  const stale = await app.request("/domains", "POST", { host: "lp.rec-stale.com" });
  assert.equal(stale.status, 200, stale.text);
  await putRoutes("lp.rec-stale.com", { routes: { "/": { script: "lpp-cccccccccccccccccccccccccccccccc" } } }, { v: 9, h: "old" });
  await putRaw("ghost.rec.com", "{not json");
  // 认领了、还没连上（签发中）的域名：没有键是对的，对账不当成「缺键」去补（第 1 期验收走查：以前每次对账都「修」它）
  const pending = "lp.rec-pending.com";
  const pend = await app.request("/domains", "POST", { host: pending });
  assert.equal(pend.status, 200, pend.text);
  prove(pending);
  await S.runCheck(ws, pend.body.id);
  assert.equal((await repo(Domains).findOneBy({ id: pend.body.id }))!.status, "issuing");
  // 区里有、库里没有的孤儿主机名（建立超过 1 小时才算）
  await ensureHostname("orphan-1.example.org");
  await ensureHostname("orphan-2.example.org");
  T += 2 * 3_600_000;

  const gets = () => fake.calls.filter((c: { method: string; path: string }) => c.method === "GET" && c.path.includes("/values/")).length;
  const getsBefore = gets();
  const r = (await R.reconcileDomains())!;
  assert.equal(gets() - getsBefore, 0, "对账不逐个读值");
  assert.deepEqual(kv(good), want, "改坏的值按库重写");
  assert.deepEqual(kv(lost), { routes: {} }, "丢了的键补上");
  assert.deepEqual(meta(lost), { v: await rev(lid), h: R.routesHash({ routes: {} }) });
  assert.deepEqual(meta(bare), { v: await rev(bid), h: R.routesHash({ routes: {} }) }, "没 metadata 的按库重写");
  assert.equal(kv("lp.rec-stale.com"), undefined, "没人认领的主机名的键删掉");
  assert.equal(fake.kvGet("host:ghost.rec.com"), undefined, "库里没有的主机的键删掉");
  assert.deepEqual(r.repaired.filter((h) => h.includes(".rec")).sort(), [bare, good, lost, "ghost.rec.com", "lp.rec-stale.com"].sort());
  assert.equal(kv(pending), undefined, "还没连上的域名不写路径表");
  assert.deepEqual(r.missing, [gone]);
  const check = await getJob(ws, S.CHECK_JOB, xid);
  assert.ok(check && Number(check.nextRunAt) <= T, "区里少了的主机名排了检测");
  assert.deepEqual(r.orphans, ["orphan-1.example.org", "orphan-2.example.org"]);
  assert.deepEqual(r.counts, { repaired: r.repaired.length, orphans: 2, missing: 1, repairedKeys: r.counts.repairedKeys });
  assert.equal(r.binding, "ok");
  assert.equal(r.errors, 0);
  assert.ok(fake.hostname("orphan-1.example.org"), "孤儿不自动删");
  // 第二次：都对上了，不再写
  const putsBefore = fake.calls.filter((c: { method: string }) => c.method === "PUT").length;
  assert.deepEqual((await R.reconcileDomains())!.repaired, []);
  assert.equal(fake.calls.filter((c: { method: string }) => c.method === "PUT").length, putsBefore);
});

test("dispatch worker binding in report：EDGE_KV 没绑 / 绑错命名空间 / 脚本不在 / 读不到，分别记进报告", async () => {
  const binding = async () => (await R.reconcileDomains())!.binding;
  try {
    fake.setDispatchBindings([{ type: "dispatch_namespace", name: "DISPATCHER", namespace: CF.namespace }]);
    assert.equal(await binding(), "missing");
    fake.setDispatchBindings([{ type: "kv_namespace", name: "EDGE_KV", namespace_id: "some-other-kv" }]);
    assert.equal(await binding(), "wrong_namespace");
    fake.setDispatchBindings([{ type: "plain_text", name: "EDGE_KV", text: CF.kvNamespace }]);
    assert.equal(await binding(), "wrong_namespace");
    fake.setDispatchBindings(null);
    assert.equal(await binding(), "worker_missing");
    fake.setDispatchBindings([{ type: "kv_namespace", name: "EDGE_KV", namespace_id: CF.kvNamespace }]);
    // 第一个请求（读绑定）连着两次 503：记为没能检查，算一个错误，其余照常对
    fake.failNext(2, 503);
    const r = (await R.reconcileDomains())!;
    assert.equal(r.binding, "unknown");
    assert.equal(r.errors, 1);
    assert.equal(await binding(), "ok");
  } finally {
    fake.setDispatchBindings([{ type: "kv_namespace", name: "EDGE_KV", namespace_id: CF.kvNamespace }]);
  }
});

test("domain health for platform admins：对账任务的报告存在任务行里；GET /admin/domains 只给平台管理员；「立即对账」把任务提前到现在", async () => {
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  assert.equal((await app.request("/admin/domains")).status, 403);
  assert.equal((await app.request("/admin/domains/reconcile", "POST")).status, 403);
  process.env.PLATFORM_ADMIN_USER_IDS = owner;
  // 启动时登记一次，已有就不动
  await repo(ScheduledJobs).delete({ workspaceId: R.RECONCILE_WORKSPACE, kind: R.RECONCILE_JOB });
  await R.ensureReconcileJob();
  const job = await getJob(R.RECONCILE_WORKSPACE, R.RECONCILE_JOB, R.RECONCILE_KEY);
  assert.ok(job && Number(job.nextRunAt) > T);
  await repo(ScheduledJobs).update({ id: job!.id }, { nextRunAt: T + 5 * 86_400_000 });
  await R.ensureReconcileJob();
  assert.equal(Number((await getJob(R.RECONCILE_WORKSPACE, R.RECONCILE_JOB, R.RECONCILE_KEY))!.nextRunAt), T + 5 * 86_400_000);
  // 还没跑过：没有报告
  let h = await app.request("/admin/domains");
  assert.equal(h.status, 200, h.text);
  assert.deepEqual({ configured: h.body.configured, report: h.body.report, running: h.body.running }, { configured: true, report: null, running: false });
  // 立即对账：提前到现在；跑完报告写回任务行，下一次是明天
  const now = await app.request("/admin/domains/reconcile", "POST");
  assert.equal(now.status, 200, now.text);
  assert.equal(now.body.running, true);
  // 只跑对账任务（别的任务挪开）
  await repo(ScheduledJobs).createQueryBuilder().update().set({ nextRunAt: T + 10 * 86_400_000 }).where("kind <> :k", { k: R.RECONCILE_JOB }).execute();
  await drain();
  h = await app.request("/admin/domains");
  assert.equal(h.body.running, false);
  assert.equal(h.body.nextRunAt, T + 86_400_000);
  assert.equal(h.body.report.binding, "ok");
  assert.deepEqual(h.body.report.orphans, ["orphan-1.example.org", "orphan-2.example.org"]);
  assert.equal(h.body.report.startedAt, T);
});

test("sync follows the claim：按主机看现在的认领——认领删了（先提交）再同步就删键；换了持有者，旧域名的同步按新持有者的库写", async () => {
  const host = "lp.claim-move.com";
  const id = await activeDomain(host);
  const p = await page("认领");
  await publishTo(id, p, "/");
  assert.equal((await R.syncDomainRoutes(id)).status, "synced");
  assert.ok(kv(host));
  // 认领没了（释放 / 彻底删除先提交删认领）：同步删掉这个主机的键
  await repo(DomainClaims).delete({ host });
  assert.deepEqual(await R.syncDomainRoutes(id), { status: "skipped", reason: "not_claimed" });
  assert.equal(kv(host), undefined);
  assert.equal(await R.syncHostRoutes(host), "done", "没有键也算完成");
  // 换了持有者（另一个工作空间加了同名域名并认领）：旧域名的同步按新持有者的库写（它下面没有页面 → 空表）
  const B = await seedWorkspace({ workspaceId: "ws_dom_rt_b", userId: "u_dom_rt_b", name: "B" });
  const oid = (await S.addDomain(B.ctx, { host })).id;
  await repo(DomainClaims).insert({ host, domainId: oid, workspaceId: "ws_dom_rt_b", createdAt: Date.now() });
  assert.deepEqual(await R.syncDomainRoutes(id), { status: "skipped", reason: "not_claimed" });
  assert.equal(kv(host), undefined, "新持有者还没连上：不写路径表");
  await repo(Domains).update({ id: oid }, { status: "active", activeAt: Date.now() });
  assert.deepEqual(await R.syncDomainRoutes(id), { status: "skipped", reason: "not_claimed" });
  assert.deepEqual(kv(host), { routes: {} });
  assert.equal(meta(host).v, await rev(oid));
});

test("concurrent publishes keep both routes (two nodes)：两个进程同时往同一域名发页面，各自同步；KV 写入放慢让写的窗口重叠，同步按主机串行（抢不到锁的排任务），任务跑完后 KV 最后一份包含全部路由", { skip: testDialect() === "pg" ? false : "需要 TEST_DB=pg", timeout: 120_000 }, async () => {
  // 写入放慢 150ms，让两个节点写同一主机的时间窗口重叠（抢锁、排任务的路径都会走到）
  fake.slowKvWrites(150);
  after(() => fake.slowKvWrites(0));
  const host = "lp.two-nodes.com";
  const id = await activeDomain(host);
  const pages: { id: string; path: string }[] = [];
  for (let i = 0; i < 12; i++) pages.push({ id: await page(`并发 ${i}`), path: i === 0 ? "/" : `/p${i}` });
  const startAt = Date.now() + 3_000;
  const run = promisify(execFile);
  const child = (mine: typeof pages) =>
    run(process.execPath, ["--import", "tsx", "tests/helpers/domains-sync-child.ts", id, JSON.stringify(mine), String(startAt)], {
      env: { ...process.env, ...cfEnv, CF_API_BASE: fake.base },
      timeout: 90_000,
    });
  const [x, y] = await Promise.all([child(pages.filter((_, i) => i % 2 === 0)), child(pages.filter((_, i) => i % 2 === 1))]);
  const results = [...JSON.parse(x.stdout.trim().split("\n").pop()!), ...JSON.parse(y.stdout.trim().split("\n").pop()!)] as string[];
  // 抢不到对方节点的锁时不等（queued），交给 domain_sync：最后一次改库之后一定还会写一次
  assert.ok(results.every((s) => s === "synced" || s === "queued"), results.join(","));
  // 子进程按真实时钟排的任务（现在 + 2 秒）：调度时钟拨到那之后再跑
  T = Math.max(T, Date.now() + 5_000);
  await repo(ScheduledJobs).createQueryBuilder().update().set({ nextRunAt: T + 10 * 86_400_000 }).where("kind <> :k OR key <> :key", { k: R.SYNC_JOB, key: R.syncJobKey(host) }).execute();
  await drain();
  assert.equal(await getJob(R.RECONCILE_WORKSPACE, R.SYNC_JOB, R.syncJobKey(host)), null, "排下的同步跑完了");
  assert.equal(await rev(id), 12);
  assert.equal(meta(host).v, 12);
  assert.deepEqual(Object.keys(kv(host).routes).sort(), pages.map((p) => p.path).sort());
  assert.equal(await repo(DomainClaims).count({ where: { host } }), 1);
});
