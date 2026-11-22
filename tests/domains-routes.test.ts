/**
 * 客户自定义域名的路径表同步与对账（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 4；设计 2026-11-22-domains.md §3.6、§3.9）。
 * 假 Cloudflare（自定义主机名 + KV）+ 假 DNS 文件；「发布到域名」在 Task 5 才有，这里用「事务里改 landing_pages + bumpRoutesRev」代替。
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
  CF_DOMAINS_KV_NAMESPACE_ID: CF.kvNamespace,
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
const { Memberships, Domains, DomainClaims, LandingPages, Notifications, ScheduledJobs } = await import("../server/db/entities.ts");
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
const slugOf = async (id: string) => (await repo(LandingPages).findOneBy({ id }))!.slug;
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
const kvPuts = (host: string) => fake.calls.filter((c: { method: string; path: string }) => c.method === "PUT" && c.path.endsWith(encodeURIComponent(`host:${host}`))).length;

test("sync writes whole table from db：根 + /spring + /spring-sale，下线 / 进回收站的页面去掉；没认领的域名不写 KV", async () => {
  const host = "lp.sync-a.com";
  const id = await activeDomain(host);
  assert.deepEqual(kv(host), { v: 0, ws: S.wsHash(ws), routes: {}, notFound: null }, "连上时写了空表");
  const [a, b, c] = [await page("根"), await page("春季"), await page("春季促销")];
  await publishTo(id, a, "/");
  await publishTo(id, b, "/spring");
  await publishTo(id, c, "/spring-sale");
  const r = await R.syncDomainRoutes(id);
  assert.deepEqual(r, { status: "synced", v: 3, count: 3 });
  assert.deepEqual(kv(host), { v: 3, ws: S.wsHash(ws), routes: { "/": `lp-${await slugOf(a)}`, "/spring": `lp-${await slugOf(b)}`, "/spring-sale": `lp-${await slugOf(c)}` }, notFound: null });
  // 下线一页、另一页进回收站：整份重推导
  await publishTo(id, b, null);
  await trashAsset(ctx, c);
  await R.bumpRoutesRev(id);
  assert.equal((await R.syncDomainRoutes(id)).status, "synced");
  assert.deepEqual(kv(host).routes, { "/": `lp-${await slugOf(a)}` });
  assert.equal(kv(host).v, await rev(id));

  // 还没通过所有权验证（没有认领）：不写 host:<host>，哪怕库里有页面指着它
  const pending = await app.request("/domains", "POST", { host: "lp.sync-pending.com" });
  const pid = pending.body.id as string;
  await publishTo(pid, await page("待验证"), "/");
  assert.deepEqual(await R.syncDomainRoutes(pid), { status: "skipped", reason: "not_claimed" });
  assert.equal(kv("lp.sync-pending.com"), undefined);
  assert.deepEqual(await R.syncDomainRoutes("domain_doesnotexist"), { status: "skipped", reason: "gone" });
});

test("stale routesRev rewrites from db：推导后 / 写之前别的节点又发了一页，这一路重读重写，旧值不会留在 KV 里", async () => {
  const host = "lp.stale-a.com";
  const id = await activeDomain(host);
  const [a, b, c] = [await page("一"), await page("二"), await page("三")];
  await publishTo(id, a, "/");

  // 推导完、写之前：别的节点发了 /two 并写好了（v+1）。这一路发现版本过时 → 不写旧值，重读重写
  let fired = false;
  R._setSyncHookForTests(async (stage, did) => {
    if (stage !== "derived" || fired || did !== id) return;
    fired = true;
    await publishTo(id, b, "/two");
  });
  const before = kvPuts(host);
  assert.equal((await R.syncDomainRoutes(id)).status, "synced");
  assert.equal(kvPuts(host) - before, 1, "过时的那一版没有写");
  assert.deepEqual(Object.keys(kv(host).routes).sort(), ["/", "/two"]);

  // 写之前的最后一刻：别的节点发了 /three 并先写进 KV；这一路随后写下旧值 → 写完发现版本变了，再整份写一轮
  fired = false;
  R._setSyncHookForTests(async (stage, did) => {
    if (stage !== "beforePut" || fired || did !== id) return;
    fired = true;
    await publishTo(id, c, "/three");
    R._setSyncHookForTests(undefined);
    assert.equal((await R.syncDomainRoutes(id)).status, "synced");
    assert.deepEqual(Object.keys(kv(host).routes).sort(), ["/", "/three", "/two"]);
  });
  await publishTo(id, a, "/");
  assert.equal((await R.syncDomainRoutes(id)).status, "synced");
  R._setSyncHookForTests(undefined);
  assert.deepEqual(Object.keys(kv(host).routes).sort(), ["/", "/three", "/two"]);
  assert.equal(kv(host).v, await rev(id));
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
  let job = await getJob(ws, R.SYNC_JOB, id);
  assert.equal(Number(job!.nextRunAt), T + 60_000);

  // 到点之前又发了一页：任务跑的时候按库整份写
  const q = await page("又一页");
  await publishTo(id, q, "/more");
  // 到点时 KV 限流（Retry-After 30 秒）：推迟 30 秒，attempts 不加（别的检测任务挪开，免得它们吃掉注入的限流）
  T += 60_000;
  await repo(ScheduledJobs).update({ kind: S.CHECK_JOB }, { nextRunAt: T + 10 * 86_400_000 });
  // 前面用例里页面进回收站排下的别的域名的同步（Task 5：回收站钩子在事务里，路径表交给 domain_sync）也挪开
  await repo(ScheduledJobs).createQueryBuilder().update().set({ nextRunAt: T + 10 * 86_400_000 }).where("kind = :k AND key <> :id", { k: R.SYNC_JOB, id }).execute();
  fake.rateLimitNext(1, 30);
  await drain();
  job = await getJob(ws, R.SYNC_JOB, id);
  assert.equal(job?.status, "idle");
  assert.equal(Number(job!.nextRunAt), T + 30_000);
  assert.equal(job!.attempts, 0, "限流不算失败");
  assert.deepEqual(kv(host).routes, {});
  // 恢复：写好，任务删掉
  T += 30_000;
  await drain();
  assert.equal(await getJob(ws, R.SYNC_JOB, id), null);
  assert.deepEqual(Object.keys(kv(host).routes).sort(), ["/", "/more"]);
  assert.equal(kv(host).v, await rev(id));
});

test("reconcile repairs kv and reports orphan hostnames：被改坏 / 丢了的 KV 按库重写，没人认领的主机名删 KV；区里少了的排检测；孤儿主机名通知平台管理员一次", async () => {
  process.env.PLATFORM_ADMIN_USER_IDS = owner;
  const good = "lp.rec-good.com";
  const lost = "lp.rec-lost.com";
  const gone = "lp.rec-gone.com";
  const [gid, lid, xid] = [await activeDomain(good), await activeDomain(lost), await activeDomain(gone)];
  const p = await page("对账");
  await publishTo(gid, p, "/spring");
  await R.syncDomainRoutes(gid);
  const want = kv(good);
  // 改坏 good 的值、删掉 lost 的键、gone 的自定义主机名被人在区里删了
  await putRoutes(good, { v: 0, ws: "x", routes: { "/": "lp-someoneelse" }, notFound: null });
  await fetch(`${fake.base}/accounts/${CF.accountId}/storage/kv/namespaces/${CF.kvNamespace}/values/${encodeURIComponent(`host:${lost}`)}`, { method: "DELETE", headers: { authorization: `Bearer ${CF.token}` } });
  await deleteHostname((await repo(Domains).findOneBy({ id: xid }))!.cfHostnameId!, gone);
  // 没人认领的主机名留着 KV（释放时删 KV 失败）：库里有这个域名、但认领已经没了
  const stale = await app.request("/domains", "POST", { host: "lp.rec-stale.com" });
  assert.equal(stale.status, 200, stale.text);
  await putRoutes("lp.rec-stale.com", { v: 9, ws: "old", routes: { "/": "lp-oldpage01" }, notFound: null });
  // 区里有、库里没有的孤儿主机名（一个刚建的不算，有宽限期）
  await ensureHostname("orphan-1.example.org");
  await ensureHostname("orphan-2.example.org");
  T += 2 * 3_600_000;

  const r = await R.reconcileDomains();
  assert.deepEqual(kv(good), want, "改坏的值按库重写");
  assert.deepEqual(kv(lost), { v: await rev(lid), ws: S.wsHash(ws), routes: {}, notFound: null }, "丢了的键补上");
  assert.equal(kv("lp.rec-stale.com"), undefined, "没人认领的主机名的 KV 删掉");
  assert.deepEqual(r.repaired.filter((h) => h.startsWith("lp.rec-")).sort(), [good, lost, "lp.rec-stale.com"].sort());
  assert.deepEqual(r.missing, [gone]);
  const check = await getJob(ws, S.CHECK_JOB, xid);
  assert.ok(check && Number(check.nextRunAt) <= T, "区里少了的主机名排了检测");
  assert.deepEqual(r.orphans, ["orphan-1.example.org", "orphan-2.example.org"]);
  assert.ok(fake.hostname("orphan-1.example.org"), "孤儿不自动删");

  // 任务：第一次通知平台管理员，同一组孤儿第二次不再通知；新增一个孤儿再通知
  const notes = () => repo(Notifications).count({ where: { userId: owner, kind: "domain_orphans" } });
  const first = await R.runReconcileJob(null);
  assert.equal(await notes(), 1);
  assert.equal(first.nextRunAt, T + 86_400_000);
  const n = await repo(Notifications).findOneBy({ userId: owner, kind: "domain_orphans" });
  assert.deepEqual(JSON.parse(n!.data), { count: 2, name: "orphan-1.example.org, orphan-2.example.org" });
  const second = await R.runReconcileJob(JSON.stringify(first.payload));
  assert.equal(await notes(), 1, "同一组不重复通知");
  await ensureHostname("orphan-3.example.org");
  T += 2 * 3_600_000;
  await R.runReconcileJob(JSON.stringify(second.payload));
  assert.equal(await notes(), 2);
  // 平台级任务：启动时登记一次，已有就不动
  await R.ensureReconcileJob();
  const job = await getJob(R.RECONCILE_WORKSPACE, R.RECONCILE_JOB, "daily");
  assert.ok(job);
  await repo(ScheduledJobs).update({ id: job!.id }, { nextRunAt: T + 5 * 86_400_000 });
  await R.ensureReconcileJob();
  assert.equal(Number((await getJob(R.RECONCILE_WORKSPACE, R.RECONCILE_JOB, "daily"))!.nextRunAt), T + 5 * 86_400_000);
});

const kvUrl = (host: string) => `${fake.base}/accounts/${CF.accountId}/storage/kv/namespaces/${CF.kvNamespace}/values/${encodeURIComponent(`host:${host}`)}`;
const putRaw = (host: string, text: string) => fetch(kvUrl(host), { method: "PUT", body: text, headers: { authorization: `Bearer ${CF.token}`, "content-type": "application/octet-stream" } });

test("kv value not json is repaired：持有认领的按库重写、没人认领的删掉；对账不报错", async () => {
  const held = "lp.bad-held.com";
  const id = await activeDomain(held);
  const p = await page("坏值");
  await publishTo(id, p, "/");
  await R.syncDomainRoutes(id);
  const want = kv(held);
  assert.equal((await putRaw(held, "{not json")).status, 200);
  assert.equal(fake.kvGet(`host:${held}`), "{not json");
  const loose = await app.request("/domains", "POST", { host: "lp.bad-loose.com" });
  assert.equal(loose.status, 200, loose.text);
  await putRaw("lp.bad-loose.com", "<<garbage>>");
  const r = await R.reconcileDomains();
  assert.deepEqual(kv(held), want, "坏值按库重写");
  assert.equal(fake.kvGet("host:lp.bad-loose.com"), undefined, "没人认领的坏值删掉");
  assert.ok(r.repaired.includes(held) && r.repaired.includes("lp.bad-loose.com"));
});

test("sync rechecks claim after write：写完发现认领被释放就删 KV，换了持有者就按新持有者重写", async () => {
  const host = "lp.claim-move.com";
  const id = await activeDomain(host);
  const p = await page("认领");
  await publishTo(id, p, "/");
  // 写之前的一刻主机名被释放（认领没了）：写进去的这份要删掉
  R._setSyncHookForTests(async (stage, did) => {
    if (stage === "beforePut" && did === id) await repo(DomainClaims).delete({ host });
  });
  assert.deepEqual(await R.syncDomainRoutes(id), { status: "skipped", reason: "not_claimed" });
  R._setSyncHookForTests(undefined);
  assert.equal(kv(host), undefined);
  // 换了持有者（另一个域名行认领了同名主机）：按新持有者的库重写（它下面没有页面 → 空表）
  // （另一个工作空间加了同名域名：认领空着时可以添加）
  const B = await seedWorkspace({ workspaceId: "ws_dom_rt_b", userId: "u_dom_rt_b", name: "B" });
  const oid = (await S.addDomain(B.ctx, { host })).id;
  await repo(DomainClaims).insert({ host, domainId: id, workspaceId: ws, createdAt: Date.now() });
  R._setSyncHookForTests(async (stage, did) => {
    if (stage === "beforePut" && did === id) await repo(DomainClaims).update({ host }, { domainId: oid });
  });
  assert.equal((await R.syncDomainRoutes(id)).status, "skipped");
  R._setSyncHookForTests(undefined);
  assert.deepEqual(kv(host), { v: await rev(oid), ws: S.wsHash("ws_dom_rt_b"), routes: {}, notFound: null });
});

test("concurrent publishes keep both routes (two nodes)：两个进程同时往同一域名发页面，各自同步，KV 最后一份包含全部路由", { skip: testDialect() === "pg" ? false : "需要 TEST_DB=pg", timeout: 120_000 }, async () => {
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
  assert.ok(results.every((s) => s === "synced"), results.join(","));
  assert.equal(await rev(id), 12);
  assert.equal(kv(host).v, 12);
  assert.deepEqual(Object.keys(kv(host).routes).sort(), pages.map((p) => p.path).sort());
  assert.equal(await repo(DomainClaims).count({ where: { host } }), 1);
});
