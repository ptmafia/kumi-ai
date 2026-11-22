/**
 * 本体里的「落地页」对象跟着页面所在的域名与站点走（整改 A16，docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md）：
 * - 所属站点存 Ptengine 档案的 sid（site，与多站点设计的站点实体 site.site_id 同一个键），档案名只用于显示（site_name）；
 * - 写对象区分「不动」与「清空」：页面离开客户域名、下线后，域名 / 站点 / 托管方式等清掉，不留旧值；
 * - 域名换档案、档案改名后排一次可恢复的后台重写（lp_onto_rewrite），只改已有的对象、不新建。
 * 假 Cloudflare + 假 DNS 文件（域名只需要存在，不用连上）；落地页发在 Kumi 地址后直接改 landing_pages 的地址列模拟「在客户域名上」，不经边缘发布。
 * sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-lp-onto-site-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "lp-site-token", accountId: "acc-lp-site", namespace: "ns-lp-site", zoneId: "zone-lp-site", kvNamespace: "kv-lp-site" };
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lpsite.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: "domains.kumi-lpsite.dev",
  CF_DOMAINS_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, findRows } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
await setupTestDb("landing-pages-ontology-site");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { LandingPages, Memberships, PtengineProfiles, ScheduledJobs } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { PAGE_TYPE, writePageObject, registerRewriteJob } = await import("../server/landing-pages/ontology.ts");
const { ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { _setSchedulerClock, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
await registerRewriteJob();

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

async function seedProfile(name: string): Promise<{ id: string; sid: string }> {
  const sid = `s${Math.random().toString(36).slice(2, 10)}`;
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "acc", accountUid: "uid", accountEmail: "ops@example.test", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt("tok"), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}
async function newPage(name: string): Promise<string> {
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const container = core.parse(r.body.draft).querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const ops = applyOps(r.body.draft, [{ op: "insert", parentId: container, index: 0, html: `<h1 data-pt-type="text" class="text-2xl">${name}</h1>` }] as any);
  assert.ok(ops.ok, JSON.stringify(ops));
  assert.equal((await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (ops as any).source })).status, 200);
  return r.body.id as string;
}
const pageObject = async (id: string): Promise<Record<string, unknown> | null> => {
  const o = (await findRows("onto_objects", { workspaceId: ws, type: PAGE_TYPE })).find((x: any) => !x.deletedAt && JSON.parse(x.value).page_id === id);
  return o ? JSON.parse(o.value) : null;
};
const rewriteJobs = async () => (await repo(ScheduledJobs).find({ where: { workspaceId: ws, kind: "lp_onto_rewrite" } })).map((j) => j.key).sort();
async function drain(): Promise<void> {
  for (let i = 0; i < 30 && (await _tickSchedulerOnce(T)) > 0; i++);
}

test("site follows domain profile：存 sid、名字只显示；换档案与改名后后台重写；离开域名、下线后清空；只改已有对象", async () => {
  await ensureCore(ctx);
  await publishOntology(ctx, "core", { kind: "auto_apply" } as never);
  const uk = await seedProfile("英国站");
  const jp = await seedProfile("日本站");
  const d = await app.request("/domains", "POST", { host: "lp.brand-a16.com", profileAssetId: uk.id });
  assert.equal(d.status, 200, d.text);
  const domainId = d.body.id as string;

  // 发在 Kumi 地址：确保类型并写对象（没有域名 / 站点）
  const pageId = await newPage("春季新品");
  assert.equal((await app.request(`/landing-pages/${pageId}/publish`, "POST", {})).status, 200);
  let v = (await pageObject(pageId))!;
  assert.ok(v, "发布后写了「落地页」对象");
  assert.equal(v.host, "kumi");
  assert.equal(v.site, undefined);
  assert.equal(v.domain, undefined);

  // 在客户域名上：域名、站点编号（sid）、站点名
  await repo(LandingPages).update({ id: pageId }, { domainId, path: "/spring" });
  await writePageObject(ws, pageId);
  v = (await pageObject(pageId))!;
  assert.equal(v.host, "domain");
  assert.equal(v.domain, "lp.brand-a16.com");
  assert.equal(v.site, uk.sid);
  assert.equal(v.site_name, "英国站");
  assert.equal("ptengine_profile" in v, false);

  // 没进过本体的页面（同一域名上、从没发布过）：后台重写不替它建对象
  const silent = await newPage("没发布的页");
  await repo(LandingPages).update({ id: silent }, { domainId, path: "/silent" });

  // 域名换到日本站：同一个事务里排了重写（可恢复的定时任务），跑完对象跟着换
  const ch = await app.request(`/domains/${domainId}`, "PATCH", { profileAssetId: jp.id, confirm: true });
  assert.equal(ch.status, 200, ch.text);
  assert.deepEqual(await rewriteJobs(), [`domain:${domainId}`]);
  assert.equal((await pageObject(pageId))!.site, uk.sid, "任务跑之前还是旧值");
  await drain();
  v = (await pageObject(pageId))!;
  assert.equal(v.site, jp.sid);
  assert.equal(v.site_name, "日本站");
  assert.deepEqual(await rewriteJobs(), []);
  assert.equal(await pageObject(silent), null, "只改已有的对象，不新建");

  // 档案改名：排一次按档案的重写，站点名跟着变，编号不变
  const rn = await app.request(`/assets/${jp.id}`, "PATCH", { name: "日本旗舰店" });
  assert.equal(rn.status, 200, rn.text);
  assert.deepEqual(await rewriteJobs(), [`profile:${jp.id}`]);
  await drain();
  v = (await pageObject(pageId))!;
  assert.equal(v.site, jp.sid);
  assert.equal(v.site_name, "日本旗舰店");

  // 回到 Kumi 地址：域名与站点清掉（不是留着旧值）
  await repo(LandingPages).update({ id: pageId }, { domainId: null, path: null });
  await writePageObject(ws, pageId);
  v = (await pageObject(pageId))!;
  assert.equal(v.host, "kumi");
  assert.equal(v.domain, undefined);
  assert.equal(v.site, undefined);
  assert.equal(v.site_name, undefined);

  // 下线：在线为否，版本 / 地址 / 发布时间 / 托管方式清掉，名称与转化目标这类不随下线变的还在
  await repo(LandingPages).update({ id: pageId }, { domainId, path: "/spring" });
  await writePageObject(ws, pageId);
  assert.equal((await pageObject(pageId))!.site, jp.sid);
  assert.equal((await app.request(`/landing-pages/${pageId}/unpublish`, "POST", {})).status, 200);
  v = (await pageObject(pageId))!;
  assert.equal(v.online, false);
  assert.equal(v.name, "春季新品");
  for (const k of ["version", "url", "published_at", "host", "domain", "site", "site_name"]) assert.equal(v[k], undefined, `${k} 下线后清空`);
});
