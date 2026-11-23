/**
 * 落地页 Ptengine 区块配置的多节点场景（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 12）：
 * 两个真实服务进程共享同一个 pg、对象存储、假 Cloudflare、假 DNS 文件与假 Ptengine 后端，开关 PTENGINE_BLOCK_CONFIG_WRITE 打开，
 * 坐标在执行服务的离线沙箱里用真实 Chromium 量（本进程的本地执行器，离线会话在 --network none 的容器里）。
 * - job resumes on other node：在 A 上发布到绑了档案的客户域名，后台写区块配置做到一半（Ptengine 那边卡住）时认领它的节点被 kill -9，
 *   另一个节点回收过期认领接着写完；发布本身早已成功返回，区块配置整份写进档案，状态在库里。
 * 只在 TEST_DB=pg、且有 Docker 与 kumi-measure 镜像（npm run build:measure-image）时运行。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDialect, testDbUrl } from "./helpers/db.ts";
import { apiClient, cluster, sleep, startFakeS3, testEncryptionKey, until, type ClusterNode } from "./helpers/cluster.ts";
import { startFakeCloudflare, type FakeCf } from "./helpers/fake-cloudflare.ts";
import { startFakeBackend, type FakeBackend } from "./helpers/fake-ptengine-backend.ts";

const pg = testDialect() === "pg";
// 坐标在执行服务的离线沙箱里量：本进程起本地执行器（离线会话在 --network none 的容器里跑 Dockerfile.measure 镜像），两个节点都连它
const { spawnSync } = await import("node:child_process");
const { offlineImage, createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const hasImage = spawnSync("docker", ["image", "inspect", offlineImage()], { stdio: "ignore" }).status === 0;
const hasChromium = hasImage;
const T = { timeout: 300_000, skip: !pg ? "需要 TEST_DB=pg" : !hasImage ? `离线沙箱镜像 ${offlineImage()} 不在：先运行 npm run build:measure-image` : false } as const;
let executor: ReturnType<typeof createLocalExecutor> | undefined;
const CF = { token: "lp-blk-cl-token", accountId: "acc-lp-blk-cl", namespace: "ns-lp-blk-cl", zoneId: "zone-lp-blk-cl", kvNamespace: "kv-lp-blk-cl" };
const TARGET = "domains.kumi-lpblk-cl.dev";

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

/** 本进程里的本地执行器（只用它的离线会话） */
async function startExecutor(): Promise<number> {
  executor = createLocalExecutor({ rootDir: join(tmp, "executor"), authToken: "measure-cluster-token" });
  await new Promise<void>((r) => executor!.listen(0, "127.0.0.1", () => r()));
  return (executor.address() as { port: number }).port;
}

before(async () => {
  if (!pg || !hasChromium) return;
  const url = testDbUrl()!;
  tmp = mkdtempSync(join(tmpdir(), "kumi-lp-blocks-cluster-"));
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
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lpblk-cl.dev/",
    CF_SAAS_ZONE_ID: CF.zoneId,
    CF_SAAS_CNAME_TARGET: TARGET,
    CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
    KUMI_FAKE_DNS_FILE: dnsFile,
    PTENGINE_BACKEND_URL: backend.url,
    PTENGINE_BLOCK_CONFIG_WRITE: "on",
    CF_SANDBOX_URL: `http://127.0.0.1:${await startExecutor()}/`,
    CF_SANDBOX_TOKEN: "measure-cluster-token",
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
  if (!pg || !hasChromium) return;
  await C?.stopAll();
  if (executor) await new Promise<void>((r) => executor!.close(() => r()));
  await s3?.close();
  await fake?.close();
  await backend?.close();
  const { closeDb } = await import("../server/db/data-source.ts");
  await closeDb().catch(() => undefined);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("job resumes on other node", T, async () => {
  backend.profiles.push({ sid: "site0301", name: "区块续跑站", area: "JP", domain: "", primaryDomain: "", timeZone: "Asia/Tokyo" });
  backend.accounts[0].profiles.push("site0301");
  // 导入档案（与真实流程一样经登录 + 导入）
  const login = await call(A.base, "/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" });
  assert.equal(login.status, 200, login.text);
  const imp = await call(A.base, "/ptengine/import", "POST", { ticket: login.body.ticket, sids: ["site0301"] });
  assert.equal(imp.status, 200, imp.text);
  const profileId = imp.body.imported[0].assetId as string;
  // 域名接上并绑到档案
  const host = "lp.blocks-resume.com";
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
  // 两个顶层区块的页面
  const p = await call(A.base, "/landing-pages", "POST", { name: "续跑页" });
  assert.equal(p.status, 200, p.text);
  const src =
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>续跑页</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c"><h2 data-pt-type="text" data-pt-id="hero-t">标题</h2></div></section>` +
    `<section data-pt-id="pain"><div data-pt-type="container" data-pt-id="pain-c"><h2 data-pt-type="text" data-pt-id="pain-t">痛点</h2></div></section></body></html>`;
  const s = await call(A.base, `/landing-pages/${p.body.id}/draft`, "PUT", { baseRev: p.body.draftRev, source: src });
  assert.equal(s.status, 200, s.text);
  // Ptengine 区块配置接口卡住：写到一半
  backend.slpoDelayMs = 120_000;
  const t0 = Date.now();
  const pub = await call(A.base, `/landing-pages/${p.body.id}/publish`, "POST", { domainId, path: "/" });
  assert.equal(pub.status, 200, pub.text);
  assert.ok(Date.now() - t0 < 60_000, "发布不等区块配置");
  const running = await until(async () => {
    const j = await repo(E.ScheduledJobs).findOneBy({ workspaceId: ws, kind: "lp_block_config", key: p.body.id });
    const calls = backend.calls.filter((c) => /getSlpoConfigs/.test(String(c.body?.query ?? "")));
    return j && j.status === "running" && calls.length ? j : undefined;
  }, 60_000, "区块配置做到问 Ptengine");
  const holder = running.instanceId === A.instanceId ? A : B;
  const survivor = holder === A ? B : A;
  // 认领它的节点被杀（心跳停在过去）；Ptengine 恢复正常
  await holder.kill();
  backend.slpoDelayMs = 0;
  await repo(E.ScheduledJobs).update({ id: running.id }, { heartbeatAt: Date.now() - 10 * 60_000 });

  const st = await until(async () => {
    const row = await repo(E.LandingPageBlockConfigs).findOneBy({ pageId: p.body.id });
    return row?.status === "written" ? row : undefined;
  }, 120_000, `${survivor.name} 接着写完区块配置`);
  assert.equal(st.sid, "site0301");
  assert.equal(st.version, pub.body.version);
  assert.equal(st.url, `https://${host}/`);
  // 整份写进档案（PC、手机各一份），没有重复建配置
  const cfgs = [...backend.slpo.values()].filter((c) => c.profileId === "site0301" && c.url === host);
  assert.deepEqual(cfgs.map((c) => c.deviceType).sort(), ["MOBILE", "PC"]);
  for (const c of cfgs) {
    assert.deepEqual(c.blocks.map((b) => [b.name, b.elements.map((e) => e.selector)]), [["首屏", ['[data-pt-block="hero"]']], ["痛点", ['[data-pt-block="pain"]']]]);
    // 真实 Chromium 量出来的坐标：从上往下、首尾相接、有高度
    assert.ok(c.blocks[0]!.yStart >= 0 && c.blocks[0]!.yEnd > c.blocks[0]!.yStart && c.blocks[1]!.yStart >= c.blocks[0]!.yEnd && c.blocks[1]!.yEnd > c.blocks[1]!.yStart, JSON.stringify(c.blocks));
  }
  // 状态先写、任务行随后删（同一次处理的最后一步）：等它删掉
  await until(async () => ((await repo(E.ScheduledJobs).count({ where: { workspaceId: ws, kind: "lp_block_config", key: p.body.id } })) === 0 ? true : undefined), 30_000, "做完删掉任务");
  assert.ok((await repo(E.Audit).count({ where: { workspaceId: ws, action: "landing_page.block_config", target: p.body.id } })) >= 1);
});
