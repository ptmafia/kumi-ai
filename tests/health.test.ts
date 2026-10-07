/** 健康检查（docs/DEPLOY.md）：/api/livez 只看进程；/api/readyz 看初始化、排空、数据库、前端产物。不鉴权。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("health");
const lifecycle = await import("../server/lifecycle");
const { handleHealth, appVersion, _setClientDirForTests } = await import("../server/health");
const client = mkdtempSync(join(tmpdir(), "client-"));
writeFileSync(join(client, "index.html"), "<h1/>");
writeFileSync(join(client, "version.json"), JSON.stringify({ version: "1.2.3-abc" }));
_setClientDirForTests(client);
const server = http.createServer((req, res) => {
  if (!handleHealth(req, res)) res.writeHead(404).end();
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
after(async () => {
  server.close();
  await teardownTestDb();
});

test("livez：进程活着就 200，与初始化 / 排空无关", async () => {
  lifecycle._resetForTests();
  assert.equal((await fetch(`${base}/api/livez`)).status, 200);
});

test("readyz：启动中 503；就绪 200（带实例与版本）；排空 503；不鉴权", async () => {
  lifecycle._resetForTests();
  let r = await fetch(`${base}/api/readyz`);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).status, "starting");
  lifecycle.markReady();
  r = await fetch(`${base}/api/readyz`);
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.status, "ready");
  assert.equal(body.version, "1.2.3-abc");
  assert.ok(body.instanceId);
  assert.equal(typeof body.runsInFlight, "number");
  lifecycle.beginDrain();
  r = await fetch(`${base}/api/readyz`);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).status, "draining");
});

test("readyz：数据库不可用时 503 db_down；前端产物缺失时 503 client_missing", async () => {
  lifecycle._resetForTests();
  lifecycle.markReady();
  const { _setDbPingForTests } = await import("../server/health");
  // 刚刚还成功过：一次失败不摘除（持续 30 秒不可用才算 db_down）
  assert.equal((await fetch(`${base}/api/readyz`)).status, 200);
  _setDbPingForTests(async () => {
    throw new Error("connection refused");
  });
  assert.equal((await fetch(`${base}/api/readyz`)).status, 200, "短暂抖动不摘除");
  const { _resetDbHealthForTests } = await import("../server/health");
  _resetDbHealthForTests();
  let r = await fetch(`${base}/api/readyz`);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).status, "db_down");
  _setDbPingForTests(undefined);
  _setClientDirForTests(join(client, "nope"));
  r = await fetch(`${base}/api/readyz`);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).status, "client_missing");
  _setClientDirForTests(client);
});

test("appVersion 读前端构建写下的 version.json（与前端 __APP_VERSION__ 同源），没有时为 dev", () => {
  assert.equal(appVersion(), "1.2.3-abc");
});

test("不是健康检查路径时不处理", async () => {
  assert.equal((await fetch(`${base}/api/other`)).status, 404);
});
