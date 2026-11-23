/**
 * 发布 A/B 测试的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 22）：
 * 两个真实服务进程共享同一个 pg、对象存储、假 Cloudflare、假 DNS 文件与假 Ptengine 后端。
 * - publish job resumes on other node and confirms once：在 A 上确认发布；后台编排做到「建草稿」时 Ptengine 那边卡住、认领它的节点被 kill -9
 *   （Ptengine 其实建好了，Kumi 没来得及记下 id）；另一个节点回收过期认领，按幂等键找回那一条接着做完——Ptengine 里只有一条记录、只建一次、只发布一次，
 *   确认只发生一次。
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
const CF = { token: "abp-cl-token", accountId: "acc-abp-cl", namespace: "ns-abp-cl", zoneId: "zone-abp-cl", kvNamespace: "kv-abp-cl" };
const TARGET = "domains.kumi-abp-cl.dev";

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
  tmp = mkdtempSync(join(tmpdir(), "kumi-abp-cluster-"));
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-abp-cl.dev/",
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

test("publish job resumes on other node and confirms once", T, async () => {
  backend.profiles.push({ sid: "site0401", name: "测试续跑站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts[0].profiles.push("site0401");
  const goal = { goal_id: randomUUID(), name: "领取点击", event: "cta_signup" };
  backend.goals.splice(0, backend.goals.length, goal);
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: ["site0401"] });
  assert.equal(imp.status, 200, imp.text);
  const profileId = imp.body.imported[0].assetId as string;
  // 域名接上、绑到档案、Ptengine 已登记
  const host = "lp.abtest-resume.com";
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
  // 页面发布到域名，新建测试，版本 B 改首屏，目标 = 点「立即领取」
  const p = await call(A.base, "/landing-pages", "POST", { name: "续跑页" });
  assert.equal(p.status, 200, p.text);
  const src = (hero: string) =>
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>续跑页</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c"><h2 data-pt-type="text" data-pt-id="hero-t">${hero}</h2></div></section>` +
    `<section data-pt-id="cta" data-pt-name="行动"><div data-pt-type="container" data-pt-id="cta-c"><a data-pt-type="button" data-pt-id="cta-btn" data-pt-track="cta_signup" href="#o">立即领取</a></div></section></body></html>`;
  assert.equal((await call(A.base, `/landing-pages/${p.body.id}/draft`, "PUT", { baseRev: p.body.draftRev, source: src("首屏标题") })).status, 200);
  const pub = await call(A.base, `/landing-pages/${p.body.id}/publish`, "POST", { domainId, path: "/" });
  assert.equal(pub.status, 200, pub.text);
  const t = await call(A.base, `/landing-pages/${p.body.id}/ab-tests`, "POST", {});
  assert.equal(t.status, 200, t.text);
  const id = t.body.id as string;
  const vs = await call(A.base, `/ab-tests/${id}/variant`);
  assert.equal((await call(A.base, `/ab-tests/${id}/variant`, "PUT", { baseRev: vs.body.rev, source: (vs.body.source as string).replace(">首屏标题<", ">敏感肌也安心<") })).status, 200);
  assert.equal((await call(A.base, `/ab-tests/${id}`, "PATCH", { settings: { goal: { kind: "cta_click", ptId: "cta-btn" } } })).status, 200);

  // Ptengine 建草稿那一步卡住（其实建好了，只是回答得慢）：认领编排的节点在这时被杀
  backend.engageDelay = { op: "createEngageV4", ms: 6_000, times: 1 };
  const plan = await call(B.base, `/ab-tests/${id}/publish-plan`);
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual(plan.body.blocking, []);
  const go = await call(A.base, `/ab-tests/${id}/publish`, "POST", { fingerprint: plan.body.fingerprint });
  assert.equal(go.status, 200, go.text);
  const running = await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "lp_abtest_publish", key: id });
    const row = await repo(E.AbTests).findOneBy({ id });
    const asked = backend.calls.some((c) => /createEngageV4\s*\(/.test(String(c.body?.query ?? "")));
    return j && j.status === "running" && row?.stage === "create" && asked ? j : undefined;
  }, 60_000, "编排做到建草稿");
  const holder = running.instanceId === A.instanceId ? A : B;
  const survivor = holder === A ? B : A;
  await holder.kill();
  // Ptengine 那边建好了（Kumi 没收到回答、没记下 id）
  await until(async () => ([...backend.engages.values()].some((e) => e.sid === "site0401") ? true : undefined), 30_000, "Ptengine 建好了记录");
  assert.equal((await repo(E.AbTests).findOneBy({ id }))!.engageId, null);
  await repo(E.ScheduledJobs).update({ id: running.id }, { heartbeatAt: Date.now() - 10 * 60_000 });

  const done = await until(async () => {
    const v = await call(survivor.base, `/ab-tests/${id}`);
    return v.body?.status === "running" || v.body?.publish?.failed ? v.body : undefined;
  }, 120_000, `${survivor.name} 接着做完发布`);
  assert.equal(done.status, "running", JSON.stringify(done.publish));
  const engages = [...backend.engages.values()].filter((e) => e.sid === "site0401" && !e.deletedAt);
  assert.equal(engages.length, 1, "Ptengine 里只有一条记录");
  assert.equal(engages[0]!.status, "RUNNING");
  assert.equal(done.engageId, engages[0]!.id, "记下的是找回的那一条");
  assert.equal(backend.calls.filter((c) => /createEngageV4\s*\(/.test(String(c.body?.query ?? ""))).length, 1, "只建了一次");
  assert.equal(backend.calls.filter((c) => /publishEngageV4\s*\(/.test(String(c.body?.query ?? ""))).length, 1, "只发布了一次");
  assert.equal(await repo(E.Audit).count({ where: { target: id, action: "ab_test.publish" } }), 1, "确认只有一次");
  assert.equal(await repo(E.Audit).count({ where: { target: id, action: "ab_test.published" } }), 1);
  // 转入测试中之后编排还要接上日成绩、提醒规则与区块配置（Task 23）才收尾：等任务删掉
  await until(async () => ((await repo(E.ScheduledJobs).countBy({ workspaceId: ws, kind: "lp_abtest_publish", key: id })) === 0 ? true : undefined), 30_000, "编排做完删掉了任务");
  // 页面照常显示原版正文，并集样式在，追踪代码在 <head> 最前面
  const { pageScriptName } = await import("../shared/landing-pages/source.ts");
  const html = fake.fetchApp(pageScriptName(p.body.id), "/index.html")!.body;
  assert.ok(html.includes(">首屏标题<") && !html.includes(">敏感肌也安心<"), "正文是原版");
  assert.match(html, /<head[^>]*>\n<!-- Ptengine Tag -->/);
});
