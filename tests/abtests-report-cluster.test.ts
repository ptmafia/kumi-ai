/**
 * A/B 测试日成绩的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 23）：
 * 两个真实服务进程共享同一个 pg、对象存储、假 Cloudflare、假 DNS 文件与假 Ptengine 后端。
 * - daily sync runs once across nodes：测试发布后，可恢复定时任务 abtest_daily（键 = 测试 id）每 2 秒一次、两个节点都在认领——
 *   同一时刻只有一个节点在跑这个测试的同步：已定稿的日子在 Ptengine 那边只被取过一次，本体对象不重复；跑到一半认领它的节点被 kill -9，
 *   另一个节点回收过期认领接着写，仍然不重复。
 * 只在 TEST_DB=pg 时运行。不调用任何真实 Ptengine 接口。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, sleep, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeCloudflare, type FakeCf } from "./helpers/fake-cloudflare.ts";
import { startFakeBackend, type FakeBackend } from "./helpers/fake-ptengine-backend.ts";

const pg = testDialect() === "pg";
const T = { timeout: 300_000, skip: pg ? false : "需要 TEST_DB=pg" } as const;
const CF = { token: "abr-cl-token", accountId: "acc-abr-cl", namespace: "ns-abr-cl", zoneId: "zone-abr-cl", kvNamespace: "kv-abr-cl" };
const TARGET = "domains.kumi-abr-cl.dev";

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let fake: FakeCf;
let backend: FakeBackend;
let C: ReturnType<typeof cluster>;
let A: ClusterNode;
let B: ClusterNode;
let call: ReturnType<typeof apiClient>;
let ws = "";
let tmp = "";
let dnsFile = "";
const dns: Record<string, unknown> = {};
let repo: typeof import("../server/db/data-source.ts").repo;
let E: typeof import("../server/db/entities.ts");

before(async () => {
  if (!pg) return;
  const url = testDbUrl()!;
  tmp = mkdtempSync(join(tmpdir(), "kumi-abr-cluster-"));
  dnsFile = join(tmp, "dns.json");
  writeFileSync(dnsFile, "{}");
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = tmp;
  s3 = await startFakeS3();
  fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
  backend = await startFakeBackend();
  const key = testEncryptionKey();
  const shared = {
    DATABASE_URL: url,
    KUMI_ENCRYPTION_KEY: key,
    ...s3.env,
    CF_API_BASE: fake.base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-abr-cl.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: backend.url,
    PTENGINE_ABTEST_WRITE: "on",
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
    PTENGINE_LOGIN_PER_10MIN: "1000",
    SCHEDULER_STALE_MS: "30000",
    ABTEST_DAILY_INTERVAL_MS: "2000",
  };
  Object.assign(process.env, { KUMI_ENCRYPTION_KEY: key, ...s3.env });
  const D = await import("../server/db/data-source.ts");
  await D.initDb({ dropSchema: true });
  await D.getDataSource().dropDatabase();
  await D.closeDb();
  C = cluster(shared);
  [A, B] = await Promise.all([C.startNode("a"), C.startNode("b")]);
  await D.initDb();
  repo = D.repo;
  E = await import("../server/db/entities.ts");
  const setup = await fetch(`${A.base}/api/auth/setup`, { method: "POST", headers: { "content-type": "application/json", origin: A.base }, body: JSON.stringify({ name: "O", email: "o@example.com", password: "owner-password-1" }) });
  assert.equal(setup.status, 200, await setup.text());
  const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
  ws = (await apiClient(cookie, "")(A.base, "/bootstrap")).body.workspace.id;
  call = apiClient(cookie, ws);
});

after(async () => {
  if (!pg) return;
  await C?.stopAll();
  await s3?.close();
  await fake?.close();
  await backend?.close();
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => undefined);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("daily sync runs once across nodes", T, async () => {
  backend.profiles.push({ sid: "site0402", name: "日成绩站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts[0].profiles.push("site0402");
  const goal = { goal_id: randomUUID(), name: "领取点击", event: "cta_signup" };
  backend.goals.splice(0, backend.goals.length, goal);
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: ["site0402"] });
  assert.equal(imp.status, 200, imp.text);
  const profileId = imp.body.imported[0].assetId as string;
  // 公共本体：Ptengine 数据包 v4（带「A/B 测试」三个类型）
  const owner = (await repo(E.Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
  const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack, AB_DAILY_TYPE, AB_VARIANT_TYPE } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  await saveDraft(ctx, "core", { definition: ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: "site0402" }, locale: "zh", timezone: "Asia/Tokyo" }), expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
  // 域名、页面、测试（与发布的双实例用例同一套）
  const host = "lp.abtest-daily.com";
  const { verifyValue } = await import("../server/domains/token.ts");
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  const d = await call(A.base, "/domains", "POST", { host, profileAssetId: profileId });
  assert.equal(d.status, 200, d.text);
  const domainId = d.body.id as string;
  await until(async () => ((await repo(E.Domains).findOneBy({ id: domainId }))?.status === "issuing" ? true : undefined), 60_000, `${host} 进入签发中`);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await until(async () => {
    const c = await call(B.base, `/domains/${domainId}/check`, "POST");
    if (c.status === 200 && c.body.status === "active") return true;
    await sleep(1000);
    return undefined;
  }, 60_000, `${host} 连上`);
  await repo(E.Domains).update({ id: domainId }, { ptengineReg: "covered" });
  const p = await call(A.base, "/landing-pages", "POST", { name: "日成绩页" });
  const src = (hero: string) =>
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>日成绩页</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c"><h2 data-pt-type="text" data-pt-id="hero-t">${hero}</h2></div></section>` +
    `<section data-pt-id="cta" data-pt-name="行动"><div data-pt-type="container" data-pt-id="cta-c"><a data-pt-type="button" data-pt-id="cta-btn" data-pt-track="cta_signup" href="#o">立即领取</a></div></section></body></html>`;
  assert.equal((await call(A.base, `/landing-pages/${p.body.id}/draft`, "PUT", { baseRev: p.body.draftRev, source: src("首屏标题") })).status, 200);
  assert.equal((await call(A.base, `/landing-pages/${p.body.id}/publish`, "POST", { domainId, path: "/" })).status, 200);
  const t = await call(A.base, `/landing-pages/${p.body.id}/ab-tests`, "POST", {});
  const id = t.body.id as string;
  const vs = await call(A.base, `/ab-tests/${id}/variant`);
  assert.equal((await call(A.base, `/ab-tests/${id}/variant`, "PUT", { baseRev: vs.body.rev, source: (vs.body.source as string).replace(">首屏标题<", ">敏感肌也安心<") })).status, 200);
  assert.equal((await call(A.base, `/ab-tests/${id}`, "PATCH", { settings: { goal: { kind: "cta_click", ptId: "cta-btn" } } })).status, 200);
  const plan = await call(B.base, `/ab-tests/${id}/publish-plan`);
  assert.deepEqual(plan.body.blocking, []);
  assert.equal((await call(A.base, `/ab-tests/${id}/publish`, "POST", { fingerprint: plan.body.fingerprint })).status, 200);
  const running = await until(async () => {
    const v = await call(B.base, `/ab-tests/${id}`);
    return v.body?.status === "running" ? v.body : undefined;
  }, 120_000, "测试发布到测试中");
  // 测试从 4 天前开始，每天各有数（档案时区）；已定稿 = 今天往前两天之前的那几天
  const tz = "Asia/Tokyo";
  const dayIn = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const today = dayIn(Date.now());
  const add = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const days = [4, 3, 2, 1, 0].map((n) => add(today, -n));
  const e = backend.engages.get(running.engageId)!;
  for (const v of e.versions) backend.abData.set(v.id, { views: 0, conversions: 0, days: Object.fromEntries(days.map((x) => [x, { views: 100, conversions: v.controlGroup ? 10 : 14 }])) });
  const callsBefore = backend.calls.length;
  await repo(E.AbTests).update({ id }, { publishedAt: Date.now() - 4 * 86_400_000 });
  const settled = days.filter((x) => x <= add(today, -2));
  const dayCalls = (from = callsBefore) => backend.calls.slice(from).filter((c) => /getMultiVersionDetailReport\s*\(/.test(String(c.body?.query ?? "")) && c.body?.variables?.where?.startTime === c.body?.variables?.where?.endTime);
  const daysWritten = async () => (await repo(E.OntoObjects).find({ where: { workspaceId: ws, type: AB_DAILY_TYPE } })).map((o) => JSON.parse(o.value)).filter((v: any) => v.test_id === id);
  // 两个节点都在认领：等到 5 天都写进本体、已定稿的日子都定了
  await until(async () => ((await daysWritten()).length === days.length * 2 ? true : undefined), 120_000, "日成绩写满 5 天");
  await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "abtest_daily", key: id });
    return j && JSON.parse(j.payload).done === settled.at(-1) ? true : undefined;
  }, 60_000, "定稿到前天");
  // 再跑几轮（每 2 秒一次）：已定稿的日子不再取
  await sleep(8_000);
  for (const day of settled) {
    const n = dayCalls().filter((c) => c.body.variables.where.startTime === day.replace(/-/g, "/")).length;
    assert.equal(n, 1, `${day} 已定稿：两个节点一共只取过一次`);
  }
  // 跑到一半认领它的节点被杀：下一次同步取报告时 Ptengine 卡 20 秒（同步停在半路），杀掉认领它的节点；另一个节点回收过期认领接着做，对象不重复
  // 报告在各节点缓存 10 分钟：先经跨节点失效通道让两个节点都丢掉这个测试的报告缓存，下一次同步才会去问 Ptengine
  const { invalidateLiveScope } = await import("../server/ontology/live-cache.ts");
  await invalidateLiveScope(ws, `ab:${id}`);
  backend.engageDelay = { op: "getMultiVersionDetailReport", ms: 20_000, times: 1 };
  const job = await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "abtest_daily", key: id });
    return j?.status === "running" ? j : undefined;
  }, 60_000, "抓到一次正在跑的同步");
  const holder = job.instanceId === A.instanceId ? A : B;
  const survivor = holder === A ? B : A;
  await holder.kill();
  await repo(E.ScheduledJobs).update({ id: job.id }, { heartbeatAt: Date.now() - 10 * 60_000 });
  const mark = backend.calls.length;
  await invalidateLiveScope(ws, `ab:${id}`);
  await until(async () => (dayCalls(mark).length > 0 ? true : undefined), 120_000, `${survivor.name} 接着同步`).catch((e) => {
    console.log("survivor 日志尾部：\n" + survivor.logs().split("\n").filter((l) => /abtest|scheduled|定时任务|report/i.test(l)).slice(-30).join("\n"));
    throw e;
  });
  await sleep(3_000);
  assert.equal((await daysWritten()).length, days.length * 2, "测试日成绩不重复");
  assert.equal((await repo(E.OntoObjects).find({ where: { workspaceId: ws, type: AB_VARIANT_TYPE } })).map((o) => JSON.parse(o.value)).filter((v: any) => v.test_id === id).length, 2, "测试版本不重复");
  assert.equal(await repo(E.ScheduledJobs).countBy({ workspaceId: ws, kind: "abtest_daily", key: id }), 1, "只有一条同步任务");
  for (const day of settled) assert.equal(dayCalls().filter((c) => c.body.variables.where.startTime === day.replace(/-/g, "/")).length, 1, `${day} 换节点后也不重取`);
});
