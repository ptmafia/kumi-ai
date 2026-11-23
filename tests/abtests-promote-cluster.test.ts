/**
 * A/B 测试推全的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 24）：
 * 两个真实服务进程共享同一个 pg、对象存储、假 Cloudflare、假 DNS 文件与假 Ptengine 后端；客户域名在本地边缘上（*.localhost，本进程里的分发 Worker），
 * 推全回读线上 HTML 走真实的 HTTP 请求。
 * - concurrent promote executes once (two nodes)：同一张推全卡在 A、B 上同时确认——只有一个开始（状态转换绑定确认卡、条件写）；后台编排做到「停掉 Ptengine 里的测试」时
 *   Ptengine 卡住、认领它的节点被 kill -9；另一个节点回收过期认领从这一步接着做完——新版本只存一次、草稿修订只记一次、只停一次记录、结论只写一次。
 * 只在 TEST_DB=pg 时运行。不调用任何真实 Ptengine 接口。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, sleep, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeCloudflare, type FakeCf } from "./helpers/fake-cloudflare.ts";
import { startFakeBackend, type FakeBackend } from "./helpers/fake-ptengine-backend.ts";
import { startFakeEdge } from "./helpers/fake-edge.ts";
import { startHttpsEdge } from "./helpers/https-edge.ts";

const pg = testDialect() === "pg";
const T = { timeout: 300_000, skip: pg ? false : "需要 TEST_DB=pg" } as const;
const CF = { token: "apr-cl-token", accountId: "acc-apr-cl", namespace: "ns-apr-cl", zoneId: "zone-apr-cl", kvNamespace: "kv-apr-cl" };
const TARGET = "domains.kumi-apr-cl.localhost";
const HOST = "lp.promote-cl.localhost";

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let fake: FakeCf;
let backend: FakeBackend;
let edge: Awaited<ReturnType<typeof startFakeEdge>>;
let tls: Awaited<ReturnType<typeof startHttpsEdge>>;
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
  tmp = mkdtempSync(join(tmpdir(), "kumi-apr-cluster-"));
  dnsFile = join(tmp, "dns.json");
  writeFileSync(dnsFile, "{}");
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = tmp;
  s3 = await startFakeS3();
  fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
  backend = await startFakeBackend();
  edge = await startFakeEdge(fake, "apr-cl-secret");
  tls = await startHttpsEdge(edge, [HOST, "*.apps.localhost"]);
  const edgePort = tls.port;
  const key = testEncryptionKey();
  const shared = {
    DATABASE_URL: url,
    KUMI_ENCRYPTION_KEY: key,
    ...s3.env,
    CF_API_BASE: fake.base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: `https://{name}.apps.localhost:${edgePort}/`,
    NODE_EXTRA_CA_CERTS: tls.caFile,
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: backend.url,
    PTENGINE_ABTEST_WRITE: "on",
    PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: `localhost,127.0.0.1,${HOST}`,
    ABTEST_PROMOTE_SETTLE_MS: "1500",
    ABTEST_PROMOTE_READBACK_MS: "1000",
    PTENGINE_LOGIN_PER_10MIN: "1000",
    SCHEDULER_STALE_MS: "30000",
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
  await tls?.close();
  await edge?.close();
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => undefined);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("concurrent promote executes once (two nodes)", T, async () => {
  backend.profiles.push({ sid: "site2401", name: "推全多节点站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts[0].profiles.push("site2401");
  const goal = { goal_id: randomUUID(), name: "领取点击", event: "cta_signup" };
  backend.goals.splice(0, backend.goals.length, goal);
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: ["site2401"] });
  assert.equal(imp.status, 200, imp.text);
  const profileId = imp.body.imported[0].assetId as string;
  const { verifyValue } = await import("../server/domains/token.ts");
  dns[`_kumi-verify.${HOST}`] = { txt: [verifyValue(ws, HOST)] };
  dns[HOST] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  const d = await call(A.base, "/domains", "POST", { host: HOST, profileAssetId: profileId });
  assert.equal(d.status, 200, d.text);
  const domainId = d.body.id as string;
  await until(async () => ((await repo(E.Domains).findOneBy({ id: domainId }))?.status === "issuing" ? true : undefined), 60_000, `${HOST} 进入签发中`);
  fake.setHostname(HOST, { status: "active", sslStatus: "active" });
  await until(async () => {
    const c = await call(B.base, `/domains/${domainId}/check`, "POST");
    if (c.status === 200 && c.body.status === "active") return true;
    await sleep(1000);
    return undefined;
  }, 60_000, `${HOST} 连上`);
  await repo(E.Domains).update({ id: domainId }, { ptengineReg: "covered" });
  const p = await call(A.base, "/landing-pages", "POST", { name: "推全多节点页" });
  assert.equal(p.status, 200, p.text);
  const pageId = p.body.id as string;
  const src = (hero: string) =>
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>推全多节点页</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c"><h2 data-pt-type="text" data-pt-id="hero-t">${hero}</h2></div></section>` +
    `<section data-pt-id="cta" data-pt-name="行动"><div data-pt-type="container" data-pt-id="cta-c"><a data-pt-type="button" data-pt-id="cta-btn" data-pt-track="cta_signup" href="#o">立即领取</a></div></section></body></html>`;
  assert.equal((await call(A.base, `/landing-pages/${pageId}/draft`, "PUT", { baseRev: p.body.draftRev, source: src("首屏标题") })).status, 200);
  const pub = await call(A.base, `/landing-pages/${pageId}/publish`, "POST", { domainId, path: "/" });
  assert.equal(pub.status, 200, pub.text);
  assert.match(pub.body.url, /^https:\/\/lp\.promote-cl\.localhost:\d+\/$/);
  const t = await call(A.base, `/landing-pages/${pageId}/ab-tests`, "POST", {});
  assert.equal(t.status, 200, t.text);
  const id = t.body.id as string;
  const vs = await call(A.base, `/ab-tests/${id}/variant`);
  assert.equal((await call(A.base, `/ab-tests/${id}/variant`, "PUT", { baseRev: vs.body.rev, source: (vs.body.source as string).replace(">首屏标题<", ">敏感肌也安心<") })).status, 200);
  assert.equal((await call(A.base, `/ab-tests/${id}`, "PATCH", { settings: { goal: { kind: "cta_click", ptId: "cta-btn" } } })).status, 200);
  const plan = await call(B.base, `/ab-tests/${id}/publish-plan`);
  assert.deepEqual(plan.body.blocking, []);
  assert.equal((await call(A.base, `/ab-tests/${id}/publish`, "POST", { fingerprint: plan.body.fingerprint })).status, 200);
  const running = await until(async () => {
    const v = await call(A.base, `/ab-tests/${id}`);
    return v.body?.status === "running" || v.body?.publish?.failed ? v.body : undefined;
  }, 120_000, "测试中");
  assert.equal(running.status, "running", JSON.stringify(running.publish));
  // 判出版本 B 胜出（第 9 天）
  const e0 = backend.engages.get(running.engageId)!;
  backend.abData.set(e0.versions.find((x: any) => x.controlGroup)!.id, { views: 2000, conversions: 200 });
  backend.abData.set(e0.versions.find((x: any) => !x.controlGroup)!.id, { views: 2000, conversions: 260 });
  backend.abProb = 0.97;
  await repo(E.AbTests).update({ id }, { publishedAt: Date.now() - 8 * 86_400_000 });
  const baseVersion = (await repo(E.AbTests).findOneBy({ id }))!.baseVersion;
  const versionsBefore = await repo(E.LandingPageVersions).countBy({ pageId });

  // 报告缓存刷新一次（判出胜者的数）
  assert.equal((await call(A.base, `/ab-tests/${id}/report?refresh=1`)).status, 200);
  // 同一张推全卡在两个节点上同时确认：只有一个开始
  const pp = await call(A.base, `/ab-tests/${id}/promote-plan`);
  assert.equal(pp.status, 200, pp.text);
  assert.deepEqual(pp.body.blocking, []);
  assert.equal(pp.body.result.winner, "b");
  backend.engageDelay = { op: "pauseEngageV4", ms: 8_000, times: 1 } as any;
  const both = await Promise.all([A, B].map((n) => call(n.base, `/ab-tests/${id}/promote`, "POST", { fingerprint: pp.body.fingerprint })));
  const okCount = both.filter((r) => r.status === 200).length;
  assert.equal(okCount, 1, both.map((r) => `${r.status} ${r.text.slice(0, 160)}`).join(" | "));
  const loser = both.find((r) => r.status !== 200)!;
  assert.equal(loser.status, 409);
  assert.ok(["abtest_plan_changed", "abtest_running_busy"].includes(loser.body.code), loser.text);

  // 做到「停掉 Ptengine 里的测试」时 Ptengine 卡住：杀掉认领的节点
  const holding = await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "lp_abtest_promote", key: id });
    const row = await repo(E.AbTests).findOneBy({ id });
    const asked = backend.calls.some((c) => /pauseEngageV4\s*\(/.test(String(c.body?.query ?? "")));
    return j && j.status === "running" && row?.stage === "promote_pause" && asked ? j : undefined;
  }, 120_000, "编排做到停记录");
  const holder = holding.instanceId === A.instanceId ? A : B;
  const survivor = holder === A ? B : A;
  // 新成品这时已经在本地边缘上（回读过）：访客拿到的就是版本 B
  const live = await new Promise<string>((resolve, reject) => {
    httpsRequest(`${pub.body.url}?k=${Date.now()}`, { ca: readFileSync(tls.caFile) }, (r) => {
      let b = "";
      r.on("data", (c) => (b += c));
      r.on("end", () => resolve(b));
    }).on("error", reject).end();
  });
  assert.ok(live.includes(">敏感肌也安心<") && live.includes("data-kumi-promote="), "新成品已上线、带回读标记");
  await holder.kill();
  await repo(E.ScheduledJobs).update({ id: holding.id }, { heartbeatAt: Date.now() - 10 * 60_000 });

  const done = await until(async () => {
    const v = await call(survivor.base, `/ab-tests/${id}`);
    return v.body?.status === "promoted" || v.body?.end?.failed ? v.body : undefined;
  }, 120_000, `${survivor.name} 接着做完推全`);
  assert.equal(done.status, "promoted", JSON.stringify(done.end));
  assert.equal(done.conclusion.kind, "b_won");
  assert.equal(await repo(E.LandingPageVersions).countBy({ pageId }), versionsBefore + 1, "新版本只存一次");
  const page = (await repo(E.LandingPages).findOneBy({ id: pageId }))!;
  assert.equal(page.publishedVersion, done.promotedVersion);
  assert.ok(done.promotedVersion > baseVersion);
  const revs = (await repo(E.ModuleRevisions).find({ where: { workspaceId: ws, assetId: pageId } })).filter((r: any) => r.origin === `abtest_promote:${id}`);
  assert.equal(revs.length, 1, "草稿修订只记一次");
  const e = backend.engages.get(running.engageId)!;
  assert.equal(e.status, "PAUSE");
  assert.equal(await repo(E.Audit).count({ where: { target: id, action: "ab_test.promote" } }), 1, "确认只有一次");
  assert.equal(await repo(E.Audit).count({ where: { target: id, action: "ab_test.promoted" } }), 1, "结论只写一次");
  await until(async () => ((await repo(E.ScheduledJobs).countBy({ workspaceId: ws, kind: "lp_abtest_promote", key: id })) === 0 ? true : undefined), 30_000, "编排做完删掉了任务");
});
