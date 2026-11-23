/**
 * 落地页区块数据缓存的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 13；server/landing-pages/block-metrics.ts）：
 * 两个真实服务进程共享同一个 pg、对象存储与假 Ptengine 后端。
 * - cache shared and invalidated across nodes：同参数 5 分钟内每个节点只问 Ptengine 一次（不同的人共用一份）；在 A 上「刷新」（fresh）后，
 *   经跨节点失效通道（pg NOTIFY，通道 live-scope）B 也丢掉这页的缓存，下一次重新取。
 * 页面经 A 的接口建好并发布；档案经真实的登录 + 导入；客户域名与写成的区块配置直接写进库（域名接入与区块配置写入各有自己的测试）。
 * 只在 TEST_DB=pg 时运行。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeBackend, handleUrl, type FakeBackend } from "./helpers/fake-ptengine-backend.ts";

const pg = testDialect() === "pg";
const T = { timeout: 180_000, skip: !pg ? "需要 TEST_DB=pg" : false } as const;

let s3: Awaited<ReturnType<typeof startFakeS3>>;
let backend: FakeBackend;
let C: ReturnType<typeof cluster>;
let A: ClusterNode;
let B: ClusterNode;
let call: ReturnType<typeof apiClient>;
let viewerCall: ReturnType<typeof apiClient>;
let ws = "";
let owner = "";
let tmp = "";

before(async () => {
  if (!pg) return;
  const url = testDbUrl()!;
  tmp = mkdtempSync(join(tmpdir(), "kumi-lp-bm-cluster-"));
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
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
    PTENGINE_LOGIN_PER_10MIN: "1000",
  };
  Object.assign(process.env, { KUMI_ENCRYPTION_KEY: key, ...s3.env });
  const D = await import("../server/db/data-source.ts");
  await D.initDb({ dropSchema: true });
  await D.getDataSource().dropDatabase();
  await D.closeDb();
  C = cluster(shared);
  [A, B] = await Promise.all([C.startNode("a"), C.startNode("b")]);
  await D.initDb();
  const setup = await fetch(`${A.base}/api/auth/setup`, { method: "POST", headers: { "content-type": "application/json", origin: A.base }, body: JSON.stringify({ name: "O", email: "o@example.com", password: "owner-password-1" }) });
  assert.equal(setup.status, 200, await setup.text());
  const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
  const boot = (await apiClient(cookie, "")(A.base, "/bootstrap")).body;
  ws = boot.workspace.id;
  owner = boot.user.id;
  call = apiClient(cookie, ws);
  // 第二个人（查看者）：经邀请链接加入
  const inv = await call(A.base, "/members", "POST", { email: "v@example.test", role: "viewer" });
  assert.equal(inv.status, 200, inv.text);
  const token = String(inv.body.inviteUrl).split("/#/invite/")[1];
  const acc = await fetch(`${A.base}/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: A.base }, body: JSON.stringify({ name: "V", password: "test-only-password-928!" }) });
  assert.equal(acc.status, 200, await acc.text());
  viewerCall = apiClient(acc.headers.get("set-cookie")!.split(";")[0]!, ws);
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

test("cache shared and invalidated across nodes", T, async () => {
  const { repo } = await import("../server/db/data-source.ts");
  const E = await import("../server/db/entities.ts");
  const { putBlob } = await import("../server/blobs/store.ts");
  const sid = "site0401";
  backend.profiles.push({ sid, name: "缓存站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts[0].profiles.push(sid);
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: [sid] });
  assert.equal(imp.status, 200, imp.text);
  const profileId = imp.body.imported[0].assetId as string;
  await repo(E.Assets).update({ id: profileId }, { visibility: "view" });
  // 两块的页面，经 A 发布（Kumi 地址），再挪到客户域名（直接写库）
  const p = await call(A.base, "/landing-pages", "POST", { name: "缓存页" });
  assert.equal(p.status, 200, p.text);
  const pageId = p.body.id as string;
  const src =
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>缓存页</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c"><h2 data-pt-type="text" data-pt-id="hero-t">标题</h2></div></section>` +
    `<section data-pt-id="pain" data-pt-name="痛点"><div data-pt-type="container" data-pt-id="pain-c"><h2 data-pt-type="text" data-pt-id="pain-t">痛点</h2></div></section></body></html>`;
  assert.equal((await call(A.base, `/landing-pages/${pageId}/draft`, "PUT", { baseRev: p.body.draftRev, source: src })).status, 200);
  const pub = await call(A.base, `/landing-pages/${pageId}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  await repo(E.Assets).update({ id: pageId }, { visibility: "view" });
  const host = "lp.bm-cluster.com";
  const url = `https://${host}/`;
  const t = Date.now();
  const domainId = "domain_bmcluster0000000000000000000001";
  await repo(E.Domains).insert({
    id: domainId, workspaceId: ws, host, profileAssetId: profileId, status: "active", ownershipAt: t, cfHostnameId: null, cfStatus: null, sslStatus: null, lastCheckAt: null, lastCheckCode: null,
    lastCheckDetail: null, activeAt: t, ptengineReg: "covered", ptengineRegDomain: host, ptengineRegAt: t, ptengineRemindedAt: null, routesRev: 0, verifySince: t, profileAssignedVia: "manual",
    profileAssignedAt: t, profileAssignedBy: owner, autoProfileId: null, autoAssignedAt: null, ptengineRegisteredAt: null, redirectHost: null, notFoundPageId: null, cfValidation: null, createdBy: owner, createdAt: t, updatedAt: t,
  });
  await repo(E.LandingPages).update({ id: pageId }, { domainId, path: "/", publishedUrl: url });
  const version = pub.body.version as number;
  await repo(E.LandingPageVersions).update({ pageId, version }, { publishedAt: t - 3_600_000 });
  const snap = {
    sid, url, version, name: "缓存页",
    blocks: [{ id: "hero", name: "首屏", selector: '[data-pt-block="hero"]' }, { id: "pain", name: "痛点", selector: '[data-pt-block="pain"]' }],
    devices: {
      PC: { width: 1440, height: 800, stable: true, blocks: [{ id: "hero", name: "首屏", yStart: 0, yEnd: 400 }, { id: "pain", name: "痛点", yStart: 400, yEnd: 800 }] },
      MOBILE: { width: 375, height: 1200, stable: true, blocks: [{ id: "hero", name: "首屏", yStart: 0, yEnd: 600 }, { id: "pain", name: "痛点", yStart: 600, yEnd: 1200 }] },
    },
  };
  const configSha = (await putBlob(ws, JSON.stringify(snap))).sha;
  await repo(E.LandingPageBlockConfigs).insert({ pageId, workspaceId: ws, version, profileAssetId: profileId, sid, url, inputSha: "x", configSha, blocks: 2, status: "written", reason: null, requestedBy: owner, writtenAt: t - 3_600_000, writtenVersion: version, writtenConfigSha: configSha, takeoverBy: null, takeoverAt: null, updatedAt: t });
  backend.seedSlpo({ profileId: sid, url, deviceType: "PC", name: "缓存页", blocks: snap.devices.PC.blocks.map((b) => ({ name: b.name, yStart: b.yStart, yEnd: b.yEnd, elements: [{ selector: `[data-pt-block="${b.id}"]`, content: b.name, bottom: b.yEnd }] })) });
  backend.blockData.set(`${sid}|${handleUrl(url)}|pc|首屏`, { impressions: 500, exits: 50, staySec: 4 });
  backend.blockData.set(`${sid}|${handleUrl(url)}|pc|痛点`, { impressions: 300, exits: 90, staySec: 9 });

  // 只数区块数据的两种取数（导入后的初始化还会问一次 traffic_insight 探测新版分析）
  const queries = () => backend.calls.filter((c) => c.path === "/api/v1/data-query" && (c.body?.scenario === "page_block_metrics" || c.body?.scenario === "page_insight")).length;
  const get = async (node: ClusterNode, qs = "", who = call) => {
    const r = await who(node.base, `/landing-pages/${pageId}/block-metrics?device=pc${qs}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.level, "blocks", JSON.stringify(r.body.state));
    return r.body;
  };
  const a1 = await get(A);
  assert.deepEqual(a1.blocks.map((b: any) => [b.id, b.metrics.impressions]), [["hero", 500], ["pain", 300]]);
  const n0 = queries();
  assert.equal(n0, 2, "区块 + 页面级");
  // A 上另一个人同参数：同一份缓存
  const a2 = await get(A, "", viewerCall);
  assert.equal(queries(), n0);
  assert.equal(a2.fetchedAt, a1.fetchedAt);
  // B 有自己的进程内缓存：第一次取一次，之后命中
  await get(B);
  const n1 = queries();
  assert.equal(n1, n0 + 2);
  await get(B, "", viewerCall);
  assert.equal(queries(), n1);
  // Ptengine 那边数据变了；A 上「刷新」：A 重取，B 经失效通道丢掉这页的缓存，下一次也重取到新数
  backend.blockData.set(`${sid}|${handleUrl(url)}|pc|首屏`, { impressions: 650, exits: 60, staySec: 4 });
  const a3 = await get(A, "&fresh=1");
  assert.equal(a3.blocks[0].metrics.impressions, 650);
  const n2 = queries();
  assert.equal(n2, n1 + 2);
  const b2 = await until(async () => {
    const r = await get(B);
    return r.blocks[0].metrics.impressions === 650 ? r : undefined;
  }, 10_000, "B 收到失效通知后重取");
  assert.equal(queries(), n2 + 2, "B 只重取了一次");
  assert.ok(b2.fetchedAt >= a3.fetchedAt - 5_000);
});
