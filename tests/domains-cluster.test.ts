/**
 * 客户自定义域名的多节点场景（计划 Task 3；设计 2026-11-22-domains.md §3.9）：两个真实服务进程共享同一个 pg、对象存储、假 Cloudflare 与假 DNS 文件。
 * - check now rate limited 10s shared across nodes：A 上点了「立即检测」，10 秒内 B 上再点被拒（共享计数）；
 * - concurrent check creates one hostname (two nodes)：添加后 A 的后台检测与 B 上的「立即检测」同时跑，Cloudflare 只建一个主机名、库里记的就是它；
 * - check job resumes after instance restart：A 认领了检测任务后被 kill -9（心跳停在过去），B 回收过期认领接着检测。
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

const pg = testDialect() === "pg";
const T = { timeout: 300_000, skip: pg ? false : "需要 TEST_DB=pg" } as const;
const CF = { token: "dom-cl-token", accountId: "acc-dom-cl", namespace: "ns-dom-cl", zoneId: "zone-dom-cl", kvNamespace: "kv-dom-cl" };
const TARGET = "domains.kumi-cluster.dev";

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let fake: FakeCf;
let C: ReturnType<typeof cluster>;
let A: ClusterNode;
let B: ClusterNode;
let call: ReturnType<typeof apiClient>;
let ws = "";
let tmp = "";
let dnsFile = "";
const dns: Record<string, unknown> = {};

let verifyValue: (ws: string, host: string) => string;
let repo: typeof import("../server/db/data-source.ts").repo;
let E: typeof import("../server/db/entities.ts");

function prove(host: string) {
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
}

before(async () => {
  if (!pg) return;
  const url = testDbUrl()!;
  tmp = mkdtempSync(join(tmpdir(), "kumi-domains-cluster-"));
  dnsFile = join(tmp, "dns.json");
  writeFileSync(dnsFile, "{}");
  process.env.DATABASE_URL = url;
  process.env.DATA_DIR = tmp;
  s3 = await startFakeS3();
  fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
  const key = testEncryptionKey();
  const shared = {
    DATABASE_URL: url,
    KUMI_ENCRYPTION_KEY: key,
    ...s3.env,
    CF_API_BASE: fake.base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-cluster.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_DOMAINS_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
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
  ({ verifyValue } = await import("../server/domains/token.ts"));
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
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => undefined);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("check now rate limited 10s shared across nodes", T, async () => {
  const r = await call(A.base, "/domains", "POST", { host: "lp.rate-cl.com" });
  assert.equal(r.status, 200, r.text);
  // 添加后的第一次后台检测跑完再点（后台正在检测时「立即检测」回 409 domain_busy）
  await until(async () => ((await repo(E.Domains).findOneBy({ id: r.body.id }))?.lastCheckAt ? true : undefined), 30_000, "第一次后台检测");
  const first = await call(A.base, `/domains/${r.body.id}/check`, "POST");
  assert.equal(first.status, 200, first.text);
  const second = await call(B.base, `/domains/${r.body.id}/check`, "POST");
  assert.equal(second.status, 429, second.text);
  assert.equal(second.body.code, "domain_check_throttled");
  assert.ok(second.body.details.retryAfter >= 1 && second.body.details.retryAfter <= 10);
});

test("concurrent check creates one hostname (two nodes)", T, async () => {
  for (const host of ["lp.race1-cl.com", "lp.race2-cl.com", "lp.race3-cl.com"]) {
    prove(host);
    // 添加会立刻排检测（在 A 上跑），同时在 B 上点「立即检测」
    const r = await call(A.base, "/domains", "POST", { host });
    assert.equal(r.status, 200, r.text);
    const id = r.body.id as string;
    // B 上的立即检测可能与后台检测撞上（409 domain_busy）或抢先跑完：两种都行，只看结果
    const [chk] = await Promise.all([call(B.base, `/domains/${id}/check`, "POST"), call(A.base, `/domains/${id}`, "GET")]);
    assert.ok([200, 409].includes(chk.status), chk.text);
    const row = await until(async () => {
      const d = await repo(E.Domains).findOneBy({ id });
      return d?.status === "issuing" ? d : undefined;
    }, 30_000, `${host} 进入签发中`);
    assert.equal(fake.hostnameNames().filter((h) => h === host).length, 1, "只建了一个自定义主机名");
    assert.equal(row.cfHostnameId, fake.hostname(host)!.id);
    assert.equal((await repo(E.DomainClaims).findOneBy({ host }))?.domainId, id);
  }
});

test("check job resumes after instance restart", T, async () => {
  const host = "lp.resume-cl.com";
  const r = await call(B.base, "/domains", "POST", { host });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  await until(async () => ((await repo(E.Domains).findOneBy({ id }))?.lastCheckCode ? true : undefined), 30_000, "第一次检测");
  // A 认领了这一行之后被杀：心跳停在过去
  const deadInstance = A.instanceId;
  await A.kill();
  await repo(E.ScheduledJobs).update({ workspaceId: ws, kind: "domain_check", key: id }, { status: "running", instanceId: deadInstance, heartbeatAt: Date.now() - 10 * 60_000, nextRunAt: Date.now() - 1000, attempts: 1 });
  prove(host);
  // 叫醒 B 的定时任务循环（新的到点任务会触发一轮：先回收过期认领，再认领到点的）
  const other = await call(B.base, "/domains", "POST", { host: "lp.kick-cl.com" });
  assert.equal(other.status, 200, other.text);
  const row = await until(async () => {
    const d = await repo(E.Domains).findOneBy({ id });
    return d?.status === "issuing" ? d : undefined;
  }, 60_000, "B 接手检测");
  assert.ok(row.cfHostnameId);
  const job = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "domain_check", key: id });
  assert.equal(job?.status, "idle");
  assert.notEqual(job?.instanceId, deadInstance);
});
