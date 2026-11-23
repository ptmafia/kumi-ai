/**
 * 站内触达发布的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 29）：
 * 两个真实服务进程共享同一个 pg、对象存储与假 Ptengine 后端。
 * - publish job resumes on other node and confirms once：在 A 上确认发布；后台编排做到「建 Ptengine 记录」时 Ptengine 那边卡住、认领它的节点被 kill -9
 *   （Ptengine 其实建好了，Kumi 没来得及记下 id）；另一个节点回收过期认领，按幂等键（资产 id + 创意修订号）找回那一条接着做完——
 *   Ptengine 里只有一条记录、只建一次、只发布一次，确认只发生一次；转成投放中之后同步任务排上。
 * 只在 TEST_DB=pg 时运行。不调用任何真实 Ptengine 接口。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeBackend, type FakeBackend } from "./helpers/fake-ptengine-backend.ts";

const pg = testDialect() === "pg";
const T = { timeout: 300_000, skip: pg ? false : "需要 TEST_DB=pg" } as const;

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let backend: FakeBackend;
let C: ReturnType<typeof cluster>;
let A: ClusterNode;
let B: ClusterNode;
let call: ReturnType<typeof apiClient>;
let ws = "";
let tmp = "";
let repo: typeof import("../server/db/data-source.ts").repo;
let E: typeof import("../server/db/entities.ts");

before(async () => {
  if (!pg) return;
  const url = testDbUrl()!;
  tmp = mkdtempSync(join(tmpdir(), "kumi-osp-cluster-"));
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = tmp;
  s3 = await startFakeS3();
  backend = await startFakeBackend();
  const key = testEncryptionKey();
  const shared = {
    DATABASE_URL: url,
    KUMI_ENCRYPTION_KEY: key,
    ...s3.env,
    PTENGINE_BACKEND_URL: backend.url,
    PTENGINE_ONSITE_WRITE: "on",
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
  await backend?.close();
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => undefined);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const engageCalls = (field: string) => backend.calls.filter((c) => new RegExp(`${field}\\s*\\(`).test(String(c.body?.query ?? "")));

test("publish job resumes on other node and confirms once", T, async () => {
  backend.profiles.push({ sid: "site0729", name: "站内触达续跑站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts[0].profiles.push("site0729");
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: ["site0729"] });
  assert.equal(imp.status, 200, imp.text);
  const profileId = imp.body.imported[0].assetId as string;
  // 客户站在档案的采集范围里（导入时读到的采集域名）
  await repo(E.PtengineProfiles).update({ id: profileId }, { domains: JSON.stringify(["shop.resume-osp.com"]) });
  const d = await call(A.base, "/onsite-messages", "POST", { start: "sentence", brief: "回访的人送试用装", target: { url: "https://shop.resume-osp.com/cica" }, profileId, form: "popup", name: "续跑弹窗" });
  assert.equal(d.status, 200, d.text);
  const id = d.body.id as string;
  assert.equal((await call(A.base, `/onsite-messages/${id}/site-check/manual`, "POST", { installed: true })).status, 200);
  const c = await call(B.base, `/onsite-messages/${id}/creative`);
  const saved = await call(B.base, `/onsite-messages/${id}/creative`, "PUT", { baseRev: c.body.rev, source: String(c.body.source).replace("写一句标题", "试用装只剩 300 份"), envelope: c.body.envelope });
  assert.equal(saved.status, 200, saved.text);

  // Ptengine 建记录那一步卡住（其实建好了，只是回答得慢）：认领编排的节点在这时被杀
  backend.engageDelay = { op: "createEngageV4", ms: 6_000, times: 1 };
  const plan = await call(B.base, "/onsite-messages/publish-plan", "POST", { ids: [id] });
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual(plan.body.blocking, []);
  const go = await call(A.base, "/onsite-messages/publish", "POST", { ids: [id], fingerprint: plan.body.fingerprint });
  assert.equal(go.status, 200, go.text);
  const running = await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "onsite_publish", key: id });
    const row = await repo(E.OnsiteMessages).findOneBy({ id });
    return j && j.status === "running" && row?.stage === "publish:record" && engageCalls("createEngageV4").length ? j : undefined;
  }, 60_000, "编排做到建 Ptengine 记录");
  const holder = running.instanceId === A.instanceId ? A : B;
  const survivor = holder === A ? B : A;
  await holder.kill();
  await until(async () => ([...backend.engages.values()].some((e) => e.sid === "site0729") ? true : undefined), 30_000, "Ptengine 建好了记录");
  assert.equal((await repo(E.OnsiteMessages).findOneBy({ id }))!.engageId, null, "Kumi 没来得及记下 id");
  await repo(E.ScheduledJobs).update({ id: running.id }, { heartbeatAt: Date.now() - 10 * 60_000 });

  const done = await until(async () => {
    const v = await call(survivor.base, `/onsite-messages/${id}`);
    return v.body?.status === "live" || v.body?.progress?.failed ? v.body : undefined;
  }, 120_000, `${survivor.name} 接着做完发布`);
  assert.equal(done.status, "live", JSON.stringify(done.progress));
  const engages = [...backend.engages.values()].filter((e) => e.sid === "site0729" && !e.deletedAt);
  assert.equal(engages.length, 1, "Ptengine 里只有一条记录");
  assert.equal(engages[0]!.status, "RUNNING");
  assert.equal(engages[0]!.engageType, "POPUP");
  assert.equal(done.engageId, engages[0]!.id, "记下的是找回的那一条");
  assert.equal(engageCalls("createEngageV4").length, 1, "只建了一次");
  assert.equal(engageCalls("publishEngageV4").length, 1, "只发布了一次");
  assert.equal(await repo(E.Audit).count({ where: { target: id, action: "onsite_message.publish" } }), 1, "确认只有一次");
  assert.equal(await repo(E.Audit).count({ where: { target: id, action: "onsite_message.published" } }), 1);
  await until(async () => ((await repo(E.ScheduledJobs).countBy({ workspaceId: ws, kind: "onsite_publish", key: id })) === 0 ? true : undefined), 30_000, "编排做完删掉了任务");
  assert.equal(await repo(E.ScheduledJobs).countBy({ workspaceId: ws, kind: "onsite_sync", key: id }), 1, "投放中：同步任务排上了");
  // 状态从库推导：两个节点读到的一样
  assert.equal((await call(survivor.base, `/onsite-messages/${id}`)).body.status, "live");
});
