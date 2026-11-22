/**
 * 落地页发布到客户域名的多节点场景（计划 Task 5；设计 2026-11-22-domains.md §3.6、§3.9）：两个真实服务进程共享同一个 pg、对象存储、假 Cloudflare 与假 DNS 文件。
 * - concurrent publish two pages same domain (two nodes)：同一域名下的几页分别在 A、B 上同时发布，各自同一事务 routesRev + 1 再整份同步，
 *   KV 最后一份包含全部路由、版本等于库里的 routesRev；同一路径两个节点同时抢，只有一个成功。
 * 只在 TEST_DB=pg 时运行。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, sleep, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeCloudflare, type FakeCf } from "./helpers/fake-cloudflare.ts";

const pg = testDialect() === "pg";
const T = { timeout: 300_000, skip: pg ? false : "需要 TEST_DB=pg" } as const;
const CF = { token: "lp-dom-cl-token", accountId: "acc-lp-dom-cl", namespace: "ns-lp-dom-cl", zoneId: "zone-lp-dom-cl", kvNamespace: "kv-lp-dom-cl" };
const TARGET = "domains.kumi-lpcluster.dev";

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
let applyOps: typeof import("../server/landing-pages/ops.ts").applyOps;
let core: typeof import("../server/landing-pages/core.ts").core;

function prove(host: string) {
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
}

before(async () => {
  if (!pg) return;
  const url = testDbUrl()!;
  tmp = mkdtempSync(join(tmpdir(), "kumi-lp-domains-cluster-"));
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lpcluster.dev/",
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
  ({ applyOps } = await import("../server/landing-pages/ops.ts"));
  ({ core } = await import("../server/landing-pages/core.ts"));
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

/** 添加并走到「已连接」：证明所有权 → 签发中 → 证书生效后立即检测（撞上后台检测 409 domain_busy、10 秒限频 429 就等一下再点） */
async function activeDomain(host: string): Promise<string> {
  prove(host);
  const r = await call(A.base, "/domains", "POST", { host });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  await until(async () => ((await repo(E.Domains).findOneBy({ id }))?.status === "issuing" ? true : undefined), 60_000, `${host} 进入签发中`);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await until(async () => {
    const c = await call(B.base, `/domains/${id}/check`, "POST");
    if (c.status === 200 && c.body.status === "active") return true;
    await sleep(1000);
    return undefined;
  }, 60_000, `${host} 连上`);
  return id;
}

async function newPage(base: string, name: string): Promise<{ id: string; slug: string }> {
  const r = await call(base, "/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const container = core.parse(r.body.draft).querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const ops = applyOps(r.body.draft, [{ op: "insert", parentId: container, index: 0, html: `<h1 data-pt-type="text">${name}</h1>` }] as any);
  assert.ok(ops.ok, JSON.stringify(ops));
  const s = await call(base, `/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (ops as any).source });
  assert.equal(s.status, 200, s.text);
  return { id: r.body.id as string, slug: r.body.slug as string };
}

/** KV 路径表（路由值 { script, noindex?, lastmod? } 摊成脚本名，便于比对；raw 是原值，v 是 metadata 里的版本） */
const kv = (host: string) => {
  const v = fake.kvGet(`host:${host}`);
  if (v === undefined) return undefined;
  const raw = JSON.parse(v);
  return { ...raw, raw, v: fake.kvMeta(`host:${host}`)?.v, routes: Object.fromEntries(Object.entries(raw.routes as Record<string, { script: string }>).map(([k, r]) => [k, r.script])) };
};

test("concurrent publish two pages same domain (two nodes)", T, async () => {
  const host = "lp.two-nodes-pub.com";
  const id = await activeDomain(host);
  const pages: { id: string; slug: string; path: string; node: ClusterNode }[] = [];
  for (let i = 0; i < 6; i++) {
    const node = i % 2 === 0 ? A : B;
    const p = await newPage(node.base, `并发页 ${i}`);
    pages.push({ ...p, path: i === 0 ? "/" : `/p${i}`, node });
  }
  // 两个节点同时发布：每个节点的请求也并发
  const results = await Promise.all(pages.map((p) => call(p.node.base, `/landing-pages/${p.id}/publish`, "POST", { domainId: id, path: p.path })));
  for (const r of results) assert.equal(r.status, 200, r.text);
  assert.ok(results.every((r) => r.body.routes === "synced" || r.body.routes === "queued"), results.map((r) => r.body.routes).join(","));
  const want = Object.fromEntries(pages.map((p) => [p.path, pageScriptName(p.id)]));
  // 撞上 KV 限流（queued）的由 domain_sync 稍后整份写好
  await until(async () => {
    const got: Record<string, string> = kv(host)?.routes ?? {};
    return Object.keys(got).length === pages.length && Object.entries(want).every(([k, v]) => got[k] === v) ? true : undefined;
  }, 60_000, "KV 里六条路由都在");
  const rev = (await repo(E.Domains).findOneBy({ id }))!.routesRev;
  assert.equal(rev, 6);
  assert.equal(kv(host).v, rev);
  for (const p of pages) assert.equal((await repo(E.LandingPages).findOneBy({ id: p.id }))!.publishedUrl, `https://${host}${p.path === "/" ? "/" : `${p.path}/`}`);

  // 同一路径两个节点同时抢：只有一个成功，另一个 409 lp_path_taken，路由指向成功的那一页
  const [x, y] = [await newPage(A.base, "抢甲"), await newPage(B.base, "抢乙")];
  const [rx, ry] = await Promise.all([call(A.base, `/landing-pages/${x.id}/publish`, "POST", { domainId: id, path: "/race" }), call(B.base, `/landing-pages/${y.id}/publish`, "POST", { domainId: id, path: "/race" })]);
  const codes = [rx.status, ry.status].sort();
  assert.deepEqual(codes, [200, 409], `${rx.text} | ${ry.text}`);
  const loser = rx.status === 409 ? rx : ry;
  assert.equal(loser.body.code, "lp_path_taken");
  const winner = rx.status === 200 ? x : y;
  await until(async () => (kv(host)?.routes?.["/race"] === pageScriptName(winner.id) ? true : undefined), 60_000, "/race 指向成功的那一页");
  assert.equal(await repo(E.LandingPages).count({ where: { domainId: id, path: "/race" } }), 1);
  // 输的那页写库失败：版本的发布标记与发布时间和页面记录同一事务，一起回滚（没被记成发布过）
  const loserPage = rx.status === 200 ? y : x;
  const vs = await repo(E.LandingPageVersions).find({ where: { pageId: loserPage.id } });
  assert.ok(vs.length > 0);
  assert.ok(vs.every((v) => Number(v.published) === 0 && v.publishedAt == null), JSON.stringify(vs.map((v) => [v.version, v.published, v.publishedAt])));
  const winVs = await repo(E.LandingPageVersions).find({ where: { pageId: winner.id, published: 1 } });
  assert.ok(winVs.length === 1 && winVs[0]!.publishedAt != null);
});
