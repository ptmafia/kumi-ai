/**
 * 导入 Ptengine 档案后一键初始化的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 10）：
 * 两个真实服务进程共享同一个 pg、对象存储、假 Cloudflare、假 DNS 文件与假 Ptengine 后端。
 * - init steps resume on other node：在 A 上导入，后台初始化做到一半（新版分析探测卡在 Ptengine 那边）时认领它的节点被 kill -9，
 *   另一个节点回收过期认领接着跑完；清单在活着的节点上从库里读出来，与实际结果一致。
 * 只在 TEST_DB=pg 时运行。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeCloudflare, type FakeCf } from "./helpers/fake-cloudflare.ts";
import { startFakeBackend, type FakeBackend } from "./helpers/fake-ptengine-backend.ts";

const pg = testDialect() === "pg";
const T = { timeout: 300_000, skip: pg ? false : "需要 TEST_DB=pg" } as const;
const CF = { token: "pt-init-cl-token", accountId: "acc-pt-init-cl", namespace: "ns-pt-init-cl", zoneId: "zone-pt-init-cl", kvNamespace: "kv-pt-init-cl" };
const TARGET = "domains.kumi-ptinit-cl.dev";

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let fake: FakeCf;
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
  tmp = mkdtempSync(join(tmpdir(), "kumi-pt-init-cluster-"));
  const dnsFile = join(tmp, "dns.json");
  writeFileSync(dnsFile, "{}");
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = tmp;
  s3 = await startFakeS3();
  fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
  backend = await startFakeBackend({ today: "2026-11-10" });
  const key = testEncryptionKey();
  const shared = {
    DATABASE_URL: url,
    KUMI_ENCRYPTION_KEY: key,
    ...s3.env,
    CF_API_BASE: fake.base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-ptinit-cl.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_DOMAINS_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: backend.url,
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

test("init steps resume on other node", T, async () => {
  backend.profiles.push({ sid: "site0201", name: "续跑站", area: "EN", domain: "www.resume-pt.com", primaryDomain: "resume-pt.com", timeZone: "Europe/London" });
  backend.accounts[0].profiles.push("site0201");
  const d = await call(A.base, "/domains", "POST", { host: "go.resume-pt.com" });
  assert.equal(d.status, 200, d.text);
  const domainId = d.body.id as string;
  // 新版分析探测卡在 Ptengine 那边：初始化停在这一步
  backend.dataQueryDelayMs = 120_000;
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: ["site0201"] });
  assert.equal(imp.status, 200, imp.text);
  const id = imp.body.imported[0].assetId as string;

  const running = await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "ptengine_init", key: id });
    if (!j || j.status !== "running") return undefined;
    const p = JSON.parse(j.payload);
    return p.steps.v5.state === "running" && p.steps.assign.state === "done" ? j : undefined;
  }, 60_000, "初始化做到新版分析探测");
  assert.equal((await repo(E.Domains).findOneBy({ id: domainId }))?.profileAssetId, id, "自动归属这一步已经做完");
  const holder = running.instanceId === A.instanceId ? A : B;
  const survivor = holder === A ? B : A;
  // 认领它的节点被杀（心跳停在过去）；Ptengine 恢复正常
  await holder.kill();
  backend.dataQueryDelayMs = 0;
  await repo(E.ScheduledJobs).update({ id: running.id }, { heartbeatAt: Date.now() - 10 * 60_000 });

  await until(async () => {
    const row = await repo(E.PtengineProfiles).findOneBy({ id });
    const j = await repo(E.ScheduledJobs).findOneBy({ id: running.id });
    return row?.v5Status === "enabled" && j && JSON.parse(j.payload).steps.v5.state === "done" ? true : undefined;
  }, 120_000, `${survivor.name} 接着跑完初始化`);
  const job = (await repo(E.ScheduledJobs).findOneBy({ id: running.id }))!;
  assert.notEqual(job.instanceId, holder.instanceId);

  // 清单在活着的节点上从库里读出来
  const v = await call(survivor.base, `/ptengine/profiles/${id}/init`);
  assert.equal(v.status, 200, v.text);
  assert.equal(v.body.v5.state, "enabled");
  assert.equal(v.body.assign.state, "done");
  assert.deepEqual(v.body.assigned.map((a: any) => [a.domainId, a.undone]), [[domainId, false]]);
  assert.ok(v.body.finishedAt);
  // 归属记在域名行上（初始化记录只留执行进度）；重跑幂等，只写了一次
  assert.equal(JSON.parse(job.payload).assigned, undefined);
  assert.equal((await repo(E.Domains).findOneBy({ id: domainId }))?.profileAssignedVia, "auto_init");
  assert.equal(await repo(E.Audit).count({ where: { target: domainId, action: "domain.profile_changed" } }), 1, "只归属了一次");
});
