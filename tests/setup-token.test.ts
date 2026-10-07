/** 首次初始化（安全审查 C6）：生产环境新部署时，谁先访问谁成为所有者——必须带上运维设置的 SETUP_TOKEN。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("setup-token");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const post = async (path: string, body: unknown) => {
  const r = await fetch(base + "/api" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const account = { name: "Boss", email: "boss@example.com", password: "boss-password-1" };

test("生产环境没配 SETUP_TOKEN：拒绝初始化（403，说明要先设置）；状态里标明需要口令", async () => {
  process.env.NODE_ENV = "production";
  delete process.env.SETUP_TOKEN;
  const status = await fetch(base + "/api/auth/status").then((r) => r.json());
  assert.equal(status.setupTokenRequired, true);
  const r = await post("/auth/setup", account);
  assert.equal(r.status, 403);
  assert.match(r.body.error, /SETUP_TOKEN/);
});

test("口令错误 403；正确的口令才能创建第一个所有者", async () => {
  process.env.NODE_ENV = "production";
  process.env.SETUP_TOKEN = "s3cret-setup-token";
  assert.equal((await post("/auth/setup", { ...account, setupToken: "wrong" })).status, 403);
  const ok = await post("/auth/setup", { ...account, setupToken: "s3cret-setup-token" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  delete process.env.SETUP_TOKEN;
  delete process.env.NODE_ENV;
});
