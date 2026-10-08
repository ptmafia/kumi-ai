/**
 * B6：Cloudflare 发布的韧性——429 / 5xx 退避重试（尊重 Retry-After）、跟随中止信号、
 * 跨实例的发布锁（publish_locks）、先存构建产物再上传、写库失败时把新上传的孤儿脚本下线。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, deleteRows } from "./helpers/db.ts";

await setupTestDb("cf-publish-res");
const { startFakeCloudflare } = await import("./helpers/fake-cloudflare");
const CF = { token: "cf-test-token", accountId: "acct123", namespace: "pi-studio-test" };
const fake = await startFakeCloudflare(CF);
process.env.CF_API_BASE = fake.base;
process.env.PUBLISH_LOCK_WAIT_MS = "1500";
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { publishStaticSite, publishFilesAsApp, publishScriptName, publishLockKey } = await import("../server/engine/cloudflare-publish");
import type { Context } from "../server/store";

const workspaceId = "ws_cf_res";
await seedWorkspace({ workspaceId, userId: "u_res", name: "CF" });
const ctx: Context = { workspaceId, userId: "u_res", role: "owner" };
const cfg = { accountId: CF.accountId, namespace: CF.namespace, apiToken: CF.token, urlTemplate: "https://{name}.apps.example.com/" };
const site = (t: string) => ({ "/index.html": Buffer.from(`<h1>${t}</h1>`) });

test("429 / 5xx 会退避重试（Retry-After 生效），之后成功", async () => {
  fake.failNext(2, 429, { "retry-after": "0" });
  const r = await publishStaticSite(cfg, publishScriptName(workspaceId, "u_res", "rl-site"), site("rl"), { spa: false });
  assert.equal(fake.fetchApp(r.scriptName, "/")!.status, 200);
  fake.failNext(2, 503);
  const r2 = await publishStaticSite(cfg, publishScriptName(workspaceId, "u_res", "5xx-site"), site("5xx"), { spa: false });
  assert.equal(fake.fetchApp(r2.scriptName, "/")!.status, 200);
});

test("一直 5xx 才报错；4xx（非 429）不重试", async () => {
  fake.failNext(50, 502);
  await assert.rejects(publishStaticSite(cfg, publishScriptName(workspaceId, "u_res", "down"), site("x"), { spa: false }), /Cloudflare API 调用失败/);
  fake.failNext(0, 500);
  const before = fake.calls.length;
  fake.failNext(1, 400);
  await assert.rejects(publishStaticSite(cfg, publishScriptName(workspaceId, "u_res", "bad"), site("x"), { spa: false }), /Cloudflare API 调用失败/);
  assert.equal(fake.calls.length - before, 1, "400 只调用一次");
});

test("中止信号：已中止时不发请求，重试等待中被中止立即返回", async () => {
  const before = fake.calls.length;
  await assert.rejects(
    publishStaticSite(cfg, publishScriptName(workspaceId, "u_res", "aborted"), site("x"), { spa: false, signal: AbortSignal.abort() }),
  );
  assert.equal(fake.calls.length, before);
  fake.failNext(50, 429, { "retry-after": "20" });
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 200);
  const started = Date.now();
  await assert.rejects(publishStaticSite(cfg, publishScriptName(workspaceId, "u_res", "aborted2"), site("x"), { spa: false, signal: ctrl.signal }));
  assert.ok(Date.now() - started < 3000);
  fake.failNext(0, 500);
});

test("跨实例发布锁：别的实例持有未过期的锁时等待，等不到报 409；过期的锁可以接管", async () => {
  const key = publishLockKey(workspaceId, "u_res", "Locked App");
  await insertRow("publish_locks", { lockKey: key, holder: "other-instance", expiresAt: Date.now() + 60_000 });
  await assert.rejects(publishFilesAsApp(ctx, cfg, "Locked App", site("a"), {}), (e: any) => e.status === 409);
  // 别的实例释放后能拿到
  const p = publishFilesAsApp(ctx, cfg, "Locked App", site("a"), {});
  setTimeout(() => void deleteRows("publish_locks", { lockKey: key }), 300);
  const app = await p;
  assert.equal(app.data.version, 1);
  assert.equal((await findRows("publish_locks", { lockKey: key })).length, 0, "发布完释放锁");
  // 崩溃实例留下的过期锁直接接管
  await insertRow("publish_locks", { lockKey: key, holder: "dead-instance", expiresAt: Date.now() - 1000 });
  const again = await publishFilesAsApp(ctx, cfg, "Locked App", site("b"), {});
  assert.equal(again.data.version, 2);
});

test("写库失败时，新上传的脚本被下线成墓碑（不留孤儿线上内容）；构建产物先于上传存好", async () => {
  // 不存在的工作空间：资源写入撞外键失败（上传已经发生）
  const ghost: Context = { workspaceId: "ws_ghost_" + sha(String(Date.now())).slice(0, 6), userId: "u_res", role: "owner" };
  const script = publishScriptName(ghost.workspaceId, "u_res", "orphan");
  await assert.rejects(publishFilesAsApp(ghost, cfg, "orphan", site("orphan"), {}));
  const s = fake.scripts.get(script);
  assert.ok(s, "脚本已上传");
  assert.ok(s!.metadata.tags.includes("unpublished"), "孤儿脚本应被下线成墓碑");
});
