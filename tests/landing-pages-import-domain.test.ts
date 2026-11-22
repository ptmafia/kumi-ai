/**
 * 导入网页审阅时建议发到的客户域名（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 8；server/landing-pages/import.ts domainSuggestionFor）：
 * 源网址的主机就是工作空间的域名 → exact + 原路径（去掉 index.html）；同主域 → 建议已连接的那个；还没连上的照样建议、带状态；
 * 路径不合规则时 path 为 null；不相干的主机不建议。按建议在新页面上记下地址（审阅页转成页面后预设）能成功。
 * 假 Cloudflare + 假 DNS 文件 + 假站点（网址导入）。sqlite 与 pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-lp-import-domain-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "lp-imp-token", accountId: "acc-lp-imp", namespace: "ns-lp-imp", zoneId: "zone-lp-imp", kvNamespace: "kv-lp-imp" };
const TARGET = "domains.kumi-lpimp.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lpimp.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_DOMAINS_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "localhost",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { setupTestDb, teardownTestDb } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
await setupTestDb("lp-import-domain");
await import("../server/assets/hooks");
const app = await startApp();
const net = await import("../server/network.ts");
const I = await import("../server/landing-pages/import.ts");
const sched = await import("../server/engine/scheduler.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Domains } = await import("../server/db/entities.ts");
registerDomainJobs();
await I.registerImportJob();

// 假站点：所有被导入的网址都改写到这里，按路径给一页最简单的 HTML
const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>夏のキャンペーン</title></head><body><section><h1>夏のキャンペーン</h1><p>本文</p></section></body></html>`));
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const port = (site.address() as { port: number }).port;
net._setUrlRewriteForTests((u) => u.replace(/^https:\/\/[^/]+\//, `http://localhost:${port}/`));

after(async () => {
  net._setUrlRewriteForTests(undefined);
  site.closeAllConnections();
  await new Promise<void>((r) => site.close(() => r()));
  await app.close();
  await fake.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const ws = app.workspace;
const dns: Record<string, unknown> = {};
async function addDomain(host: string, active: boolean): Promise<string> {
  const r = await app.request("/domains", "POST", { host });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  if (!active) return id;
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await S.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}

/** 网址导入并跑完，返回 GET 导入的结果 */
async function importUrl(url: string): Promise<any> {
  await _resetRateLimitsForTests("lp_import");
  const r = await app.request("/landing-pages/imports", "POST", { url });
  assert.equal(r.status, 202, r.text);
  for (let i = 0; i < 200; i++) {
    await sched._tickSchedulerOnce(Date.now());
    const v = await app.request(`/landing-pages/imports/${r.body.id}`);
    assert.equal(v.status, 200, v.text);
    if (v.body.status !== "queued" && v.body.status !== "running") {
      assert.equal(v.body.status, "ready", JSON.stringify(v.body));
      return v.body;
    }
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error("导入没有跑完");
}

test("import suggests matching domain：同主机 exact + 原路径，同主域建议已连接的，接入中的带状态，不合规的路径为 null，不相干不建议", async () => {
  const lp = await addDomain("lp.imp-a.com", true);
  const pending = await addDomain("go.imp-a.com", false);
  const other = await addDomain("lp.imp-b.com", false);

  // 同主机：exact，路径去掉 index.html
  const a = await importUrl("https://lp.imp-a.com/summer/index.html?utm=x");
  assert.deepEqual(a.domainSuggestion, { domainId: lp, host: "lp.imp-a.com", unicode: "lp.imp-a.com", status: "active", exact: true, path: "/summer" });
  // 同主域（www 不是工作空间的域名）：建议已连接的 lp.imp-a.com，不选还在接入的 go.imp-a.com
  const b = await importUrl("https://www.imp-a.com/spring");
  assert.equal(b.domainSuggestion.domainId, lp);
  assert.equal(b.domainSuggestion.exact, false);
  assert.equal(b.domainSuggestion.path, "/spring");
  // 接入中的域名也建议（审阅页只提示、不预设），带状态；根路径
  const c = await importUrl("https://go.imp-a.com/");
  assert.equal(c.domainSuggestion.domainId, pending);
  assert.equal(c.domainSuggestion.status, "dns_pending");
  assert.equal(c.domainSuggestion.path, "/");
  // 路径里有 Kumi 路径不允许的字符：path 为 null（让人自己填）
  const d = await importUrl("https://lp.imp-b.com/%E5%A4%8F/");
  assert.equal(d.domainSuggestion.domainId, other);
  assert.equal(d.domainSuggestion.path, null);
  // 不相干的主机：没有建议
  const e = await importUrl("https://shop.unrelated-c.com/lp");
  assert.equal(e.domainSuggestion, undefined);

  // 按建议转成页面后预设地址（审阅页做的事）：记在页面上，发布时照它发
  const commit = await app.request(`/landing-pages/imports/${a.id}/commit`, "POST", { name: "夏", copyright: true });
  assert.equal(commit.status, 200, commit.text);
  const set = await app.request(`/landing-pages/${commit.body.pageId}/address`, "POST", { domainId: a.domainSuggestion.domainId, path: a.domainSuggestion.path });
  assert.equal(set.status, 200, set.text);
  assert.deepEqual(set.body.domain, { id: lp, host: "lp.imp-a.com", path: "/summer" });
  assert.equal(set.body.planned.url, "https://lp.imp-a.com/summer/");
  // 接入中的域名不能预设（服务端拒，审阅页因此只提示）
  const bad = await app.request(`/landing-pages/${commit.body.pageId}/address`, "POST", { domainId: pending, path: "/" });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, "lp_domain_not_ready");
});
